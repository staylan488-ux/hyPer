import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ visible: true, back: new Set<() => void>() }));
vi.mock('@/lib/appVisibility', () => ({
  isAppVisible: () => app.visible,
  onAppVisible: (listener: () => void) => {
    app.back.add(listener);
    return () => app.back.delete(listener);
  },
}));

import { answered, CHECK_AFTER_MS, CHECK_AFTER_UNANSWERED_MS, gaveUpAtOnce, LOOK_FOR_MS, NO_SIGNAL_FOR_MS, noAnswer, noSignal, onSignalBack, REFUSED_AGAIN, TIMED_OUT_AGAIN, watchSignal } from '@/lib/signal';

// Nothing tells the app that the signal is back, so src/lib/signal asks.

let signal: boolean;
const check = vi.fn<() => Promise<boolean>>();
const back = vi.fn();
let stop: () => void;
let forget: () => void;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
  signal = false;
  app.visible = true;
  // With no signal iOS refuses the check at once.
  check.mockReset().mockImplementation(async () => {
    if (!signal) throw new TypeError('Network request failed');
    return true;
  });
  back.mockReset();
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
    noAnswer();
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

  it('asks at once when another request is answered, and takes only its own check for the signal', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS + 500);
    answered();
    await wait(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(back).not.toHaveBeenCalled();
    signal = true;
    answered();
    await wait(0);
    expect(back).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it.each<[string, () => Promise<boolean>]>([
    ['the network takes its checks and never answers', () => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('timed out')), 5_000); })],
    ['the server answers and requests do not work yet', async () => false],
  ])('asks less often while %s', async (_name, how) => {
    check.mockImplementation(how);
    noAnswer();
    await wait(3_600_000);
    expect(check.mock.calls.length).toBeLessThan(3_600_000 / CHECK_AFTER_UNANSWERED_MS + 5);
    expect(back).not.toHaveBeenCalled();
    check.mockImplementation(async () => true);
    await wait(5_000 + CHECK_AFTER_UNANSWERED_MS);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('has one check out at a time, however long it takes', async () => {
    let answer!: (answered: boolean) => void;
    check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    noAnswer();
    await wait(CHECK_AFTER_MS);
    for (const listener of app.back) listener();
    await wait(30_000);
    expect(check).toHaveBeenCalledTimes(1);
    answer(true);
    await wait(0);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the app is away, and at once on the return', async () => {
    noAnswer();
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
      noAnswer();
      const from = Date.now(), before = back.mock.calls.length;
      while (back.mock.calls.length === before) await wait(500);
      waits.push(Date.now() - from);
      await wait(1_000);
    }
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(waits.at(-1)).toBe(REFUSED_AGAIN.most);
    // Another request being answered does not cut that wait short.
    noAnswer();
    const before = back.mock.calls.length;
    await wait(CHECK_AFTER_MS);
    answered();
    await wait(0);
    expect(back).toHaveBeenCalledTimes(before);
    await wait(REFUSED_AGAIN.most + REFUSED_AGAIN.within);
    noAnswer();
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledTimes(before + 2);
  });

  it('never waits that long for saves alone, which are little to send again', async () => {
    signal = true;
    back.mockImplementation(() => { setTimeout(() => noAnswer({ timedOut: true }), 8_000); });
    noAnswer({ timedOut: true });
    await wait(1_800_000);
    const before = back.mock.calls.length;
    await wait(REFUSED_AGAIN.most + 8_000);
    expect(back).toHaveBeenCalledTimes(before + 1);
  });

  it('leaves a link too slow for what it asks again more and more alone', async () => {
    signal = true;
    // Everything asked for again runs out of time.
    back.mockImplementation(() => { setTimeout(() => noAnswer({ failedRead: true, timedOut: true }), 30_000); });
    noAnswer({ failedRead: true, timedOut: true });
    await wait(3_600_000);
    expect(back.mock.calls.length).toBeLessThanOrEqual(17);
    back.mockReset();
    await wait(30_000 + TIMED_OUT_AGAIN.most);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when it is off', async () => {
    stop();
    noAnswer({ failedRead: true });
    await wait(60_000);
    expect(check).not.toHaveBeenCalled();
  });
});

describe('whether something failed to load meanwhile', () => {
  const lost = () => (back.mock.lastCall as [{ reads: boolean }])[0].reads;

  it('is yes once a read failed for good, however soon', async () => {
    noAnswer();
    noAnswer({ failedRead: true });
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(lost()).toBe(true);
  });

  it('is no when only a save failed, and is forgotten once told', async () => {
    noAnswer({ failedRead: true });
    signal = true;
    await wait(CHECK_AFTER_MS);
    noAnswer({ timedOut: true });
    await wait(60_000);
    expect(back).toHaveBeenCalledTimes(2);
    expect(lost()).toBe(false);
  });
});

describe('whether there is no signal', () => {
  it('is so from the first check the phone refuses until one is answered', async () => {
    expect(noSignal()).toBe(false);
    noAnswer();
    await wait(CHECK_AFTER_MS - 1);
    expect(noSignal()).toBe(false);
    await wait(1);
    for (let at = 0; at < 60_000; at += 100) {
      expect(noSignal()).toBe(true);
      await wait(100);
    }
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(noSignal()).toBe(false);
  });

  it('is already not so for whatever runs as the signal comes back', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS);
    const during: boolean[] = [];
    back.mockImplementation(() => during.push(noSignal()));
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(during).toEqual([false]);
  });

  it('is not so where the network takes the check and never answers, though it was refused before', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS);
    expect(noSignal()).toBe(true);
    check.mockImplementation(async () => false);
    await wait(CHECK_AFTER_MS);
    expect(noSignal()).toBe(false);
  });

  it('is unknown some time after the last check: back in the app, or on a signal that comes and goes', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS);
    app.visible = false;
    await wait(NO_SIGNAL_FOR_MS);
    expect(noSignal()).toBe(false);
  });

  it('is not so just after the server answered: a signal that comes and goes', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS);
    answered();
    await wait(0);
    expect(noSignal()).toBe(false);
    await wait(NO_SIGNAL_FOR_MS);
    expect(noSignal()).toBe(true);
  });

  it('is unknown once it is off', async () => {
    noAnswer();
    await wait(CHECK_AFTER_MS);
    stop();
    expect(noSignal()).toBe(false);
  });
});

describe('once a load was given up on at once', () => {
  /** A signal that went again as soon as it was back, time after time: by now the checks are a minute apart, and one was just refused. */
  async function patchy() {
    for (let time = 0; time < 6; time += 1) {
      signal = false;
      noAnswer();
      signal = true;
      const before = back.mock.calls.length;
      while (back.mock.calls.length === before) await wait(500);
    }
    signal = false;
    noAnswer();
    await wait(REFUSED_AGAIN.most);
    expect(noSignal()).toBe(true);
    back.mockClear();
    check.mockClear();
  }

  it('looks for the signal every couple of seconds, however far apart the checks had got', async () => {
    await patchy();
    gaveUpAtOnce();
    await wait(CHECK_AFTER_MS / 2);
    signal = true;
    await wait(CHECK_AFTER_MS / 2);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: true });
  });

  it('looks for as long as the load would have been sent again, then leaves it as before', async () => {
    await patchy();
    gaveUpAtOnce();
    await wait(LOOK_FOR_MS + CHECK_AFTER_MS);
    expect(check).toHaveBeenCalledTimes(4);
    // The next goes out when it would have anyway, a minute after the one refused before the load.
    await wait(REFUSED_AGAIN.most - LOOK_FOR_MS - CHECK_AFTER_MS - 1);
    expect(check).toHaveBeenCalledTimes(4);
    await wait(1);
    expect(check).toHaveBeenCalledTimes(5);
    await wait(REFUSED_AGAIN.most - 1);
    expect(check).toHaveBeenCalledTimes(5);
    await wait(1);
    expect(check).toHaveBeenCalledTimes(6);
  });

  it('keeps that time when several loads were given up on', async () => {
    await patchy();
    gaveUpAtOnce();
    await wait(5_000);
    gaveUpAtOnce();
    await wait(LOOK_FOR_MS + CHECK_AFTER_MS);
    check.mockClear();
    await wait(REFUSED_AGAIN.most - 5_000 - LOOK_FOR_MS - CHECK_AFTER_MS - 1);
    expect(check).not.toHaveBeenCalled();
    await wait(1);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('is not kept from looking by one load after another', async () => {
    await patchy();
    for (let load = 0; load < 3; load += 1) {
      gaveUpAtOnce();
      await wait(CHECK_AFTER_MS / 2);
    }
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('looks again after a check that was out meanwhile', async () => {
    await patchy();
    let refuse!: (error: Error) => void;
    check.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    await wait(REFUSED_AGAIN.most);
    gaveUpAtOnce();
    refuse(new TypeError('Network request failed'));
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: true });
  });

  it('stops looking where the network takes the check and never answers', async () => {
    await patchy();
    gaveUpAtOnce();
    check.mockImplementation(async () => false);
    await wait(REFUSED_AGAIN.most - 1);
    expect(check).toHaveBeenCalledTimes(1);
    // That check puts off none: the next goes out when it would have without it.
    await wait(1);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('says so all the same when the signal is already back', async () => {
    gaveUpAtOnce();
    signal = true;
    await wait(CHECK_AFTER_MS);
    expect(back).toHaveBeenCalledExactlyOnceWith({ reads: true });
  });
});
