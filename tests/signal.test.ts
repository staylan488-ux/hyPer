import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ visible: true, back: new Set<() => void>() }));
vi.mock('@/lib/appVisibility', () => ({
  isAppVisible: () => app.visible,
  onAppVisible: (listener: () => void) => {
    app.back.add(listener);
    return () => app.back.delete(listener);
  },
}));

import { answered, CHECK_AFTER_MOST_MS, CHECK_AFTER_MS, noAnswer, onSignalBack, UNSTEADY_MS, watchSignal } from '@/lib/signal';

// Nothing tells the app that the signal is back, so src/lib/signal asks.

let signal: boolean;
const check = vi.fn(async () => signal);
const back = vi.fn();
let stop: () => void;
let forget: () => void;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
  signal = false;
  app.visible = true;
  check.mockClear();
  back.mockClear();
  stop = watchSignal(check);
  forget = onSignalBack(back);
});
afterEach(() => {
  forget();
  stop();
  vi.useRealTimers();
});

describe('noticing the signal is back', () => {
  it('asks nothing while requests are answered', async () => {
    answered();
    await wait(600_000);
    expect(check).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it('asks every couple of seconds once a request got no answer, until one comes, and says so once', async () => {
    noAnswer(false, false);
    await wait(60_000);
    expect(check).toHaveBeenCalledTimes(60_000 / CHECK_AFTER_MS);
    expect(back).not.toHaveBeenCalled();
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledTimes(1);
    const asked = check.mock.calls.length;
    await wait(600_000);
    expect(check).toHaveBeenCalledTimes(asked);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('counts a check that throws as no answer', async () => {
    check.mockRejectedValueOnce(new Error('refused'));
    noAnswer(false, false);
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(back).not.toHaveBeenCalled();
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('does not wait for the next check when another request is answered', async () => {
    noAnswer(false, false);
    await wait(CHECK_AFTER_MS + 500);
    expect(back).not.toHaveBeenCalled();
    answered();
    expect(back).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('has one check out at a time, however long it takes', async () => {
    let answer!: (answered: boolean) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    noAnswer(false, false);
    await wait(CHECK_AFTER_MS);
    for (const listener of app.back) listener();
    await wait(30_000);
    expect(check).toHaveBeenCalledTimes(1);
    answer(true);
    await wait(0);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the app is away, and at once on the return', async () => {
    noAnswer(false, false);
    app.visible = false;
    signal = true;
    await wait(3_600_000);
    expect(check).not.toHaveBeenCalled();
    app.visible = true;
    for (const listener of app.back) listener();
    await wait(0);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('waits longer each time a signal goes again as soon as it is back, then starts over once it has held', async () => {
    signal = true;
    const waits: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      noAnswer(false, false);
      const from = Date.now(), before = back.mock.calls.length;
      while (back.mock.calls.length === before) await wait(500);
      waits.push(Date.now() - from);
      await wait(1_000);
    }
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(waits.at(-1)).toBe(CHECK_AFTER_MOST_MS);
    // Another request being answered does not cut that wait short.
    noAnswer(false, false);
    const before = back.mock.calls.length;
    await wait(CHECK_AFTER_MS);
    answered();
    expect(back).toHaveBeenCalledTimes(before);
    await wait(CHECK_AFTER_MOST_MS + UNSTEADY_MS);
    noAnswer(false, false);
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledTimes(before + 2);
  });

  it('asks nothing when it is off', async () => {
    stop();
    noAnswer(true, true);
    await wait(60_000);
    expect(check).not.toHaveBeenCalled();
  });
});

describe('whether something failed to load meanwhile', () => {
  const lost = () => (back.mock.lastCall as [{ reads: boolean }])[0].reads;

  it('is no after a gap short enough for a read to be sent again within it', async () => {
    noAnswer(true, false);
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(lost()).toBe(false);
  });

  it('is yes once reads were still refused after five seconds', async () => {
    noAnswer(true, false);
    await wait(7_000);
    noAnswer(true, false);
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(lost()).toBe(true);
  });

  it('is yes at once for a read given up on, which is never sent again', async () => {
    noAnswer(true, true);
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(lost()).toBe(true);
  });

  it('is no when only a save failed, and is forgotten once told', async () => {
    noAnswer(true, true);
    signal = true;
    await wait(CHECK_AFTER_MS);
    noAnswer(false, true);
    await wait(60_000);
    expect(back).toHaveBeenCalledTimes(2);
    expect(lost()).toBe(false);
  });
});
