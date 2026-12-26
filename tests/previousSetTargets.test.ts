import { beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  type Result = { data: unknown; error: { message: string } | null };
  const state = {
    results: {} as Record<string, Result>,
    rows: null as Record<string, Record<string, unknown>[]> | null,
    cap: 1000,
    between: null as ((table: string) => void) | null,
    calls: [] as Array<{ table: string; chain: Array<[string, ...unknown[]]> }>,
  };

  class Query implements PromiseLike<Result> {
    private chain: Array<[string, ...unknown[]]> = [];
    private table: string;

    constructor(table: string) {
      this.table = table;
      state.calls.push({ table, chain: this.chain });
    }
    private record(method: string, ...args: unknown[]) { this.chain.push([method, ...args]); return this; }
    select(...args: unknown[]) { return this.record('select', ...args); }
    eq(...args: unknown[]) { return this.record('eq', ...args); }
    neq(...args: unknown[]) { return this.record('neq', ...args); }
    lte(...args: unknown[]) { return this.record('lte', ...args); }
    lt(...args: unknown[]) { return this.record('lt', ...args); }
    in(...args: unknown[]) { return this.record('in', ...args); }
    order(...args: unknown[]) { return this.record('order', ...args); }
    limit(...args: unknown[]) { return this.record('limit', ...args); }
    gt(...args: unknown[]) { return this.record('gt', ...args); }
    not(...args: unknown[]) { return this.record('not', ...args); }
    then<TResult1 = Result, TResult2 = never>(
      onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      if (!state.rows) return Promise.resolve(state.results[this.table] ?? { data: [], error: null }).then(onfulfilled, onrejected);
      let rows = [...(state.rows[this.table] ?? [])];
      for (const [method, column, value] of this.chain) {
        const key = String(column);
        if (method === 'eq') rows = rows.filter((row) => row[key] === value);
        if (method === 'neq') rows = rows.filter((row) => row[key] !== value);
        if (method === 'in' && !key.startsWith('sets.')) rows = rows.filter((row) => (value as unknown[]).includes(row[key]));
        if (method === 'gt') rows = rows.filter((row) => row[key] != null && String(row[key]) > String(value));
        if (method === 'lt') rows = rows.filter((row) => row[key] != null && String(row[key]) < String(value));
        if (method === 'lte') rows = rows.filter((row) => row[key] != null && String(row[key]) <= String(value));
      }
      const forSets = (opts: unknown) => (opts as { referencedTable?: string } | undefined)?.referencedTable === 'sets';
      const orders = this.chain.filter(([method, , opts]) => method === 'order' && !forSets(opts));
      rows.sort((a, b) => {
        for (const [, column, options] of orders) {
          const comparison = String(a[String(column)]).localeCompare(String(b[String(column)]));
          if (comparison) return (options as { ascending: boolean }).ascending ? comparison : -comparison;
        }
        return 0;
      });
      const limit = this.chain.find(([method, , opts]) => method === 'limit' && !forSets(opts))?.[1];
      if (typeof limit === 'number') rows = rows.slice(0, limit);
      // The API's own cap: one reply holds at most this many rows.
      rows = rows.slice(0, state.cap);
      const selection = String(this.chain.find(([method]) => method === 'select')?.[1]);
      if (this.table === 'workouts' && selection.includes('sets(')) {
        const ids = this.chain.find(([method, key]) => method === 'in' && key === 'sets.exercise_id')?.[2] as string[];
        const perWorkout = this.chain.find(([method, , opts]) => method === 'limit' && forSets(opts))?.[1];
        const sets = state.rows.sets;
        rows = rows.map((workout) => ({
          ...workout,
          sets: sets.filter((set) => set.workout_id === workout.id && ids.includes(String(set.exercise_id)))
            .sort((a, b) => String(a.id).localeCompare(String(b.id)))
            .slice(0, Math.min(Number(perWorkout ?? state.cap), state.cap))
            .map(({ exercise_id, set_number, weight, reps, rpe, completed }) =>
              ({ exercise_id, set_number, weight, reps, rpe, completed })),
        }));
      }
      const answer = Promise.resolve({ data: rows, error: null });
      // As a write between two requests would.
      state.between?.(this.table);
      return answer.then(onfulfilled, onrejected);
    }
  }

  return { state, from: vi.fn((table: string) => new Query(table)) };
});

vi.mock('@/lib/supabase', () => ({ supabase: { from: database.from } }));

import {
  buildMovementHistory,
  buildPreviousSetTargets,
  exerciseIdsFromKey,
  fetchPreviousMovementNotes,
  fetchPreviousSetTargets,
  fetchPreviousTraining,
  invalidatePreviousMovementNotesCache,
  previousTargetExerciseKey,
  previousTargetRetrySignal,
} from '@/lib/previousSetTargets';
import { previousSetTarget } from '@/lib/setAutofill';
import type { PreviousSetSummary } from '@/lib/workoutProgress';

const set = (exercise_id: string) => ({ exercise_id });

function row(overrides: Partial<PreviousSetSummary> & Pick<PreviousSetSummary, 'workout_id'>): PreviousSetSummary {
  return { exercise_id: 'bench', set_number: 1, weight: 185, reps: 8, rpe: 8, ...overrides };
}

describe('previousTargetExerciseKey', () => {
  it('stays the same when sets are added or updated for existing exercises', () => {
    const before = previousTargetExerciseKey([set('bench'), set('bench'), set('row')]);
    const after = previousTargetExerciseKey([set('bench'), set('bench'), set('bench'), set('row'), set('row')]);
    expect(after).toBe(before);
  });

  it('ignores exercise order', () => {
    expect(previousTargetExerciseKey([set('row'), set('bench')])).toBe(previousTargetExerciseKey([set('bench'), set('row')]));
  });

  it('changes when an exercise is added, substituted or removed', () => {
    const base = previousTargetExerciseKey([set('bench'), set('row')]);
    expect(previousTargetExerciseKey([set('bench'), set('row'), set('squat')])).not.toBe(base);
    expect(previousTargetExerciseKey([set('incline'), set('row')])).not.toBe(base);
    expect(previousTargetExerciseKey([set('row')])).not.toBe(base);
  });

  it('round-trips to the unique exercise ids', () => {
    const ids = ['8a1c2f7e-0000-4000-8000-000000000002', '8a1c2f7e-0000-4000-8000-000000000001'];
    const key = previousTargetExerciseKey([set(ids[0]), set(ids[1]), set(ids[0])]);
    expect(exerciseIdsFromKey(key)).toEqual([...ids].sort());
  });

  it('is empty for a session with no sets', () => {
    expect(previousTargetExerciseKey([])).toBe('');
    expect(exerciseIdsFromKey('')).toEqual([]);
  });
});

describe('previousTargetRetrySignal', () => {
  const sets = (...completed: boolean[]) => completed.map((flag) => ({ completed: flag }));

  it('changes when a set is logged, added or removed', () => {
    const base = previousTargetRetrySignal(sets(true, false));
    expect(previousTargetRetrySignal(sets(true, true))).not.toBe(base);
    expect(previousTargetRetrySignal(sets(true, false, false))).not.toBe(base);
    expect(previousTargetRetrySignal(sets(true))).not.toBe(base);
  });

  it('stays the same when nothing about set count or completion changed', () => {
    expect(previousTargetRetrySignal(sets(true, false))).toBe(previousTargetRetrySignal(sets(false, true)));
    expect(previousTargetRetrySignal([])).toBe('0:0');
  });
});

describe('buildPreviousSetTargets', () => {
  it('numbers each movement from its first set even when last time was a swapped superset', () => {
    const targets = buildPreviousSetTargets(['new', 'old'], [
      row({ workout_id: 'new', set_number: 3, weight: 175 }),
      row({ workout_id: 'old', set_number: 1, weight: 100 }),
      row({ workout_id: 'new', set_number: 2, weight: 185 }),
      row({ workout_id: 'old', set_number: 2, weight: 95 }),
      row({ workout_id: 'new', exercise_id: 'row', set_number: 1, weight: 135 }),
    ]);
    expect(targets.bench).toEqual({
      1: { weight: 185, reps: 8, rpe: 8 },
      2: { weight: 175, reps: 8, rpe: 8 },
    });
    expect(targets.row[1].weight).toBe(135);
  });

  it('uses the same positions for duplicate set numbers in history and the current session', () => {
    const sets = [
      row({ workout_id: 'w1', set_number: 2, weight: 185 }),
      row({ workout_id: 'w1', set_number: 2, weight: 185 }),
      row({ workout_id: 'w1', set_number: 3, weight: 175 }),
    ];
    const targets = buildPreviousSetTargets(['w1'], sets);
    expect(targets.bench).toEqual({
      1: { weight: 185, reps: 8, rpe: 8 },
      2: { weight: 175, reps: 8, rpe: 8 },
    });
    const current = sets.map((set) => ({ ...set, set_number: Number(set.set_number) }));
    expect(previousSetTarget(current[2], current, targets)?.weight).toBe(175);
  });

  it('keeps the most recent workout for each exercise and set number', () => {
    const targets = buildPreviousSetTargets(['newest', 'middle', 'oldest'], [
      row({ workout_id: 'oldest', weight: 175 }),
      row({ workout_id: 'newest', weight: 195 }),
      row({ workout_id: 'middle', weight: 185 }),
      row({ workout_id: 'middle', set_number: 2, weight: 180 }),
      row({ workout_id: 'oldest', exercise_id: 'row', weight: 135 }),
    ]);

    expect(targets).toEqual({
      bench: {
        1: { weight: 195, reps: 8, rpe: 8 },
        2: { weight: 180, reps: 8, rpe: 8 },
      },
      row: { 1: { weight: 135, reps: 8, rpe: 8 } },
    });
  });

  it('parses a string set number and skips a non-numeric one', () => {
    const targets = buildPreviousSetTargets(['w1'], [
      row({ workout_id: 'w1', set_number: '3', weight: 200 }),
      row({ workout_id: 'w1', set_number: 'warmup', weight: 95 }),
    ]);

    expect(targets).toEqual({ bench: { 1: { weight: 200, reps: 8, rpe: 8 } } });
  });

  it('normalizes string, null and NaN metrics to a number or null', () => {
    const targets = buildPreviousSetTargets(['w1'], [
      row({ workout_id: 'w1', weight: ' 102.5 ', reps: null, rpe: Number.NaN }),
      row({ workout_id: 'w1', set_number: 2, weight: 'heavy', reps: '10', rpe: '7.5' }),
    ]);

    expect(targets.bench[1]).toEqual({ weight: 102.5, reps: null, rpe: null });
    expect(targets.bench[2]).toEqual({ weight: null, reps: 10, rpe: 7.5 });
  });

  it('ranks an unknown workout last', () => {
    const targets = buildPreviousSetTargets(['known'], [
      row({ workout_id: 'unknown', weight: 225 }),
      row({ workout_id: 'known', weight: 185 }),
    ]);
    expect(targets.bench[1].weight).toBe(185);

    const onlyUnknown = buildPreviousSetTargets(['known'], [row({ workout_id: 'unknown', weight: 225 })]);
    expect(onlyUnknown.bench[1].weight).toBe(225);
  });

  it('returns an empty map for empty input', () => {
    expect(buildPreviousSetTargets([], [])).toEqual({});
    expect(buildPreviousSetTargets(['w1'], [])).toEqual({});
  });
});

describe('fetchPreviousSetTargets', () => {
  const params = { userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench', 'row'] };

  beforeEach(() => {
    database.state.results = {};
    database.state.rows = null;
    database.state.cap = 1000;
    database.state.between = null;
    database.state.calls = [];
  });

  it('uses only strictly earlier sessions for morning and evening history, before the query limit', async () => {
    const workout = (id: string, date: string, time: string) => ({ id, user_id: 'user-1', date, created_at: `${date}T${time}:00.000Z` });
    const workouts = [
      ...Array.from({ length: 31 }, (_, index) => workout(`later-${index}`, params.date, '21:00')),
      workout('evening', params.date, '19:00'),
      workout('morning', params.date, '08:00'),
      workout('a-simultaneous', params.date, '08:00'),
      workout('yesterday', '2026-09-25', '20:00'),
      workout('older', '2026-09-24', '20:00'),
    ];
    database.state.rows = {
      workouts,
      sets: workouts.map((workout) => ({ ...row({ workout_id: workout.id, weight: workout.id === 'yesterday' ? 180 : workout.id === 'morning' ? 190 : 220 }), completed: true })),
    };
    const morning = await fetchPreviousSetTargets({ ...params, workoutId: 'morning', beforeCreatedAt: '2026-09-26T08:00:00.000Z' });
    expect(morning?.bench[1].weight).toBe(180);
    const evening = await fetchPreviousSetTargets({ ...params, workoutId: 'evening', beforeCreatedAt: '2026-09-26T19:00:00.000Z' });
    expect(evening?.bench[1].weight).toBe(190);
    // Equal start times keep the same deterministic order regardless of database row order.
    database.state.rows.workouts.reverse();
    const reordered = await fetchPreviousSetTargets({ ...params, workoutId: 'evening', beforeCreatedAt: '2026-09-26T19:00:00.000Z' });
    expect(reordered).toEqual(evening);
  });

  it('uses earlier dates only when a historical session has no recorded start time', async () => {
    database.state.rows = {
      workouts: [
        { id: 'evening', user_id: 'user-1', date: params.date, created_at: '2026-09-26T19:00:00.000Z' },
        { id: 'yesterday', user_id: 'user-1', date: '2026-09-25', created_at: '2026-09-25T19:00:00.000Z' },
      ],
      sets: [row({ workout_id: 'evening', weight: 220 }), row({ workout_id: 'yesterday', weight: 180 })].map((set) => ({ ...set, completed: true })),
    };
    const targets = await fetchPreviousSetTargets({ ...params, beforeCreatedAt: null });
    expect(targets?.bench[1].weight).toBe(180);
  });

  it('keeps unlogged slots in position without using their values as targets', async () => {
    database.state.results.workouts = { data: [{ id: 'w1', sets: [
      { ...row({ workout_id: 'w1', set_number: 2, weight: 200 }), completed: false },
      { ...row({ workout_id: 'w1', set_number: 3, weight: 185 }), completed: true },
    ] }], error: null };
    await expect(fetchPreviousSetTargets(params)).resolves.toEqual({ bench: {
      2: { weight: 185, reps: 8, rpe: 8 },
    } });
  });

  it('asks for matching sets inside the latest 30 workouts, keeping workouts without a match', async () => {
    database.state.results.workouts = { data: [
      { id: 'w2', sets: [{ exercise_id: 'bench', set_number: 1, weight: 185, reps: 8, rpe: 8, completed: true }] },
      { id: 'w1', sets: [{ exercise_id: 'bench', set_number: 1, weight: 180, reps: 8, rpe: null, completed: true }] },
    ], error: null };

    await expect(fetchPreviousSetTargets(params)).resolves.toEqual({ bench: { 1: { weight: 185, reps: 8, rpe: 8 } } });
    expect(database.state.calls).toEqual([
      {
        table: 'workouts',
        chain: [
          ['select', 'id, date, sets(exercise_id, set_number, weight, reps, rpe, completed)'],
          ['eq', 'user_id', 'user-1'],
          ['lte', 'date', '2026-09-26'],
          ['in', 'sets.exercise_id', ['bench', 'row']],
          ['neq', 'id', 'current'],
          ['order', 'date', { ascending: false }],
          ['order', 'created_at', { ascending: false }],
          ['order', 'id', { ascending: false }],
          ['order', 'id', { ascending: true, referencedTable: 'sets' }],
          ['limit', 200, { referencedTable: 'sets' }],
          ['limit', 30],
        ],
      },
    ]);
  });

  it('reads every set of the last 30 workouts, past the API\'s row cap, so last time is never cut off', async () => {
    // Forty bench sets in each of 30 workouts: 1,200 rows, the newest stored last.
    const workouts = Array.from({ length: 30 }, (_, index) => ({
      id: `w${String(index).padStart(2, '0')}`, user_id: 'user-1', date: `2026-08-${String(index + 1).padStart(2, '0')}`, created_at: `2026-08-${String(index + 1).padStart(2, '0')}T18:00:00.000Z`,
    }));
    database.state.rows = {
      workouts,
      sets: workouts.flatMap((workout, index) => Array.from({ length: 40 }, (_, set) => ({
        ...row({ workout_id: workout.id, set_number: set + 1, weight: 100 + index }), id: `${workout.id}-${String(set).padStart(2, '0')}`, completed: true,
      }))),
    };
    const targets = await fetchPreviousSetTargets(params);
    // All 1,200 sets fit because the limit now applies to each workout separately.
    expect(targets?.bench[1].weight).toBe(129);
    expect(targets?.bench[40].weight).toBe(129);
    expect(database.state.calls.map((call) => call.table)).toEqual(['workouts']);
  });

  it('never pulls an older target forward when the latest 30 workouts lack that movement', async () => {
    const workouts = Array.from({ length: 31 }, (_, i) => ({
      id: String(i).padStart(2, '0'), user_id: 'user-1', date: '2026-09-01',
    }));
    database.state.rows = {
      workouts,
      sets: [
        { ...row({ workout_id: '00', weight: 160 }), id: 'a' },
        { ...row({ workout_id: '30', exercise_id: 'curl' }), id: 'b' },
      ],
    };
    expect(await fetchPreviousTraining(params)).toEqual({ targets: {}, history: {} });
    expect(database.state.calls).toHaveLength(1);
  });

  it('breaks duplicate set number ties by id, as the separate read did', async () => {
    database.state.rows = {
      workouts: [{ id: 'w', user_id: 'user-1', date: '2026-09-01' }],
      sets: [
        { ...row({ workout_id: 'w', weight: 200 }), id: 'b' },
        { ...row({ workout_id: 'w', weight: 170 }), id: 'a' },
      ],
    };
    const result = await fetchPreviousTraining(params);
    expect(result?.targets.bench[1].weight).toBe(170);
    expect(result?.history.bench[0].sets[0]?.weight).toBe(170);
  });

  it('only re-reads oversized workouts and skips no set when an earlier one is deleted between pages', async () => {
    database.state.rows = {
      workouts: [
        { id: 'small', user_id: 'user-1', date: '2026-09-01' },
        { id: 'large', user_id: 'user-1', date: '2026-09-02' },
      ],
      sets: [
        { ...row({ workout_id: 'small', exercise_id: 'row', weight: 70 }), id: 'a' },
        ...Array.from({ length: 1_002 }, (_, i) => ({
          ...row({ workout_id: 'large', set_number: i + 1, weight: i }), id: String(i).padStart(4, '0'),
        })),
      ],
    };
    let pages = 0;
    database.state.between = (table) => {
      if (table !== 'sets' || ++pages !== 1) return;
      database.state.rows!.sets = database.state.rows!.sets.filter((set) => set.id !== '0000');
    };
    const result = await fetchPreviousTraining(params);
    expect(result?.targets.row[1].weight).toBe(70);
    expect(result?.targets.bench[1_001].weight).toBe(1_000);
    expect(result?.targets.bench[1_002].weight).toBe(1_001);
    expect(result?.history.bench[0].sets).toHaveLength(1_002);
    expect(pages).toBe(2);
    for (const call of database.state.calls.slice(1)) {
      expect(call.chain).toContainEqual(['in', 'workout_id', ['large']]);
    }
  });

  it('skips the sets query when there are no earlier workouts', async () => {
    database.state.results.workouts = { data: [], error: null };
    await expect(fetchPreviousSetTargets(params)).resolves.toEqual({});
    expect(database.state.calls.map((call) => call.table)).toEqual(['workouts']);
  });

  it('reports no history as an empty map, not a failure', async () => {
    database.state.results.workouts = { data: [{ id: 'w1', sets: [] }], error: null };
    await expect(fetchPreviousSetTargets(params)).resolves.toEqual({});
  });

  it('logs and reports a failure as null on query errors', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    database.state.results.workouts = { data: null, error: { message: 'offline' } };
    await expect(fetchPreviousSetTargets(params)).resolves.toBeNull();
    expect(consoleError).toHaveBeenCalledWith('Error loading previous workouts for target-to-beat:', { message: 'offline' });

    database.state.results.workouts = { data: [{ id: 'w1', sets: Array(200).fill(row({ workout_id: 'w1' })) }], error: null };
    database.state.results.sets = { data: null, error: { message: 'timeout' } };
    await expect(fetchPreviousSetTargets(params)).resolves.toBeNull();
    expect(consoleError).toHaveBeenCalledWith('Error loading previous sets for target-to-beat:', { message: 'timeout' });
    consoleError.mockRestore();
  });
});

describe('buildMovementHistory', () => {
  const set = (workout: string, exercise: string, number: number, weight: number | null, reps: number | null, completed = true): PreviousSetSummary =>
    ({ workout_id: workout, exercise_id: exercise, set_number: number, weight, reps, rpe: null, completed });

  it('keeps every session per movement, newest first, by the movement\'s own set position', () => {
    const history = buildMovementHistory(
      [{ id: 'w2', date: '2026-10-05' }, { id: 'w1', date: '2026-10-01' }],
      [
        set('w1', 'bench', 1, 100, 10),
        set('w1', 'bench', 2, 100, 9),
        // A superset swap that started at round 2: still its set 1.
        set('w2', 'row', 2, 80, 10),
        set('w2', 'bench', 1, 100, 11),
        set('w2', 'bench', 2, null, null, false),
        set('w2', 'bench', 3, '100' as unknown as number, 8),
      ],
    );
    expect(history.bench).toEqual([
      { workoutId: 'w2', date: '2026-10-05', sets: [{ weight: 100, reps: 11, rpe: null }, null, { weight: 100, reps: 8, rpe: null }] },
      { workoutId: 'w1', date: '2026-10-01', sets: [{ weight: 100, reps: 10, rpe: null }, { weight: 100, reps: 9, rpe: null }] },
    ]);
    expect(history.row).toEqual([{ workoutId: 'w2', date: '2026-10-05', sets: [{ weight: 80, reps: 10, rpe: null }] }]);
  });

  it('leaves out a session with nothing logged on the movement, and keeps zero as a value', () => {
    const history = buildMovementHistory(
      [{ id: 'w2', date: '2026-10-05' }, { id: 'w1', date: '2026-10-01' }],
      [set('w2', 'dip', 1, null, null, false), set('w1', 'dip', 1, 0, 0)],
    );
    expect(history.dip).toEqual([{ workoutId: 'w1', date: '2026-10-01', sets: [{ weight: 0, reps: 0, rpe: null }] }]);
  });
});

describe('fetchPreviousTraining', () => {
  beforeEach(() => {
    database.state.results = {};
    database.state.rows = null;
    database.state.cap = 1000;
    database.state.between = null;
    database.state.calls = [];
  });

  it('returns last time\'s numbers and each movement\'s sessions from one read', async () => {
    database.state.results.workouts = { data: [
      { id: 'w2', date: '2026-09-20', sets: [{ exercise_id: 'bench', set_number: 1, weight: 185, reps: 8, rpe: 8, completed: true }] },
      { id: 'w1', date: '2026-09-15', sets: [{ exercise_id: 'bench', set_number: 1, weight: 180, reps: 8, rpe: null, completed: true }] },
    ], error: null };
    await expect(fetchPreviousTraining({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench'] })).resolves.toEqual({
      targets: { bench: { 1: { weight: 185, reps: 8, rpe: 8 } } },
      history: { bench: [
        { workoutId: 'w2', date: '2026-09-20', sets: [{ weight: 185, reps: 8, rpe: 8 }] },
        { workoutId: 'w1', date: '2026-09-15', sets: [{ weight: 180, reps: 8, rpe: null }] },
      ] },
    });
    expect(database.state.calls.map((call) => call.table)).toEqual(['workouts']);
  });

  it('is empty with no earlier workouts, and null on an error', async () => {
    database.state.results.workouts = { data: [], error: null };
    await expect(fetchPreviousTraining({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench'] })).resolves.toEqual({ targets: {}, history: {} });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    database.state.results.workouts = { data: null, error: { message: 'offline' } };
    await expect(fetchPreviousTraining({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench'] })).resolves.toBeNull();
    consoleError.mockRestore();
  });

  it('skips querying when exerciseIds is empty', async () => {
    await expect(fetchPreviousTraining({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: [] })).resolves.toEqual({ targets: {}, history: {} });
    expect(database.state.calls).toEqual([]);
  });
});

describe('fetchPreviousMovementNotes', () => {
  beforeEach(() => {
    invalidatePreviousMovementNotesCache();
    database.state.results = {};
    database.state.rows = null;
    database.state.calls = [];
  });

  it('skips querying when exerciseIds is empty and caches earlier notes across exercise changes on the same workout', async () => {
    expect(await fetchPreviousMovementNotes({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: [] })).toEqual({});
    expect(database.state.calls).toEqual([]);

    database.state.results.workouts = {
      data: [
        { id: 'w2', date: '2026-09-20', notes: JSON.stringify({ movementNotes: { bench: 'Pause at chest', row: 'Pull to ribs' } }) },
      ],
      error: null,
    };

    const first = await fetchPreviousMovementNotes({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench'] });
    expect(first).toEqual({ bench: { note: 'Pause at chest', date: '2026-09-20', workoutId: 'w2' } });
    expect(database.state.calls).toHaveLength(1);

    // Adding row mid-workout reuses the cached 30 earlier workouts without re-querying.
    const second = await fetchPreviousMovementNotes({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench', 'row'] });
    expect(second).toEqual({
      bench: { note: 'Pause at chest', date: '2026-09-20', workoutId: 'w2' },
      row: { note: 'Pull to ribs', date: '2026-09-20', workoutId: 'w2' },
    });
    expect(database.state.calls).toHaveLength(1);

    invalidatePreviousMovementNotesCache();
    await fetchPreviousMovementNotes({ userId: 'user-1', workoutId: 'current', date: '2026-09-26', exerciseIds: ['bench'] });
    expect(database.state.calls).toHaveLength(2);
  });
});
