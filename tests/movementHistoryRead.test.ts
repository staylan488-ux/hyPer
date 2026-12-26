import { createClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidateAccountScope } from '@/lib/accountScope';
import { invalidateExerciseLibrary } from '@/lib/exerciseLibrary';
import {
  buildLiftSummaries, buildMovementHistory, fetchAllMovementSets, fetchMovementSets, fetchPriorRecords,
  invalidateMovementHistoryCache, lastMovementSets, recordsOnTheDay, type AllMovementSetRow,
} from '@/lib/movementHistory';
import type { WorkoutSet } from '@/types';

import { bestsOf } from '../native/src/lib/historyShelves';

// The read of a person's logged sets, asked through the real Supabase client
// of a stand-in for the API that answers from the URL alone, as PostgREST
// does: only the columns asked for, at most 1,000 rows at every level, and
// rows in stored order unless an order was asked for.

type Row = Record<string, unknown>;
const OWNER = 'owner';
const ROW_CAP = 1_000;

const db = { workouts: [] as Row[], sets: [] as Row[], exercises: [] as Row[] };
let requests: Array<{ table: string; params: URLSearchParams }> = [];
/** Runs before a request is answered; when it throws, the request fails. */
let onRequest: (table: string, index: number) => void = () => {};

const passes = (row: Row, column: string, condition: string): boolean => {
  const [, operator, value] = condition.match(/^(\w+)\.([\s\S]*)$/)!;
  const actual = String(row[column]);
  if (operator === 'eq') return actual === value;
  if (operator === 'lt') return actual < value;
  if (operator === 'gt') return actual > value;
  if (operator === 'in') return value.slice(1, -1).split(',').map((item) => item.replaceAll('"', '')).includes(actual);
  throw new Error(`Unexpected filter ${column}=${condition}`);
};

function answer(rows: Row[], params: URLSearchParams, prefix: string, columns: string): Row[] {
  let found = rows;
  for (const [key, condition] of params) {
    const column = key.startsWith(prefix) ? key.slice(prefix.length) : '';
    if (!column || column.includes('.') || ['select', 'order', 'limit'].includes(column)) continue;
    found = found.filter((row) => passes(row, column, condition));
  }
  const order = params.get(prefix + 'order');
  if (order) {
    const [column, direction] = order.split('.');
    expect(direction).toBe('asc');
    found = [...found].sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : 1));
  }
  const embed = columns.match(/^(.*),sets!inner\((.*)\)$/);
  const own = (embed ? embed[1] : columns).split(',');
  const picked: Row[] = [];
  for (const row of found) {
    const out: Row = columns === '*' ? { ...row } : Object.fromEntries(own.map((column) => [column, row[column]]));
    if (embed) {
      out.sets = answer(db.sets.filter((set) => set.workout_id === row.id), params, 'sets.', embed[2]);
      if ((out.sets as Row[]).length === 0) continue;
    }
    picked.push(out);
  }
  return picked.slice(0, Math.min(ROW_CAP, Number(params.get(prefix + 'limit') ?? ROW_CAP)));
}

vi.mock('@/lib/supabase', () => ({ supabase: { from: (table: string) => client.from(table) } }));
const client = createClient('http://localhost', 'anon', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: async (input) => {
      const url = new URL(String(input));
      const table = url.pathname.split('/').at(-1)!;
      requests.push({ table, params: url.searchParams });
      try {
        onRequest(table, requests.filter((request) => request.table === table).length);
      } catch (error) {
        return Response.json({ message: (error as Error).message }, { status: 400 });
      }
      return Response.json(answer(db[table as keyof typeof db], url.searchParams, '', url.searchParams.get('select')!));
    },
  },
});

const asked = (table: string) => requests.filter((request) => request.table === table).length;
const pad = (n: number) => String(n).padStart(5, '0');
const day = (n: number) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10);

function addWorkout(id: string, date: string, sets: Array<Partial<Row> & { exercise_id: string }>, more: Row = {}) {
  db.workouts.push({ id, user_id: OWNER, date, created_at: `${date}T17:00:00+00:00`, completed: true, notes: 'private', ...more });
  sets.forEach((set, index) => db.sets.push({
    id: `${id}-${pad(index)}`, workout_id: id, set_number: index + 1, weight: 100, reps: 5, completed: true, completed_at: null, ...set,
  }));
}
const addExercise = (id: string, more: Row = {}) => db.exercises.push({ id, name: `Name of ${id}`, muscle_group: 'chest', muscle_group_secondary: null, equipment: 'barbell', ...more });
const all = (force = false) => fetchAllMovementSets({ userId: OWNER, force });
const some = (ids: string[], beforeDate?: string) => fetchMovementSets(ids, { userId: OWNER, beforeDate });
const workoutsOf = (rows: Array<{ workout_id: string }> | null) => rows!.map((row) => row.workout_id);

beforeEach(() => {
  db.workouts = [];
  db.sets = [];
  db.exercises = [];
  requests = [];
  onRequest = () => {};
  invalidateMovementHistoryCache();
  invalidateExerciseLibrary();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('reading every set', () => {
  it('takes one request for a year of training, where a page of sets would take five', async () => {
    addExercise('bench');
    for (let i = 0; i < 208; i++) addWorkout(`w${pad(i)}`, day(i), Array.from({ length: 24 }, () => ({ exercise_id: 'bench' })));
    expect(await all()).toHaveLength(4_992);
    expect(asked('workouts')).toBe(1);
  });

  it('pages past 1,000 workouts with none missed or read twice, whatever is added or deleted between pages', async () => {
    addExercise('bench');
    for (let i = 2_499; i >= 0; i--) addWorkout(`w${pad(i)}`, day(i % 900), [{ exercise_id: 'bench' }, { exercise_id: 'bench' }]);
    const before = db.workouts.map((row) => String(row.id)).sort();
    onRequest = (table, index) => {
      if (table !== 'workouts' || index !== 2) return;
      // Between two pages: one workout behind the read and one ahead of it, and one already read is deleted.
      addWorkout('w00500a', day(1), [{ exercise_id: 'bench' }]);
      addWorkout('w02000a', day(2), [{ exercise_id: 'bench' }]);
      db.workouts = db.workouts.filter((row) => row.id !== 'w00010');
    };
    const rows = await all();
    expect(asked('workouts')).toBe(3);
    const read = workoutsOf(rows);
    expect(read.length).toBe(2_500 * 2 + 1);
    expect([...new Set(read)]).toEqual([...before, 'w02000a'].sort());
  });

  it('stops at a page that is exactly full with nothing after it', async () => {
    addExercise('bench');
    for (let i = 0; i < 1_000; i++) addWorkout(`w${pad(i)}`, day(i), [{ exercise_id: 'bench' }]);
    expect(await all()).toHaveLength(1_000);
    expect(asked('workouts')).toBe(2);
  });

  it('returns only the owner’s completed sets, with their workout’s day and whether it finished', async () => {
    addExercise('bench');
    addWorkout('done', '2026-10-01', [{ exercise_id: 'bench', weight: 102.5, reps: 6 }, { exercise_id: 'bench', completed: false }]);
    addWorkout('left', '2026-10-02', [{ exercise_id: 'bench' }], { completed: false });
    addWorkout('planned', '2026-10-03', [{ exercise_id: 'bench', completed: false }]);
    addWorkout('theirs', '2026-10-04', [{ exercise_id: 'bench' }], { user_id: 'someone-else' });
    const rows = await all();
    expect(workoutsOf(rows)).toEqual(['done', 'left']);
    expect(rows![0]).toMatchObject({
      workout_id: 'done', exercise_id: 'bench', set_number: 1, weight: 102.5, reps: 6, completed: true,
      workout: { date: '2026-10-01', created_at: '2026-10-01T17:00:00+00:00', completed: true },
    });
    expect(rows![1].workout?.completed).toBe(false);
  });

  it('puts a workout’s sets in the same order every time', async () => {
    addExercise('bench');
    // Two sets with one number (two phones): the first by id leads, however they are stored.
    addWorkout('w', '2026-10-01', [{ id: 's2', exercise_id: 'bench', set_number: 1, reps: 8 }, { id: 's1', exercise_id: 'bench', set_number: 1, reps: 5 }]);
    const first = await all();
    db.sets.reverse();
    const again = await all(true);
    expect(first!.map((row) => row.reps)).toEqual([5, 8]);
    expect(again).toEqual(first);
    expect(buildMovementHistory(first!).sessions[0].sets.map((set) => set.reps)).toEqual([5, 8]);
  });

  it('fails whole when any page does, keeps nothing of it, and reads again next time', async () => {
    addExercise('bench');
    for (let i = 0; i < 1_500; i++) addWorkout(`w${pad(i)}`, day(i), [{ exercise_id: 'bench' }]);
    onRequest = (table, index) => {
      if (table === 'workouts' && index === 2) throw new Error('failed');
    };
    expect(await all()).toBeNull();
    onRequest = () => {};
    expect(await some(['bench'])).toHaveLength(1_500);
    expect(await all()).toHaveLength(1_500);
  });

  it.each([false, true])('discards a read overtaken by an edit or account change (forced: %s)', async (force) => {
    addExercise('bench');
    addWorkout('w', '2026-10-01', [{ exercise_id: 'bench' }]);
    for (const overtake of [invalidateMovementHistoryCache, invalidateAccountScope]) {
      if (!force) invalidateMovementHistoryCache();
      onRequest = (table) => { if (table === 'workouts') overtake(); };
      expect(await all(force)).toBeNull();
      onRequest = () => {};
      const before = asked('workouts');
      expect(await some(['bench'])).toHaveLength(1);
      expect(asked('workouts')).toBe(before + 1);
      expect(await all()).toHaveLength(1);
      expect(asked('workouts')).toBe(before + 2);
    }
  });
});

describe('the movements’ names in Lifts', () => {
  it('come from the library, retired and custom movements too, and are read once', async () => {
    addExercise('bench', { name: 'Bench Press', muscle_group_secondary: 'triceps' });
    addExercise('old', { name: 'Old Machine', retired_at: '2026-01-01T00:00:00+00:00' });
    addExercise('mine', { name: 'My Own Row', user_id: OWNER, muscle_group: 'back', equipment: null });
    addWorkout('w', '2026-10-01', [{ exercise_id: 'bench' }, { exercise_id: 'old' }, { exercise_id: 'mine' }]);
    const lifts = buildLiftSummaries((await all())!);
    expect(lifts.map((lift) => [lift.name, lift.muscleGroup, lift.muscleGroupSecondary, lift.equipment])).toEqual([
      ['Bench Press', 'chest', 'triceps', 'barbell'], ['My Own Row', 'back', null, null], ['Old Machine', 'chest', null, 'barbell'],
    ]);
    await all(true);
    expect(asked('exercises')).toBe(1);
  });

  it('are read again for a movement the library in memory does not have yet', async () => {
    addExercise('bench');
    addWorkout('w1', '2026-10-01', [{ exercise_id: 'bench' }]);
    await all();
    // Made on another device since.
    addExercise('new', { name: 'Belt Squat' });
    addWorkout('w2', '2026-10-02', [{ exercise_id: 'new' }]);
    expect(buildLiftSummaries((await all(true))!).map((lift) => lift.name).sort()).toEqual(['Belt Squat', 'Name of bench']);
    expect(asked('exercises')).toBe(2);
  });

  it('fail the Lifts read when the library cannot be read, and a retry asks only for the library', async () => {
    addExercise('bench');
    addWorkout('w', '2026-10-01', [{ exercise_id: 'bench' }]);
    onRequest = (table) => { if (table === 'exercises') throw new Error('failed'); };
    expect(await all()).toBeNull();
    // Records need no names.
    expect(await some(['bench'])).toHaveLength(1);
    onRequest = () => {};
    expect((await all())![0].exercise?.name).toBe('Name of bench');
    expect(asked('workouts')).toBe(1);
  });
});

describe('reading some movements', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `e${pad(i)}`);
  beforeEach(() => {
    ids.forEach((id) => addExercise(id));
    for (let i = 0; i < 60; i++) addWorkout(`w${pad(i)}`, day(i), ids.filter((_, e) => (e + i) % 3 === 0).map((exercise_id) => ({ exercise_id })));
  });

  it('names a short list in the request, and leaves out workouts without them', async () => {
    const rows = await some([ids[0], ids[3]]);
    expect(requests).toHaveLength(1);
    expect(requests[0].params.get('sets.exercise_id')).toBe(`in.(${ids[0]},${ids[3]})`);
    expect(rows).toHaveLength(40);
    expect(new Set(rows!.map((row) => row.exercise_id))).toEqual(new Set([ids[0], ids[3]]));
  });

  it('never sends a long list: it reads every set once, which then serves Lifts and each movement', async () => {
    const wanted = ids.slice(0, 20);
    const rows = await some(wanted);
    expect(requests.map((request) => [request.table, request.params.get('sets.exercise_id')])).toEqual([['workouts', null]]);
    const expected = db.sets.filter((set) => wanted.includes(String(set.exercise_id)));
    expect(rows).toHaveLength(expected.length);
    expect(new Set(rows!.map((row) => row.exercise_id))).toEqual(new Set(wanted));

    expect(await all()).toHaveLength(db.sets.length);
    expect(await some([ids[39]])).toHaveLength(20);
    expect(await fetchPriorRecords([ids[0]], 'w00000', OWNER)).toHaveProperty([ids[0], 'heaviest', 'workoutId'], 'w00003');
    expect(asked('workouts')).toBe(1);
  });

  it('stops before the date asked, for a short and a long list, read or remembered', async () => {
    const short = await some(ids.slice(0, 3), day(10));
    const long = await some(ids, day(10));
    const remembered = await some(ids.slice(0, 3), day(10));
    for (const rows of [short, long, remembered]) expect(rows!.map((row) => row.workout!.date).sort().at(-1)).toBe(day(9));
    expect(remembered).toHaveLength(short!.length);
    expect(long).toHaveLength(db.sets.filter((set) => String(set.workout_id) < 'w00010').length);
    // The date never narrows what is kept.
    expect(await some(ids)).toHaveLength(db.sets.length);
    expect(asked('workouts')).toBe(2);
  });

  it('answers a long list an edit overtook, as it does a short one, without keeping it', async () => {
    for (const list of [ids.slice(0, 2), ids]) {
      invalidateMovementHistoryCache();
      onRequest = invalidateMovementHistoryCache;
      expect((await some(list))!.length).toBeGreaterThan(0);
      onRequest = () => {};
      const before = asked('workouts');
      await some(list);
      expect(asked('workouts')).toBe(before + 1);
    }
  });

  describe('what is kept of them, to show while a page reads again', () => {
    const kept = (id: string) => lastMovementSets(id)?.length ?? null;

    it('outlives a set logged since, and belongs to one account', async () => {
      invalidateAccountScope();
      const sets = (await some(ids.slice(0, 2)))!.filter((row) => row.exercise_id === ids[0]).length;
      expect(sets).toBeGreaterThan(0);
      invalidateMovementHistoryCache();
      expect(kept(ids[0])).toBe(sets);
      invalidateAccountScope();
      expect(kept(ids[0])).toBeNull();
      await some([ids[1]]);
      expect([kept(ids[0]), kept(ids[1])]).toEqual([null, sets]);
    });

    it('is only a whole history, read after every change so far', async () => {
      invalidateAccountScope();
      await some([ids[0]], day(1));
      expect(kept(ids[0])).toBeNull();
      onRequest = invalidateMovementHistoryCache;
      await some([ids[0]]);
      expect(kept(ids[0])).toBeNull();
    });

    it('is a few movements: a workout’s, not every one ever trained', async () => {
      invalidateAccountScope();
      await some(ids);
      expect(ids.every((id) => kept(id) === null)).toBe(true);
      for (let from = 0; from < 36; from += 12) await some(ids.slice(from, from + 12));
      expect(ids.filter((id) => kept(id) !== null)).toEqual(ids.slice(12, 36));
    });

    it('is nothing for a movement with no sets, whose page then waits for the read', async () => {
      invalidateAccountScope();
      await some(['never']);
      expect(kept('never')).toBeNull();
    });
  });

  it('fails when a long list’s read does', async () => {
    onRequest = () => { throw new Error('failed'); };
    expect(await some(ids)).toBeNull();
    onRequest = () => {};
    expect((await some(ids))!.length).toBeGreaterThan(0);
  });
});

describe('what is worked out from the read', () => {
  // The same sets as they used to be read: a flat list by set id.
  const bySet = (): AllMovementSetRow[] => db.sets
    .filter((set) => set.completed)
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))
    .map((set) => {
      const { date, created_at, completed } = db.workouts.find((workout) => workout.id === set.workout_id)!;
      return { ...set, workout: { date, created_at, completed }, exercise: db.exercises.find((row) => row.id === set.exercise_id) } as unknown as AllMovementSetRow;
    });

  beforeEach(() => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    for (let e = 0; e < 20; e++) addExercise(`e${pad(e)}`);
    for (let i = 0; i < 160; i++) {
      const sets = Array.from({ length: 5 }, () => `e${pad(random(20))}`).flatMap((exercise_id, m) => Array.from({ length: 3 }, (_, n) => ({
        id: `${random(1_000_000_000)}-${i}-${m}-${n}`, exercise_id, set_number: n + 1, weight: random(5) ? 20 + random(40) * 2.5 : 0, reps: random(13), completed: random(20) > 0,
      })));
      addWorkout(`w${random(1_000_000_000)}-${i}`, day(i >> 1), sets, { completed: random(10) > 0, created_at: `${day(i >> 1)}T${i % 2 ? '08' : '18'}:00:00+00:00` });
    }
  });

  it('is the same Lifts list, records and records of the day', async () => {
    const rows = (await all())!;
    const old = bySet();
    expect(rows).toHaveLength(old.length);
    expect(buildLiftSummaries(rows, { todayKey: day(79) })).toEqual(buildLiftSummaries(old, { todayKey: day(79) }));
    const byMovement = (from: AllMovementSetRow[]) => new Map([...recordsOnTheDay(from)].map(([id, bests]) => [id, [...bests].sort((a, b) => a.exerciseId.localeCompare(b.exerciseId))]));
    expect(byMovement(rows).size).toBeGreaterThan(10);
    expect(byMovement(rows)).toEqual(byMovement(old));
  });

  it('leads with the same record: the first of the workout’s movements to break one, not the first read', async () => {
    const broken = recordsOnTheDay((await all())!);
    const before = recordsOnTheDay(bySet());
    const [workoutId] = [...broken].find(([, bests]) => bests.length > 1)!;
    const trained = db.sets.filter((set) => set.workout_id === workoutId).map((set) => ({ ...set, completed_at: null })) as unknown as WorkoutSet[];
    const names = bestsOf(trained, broken.get(workoutId)).map((best) => best.exerciseId);
    expect(names).toEqual(bestsOf(trained, before.get(workoutId)).map((best) => best.exerciseId));
    expect(names).toEqual(bestsOf(trained, [...broken.get(workoutId)!].reverse()).map((best) => best.exerciseId));
  });
});
