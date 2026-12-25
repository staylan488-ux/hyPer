import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({ spare: undefined as typeof fetch | undefined }));

vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { createTimedFetch } = await import('@/lib/timedFetch');
  const key = 'two-lanes-test';
  const session = {
    access_token: 'test-only-access-token', refresh_token: 'test-only-refresh-token', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 360_000,
    user: { id: 'user-1', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-09-30T00:00:00Z' },
  };
  return {
    supabase: createClient('https://two-lanes.test', 'test-only-public-key', {
      auth: {
        persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: key,
        storage: { getItem: (name: string) => (name === key ? JSON.stringify(session) : null), setItem: () => {}, removeItem: () => {} },
      },
      global: { fetch: createTimedFetch((input, init) => backend.spare!(input, init)) },
    }),
  };
});

import { saveMealFoods } from '@/lib/saveMealFoods';
import { persistNutritionEntry } from '@/lib/saveNutritionEntry';
import { createTimedFetch, REQUEST_TIMEOUT_MS } from '@/lib/timedFetch';
import { markRepeatable, SILENT_AFTER_MS, twoLanes } from '@/lib/twoLanes';
import type { Food } from '@/types';

const ROWS = 'https://two-lanes.test/rest/v1/sets?select=id';

/** A lane whose requests wait until the test answers or fails them. */
function lane() {
  const requests: { signal: AbortSignal; answer: (body?: string) => void; fail: (error: unknown) => void }[] = [];
  const send = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((resolve, reject) => {
    const signal = init!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason));
    requests.push({ signal, answer: (body = 'ok') => resolve(new Response(body)), fail: reject });
  }));
  return { send, requests };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const text = (answer: Promise<Response>) => answer.then((response) => response.text());
const save = { method: 'PATCH', body: '{}' };

// The app's lanes outlive a test, so each one starts later than the last ended.
let hour = 0;
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: Date.now() + (hour += 3_600_000) }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('twoLanes', () => {
  it('uses one lane, once, while it answers', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    for (let i = 0; i < 5; i += 1) {
      const answer = text(send(ROWS));
      await wait(SILENT_AFTER_MS - 1);
      main.requests[i].answer(`main ${i}`);
      expect(await answer).toBe(`main ${i}`);
    }
    await wait(REQUEST_TIMEOUT_MS);
    expect(main.send).toHaveBeenCalledTimes(5);
    expect(spare.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reads through the other lane once its own is silent, and cancels the dead one', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const answer = text(send(ROWS));
    await wait(SILENT_AFTER_MS - 1);
    expect(spare.send).not.toHaveBeenCalled();
    await wait(1);
    spare.requests[0].answer('spare');
    expect(await answer).toBe('spare');
    expect(main.requests[0].signal.aborted).toBe(true);
    expect(spare.requests[0].signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends everything after that on the lane that works, without waiting', async () => {
    const main = lane(), spare = lane();
    const { send, sendOnce } = twoLanes(main.send, spare.send);
    const first = text(send(ROWS));
    await wait(SILENT_AFTER_MS);
    spare.requests[0].answer();
    await first;

    const read = text(send(ROWS)), write = text(send(ROWS, save)), lookup = text(sendOnce(ROWS, { ...save, signal: new AbortController().signal }));
    spare.requests.slice(1).forEach((request) => request.answer());
    expect(await Promise.all([read, write, lookup])).toEqual(['ok', 'ok', 'ok']);
    expect(main.send).toHaveBeenCalledTimes(1);
  });

  it('comes back when the other lane goes silent in turn', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const first = text(send(ROWS));
    await wait(SILENT_AFTER_MS);
    spare.requests[0].answer();
    await first;

    const second = text(send(ROWS));
    await wait(SILENT_AFTER_MS);
    main.requests[1].answer('main again');
    expect(await second).toBe('main again');
  });

  it('never sends a plain save twice, but moves the next one off a silent lane', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const first = text(send(ROWS, save));
    await wait(REQUEST_TIMEOUT_MS - 1);
    expect(main.send).toHaveBeenCalledTimes(1);
    expect(spare.send).not.toHaveBeenCalled();

    const second = text(send(ROWS, save));
    spare.requests[0].answer('second');
    expect(await second).toBe('second');
    // Its answer was only slow: the first save still counts.
    main.requests[0].answer('first');
    expect(await first).toBe('first');
  });

  it('sends a save marked repeatable on both', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const controller = new AbortController();
    markRepeatable(controller.signal);
    const answer = text(send(ROWS, { ...save, signal: controller.signal }));
    await wait(SILENT_AFTER_MS);
    spare.requests[0].answer('saved');
    expect(await answer).toBe('saved');
    expect(spare.send.mock.calls[0][1]).toMatchObject(save);
  });

  it('does not send a repeatable save again once it was seen saved', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const controller = new AbortController();
    let seen = false;
    markRepeatable(controller.signal, () => seen);
    const answer = text(send(ROWS, { ...save, signal: controller.signal }));
    await wait(SILENT_AFTER_MS / 2);
    seen = true;
    await wait(SILENT_AFTER_MS);
    expect(spare.send).not.toHaveBeenCalled();
    main.requests[0].answer('late');
    expect(await answer).toBe('late');
  });

  it('stays on a lane that was only slow, rather than moving a plain save to one that never answered', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const slow = text(send(ROWS));
    await wait(SILENT_AFTER_MS + 500);
    main.requests[0].answer('slow');
    expect(await slow).toBe('slow');
    const next = text(send(ROWS, save));
    main.requests[1].answer('saved');
    expect(await next).toBe('saved');
    expect(spare.send).toHaveBeenCalledTimes(1);

    // The same once the other lane is the one in use: it does not go back into the dead one.
    const second = text(send(ROWS));
    await wait(SILENT_AFTER_MS);
    spare.requests[1].answer();
    await second;
    const slowSpare = text(send(ROWS));
    await wait(SILENT_AFTER_MS + 500);
    spare.requests[2].answer();
    await slowSpare;
    const last = text(send(ROWS, save));
    spare.requests[3].answer('saved there');
    expect(await last).toBe('saved there');
  });

  it('leaves a slow answer alone while others come back on its lane', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const slow = text(send(ROWS));
    for (let i = 1; i <= 4; i += 1) {
      await wait(SILENT_AFTER_MS / 2);
      const quick = text(send(ROWS));
      main.requests[i].answer();
      await quick;
    }
    expect(spare.send).not.toHaveBeenCalled();
    await wait(SILENT_AFTER_MS);
    expect(spare.send).toHaveBeenCalledTimes(1);
    main.requests[0].answer('slow');
    expect(await slow).toBe('slow');
    expect(spare.requests[0].signal.aborted).toBe(true);
  });

  it('fails at once when there is no signal, as before', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const answer = expect(send(ROWS)).rejects.toThrow('offline');
    main.requests[0].fail(new TypeError('offline'));
    await answer;
    await wait(REQUEST_TIMEOUT_MS);
    expect(spare.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the lane still open when one fails, and sends no third time', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const answer = text(send(ROWS));
    await wait(SILENT_AFTER_MS);
    main.requests[0].fail(new TypeError('gone'));
    await wait(SILENT_AFTER_MS * 2);
    spare.requests[0].answer('late');
    expect(await answer).toBe('late');
    expect(main.send).toHaveBeenCalledTimes(1);
    expect(spare.send).toHaveBeenCalledTimes(1);
  });

  it('stops both when the caller gives up, and the body after an answer', async () => {
    const main = lane(), spare = lane();
    const { send } = twoLanes(main.send, spare.send);
    const controller = new AbortController();
    const answer = expect(send(ROWS, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await wait(SILENT_AFTER_MS);
    controller.abort();
    await answer;
    expect([main.requests[0], spare.requests[0]].map(({ signal }) => signal.aborted)).toEqual([true, true]);
    expect(vi.getTimerCount()).toBe(0);

    const body = new AbortController();
    const second = send(ROWS, { signal: body.signal });
    const open = [...main.requests, ...spare.requests].find(({ signal }) => !signal.aborted)!;
    open.answer();
    await second;
    body.abort();
    expect(open.signal.aborted).toBe(true);
  });
});

describe('createTimedFetch with a second lane', () => {
  it('leaves sign-in requests on the global fetch, however long they take', async () => {
    const main = lane(), spare = lane();
    vi.stubGlobal('fetch', main.send);
    const send = createTimedFetch(spare.send);
    const auth = expect(send('https://two-lanes.test/auth/v1/user')).rejects.toMatchObject({ name: 'AbortError' });
    await wait(REQUEST_TIMEOUT_MS);
    await auth;
    expect(main.send).toHaveBeenCalledTimes(1);
    expect(spare.send).not.toHaveBeenCalled();
  });

  it('passes on the mark of a repeatable save, and keeps the 30 s deadline', async () => {
    const main = lane(), spare = lane();
    vi.stubGlobal('fetch', main.send);
    const send = createTimedFetch(spare.send);
    const controller = new AbortController();
    markRepeatable(controller.signal);
    const answer = expect(send(ROWS, { ...save, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await wait(REQUEST_TIMEOUT_MS);
    await answer;
    expect(spare.send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    const seen = new AbortController();
    markRepeatable(seen.signal, () => true);
    const once = expect(send(ROWS, { ...save, signal: seen.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await wait(REQUEST_TIMEOUT_MS);
    await once;
    // Sent once, on whichever lane was in use.
    expect(main.requests.length + spare.requests.length).toBe(3);
  });
});

describe('food saved over a connection that dies after the server has it', () => {
  const food = { id: 'food-1', name: 'Oats', calories: 380, protein: 13, carbs: 67, fat: 7, serving_size: 100, serving_unit: 'g', source: 'usda' } as Food;
  const oneFood = (seen: () => boolean) => persistNutritionEntry({
    food_id: 'food-1', servings: 1, meal_type: null, group_id: null, source: 'manual', date: '2026-11-04', logged_at: '2026-11-04T13:05:00.000Z',
  }, undefined, 'entry-1', undefined, seen);
  const meal = (seen: () => boolean) => saveMealFoods({
    foods: [{ id: 'entry-1', food, servings: 1, source: 'manual' }], when: { date: new Date(2026, 10, 4), time: '13:05', groupId: null }, groups: [],
    watch: () => ({ seen, stop: () => {} }),
  });

  it.each([['one food', oneFood], ['a meal', meal]])('%s: goes out again on the other lane, but not once it was seen in the diary', async (_name, saveFood) => {
    for (const seen of [false, true]) {
      const main = lane(), spare = lane();
      vi.stubGlobal('fetch', main.send);
      backend.spare = spare.send;
      const saved = saveFood(() => seen);
      while (main.requests.length + spare.requests.length === 0) await wait(0);
      await wait(SILENT_AFTER_MS - 1);
      expect(main.requests.length + spare.requests.length).toBe(1);
      await wait(1);
      expect(main.requests.length + spare.requests.length).toBe(seen ? 1 : 2);
      [...main.requests, ...spare.requests].at(-1)!.answer('');
      await saved;
    }
  });
});
