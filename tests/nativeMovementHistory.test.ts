import { afterEach, describe, expect, it, vi } from 'vitest';

import { invalidateAccountScope } from '@/lib/accountScope';
import { createMockClient } from '@/preview/mockSupabase';
import { previewTables } from '@/preview/previewData';

const spy = vi.hoisted(() => ({ fromCount: 0, missingSession: false, sessionReads: 0 }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getSession: () => {
      spy.sessionReads++;
      return spy.missingSession ? { data: { session: null } } : client.auth.getSession();
    } },
    from: (table: string) => {
      // Reads of logged sets. The names come from the exercise library, read once a session.
      if (table !== 'exercises') spy.fromCount += 1;
      return client.from(table);
    },
  },
}));

import {
  buildLiftSummaries,
  buildMovementHistory,
  estimatedMax,
  fetchAllMovementSets,
  fetchMovementSets,
  fetchPriorRecords,
  findNewRecords,
  invalidateMovementHistoryCache,
  recordsOnTheDay,
  type AllMovementSetRow,
  type MovementRecords,
  type MovementSetRow,
} from '@/lib/movementHistory';
import type { Exercise, Split, Workout, WorkoutSet } from '@/types';

import { summarize } from '../native/src/lib/finished';
import { latestFigure, recordRows, sessionDate, setsLine, trendPointLabel, trendSummary } from '../native/src/lib/movementLines';
import { buildSessionModel } from '../native/src/lib/sessionModel';

const client = createMockClient();

// Each movement's history: every finished session, its records and whether it
// is going up, and the records a finished session broke (Session complete).

/** One workout's sets of a movement: [weight, reps] each, in order. */
function session(workoutId: string, day: string, sets: Array<[number | null, number | null]>, opts: { completed?: boolean; exercise?: string; hour?: number } = {}): MovementSetRow[] {
  return sets.map(([weight, reps], index) => ({
    workout_id: workoutId,
    exercise_id: opts.exercise ?? 'bench',
    set_number: index + 1,
    weight,
    reps,
    completed: true,
    workout: { date: day, created_at: `${day}T${String(opts.hour ?? 17).padStart(2, '0')}:00:00`, completed: opts.completed ?? true },
  }));
}

describe('a movement\'s estimated max', () => {
  it('uses the shared estimate, but a single is its own weight', () => {
    expect(estimatedMax({ weight: 225, reps: 1 })).toBe(225);
    expect(estimatedMax({ weight: 225, reps: 5 })).toBeCloseTo(262.5);
  });

  it('has none without a load or without a rep', () => {
    expect(estimatedMax({ weight: 0, reps: 12 })).toBeNull();
    expect(estimatedMax({ weight: 225, reps: 0 })).toBeNull();
  });
});

describe('a movement\'s history', () => {
  it('lists finished sessions newest first, with every logged set in order', () => {
    const history = buildMovementHistory([
      ...session('w1', '2026-10-01', [[185, 8], [185, 7]]),
      ...session('w3', '2026-10-15', [[205, 5], [195, 6], [195, 6]]),
      ...session('w2', '2026-10-08', [[195, 6]]),
      // Still open to resume (started within a day): the session under way, not a past one.
      ...session('live', '2026-10-20', [[225, 5]], { completed: false }),
    ], { now: new Date('2026-10-20T18:00:00') });
    expect(history.sessions.map((entry) => entry.workoutId)).toEqual(['w3', 'w2', 'w1']);
    expect(history.sessions[0].sets).toEqual([{ weight: 205, reps: 5 }, { weight: 195, reps: 6 }, { weight: 195, reps: 6 }]);
  });

  it('counts a workout left unfinished once it can no longer be resumed, so its sets set the bar', () => {
    const rows = [...session('w1', '2026-10-01', [[185, 8]]), ...session('left', '2026-10-08', [[235, 5]], { completed: false })];
    const history = buildMovementHistory(rows, { now: new Date('2026-10-15T18:00:00') });
    expect(history.sessions.map((entry) => entry.workoutId)).toEqual(['left', 'w1']);
    expect(history.records.heaviest).toMatchObject({ weight: 235, reps: 5, workoutId: 'left' });
    // Within the day it can still be resumed, it is not a past session.
    expect(buildMovementHistory(rows, { now: new Date('2026-10-08T20:00:00') }).sessions.map((entry) => entry.workoutId)).toEqual(['w1']);
  });

  it('orders two workouts on one day by when they started', () => {
    const history = buildMovementHistory([...session('am', '2026-10-01', [[100, 5]], { hour: 7 }), ...session('pm', '2026-10-01', [[100, 5]], { hour: 18 })]);
    expect(history.sessions.map((entry) => entry.workoutId)).toEqual(['pm', 'am']);
  });

  it('leaves out the workout asked (the live one, at Finish)', () => {
    const history = buildMovementHistory([...session('w1', '2026-10-01', [[185, 8]]), ...session('w2', '2026-10-08', [[205, 8]])], { excludeWorkoutId: 'w2' });
    expect(history.sessions.map((entry) => entry.workoutId)).toEqual(['w1']);
  });

  it('keeps the records: the best estimated max, the heaviest load and when each was first reached', () => {
    const history = buildMovementHistory([
      ...session('w1', '2026-10-01', [[225, 5]]),
      // The same max again later: the record stays with the first.
      ...session('w2', '2026-10-08', [[225, 5], [245, 1]]),
      ...session('w3', '2026-10-15', [[215, 6]]),
    ]);
    expect(history.records.estMax).toMatchObject({ weight: 225, reps: 5, day: '2026-10-01', workoutId: 'w1' });
    expect(history.records.estMax?.value).toBeCloseTo(262.5);
    expect(history.records.heaviest).toMatchObject({ weight: 245, reps: 1, day: '2026-10-08' });
    expect(history.records.mostReps).toBeNull();
  });

  it('measures bodyweight work by its reps, and a 0 × 0 set by nothing', () => {
    const history = buildMovementHistory([
      ...session('w1', '2026-10-01', [[0, 8], [0, 0]], { exercise: 'pullup' }),
      ...session('w2', '2026-10-08', [[0, 11], [0, 9]], { exercise: 'pullup' }),
      ...session('w3', '2026-10-15', [[0, 0]], { exercise: 'pullup' }),
    ]);
    expect(history.mode).toBe('reps');
    expect(history.records).toMatchObject({ estMax: null, heaviest: null, mostReps: { weight: 0, reps: 11, day: '2026-10-08' } });
    // The hold-only session is still listed as logged, but draws no point.
    expect(history.sessions).toHaveLength(3);
    expect(history.sessions[0].sets).toEqual([{ weight: 0, reps: 0 }]);
    expect(history.trend.map((point) => point.value)).toEqual([8, 11]);
  });

  it('reads a set with no weight as bodyweight, and skips one with no reps', () => {
    const history = buildMovementHistory(session('w1', '2026-10-01', [[null, 10], [50, null]]));
    expect(history.sessions[0].sets).toEqual([{ weight: 0, reps: 10 }]);
  });

  it('follows the load when most sessions moved one, so a weighted movement charts its estimated max', () => {
    const history = buildMovementHistory([
      ...session('w1', '2026-10-01', [[185, 8]]),
      ...session('w2', '2026-10-08', [[0, 12]]),
      ...session('w3', '2026-10-15', [[205, 6]]),
    ]);
    expect(history.mode).toBe('load');
    expect(history.trend.map((point) => point.workoutId)).toEqual(['w1', 'w3']);
    // Bodyweight sets keep their own record beside the load's.
    expect(history.records.mostReps).toMatchObject({ reps: 12 });
  });
});

describe('the Lifts browser', () => {
  const todayKey = '2026-10-20';
  const now = new Date('2026-10-20T21:00:00');
  const lift = (name: string, day: string, hour = 12, completed = true) =>
    session(`${name}-${day}-${hour}`, day, [[100, 5], [95, 6]], { exercise: name, hour, completed })
      .map((row) => ({ ...row, exercise: { name } }));

  it('sorts today by start, frequency and name, then the rest by frequency, day, start and name', () => {
    const rows = [
      ...lift('Row', todayKey, 19), ...lift('Curl', todayKey, 9), ...lift('Press', todayKey, 9),
      ...lift('Press', '2026-10-11'), ...lift('Bench', todayKey, 9),
      ...lift('Squat', '2026-10-01'), ...lift('Squat', '2026-10-02'), ...lift('Squat', '2026-10-03'),
      ...lift('Dip', '2026-10-18'), ...lift('Fly', '2026-10-19', 8),
      ...lift('Chin', '2026-10-19', 8), ...lift('Raise', '2026-10-19', 17),
    ];
    const summaries = buildLiftSummaries(rows, { todayKey, now });
    expect(summaries.map((entry) => entry.name)).toEqual(['Row', 'Press', 'Bench', 'Curl', 'Squat', 'Raise', 'Chin', 'Fly', 'Dip']);
    expect(summaries.filter((entry) => entry.trainedToday)).toHaveLength(4);
    expect(summaries[1]).toMatchObject({ sessionCount: 2, lastDay: todayKey, lastStartedAt: todayKey + 'T09:00:00' });
    expect(buildLiftSummaries(rows.reverse(), { todayKey, now })).toEqual(summaries);
    expect(buildLiftSummaries(rows, { now })[0]).toMatchObject({ name: 'Squat', trainedToday: false });
  });

  it('matches the progression page for abandoned, resumable, missing and zero-rep sets', () => {
    const rows: AllMovementSetRow[] = [
      ...lift('Live only', todayKey, 18, false), ...lift('Bench', todayKey, 19, false),
      ...lift('Bench', '2026-10-08', 8, false), ...session('miss', todayKey, [[100, 0]], { exercise: 'miss' }),
      ...session('missing', todayKey, [[0, null]], { exercise: 'missing' }),
      ...session('unlogged', todayKey, [[100, 10]], { exercise: 'unlogged' }).map((row) => ({ ...row, completed: false })),
    ];
    const [miss, bench] = buildLiftSummaries(rows, { todayKey, now });
    expect(buildLiftSummaries(rows, { todayKey, now })).toHaveLength(2);
    expect(miss).toMatchObject({ name: 'Movement', latestTopLoad: null, latestTopReps: null, latestEstMax: null, trend: [], hitBestInLatest: false });
    expect(bench).toMatchObject({ name: 'Bench', sessionCount: 1, lastDay: '2026-10-08', trainedToday: false, hitBestInLatest: false });
    expect(buildLiftSummaries([])).toEqual([]);
  });

  it('uses the first nonblank name, search terms and the same bodyweight records and trend as the page', () => {
    const rows: AllMovementSetRow[] = [
      ...session('prior', '2026-10-04', [[0, 8]]).map((row) => ({ ...row, exercise: { name: '   ' } })),
      ...session('latest', todayKey, [[null, 12], [0, 10]]),
    ];
    rows[1].exercise = { name: '  Pull-up ', muscle_group: 'back', muscle_group_secondary: 'biceps', equipment: 'bar' };
    const [lift] = buildLiftSummaries(rows, { todayKey, now });
    const page = buildMovementHistory(rows, { now });
    expect(lift).toMatchObject({
      name: 'Pull-up', muscleGroup: 'back', muscleGroupSecondary: 'biceps', equipment: 'bar',
      mode: 'reps', latestTopLoad: null, latestEstMax: null, latestTopReps: { weight: 0, reps: 12 }, hitBestInLatest: true,
      records: page.records, trend: page.trend,
    });
    expect(lift.trend.map((point) => point.value)).toEqual([8, 12]);
  });

  it.each([
    [225, 7, true], [235, 2, true], [225, 5, false], [220, 5, false], [225.005, 5, false], [0, 20, false],
  ] as const)('checks %s × %s against the all-time best, including ties and the first set of a different kind', (weight, reps, hit) => {
    const rows = [
      ...session('record', '2026-10-01', [[225, 5]]), ...session('easier', '2026-10-08', [[150, 4]]),
      ...session('latest', todayKey, [[weight, reps]]),
    ];
    const [summary] = buildLiftSummaries(rows, { todayKey, now });
    const page = buildMovementHistory(rows, { now });
    expect(summary.hitBestInLatest).toBe(hit);
    expect(summary.hitBestInLatest).toBe(recordsOnTheDay(rows, now).has('latest'));
    expect(summary.latestTopLoad).toEqual(page.sessions[0].topLoad);
    expect(summary.latestEstMax).toEqual(page.sessions[0].estMax);
    expect(summary.records).toEqual(page.records);
    if (!hit) expect(summary.records.estMax?.workoutId).toBe('record');
  });
});

describe('records a session broke', () => {
  const bench = (weight: number, reps: number, completed = true) => ({ exercise_id: 'bench', weight, reps, completed, exercise: { name: 'Bench Press' } });
  const pullup = (reps: number) => ({ exercise_id: 'pullup', weight: 0, reps, completed: true, exercise: { name: 'Pull-up' } });
  const prior = (rows: MovementSetRow[]): MovementRecords => buildMovementHistory(rows).records;

  it('calls a higher estimated max a record, naming the set that made it', () => {
    const before = { bench: prior(session('w1', '2026-10-01', [[225, 5]])) };
    expect(findNewRecords([bench(225, 5), bench(225, 7)], before)).toEqual([{ exerciseId: 'bench', name: 'Bench Press', kind: 'max', set: { weight: 225, reps: 7 } }]);
  });

  it('calls a heavier load a record when the estimated max held', () => {
    const before = { bench: prior(session('w1', '2026-10-01', [[225, 5]])) };
    expect(findNewRecords([bench(235, 2)], before)).toEqual([{ exerciseId: 'bench', name: 'Bench Press', kind: 'heaviest', set: { weight: 235, reps: 2 } }]);
  });

  it('calls more bodyweight reps a record', () => {
    const before = { pullup: prior(session('w1', '2026-10-01', [[0, 10]], { exercise: 'pullup' })) };
    expect(findNewRecords([pullup(9), pullup(12)], before)).toEqual([{ exerciseId: 'pullup', name: 'Pull-up', kind: 'reps', set: { weight: 0, reps: 12 } }]);
  });

  it('breaks nothing on a movement\'s first session, a tie, a rounding, an unlogged set or before the read lands', () => {
    const before = { bench: prior(session('w1', '2026-10-01', [[225, 5]])), pullup: prior([]) };
    // First time: nothing to beat.
    expect(findNewRecords([pullup(20)], before)).toEqual([]);
    // Equal, and below.
    expect(findNewRecords([bench(225, 5), bench(200, 5)], before)).toEqual([]);
    // Not logged.
    expect(findNewRecords([bench(275, 5, false)], before)).toEqual([]);
    // Not read yet.
    expect(findNewRecords([bench(275, 5)], {})).toEqual([]);
  });

  it('names one record per movement, in the order the session did them', () => {
    const before = {
      bench: prior(session('w1', '2026-10-01', [[225, 5]])),
      pullup: prior(session('w1', '2026-10-01', [[0, 10]], { exercise: 'pullup' })),
    };
    const records = findNewRecords([pullup(11), bench(245, 5), bench(250, 3)], before);
    expect(records.map((record) => [record.name, record.kind])).toEqual([
      ['Pull-up', 'reps'],
      ['Bench Press', 'max'],
    ]);
  });
});

describe('the all-lifts read', () => {
  const userId = 'lift-test-owner';
  afterEach(() => {
    previewTables.workouts = previewTables.workouts.filter((row) => row.user_id !== userId);
    previewTables.sets = previewTables.sets.filter((row) => !String(row.workout_id).startsWith('test-'));
    vi.restoreAllMocks();
    vi.useRealTimers();
    spy.missingSession = false;
    invalidateMovementHistoryCache();
  });

  it('pages the preview relationships once, scopes to the owner, and seeds even a large library', async () => {
    invalidateMovementHistoryCache();
    const exercise = previewTables.exercises[0];
    const workoutId = (i: number) => 'test-' + String(i).padStart(4, '0');
    const numbers = Array.from({ length: 1002 }, (_, i) => i).reverse();
    previewTables.workouts.push(...numbers.map((i) => ({ id: workoutId(i), user_id: userId, date: '2026-10-01', completed: true })));
    previewTables.sets.push(...numbers.map((i) => ({
      id: 'set-' + i, workout_id: workoutId(i), exercise_id: i < 2 ? exercise.id : 'e' + i,
      set_number: 1, weight: 100, reps: 5, completed: i !== 1001,
    })));
    spy.fromCount = 0;
    const [first, second] = await Promise.all([fetchAllMovementSets({ userId }), fetchAllMovementSets({ userId })]);
    expect(first).toBe(second);
    expect(first).toHaveLength(1001);
    expect(first![0]).toMatchObject({
      workout_id: 'test-0000', workout: { completed: true, date: '2026-10-01' },
      exercise: { name: exercise.name, muscle_group: exercise.muscle_group, equipment: exercise.equipment },
    });
    expect(first!.at(-1)?.workout_id).toBe('test-1000');
    expect(new Set(first!.map((row) => row.workout_id)).size).toBe(1001);
    expect(await fetchAllMovementSets({ userId })).toBe(first);
    expect(await fetchMovementSets([String(exercise.id)], { userId })).toEqual(first!.slice(0, 2));
    expect(await fetchMovementSets(['e1000'], { userId })).toEqual(first!.slice(-1));
    expect(await fetchMovementSets(['e1000'], { userId, beforeDate: '2026-10-01' })).toEqual([]);
    expect(spy.fromCount).toBe(2);
    expect((await fetchAllMovementSets())!.some((row) => row.workout_id === 'test-0000')).toBe(false);
    expect((await fetchMovementSets([String(exercise.id)]))!.some((row) => row.workout_id === 'test-0000')).toBe(false);
  });

  it('shares the cache lifetime, force refresh and invalidation with a single lift', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    invalidateMovementHistoryCache();
    spy.fromCount = 0;
    const first = await fetchAllMovementSets();
    const exerciseId = first![0].exercise_id;
    await fetchMovementSets([exerciseId]);
    expect(spy.fromCount).toBe(1);
    await fetchAllMovementSets({ force: true });
    expect(spy.fromCount).toBe(2);
    vi.advanceTimersByTime(60_001);
    await fetchAllMovementSets();
    expect(spy.fromCount).toBe(3);
    invalidateMovementHistoryCache();
    await fetchMovementSets([exerciseId]);
    await fetchAllMovementSets();
    expect(spy.fromCount).toBe(5);
    invalidateAccountScope();
    await fetchAllMovementSets();
    expect(spy.fromCount).toBe(6);
  });

  it('keeps failures retryable and skips the query entirely for a signed-out session', async () => {
    spy.missingSession = true;
    spy.fromCount = 0;
    expect(await fetchAllMovementSets()).toEqual([]);
    expect(spy.fromCount).toBe(0);
    spy.missingSession = false;
    vi.spyOn(client, 'from').mockImplementationOnce(() => { throw new Error('offline'); });
    expect(await fetchAllMovementSets()).toBeNull();
    expect((await fetchAllMovementSets())!.length).toBeGreaterThan(0);
    expect(spy.fromCount).toBe(2);
  });

  it('never seeds either cache with a read overtaken by an edit or account change', async () => {
    spy.fromCount = 0;
    const stale = fetchAllMovementSets({ userId });
    await Promise.resolve();
    expect(spy.fromCount).toBe(1);
    invalidateMovementHistoryCache();
    expect(await stale).toBeNull();
    const switching = fetchAllMovementSets({ userId });
    await Promise.resolve();
    invalidateAccountScope();
    expect(await switching).toBeNull();
    await fetchMovementSets(['bench'], { userId });
    await fetchAllMovementSets({ userId });
    expect(spy.fromCount).toBe(4);

    // Forced fetchAllMovementSets bypasses an already in-flight non-forced read.
    invalidateMovementHistoryCache();
    spy.fromCount = 0;
    const firstRead = fetchAllMovementSets({ userId });
    const forcedRead = fetchAllMovementSets({ userId, force: true });
    await Promise.all([firstRead, forcedRead]);
    expect(spy.fromCount).toBe(2);
  });

  it('does not cache an empty read if account scope changes while resolving session', async () => {
    invalidateMovementHistoryCache();
    const someSet = previewTables.sets.find((row) => String(row.id).startsWith('wsh'))!;
    const exerciseId = String(someSet.exercise_id);
    const pending = fetchMovementSets([exerciseId]);
    invalidateAccountScope();
    expect(await pending).toBeNull();
    // Subsequent signed-in read still returns real rows rather than a poisoned empty cache.
    const fresh = await fetchMovementSets([exerciseId]);
    expect(fresh!.length).toBeGreaterThan(0);
  });
});

describe('the movement read', () => {
  it('keeps a missing session retryable for records and skips session reads with a known owner', async () => {
    invalidateMovementHistoryCache();
    const id = String(previewTables.sets.find((row) => String(row.id).startsWith('wsh'))!.exercise_id);
    const owner = (await client.auth.getSession()).data.session!.user.id;
    spy.missingSession = true;
    try {
      expect(await fetchMovementSets([id])).toEqual([]);
      expect(await fetchPriorRecords([id], 'w_current')).toBeNull();
      spy.sessionReads = 0;
      expect((await fetchPriorRecords([id], 'w_current', owner))![id].estMax).not.toBeNull();
      expect(spy.sessionReads).toBe(0);
    } finally {
      spy.missingSession = false;
    }
    expect((await fetchPriorRecords([id], 'w_current'))![id].estMax).not.toBeNull();
  });

  it('reads each set with its workout\'s day and whether it finished, from the sample backend too', async () => {
    const someSet = previewTables.sets.find((row) => String(row.id).startsWith('wsh'))!;
    const rows = await fetchMovementSets([String(someSet.exercise_id)]);
    expect(rows!.length).toBeGreaterThan(0);
    expect(rows!.every((row) => row.exercise_id === someSet.exercise_id && row.completed)).toBe(true);
    const finished = rows!.find((row) => row.workout_id === someSet.workout_id)!;
    expect(finished.workout).toMatchObject({ completed: true });
    expect(typeof finished.workout?.date).toBe('string');
    expect(buildMovementHistory(rows!).sessions.length).toBeGreaterThan(0);
  });

  it('gives each movement its records before a workout, an empty one for a movement never done', async () => {
    const someSet = previewTables.sets.find((row) => String(row.id).startsWith('wsh'))!;
    const records = await fetchPriorRecords([String(someSet.exercise_id), 'never-done'], 'w_current');
    expect(records![String(someSet.exercise_id)].estMax).not.toBeNull();
    expect(records!['never-done']).toEqual({ estMax: null, heaviest: null, mostReps: null });
  });

  it('filters by the signed-in user via inner workout join and caches per exercise until invalidated', async () => {
    invalidateMovementHistoryCache();
    const someSet = previewTables.sets.find((row) => String(row.id).startsWith('wsh'))!;
    const exerciseId = String(someSet.exercise_id);
    // Inject another tenant's workout and set for the same shared exercise.
    previewTables.workouts.push({ id: 'w-other-user', user_id: 'other-user', date: '2026-10-01', completed: true });
    previewTables.sets.push({ id: 'set-other-user', workout_id: 'w-other-user', exercise_id: exerciseId, set_number: 1, weight: 999, reps: 10, completed: true });
    try {
      spy.fromCount = 0;
      const first = await fetchMovementSets([exerciseId]);
      expect(first!.some((row) => row.workout_id === 'w-other-user')).toBe(false);
      expect(spy.fromCount).toBe(1);

      // Repeat and beforeDate subset reads hit the in-memory cache (0 DB reads).
      const second = await fetchMovementSets([exerciseId]);
      expect(second).toEqual(first);
      expect(spy.fromCount).toBe(1);

      const earlier = await fetchMovementSets([exerciseId], { beforeDate: '2000-01-01' });
      expect(earlier).toEqual([]);
      expect(spy.fromCount).toBe(1);

      // Invalidating clears the cache so the next read hits the backend.
      invalidateMovementHistoryCache();
      await fetchMovementSets([exerciseId]);
      expect(spy.fromCount).toBe(2);
    } finally {
      previewTables.workouts = previewTables.workouts.filter((row) => row.id !== 'w-other-user');
      previewTables.sets = previewTables.sets.filter((row) => row.id !== 'set-other-user');
      invalidateMovementHistoryCache();
    }
  });
});

describe('the movement page\'s words', () => {
  it('writes a session\'s sets on one line, bodyweight as reps', () => {
    expect(setsLine([{ weight: 225, reps: 5 }, { weight: 215, reps: 6 }])).toBe('225 × 5 · 215 × 6');
    expect(setsLine([{ weight: 0, reps: 12 }, { weight: 0, reps: 10 }])).toBe('12 · 10 reps');
    expect(setsLine([{ weight: 0, reps: 1 }])).toBe('1 rep');
    expect(setsLine([{ weight: 25, reps: 8 }, { weight: 0, reps: 12 }])).toBe('25 × 8 · 12 reps');
  });

  it('dates a session by how long ago it was', () => {
    expect(sessionDate('2026-11-08', '2026-11-08')).toBe('Today');
    expect(sessionDate('2026-11-07', '2026-11-08')).toBe('Sat, Nov 7');
    expect(sessionDate('2025-11-07', '2026-11-08')).toBe('Nov 7, 2025');
  });

  it('says how far the line has come since the first session', () => {
    const load = buildMovementHistory([...session('w1', '2026-03-04', [[185, 5]]), ...session('w2', '2026-11-01', [[205, 5]])]);
    expect(trendSummary(load, '2026-11-08')).toBe('+23 lb since Mar 4');
    const reps = buildMovementHistory([...session('w1', '2025-12-01', [[0, 10]]), ...session('w2', '2026-11-01', [[0, 9]])]);
    expect(trendSummary(reps, '2026-11-08')).toBe('−1 rep since Dec 1, 2025');
    const level = buildMovementHistory([...session('w1', '2026-10-01', [[185, 5]]), ...session('w2', '2026-11-01', [[185, 5]])]);
    expect(trendSummary(level, '2026-11-08')).toBe('Level since Oct 1');
    expect(trendSummary(buildMovementHistory(session('w1', '2026-10-01', [[185, 5]])), '2026-11-08')).toBe('');
  });

  it('reads a chart point as the set and its estimate, a single as itself', () => {
    expect(trendPointLabel({ set: { weight: 225, reps: 5 }, value: 262.5 }, 'load')).toBe('225 lb × 5 · est. max 263 lb');
    expect(trendPointLabel({ set: { weight: 245, reps: 1 }, value: 245 }, 'load')).toBe('245 lb × 1');
    expect(trendPointLabel({ set: { weight: 0, reps: 14 }, value: 14 }, 'reps')).toBe('14 reps');
  });

  it('lists the records once each: the heaviest is left out when it is the max\'s own set', () => {
    const same = buildMovementHistory(session('w1', '2026-10-01', [[225, 5], [205, 8]]));
    expect(recordRows(same.records, '2026-11-08').map((row) => [row.title, row.value, row.detail])).toEqual([['Est. max', '263 lb', '225 lb × 5 · Thu, Oct 1']]);
    const apart = buildMovementHistory([...session('w1', '2026-10-01', [[225, 5]]), ...session('w2', '2026-10-08', [[245, 1], [0, 15]])]);
    expect(recordRows(apart.records, '2026-11-08').map((row) => [row.title, row.value, row.detail])).toEqual([
      ['Est. max', '263 lb', '225 lb × 5 · Thu, Oct 1'],
      ['Heaviest', '245 lb × 1', 'Thu, Oct 8'],
      ['Most reps', '15 reps', 'Thu, Oct 8'],
    ]);
  });

  it('leads with the latest session\'s figure', () => {
    const load = buildMovementHistory([...session('w1', '2026-10-01', [[225, 5]]), ...session('w2', '2026-10-08', [[205, 5]])]);
    expect(latestFigure(load)).toEqual({ figure: '239', unit: 'lb', what: 'Est. max' });
    const reps = buildMovementHistory(session('w1', '2026-10-01', [[0, 1]], { exercise: 'pullup' }));
    expect(latestFigure(reps)).toEqual({ figure: '1', unit: 'rep', what: 'Most reps' });
  });
});

describe('the bests each day set', () => {
  const now = new Date('2026-11-08T12:00:00');
  const w1 = session('w1', '2026-10-01', [[185, 5]]);
  const w2 = session('w2', '2026-10-08', [[195, 5], [205, 5]]);
  const w3 = session('w3', '2026-10-15', [[195, 5]]);
  const w4 = session('w4', '2026-10-22', [[225, 5]]);

  it('holds each session only against the ones before it, so a beaten best stays its day\'s', () => {
    const bests = recordsOnTheDay([...w4, ...w1, ...w3, ...w2], now);
    expect([...bests.keys()].sort()).toEqual(['w2', 'w4']);
    expect(bests.get('w2')).toEqual([{ exerciseId: 'bench', kind: 'max', set: { weight: 205, reps: 5 } }]);
    expect(bests.get('w4')).toEqual([{ exerciseId: 'bench', kind: 'max', set: { weight: 225, reps: 5 } }]);
  });

  it('gives a movement none the first time it is done, and each movement its own', () => {
    const squat = [...session('w2', '2026-10-08', [[315, 5]], { exercise: 'squat' }), ...session('w4', '2026-10-22', [[335, 5]], { exercise: 'squat' })];
    const bests = recordsOnTheDay([...w1, ...w2, ...w4, ...squat], now);
    expect(bests.has('w1')).toBe(false);
    expect(bests.get('w2')!.map((best) => best.exerciseId)).toEqual(['bench']);
    expect(bests.get('w4')!.map((best) => best.exerciseId).sort()).toEqual(['bench', 'squat']);
  });

  it('moves them when an old set is corrected or its workout deleted', () => {
    const corrected = session('w1', '2026-10-01', [[215, 5]]);
    expect([...recordsOnTheDay([...corrected, ...w2, ...w3, ...w4], now).keys()]).toEqual(['w4']);
    expect([...recordsOnTheDay([...w1, ...w3, ...w4], now).keys()]).toEqual(['w3', 'w4']);
  });
});

describe('Session complete\'s records', () => {
  const exercise = (exerciseId: string, name: string): Exercise => ({ id: exerciseId, name, muscle_group: 'chest', muscle_group_secondary: null, equipment: null, is_compound: true });
  const benchPress = exercise('bench', 'Bench Press');
  const split: Split = {
    id: 'split-1',
    user_id: 'user-1',
    name: 'Upper',
    description: null,
    days_per_week: 3,
    is_active: true,
    days: [
      {
        id: 'day-1',
        split_id: 'split-1',
        day_name: 'Upper A',
        day_order: 1,
        exercises: [{ id: 'plan-bench', split_day_id: 'day-1', exercise_id: 'bench', exercise: benchPress, target_sets: 2, target_reps_min: 5, target_reps_max: 8, exercise_order: 1, notes: null }],
      },
    ],
  };
  const set = (number: number, weight: number, reps: number): WorkoutSet => ({
    id: `live-${number}`,
    workout_id: 'live',
    exercise_id: 'bench',
    exercise: benchPress,
    set_number: number,
    weight,
    reps,
    rpe: null,
    completed: true,
    completed_at: `2026-11-08T17:${10 + number}:00.000Z`,
  });
  const workout: Workout = {
    id: 'live',
    user_id: 'user-1',
    split_day_id: 'day-1',
    date: '2026-11-08',
    notes: null,
    completed: false,
    created_at: '2026-11-08T17:00:00.000Z',
    sets: [set(1, 235, 5), set(2, 225, 5)],
  };

  it('names the records the finished session broke, and none before the read lands', () => {
    const model = buildSessionModel(workout, { split }, null)!;
    const prior = { bench: buildMovementHistory(session('w1', '2026-10-01', [[225, 5]])).records };
    expect(summarize(model, {}, new Date('2026-11-08T18:00:00.000Z'), prior).records).toEqual([
      { exerciseId: 'bench', name: 'Bench Press', kind: 'max', set: { weight: 235, reps: 5 } },
    ]);
    expect(summarize(model, {}, new Date('2026-11-08T18:00:00.000Z')).records).toEqual([]);
  });
});
