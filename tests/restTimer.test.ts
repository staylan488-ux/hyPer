import { describe, expect, it } from 'vitest';

import {
  clearRestTimerSession,
  createRestTimerSession,
  extendRestTimerSession,
  getRestTimerRemainingSeconds,
  parseRestInput,
  pauseRestTimerSession,
  readRestTimerSession,
  REST_TIMER_STORAGE_KEY,
  resumeRestTimerSession,
  saveRestTimerSession,
  setRestTimerDuration,
  shouldKeepRestAlertsOnUnmount,
  syncRestTimerSession,
} from '@/lib/restTimer';

function createMemoryStorage() {
  const store = new Map<string, string>();

  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

describe('restTimer helpers', () => {
  it('creates and synchronizes a running timer session', () => {
    const session = createRestTimerSession('workout-1', 90, new Date('2026-03-10T12:00:00.000Z'));

    expect(session.durationSeconds).toBe(90);
    expect(getRestTimerRemainingSeconds(session, new Date('2026-03-10T12:00:30.000Z'))).toBe(60);

    const completedSession = syncRestTimerSession(session, new Date('2026-03-10T12:01:31.000Z'));
    expect(completedSession.status).toBe('completed');
    expect(getRestTimerRemainingSeconds(completedSession)).toBe(0);
  });

  it('preserves paused timers and resumes them with a fresh deadline', () => {
    const session = createRestTimerSession('workout-1', 90, new Date('2026-03-10T12:00:00.000Z'));
    const paused = pauseRestTimerSession(session, new Date('2026-03-10T12:00:20.000Z'));

    expect(paused.status).toBe('paused');
    expect(paused.remainingSeconds).toBe(70);

    const resumed = resumeRestTimerSession(paused, new Date('2026-03-10T12:01:00.000Z'));
    expect(resumed.status).toBe('running');
    expect(getRestTimerRemainingSeconds(resumed, new Date('2026-03-10T12:01:20.000Z'))).toBe(50);
  });

  it('keeps the logged set available after resuming, extending and restoring a break', () => {
    const storage = createMemoryStorage();
    const start = new Date('2026-03-10T12:00:00Z');
    const session = createRestTimerSession('workout-1', 90, start, { loggedSetId: 'row-3' });
    const paused = pauseRestTimerSession(session, new Date('2026-03-10T12:00:05Z'));
    const now = new Date('2026-03-10T12:00:20Z');
    const resumed = resumeRestTimerSession(paused, now);
    expect(resumed.startedAt).not.toEqual(session.startedAt);
    saveRestTimerSession(extendRestTimerSession(resumed, 30, now), storage);
    expect(readRestTimerSession(storage)?.loggedSetId).toBe('row-3');
    expect(createRestTimerSession('workout-1', 90, now).loggedSetId).toBeUndefined();
  });

  it('round-trips timer state through storage', () => {
    const storage = createMemoryStorage();
    const session = createRestTimerSession('workout-1', 120, new Date('2026-03-10T12:00:00.000Z'));

    saveRestTimerSession(session, storage);
    expect(readRestTimerSession(storage)).toMatchObject({
      workoutId: 'workout-1',
      durationSeconds: 120,
      status: 'running',
    });

    clearRestTimerSession(storage);
    expect(readRestTimerSession(storage)).toBeNull();
  });

  it('round-trips the next-set label and movement through storage and pause', () => {
    const storage = createMemoryStorage();
    const session = createRestTimerSession('workout-1', 90, new Date('2026-03-10T12:00:00.000Z'), {
      nextUpLabel: 'Bench Press · set 3',
      exerciseId: 'exercise-7',
    });

    saveRestTimerSession(pauseRestTimerSession(session, new Date('2026-03-10T12:00:10.000Z')), storage);
    expect(readRestTimerSession(storage)).toMatchObject({
      status: 'paused',
      nextUpLabel: 'Bench Press · set 3',
      exerciseId: 'exercise-7',
    });
  });

  it('reads older payloads without context, and malformed context, as null', () => {
    const storage = createMemoryStorage();
    const base = {
      workoutId: 'workout-1',
      durationSeconds: 90,
      startedAt: '2026-03-10T12:00:00.000Z',
      endsAt: '2026-03-10T12:01:30.000Z',
      remainingSeconds: 90,
      status: 'running',
      completedAt: null,
    };

    storage.setItem(REST_TIMER_STORAGE_KEY, JSON.stringify(base));
    expect(readRestTimerSession(storage)).toMatchObject({ workoutId: 'workout-1', nextUpLabel: null, exerciseId: null });

    storage.setItem(REST_TIMER_STORAGE_KEY, JSON.stringify({ ...base, nextUpLabel: 3, exerciseId: { id: 'x' } }));
    expect(readRestTimerSession(storage)).toMatchObject({ workoutId: 'workout-1', nextUpLabel: null, exerciseId: null });
  });

  it('keeps rest alerts on unmount only while the rest runs for the active workout', () => {
    const now = new Date('2026-03-10T12:00:00.000Z');
    const running = createRestTimerSession('workout-1', 90, now);

    // Leaving Train, or a new set replacing the pill: keep.
    expect(shouldKeepRestAlertsOnUnmount(running, 'workout-1', 'workout-1')).toBe(true);
    // Workout finished: the store empties before the session is cleared.
    expect(shouldKeepRestAlertsOnUnmount(running, 'workout-1', null)).toBe(false);
    expect(shouldKeepRestAlertsOnUnmount(running, 'workout-1', 'workout-2')).toBe(false);
    // Skipped, paused, completed, or another workout's timer: cancel.
    expect(shouldKeepRestAlertsOnUnmount(null, 'workout-1', 'workout-1')).toBe(false);
    expect(shouldKeepRestAlertsOnUnmount(pauseRestTimerSession(running, now), 'workout-1', 'workout-1')).toBe(false);
    expect(shouldKeepRestAlertsOnUnmount(syncRestTimerSession(running, new Date('2026-03-10T12:02:00.000Z')), 'workout-1', 'workout-1')).toBe(false);
    expect(shouldKeepRestAlertsOnUnmount(createRestTimerSession('workout-2', 90, now), 'workout-1', 'workout-1')).toBe(false);
  });
});

describe('changing an active rest length', () => {
  const start = new Date('2026-12-17T15:49:00.000Z');
  const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
  const original = createRestTimerSession('legs', 120, start, {
    exerciseId: 'machine-crunch', loggedSetId: 'set-1', nextUpLabel: 'Machine Crunch · set 2',
  });

  it('takes 1:54 to 0:54 in two taps without rounding away a fraction of a second', () => {
    const shorter = setRestTimerDuration(original, 90, at(6.1))!;
    const result = setRestTimerDuration(shorter, 60, at(6.7))!;
    expect(result).toEqual({ ...original, durationSeconds: 60, remainingSeconds: 54, endsAt: at(60).toISOString() });
    expect(getRestTimerRemainingSeconds(result, at(8))).toBe(52);
    expect(syncRestTimerSession(result, at(60)).status).toBe('completed');
    expect(extendRestTimerSession(shorter, 30, at(6.7)).endsAt).toBe(original.endsAt);
  });

  it('keeps a paused rest paused across a save and resume, then counts only time actually rested', () => {
    const storage = createMemoryStorage();
    const paused = pauseRestTimerSession(original, at(6));
    const changed = setRestTimerDuration(paused, 60, at(53))!;
    saveRestTimerSession(changed, storage);
    const restored = readRestTimerSession(storage)!;
    expect(restored).toEqual({ ...paused, durationSeconds: 60, remainingSeconds: 54 });
    const running = resumeRestTimerSession(restored, at(80));
    expect(running.endsAt).toBe(at(134).toISOString());
    expect(setRestTimerDuration(running, 30, at(87))?.remainingSeconds).toBe(17);
  });

  it('detects when a shorter preset would already be over and never revives an expired timer', () => {
    expect(setRestTimerDuration(original, 60, at(60))).toBeNull();
    expect(setRestTimerDuration(pauseRestTimerSession(original, at(63)), 60, at(88))).toBeNull();
    expect(setRestTimerDuration(original, 60, at(59))?.remainingSeconds).toBe(1);
    expect(setRestTimerDuration(original, 180, at(120))).toBe(original);
    expect(extendRestTimerSession(original, 30, at(121))).toBe(original);
    const done = syncRestTimerSession(original, at(121));
    expect(setRestTimerDuration(done, 180, at(122))).toBe(done);
  });
});

describe('extendRestTimerSession', () => {
  const start = new Date('2026-10-27T10:00:00.000Z');

  it('moves a running rest’s end and grows its full length', () => {
    const session = createRestTimerSession('workout-1', 90, start);
    const extended = extendRestTimerSession(session, 30, new Date(start.getTime() + 60_000));

    expect(extended.status).toBe('running');
    expect(extended.endsAt).toBe('2026-10-27T10:02:00.000Z');
    expect(extended.durationSeconds).toBe(120);
    expect(extended.remainingSeconds).toBe(60);
    expect(extended.startedAt).toBe(session.startedAt);
  });

  it('adds to a paused rest’s time left and keeps it paused', () => {
    const paused = pauseRestTimerSession(createRestTimerSession('workout-1', 90, start), new Date(start.getTime() + 50_000));
    const extended = extendRestTimerSession(paused, 30);

    expect(extended.status).toBe('paused');
    expect(extended.remainingSeconds).toBe(70);
    expect(extended.durationSeconds).toBe(120);
    expect(getRestTimerRemainingSeconds(extended)).toBe(70);
  });

  it('leaves a finished rest, and a zero or negative change, alone', () => {
    const session = createRestTimerSession('workout-1', 90, start);
    const finished = syncRestTimerSession(session, new Date(start.getTime() + 91_000));

    expect(extendRestTimerSession(finished, 30)).toBe(finished);
    expect(extendRestTimerSession(session, 0)).toBe(session);
    expect(extendRestTimerSession(session, -30)).toBe(session);
  });
});

describe('parseRestInput', () => {
  it('parses m:ss strings', () => {
    expect(parseRestInput('4:30')).toBe(270);
    expect(parseRestInput('0:30')).toBe(30);
    expect(parseRestInput('10:00')).toBe(600);
    expect(parseRestInput('60:00')).toBe(3600);
  });

  it('parses bare numbers as whole minutes', () => {
    expect(parseRestInput('4')).toBe(240);
    expect(parseRestInput('1')).toBe(60);
  });

  it('ignores surrounding whitespace', () => {
    expect(parseRestInput('  2:15 ')).toBe(135);
  });

  it('rejects invalid seconds, out-of-range values, and junk', () => {
    expect(parseRestInput('4:60')).toBeNull(); // seconds must be < 60
    expect(parseRestInput('0:04')).toBeNull(); // below the 5s floor
    expect(parseRestInput('61:00')).toBeNull(); // above the 60min ceiling
    expect(parseRestInput('90')).toBeNull(); // bare 90 = 90min > ceiling
    expect(parseRestInput('')).toBeNull();
    expect(parseRestInput('abc')).toBeNull();
    expect(parseRestInput('4:3:2')).toBeNull();
  });
});
