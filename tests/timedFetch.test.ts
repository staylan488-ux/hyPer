import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => {
  const user = {
    id: 'timed-fetch-user', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, created_at: '2026-09-30T00:00:00Z',
  };
  const session = {
    access_token: 'test-only-access-token', refresh_token: 'test-only-refresh-token',
    token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user,
  };
  return { user, session };
});

// The real client, wired the way src/lib/supabase.ts wires it, over a stubbed
// global fetch.
vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { timedFetch } = await import('@/lib/timedFetch');
  const key = 'timed-fetch-test';
  const storage = new Map([[key, JSON.stringify(backend.session)]]);
  return {
    supabase: createClient('https://timed-fetch.test', 'test-only-public-key', {
      auth: {
        persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: key,
        storage: {
          getItem: async (name: string) => storage.get(name) ?? null,
          setItem: async (name: string, value: string) => { storage.set(name, value); },
          removeItem: async (name: string) => { storage.delete(name); },
        },
      },
      global: { fetch: timedFetch },
    }),
  };
});

import { supabase } from '@/lib/supabase';
import { createPendingEntryId, entryWriteId } from '@/lib/pendingEntryId';
import { persistNutritionEntry } from '@/lib/saveNutritionEntry';
import { onSignalBack, watchSignal } from '@/lib/signal';
import {
  LONG_REQUEST_TIMEOUT_MS, NO_SIGNAL_PAUSE_MS, REFRESH_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS, requestTimeoutMs, timedFetch,
} from '@/lib/timedFetch';

const BASE = 'https://timed-fetch.test';

// A request that never answers until its signal aborts, like a dead socket.
function stalledFetch() {
  return vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener('abort', () => reject(signal.reason));
  }));
}

function settled<T>(promise: Promise<T>) {
  const state = { done: false, value: undefined as T | undefined, error: undefined as unknown };
  promise.then(
    (value) => { state.done = true; state.value = value; },
    (error) => { state.done = true; state.error = error; },
  );
  return state;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('requestTimeoutMs', () => {
  it('gives database and auth requests the default deadline', () => {
    expect(requestTimeoutMs(`${BASE}/rest/v1/workouts?select=*`)).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs(`${BASE}/rest/v1/rpc/other_function`)).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs(`${BASE}/auth/v1/token?grant_type=password`)).toBe(REQUEST_TIMEOUT_MS);
    expect(requestTimeoutMs(`${BASE}/auth/v1/user`)).toBe(REQUEST_TIMEOUT_MS);
  });

  it('bounds each token refresh transport attempt within the set-save deadline', () => {
    expect(requestTimeoutMs(new URL(`${BASE}/auth/v1/token?grant_type=refresh_token`))).toBe(REFRESH_REQUEST_TIMEOUT_MS);
  });

  it('gives the program snapshot save a long deadline', () => {
    expect(requestTimeoutMs(`${BASE}/rest/v1/rpc/save_split_snapshot`)).toBe(LONG_REQUEST_TIMEOUT_MS);
  });

  it('exempts edge functions and matches on the path, not the whole URL', () => {
    expect(requestTimeoutMs(`${BASE}/functions/v1/whoop-sync`)).toBeNull();
    expect(requestTimeoutMs(`${BASE}/functions/v1/food-lookup?q=/rest/v1/`)).toBeNull();
    expect(requestTimeoutMs(`${BASE}/storage/v1/object/photo.jpg`)).toBeNull();
    expect(requestTimeoutMs('not a url')).toBeNull();
  });
});

describe('timedFetch', () => {
  it('rejects at its deadline even when fetch ignores cancellation', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    const request = settled(timedFetch(`${BASE}/rest/v1/sets`));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);

    expect(request.done).toBe(true);
    expect(request.error).toMatchObject({ name: 'AbortError' });
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects when a response body ignores cancellation too', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('[')); },
    }))));

    const request = settled(timedFetch(`${BASE}/rest/v1/sets`));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);

    expect(request.done).toBe(true);
    expect(request.error).toMatchObject({ name: 'AbortError' });
  });

  it('keeps the database deadline active through a stalled response body', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('['));
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    }))));
    const query = settled(Promise.resolve(supabase.from('workouts').select('*')));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    // Response.clone uses a message channel in Node; allow its error to arrive.
    await vi.waitFor(() => expect(query.done).toBe(true));
    expect(query.value).toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining('AbortError') } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forwards caller cancellation after headers while the body is pending', async () => {
    let started!: () => void;
    const headers = new Promise<void>((resolve) => { started = resolve; });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_input, init) => {
      const response = new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
      }));
      started();
      return response;
    }));
    const caller = new AbortController();
    const request = timedFetch(`${BASE}/rest/v1/sets`, { signal: caller.signal });
    const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await headers;
    caller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([204, 205, 304])('preserves an empty response with status %s', async (status) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(null, { status })));
    const response = await timedFetch(`${BASE}/rest/v1/sets`, { method: 'HEAD' });
    expect(response.status).toBe(status);
    expect(await response.text()).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('turns a stalled query into an ordinary error result after the deadline', async () => {
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);

    const query = settled(Promise.resolve(supabase.from('workouts').select('*').eq('user_id', 'u')));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(query.done).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(query.done).toBe(true);
    expect(query.value).toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining('AbortError') } });
    // an aborted GET is not retried by the query builder
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a caller signal that aborts first win', async () => {
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);
    const caller = new AbortController();
    const reason = new Error('caller gave up');

    const request = settled(timedFetch(`${BASE}/rest/v1/sets`, { method: 'PATCH', signal: caller.signal }));
    await vi.advanceTimersByTimeAsync(8_000);
    caller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);

    expect(request.done).toBe(true);
    expect(request.error).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects on caller cancellation even if fetch ignores it and rejects late', async () => {
    let rejectLate!: (error: unknown) => void;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(() => new Promise((_, reject) => { rejectLate = reject; })));
    const caller = new AbortController();
    const reason = new Error('caller gave up');
    const request = settled(timedFetch(`${BASE}/rest/v1/sets`, { signal: caller.signal }));
    caller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(request.done).toBe(true);
    expect(request.error).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);

    // The losing promise stays observed; a late transport rejection must not
    // become an unhandled rejection or change the caller's result.
    rejectLate(new TypeError('late transport failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(request.error).toBe(reason);
  });

  it('keeps the set-save abort firing first through the client', async () => {
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 8_000);

    const update = settled(Promise.resolve(
      supabase.from('sets').update({ reps: 8 }).eq('id', 'set-1').abortSignal(caller.signal),
    ));
    await vi.advanceTimersByTimeAsync(8_000);

    expect(update.done).toBe(true);
    expect(update.value).toMatchObject({ status: 0, error: { message: expect.stringContaining('AbortError') } });
  });

  it('aborts at once when the caller signal is already aborted', async () => {
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);
    const caller = new AbortController();
    const reason = new Error('already cancelled');
    caller.abort(reason);

    await expect(timedFetch(`${BASE}/rest/v1/sets`, { signal: caller.signal })).rejects.toBe(reason);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not cut off edge functions at the default deadline', async () => {
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);

    const request = settled(timedFetch(`${BASE}/functions/v1/whoop-sync`, { method: 'POST' }));
    await vi.advanceTimersByTimeAsync(LONG_REQUEST_TIMEOUT_MS + 1_000);

    expect(request.done).toBe(false);
    // passed through untouched: no deadline signal of its own
    expect(fetchMock.mock.calls[0][1]?.signal).toBeUndefined();
  });

  it('gives the program snapshot save its long deadline', async () => {
    vi.stubGlobal('fetch', stalledFetch());

    const request = settled(timedFetch(`${BASE}/rest/v1/rpc/save_split_snapshot`, { method: 'POST' }));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1_000);
    expect(request.done).toBe(false);

    await vi.advanceTimersByTimeAsync(LONG_REQUEST_TIMEOUT_MS);
    expect(request.done).toBe(true);
    expect((request.error as DOMException).name).toBe('AbortError');
  });

  it('clears its timer and caller listener when the request succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ ok: true })));
    const caller = new AbortController();
    const removeListener = vi.spyOn(caller.signal, 'removeEventListener');

    const response = await timedFetch(`${BASE}/rest/v1/workouts`, { signal: caller.signal });

    expect(await response.json()).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('keeps the stored session when a token refresh times out', async () => {
    // auth-js stops retrying by elapsed Date time, so fake the clock too
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const fetchMock = stalledFetch();
    vi.stubGlobal('fetch', fetchMock);

    const refresh = settled(supabase.auth.refreshSession());
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);

    expect(refresh.done).toBe(true);
    expect(refresh.value).toMatchObject({ data: { session: null }, error: { name: 'AuthRetryableFetchError' } });
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe('/auth/v1/token');
    const { data } = await supabase.auth.getSession();
    expect(data.session?.user.id).toBe(backend.user.id);
  });

  it('retries a timed-out food save under the same id, so it lands once', async () => {
    const rows = new Map<string, unknown>();
    // both of the save's own tries, so the person taps again
    let stalledLogs = 2;
    const logWrites: Array<{ method: string; url: string; body: { id: string } }> = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>((input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/auth/v1/user') return Promise.resolve(Response.json(backend.user));
      if (url.pathname === '/auth/v1/token') return Promise.resolve(Response.json(backend.session));
      if (url.pathname === '/rest/v1/nutrition_logs') {
        const body = JSON.parse(String(init?.body));
        logWrites.push({ method: String(init?.method), url: url.href, body });
        // the first write commits on the server but its response is lost
        rows.set(body.id, body);
        if (stalledLogs > 0) {
          stalledLogs -= 1;
          return stalledFetch()(input, init);
        }
        return Promise.resolve(new Response(null, { status: 201 }));
      }
      throw new Error(`Unexpected test endpoint: ${url.pathname}`);
    }));
    const pending = createPendingEntryId();
    const payload = {
      food_id: 'food-1', servings: 1, meal_type: null, group_id: null, source: 'manual',
      date: '2026-09-30', logged_at: '2026-09-30T12:00:00.000Z',
    };
    const save = () => persistNutritionEntry(payload, undefined, entryWriteId(false, undefined, pending));

    const first = settled(save());
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(first.done).toBe(true);
    expect(first.error).toMatchObject({ message: 'Could not save this entry.' });

    await expect(save()).resolves.toBeUndefined();

    expect(logWrites).toHaveLength(3);
    expect(logWrites.every((write) => write.method === 'POST' && write.url.includes('on_conflict=id'))).toBe(true);
    expect(logWrites.map((write) => write.body)).toEqual([logWrites[0].body, logWrites[0].body, logWrites[0].body]);
    expect(rows.size).toBe(1);
  });
});

describe('telling a lost signal', () => {
  const back = vi.fn();
  let stop: () => void;
  let forget: () => void;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
    back.mockClear();
    stop = watchSignal(async () => true);
    forget = onSignalBack(back);
  });
  afterEach(() => {
    forget();
    stop();
  });
  /** A request that ends without an answer after `ms`, then the signal's return. */
  async function lose(path: string, init: RequestInit | undefined, ms: number) {
    const request = settled(timedFetch(`${BASE}${path}`, init));
    await vi.advanceTimersByTimeAsync(ms);
    expect(request.done).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
  }

  const refused = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed'); }));

  it.each<[string, string, RequestInit | undefined, boolean]>([
    ['a refused read, which the client sends again', '/rest/v1/sets', undefined, false],
    ['a refused read sent for the last time', '/rest/v1/sets', { headers: { 'X-Retry-Count': '3' } }, true],
    ['a refused save', '/rest/v1/sets', { method: 'PATCH' }, false],
    ['a refused look at the sign-in', '/auth/v1/user', { headers: { 'X-Retry-Count': '3' } }, false],
  ])('hears it in %s', async (_name, path, init, reads) => {
    refused();
    await lose(path, init, 0);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads });
  });

  it.each<[string, RequestInit | undefined, boolean]>([
    ['read', undefined, true],
    ['save', { method: 'POST' }, false],
  ])('hears it in a %s given up on at its deadline', async (_name, init, reads) => {
    vi.stubGlobal('fetch', stalledFetch());
    await lose('/rest/v1/sets', init, REQUEST_TIMEOUT_MS);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads });
  });

  it('hears it in a save its caller gave up on, and not in a request cancelled soon after it was sent', async () => {
    vi.stubGlobal('fetch', stalledFetch());
    const cancelled = async (after: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), after);
      await lose('/rest/v1/sets', { method: 'PATCH', signal: controller.signal }, after);
    };
    await cancelled(500);
    expect(back).not.toHaveBeenCalled();
    await cancelled(8_000);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('checks at once when a request is answered, and hands over the answer whatever listens', async () => {
    stop();
    const check = vi.fn(async () => false);
    stop = watchSignal(check);
    refused();
    await lose('/rest/v1/sets', undefined, 0);
    expect(check).toHaveBeenCalledTimes(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')));
    await vi.advanceTimersByTimeAsync(3_000);
    check.mockRejectedValueOnce(new Error('refused'));
    expect((await timedFetch(`${BASE}/rest/v1/sets`)).status).toBe(200);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('hears nothing in an answer, whatever it says, and still hands it over', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"no"}', { status: 401 })));
    const answer = await timedFetch(`${BASE}/rest/v1/sets`);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ message: 'no' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(back).not.toHaveBeenCalled();
  });
});

describe('with no signal', () => {
  const ask = () => settled(Promise.resolve(supabase.from('splits').select('*')));
  const failed = expect.objectContaining({ data: null, status: 0, error: expect.objectContaining({ message: 'AbortError: Network request failed' }) });
  const back = vi.fn();
  let signal: boolean;
  let phone: ReturnType<typeof vi.fn<typeof fetch>>;
  let undo: Array<() => void>;
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const reached = async () => {
    if (!signal) throw new TypeError('Network request failed');
    return true;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
    signal = false;
    back.mockClear();
    phone = vi.fn<typeof fetch>(async () => {
      await reached();
      return new Response('[{"id":"split"}]', { headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', phone);
    undo = [watchSignal(reached), onSignalBack(back)];
  });
  afterEach(() => { for (const run of undo) run(); });

  /** The first load to fail, which is how the app learns of it. */
  async function goneFor(ms: number) {
    void timedFetch(`${BASE}/rest/v1/foods`, { method: 'POST' }).catch(() => {});
    await wait(ms);
    phone.mockClear();
  }

  it('says a load failed after a moment, sent once more, and loads it again once the signal is back', async () => {
    await goneFor(10_000);
    const load = ask();
    await wait(NO_SIGNAL_PAUSE_MS - 1);
    expect(load.done).toBe(false);
    await wait(1);
    expect(load.value).toEqual(failed);
    await wait(60_000);
    expect(phone).toHaveBeenCalledTimes(2);
    signal = true;
    await wait(2_000);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: true });
  });

  it('sends the first load again, until it is clear that the signal is gone', async () => {
    const load = ask();
    await wait(3_000 + NO_SIGNAL_PAUSE_MS - 1);
    expect(load.done).toBe(false);
    await wait(1);
    expect(load.value).toEqual(failed);
    // At once, after 1 and 2 seconds more, and once more after the moment.
    expect(phone).toHaveBeenCalledTimes(4);
  });

  it('loads on a later try when the signal was gone for a moment only', async () => {
    const load = ask();
    await wait(1_500);
    signal = true;
    await wait(1_500);
    expect(load.value).toMatchObject({ data: [{ id: 'split' }], error: null });
  });

  it.each([
    ['before any check has noticed', 10_000],
    ['and a check has just noticed', 3_900],
  ])('loads when the signal comes back within the moment, %s', async (_when, gone) => {
    await goneFor(gone);
    const load = ask();
    await wait(50);
    signal = true;
    await wait(NO_SIGNAL_PAUSE_MS);
    expect(phone).toHaveBeenCalledTimes(2);
    expect(load.value).toMatchObject({ data: [{ id: 'split' }], error: null });
  });

  it('keeps trying a load refused right after the server answered', async () => {
    await goneFor(10_000);
    signal = true;
    await timedFetch(`${BASE}/rest/v1/sets`, { method: 'DELETE' });
    signal = false;
    const load = ask();
    await wait(1_500);
    expect(load.done).toBe(false);
    signal = true;
    await wait(1_500);
    expect(load.value).toMatchObject({ data: [{ id: 'split' }], error: null });
  });

  it('keeps trying a load refused again when the server answered something else within the moment', async () => {
    await goneFor(10_000);
    const load = ask();
    await wait(50);
    signal = true;
    await timedFetch(`${BASE}/rest/v1/sets`, { method: 'DELETE' });
    signal = false;
    await wait(NO_SIGNAL_PAUSE_MS);
    expect(load.done).toBe(false);
    signal = true;
    await wait(1_000);
    expect(load.value).toMatchObject({ data: [{ id: 'split' }], error: null });
  });

  it('does not send a load its screen has left once more', async () => {
    await goneFor(10_000);
    const left = new AbortController();
    const load = settled(timedFetch(`${BASE}/rest/v1/splits`, { signal: left.signal }));
    await wait(50);
    left.abort();
    await wait(NO_SIGNAL_PAUSE_MS);
    expect(load.done).toBe(true);
    expect(phone).toHaveBeenCalledTimes(1);
    // Nor is it one that failed: nobody waits for it.
    signal = true;
    await wait(2_000);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: false });
  });

  it('counts a load its screen left during its last try as no failure', async () => {
    await goneFor(10_000);
    const left = new AbortController();
    const load = settled(timedFetch(`${BASE}/rest/v1/splits`, { signal: left.signal }));
    phone.mockImplementationOnce(() => new Promise(() => {}));
    await wait(NO_SIGNAL_PAUSE_MS + 100);
    left.abort();
    await wait(0);
    expect(load.done).toBe(true);
    signal = true;
    await wait(2_000);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: false });
  });

  it('looks for the signal every couple of seconds after a load failed at once, however far apart the checks had got', async () => {
    // A signal that goes again as soon as it is back: the checks are up to a minute apart.
    for (let time = 0; time < 6; time += 1) {
      signal = false;
      void timedFetch(`${BASE}/rest/v1/foods`, { method: 'POST' }).catch(() => {});
      signal = true;
      const before = back.mock.calls.length;
      while (back.mock.calls.length === before) await wait(500);
    }
    signal = false;
    await goneFor(60_000);
    back.mockClear();
    const load = ask();
    await wait(NO_SIGNAL_PAUSE_MS);
    expect(load.value).toEqual(failed);
    signal = true;
    await wait(2_000);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: true });
  });

  it('leaves saves, the sign-in and other servers as they are', async () => {
    await goneFor(10_000);
    for (const [url, method] of [[`${BASE}/rest/v1/sets`, 'PATCH'], [`${BASE}/auth/v1/user`, 'GET'], ['https://elsewhere.test/rest', 'GET']]) {
      const request = settled(timedFetch(url, { method }));
      await wait(0);
      expect(request.error).toEqual(new TypeError('Network request failed'));
    }
  });

  it('keeps trying where the network takes requests and never answers', async () => {
    undo.push(watchSignal(async () => false));
    await goneFor(10_000);
    const load = ask();
    await wait(6_000);
    signal = true;
    await wait(2_000);
    expect(load.value).toMatchObject({ data: [{ id: 'split' }] });
  });
});
