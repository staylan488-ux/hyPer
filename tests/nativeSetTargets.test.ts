import { describe, expect, it } from 'vitest';

import type { MovementHistoryMap } from '@/lib/setTargets';
import type { Exercise, Split, Workout, WorkoutSet } from '@/types';

import { summarize } from '../native/src/lib/finished';
import { buildSessionModel } from '../native/src/lib/sessionModel';
import { countTargets, firstTimeHint, isLastSet, sessionTargets, setTargetFor, targetFigures, targetLabel, targetLine, targetMoment } from '../native/src/lib/setTargets';

// The live workout's set targets: what Train fills in, says and counts.

const exercise = (id: string, name: string, equipment: string | null = null): Exercise => ({
  id,
  name,
  muscle_group: 'chest',
  muscle_group_secondary: null,
  equipment,
  is_compound: true,
});

const press = exercise('press', 'Incline Dumbbell Press', 'Dumbbell');
const dip = exercise('dip', 'Dip', 'Bodyweight');
const fresh = exercise('fresh', 'New Movement');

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
      exercises: [press, dip, fresh].map((row, index) => ({
        id: `plan-${row.id}`,
        split_day_id: 'day-1',
        exercise_id: row.id,
        exercise: row,
        target_sets: 3,
        target_reps_min: 8,
        target_reps_max: 12,
        exercise_order: index + 1,
        notes: null,
      })),
    },
  ],
};

const set = (row: Exercise, setNumber: number, weight: number | null, reps: number | null, completed: boolean): WorkoutSet => ({
  id: `${row.id}-${setNumber}`,
  workout_id: 'workout-1',
  exercise_id: row.id,
  exercise: row,
  set_number: setNumber,
  weight,
  reps,
  rpe: null,
  completed,
  completed_at: completed ? '2026-11-12T16:00:00.000Z' : null,
});

const workout = (sets: WorkoutSet[]): Workout => ({
  id: 'workout-1',
  user_id: 'user-1',
  split_day_id: 'day-1',
  date: '2026-11-12',
  notes: null,
  completed: false,
  created_at: '2026-11-12T15:30:00.000Z',
  sets,
});

const history: MovementHistoryMap = {
  press: [{ workoutId: 'w1', date: '2026-11-08', sets: [{ weight: 60, reps: 10 }, { weight: 60, reps: 9 }, { weight: 60, reps: 8 }] }],
  dip: [{ workoutId: 'w1', date: '2026-11-08', sets: [{ weight: 0, reps: 12 }, { weight: 0, reps: 10 }, { weight: 0, reps: 0 }] }],
};

const unlogged = (row: Exercise) => [1, 2, 3].map((n) => set(row, n, null, null, false));

function model(sets: WorkoutSet[]) {
  return buildSessionModel(workout(sets), { split }, null)!;
}

describe('set targets in a live workout', () => {
  it('asks for another rep on Leg Press using its own history and the swapped Hack Squat range', () => {
    const leg = exercise('leg', 'Leg Press', 'Machine');
    const session = buildSessionModel(workout(unlogged(leg)), {
      split,
      plan: {
        id: 'legs', workout_id: 'workout-1', day_label: 'Legs A',
        items: [{
          exercise_id: leg.id, exercise_name: leg.name, order: 0, target_sets: 3,
          target_reps_min: 5, target_reps_max: 8, notes: null, hidden: false,
          substitutes_for: { exercise_id: 'hack', exercise_name: 'Hack Squat', notes: null },
        }],
      },
    }, null)!;
    const targets = sessionTargets(session, {
      leg: [{ workoutId: 'w1', date: '2026-11-08', sets: [8, 8, 7].map((reps) => ({ weight: 270, reps })) }],
      hack: [{ workoutId: 'w2', date: '2026-11-10', sets: [{ weight: 135, reps: 10 }] }],
    });
    const { set: first, movement } = session.current!;
    const target = setTargetFor(first, movement.sets, targets)!;
    expect(targetFigures(target, true)).toBe('270 lb × 8 reps');
    const [, second, third] = movement.sets;
    expect(targetLine(setTargetFor(third, movement.sets, targets)!)).toBe('Target · one more rep than last time');
    const logged = [set(leg, 1, 270, 10, true), set(leg, 2, 270, 9, true), third];
    const next = setTargetFor(second, logged, targets)!;
    expect(targetFigures(next, true)).toBe('270 lb × 9 reps');
    expect(targetLine(next)).toBe('Target · one rep below set 1');
    expect(setTargetFor(third, logged, targets)).toMatchObject({ weight: 270, reps: 8 });
    expect(countTargets(model(logged), targets)).toEqual({ hit: 2, total: 2 });
  });

  it('gives each movement with history its targets, and none to a new one', () => {
    const session = model([...unlogged(press), ...unlogged(dip), ...unlogged(fresh)]);
    const targets = sessionTargets(session, history);
    expect([...targets.keys()].sort()).toEqual(['dip', 'press']);
    const movement = session.movements.find((entry) => entry.exerciseId === 'press')!;
    expect(movement.sets.map((entry) => setTargetFor(entry, movement.sets, targets)).map((target) => target && targetFigures(target)))
      .toEqual(['60 × 11', '60 × 9', '60 × 8']);
    const fresher = session.movements.find((entry) => entry.exerciseId === 'fresh')!;
    expect(setTargetFor(fresher.sets[0], fresher.sets, targets)).toBeNull();
  });

  it('gives a bodyweight set its reps alone, and a set after a 0-rep set none', () => {
    const session = model(unlogged(dip));
    const targets = sessionTargets(session, history);
    const movement = session.movements[0];
    const [first, second, third] = movement.sets.map((entry) => setTargetFor(entry, movement.sets, targets));
    // Set 1 is at the top of 8–12: set 2 gets the rep.
    expect(targetFigures(first!)).toBe('12 reps');
    expect(second).toMatchObject({ weight: 0, reps: 11 });
    expect(third).toBeNull();
  });

  it('moves later targets with set 1 once it is logged', () => {
    const session = model([set(press, 1, 60, 8, true), set(press, 2, null, null, false), set(press, 3, null, null, false)]);
    const targets = sessionTargets(session, history);
    const movement = session.movements[0];
    expect(setTargetFor(movement.sets[1], movement.sets, targets)).toMatchObject({ weight: 60, reps: 6 });
    // Set 1's own target stays what it was before it was logged.
    expect(setTargetFor(movement.sets[0], movement.sets, targets)).toMatchObject({ weight: 60, reps: 11 });
  });

  it('has no targets with no history, or no session', () => {
    const session = model(unlogged(press));
    expect(sessionTargets(session, {}).size).toBe(0);
    expect(sessionTargets(null, history).size).toBe(0);
  });

  it('fails soft on history it cannot read', () => {
    const broken = { press: [{ workoutId: 'w1', date: 'not a date', sets: [null, { weight: Number.NaN, reps: 8 }] }] } as unknown as MovementHistoryMap;
    const session = model(unlogged(press));
    const targets = sessionTargets(session, broken);
    const movement = session.movements[0];
    expect(() => movement.sets.map((entry) => setTargetFor(entry, movement.sets, targets))).not.toThrow();
  });
});

describe('what the card says', () => {
  const target = { weight: 60, reps: 11, why: { kind: 'more_reps' as const, reps: 1 } };

  it('gives the target line, and figures with units for VoiceOver', () => {
    expect(targetLine(target)).toBe('Target · one more rep than last time');
    expect(targetFigures(target)).toBe('60 × 11');
    expect(targetFigures(target, true)).toBe('60 lb × 11 reps');
    expect(targetFigures({ ...target, weight: 0, reps: 1 }, true)).toBe('1 rep');
  });

  it('opens the last set\'s line "Target, or more": a target is a floor', () => {
    expect(targetLine(target, { lastSet: true })).toBe('Target, or more · one more rep than last time');
    expect(targetLabel({ ...target, why: { kind: 'hold' } }, true)).toBe('Target, or more');
    expect(targetLabel({ ...target, why: { kind: 'more_weight', step: 5, allTop: false, top: 12, first: true } }, true)).toBe('Target, or more');
    expect(targetLabel({ ...target, why: { kind: 'moved', cause: 'reps', off: 2 } }, true)).toBe('Target, or more');
    // An earlier set keeps the plain word: going past it there costs the sets after it.
    expect(targetLabel(target, false)).toBe('Target');
  });

  it('keeps the plain word after a miss or a break, where the target is already the ask', () => {
    for (const why of [
      { kind: 'repeat' as const },
      { kind: 'match' as const, cause: 'missed_twice' as const },
      { kind: 'match' as const, cause: 'break' as const },
      { kind: 'match' as const, cause: 'long_break' as const },
      { kind: 'moved' as const, cause: 'reps' as const, off: -3 },
    ]) {
      expect(targetLabel({ ...target, why }, true)).toBe('Target');
    }
  });

  it('knows a movement\'s last set by its own set position', () => {
    const sets = [{ set_number: 1 }, { set_number: 2 }, { set_number: 4 }];
    expect(isLastSet({ set_number: 4 }, sets)).toBe(true);
    expect(isLastSet({ set_number: 2 }, sets)).toBe(false);
    expect(isLastSet({ set_number: 1 }, [{ set_number: 1 }])).toBe(true);
    expect(isLastSet({ set_number: 1 }, [])).toBe(false);
  });

  it('names last time\'s rating on the person\'s own scale', () => {
    const rated = { weight: 60, reps: 12, why: { kind: 'more_reps' as const, reps: 2, rated: 7 } };
    expect(targetLine(rated)).toBe('Target · two more reps, 3 in reserve last time');
    expect(targetLine(rated, { scale: 'rpe' })).toBe('Target · two more reps, RPE 7 last time');
  });

  it('says hit or beat after a log, and nothing for a miss', () => {
    expect(targetMoment({ weight: 60, reps: 11 }, target)).toBe('Target hit');
    expect(targetMoment({ weight: 60, reps: 12 }, target)).toBe('Beat target · +1 rep');
    expect(targetMoment({ weight: 65, reps: 11 }, target)).toBe('Beat target · +5 lb');
    expect(targetMoment({ weight: 60, reps: 10 }, target)).toBeNull();
  });
});

describe('targets hit in a session', () => {
  it('counts logged sets against their targets, as Session complete shows them', () => {
    const session = model([
      set(press, 1, 60, 11, true),
      set(press, 2, 60, 10, true),
      set(press, 3, 60, 7, true),
      set(dip, 1, 0, 13, true),
      set(dip, 2, null, null, false),
      set(dip, 3, null, null, false),
      set(fresh, 1, 50, 10, true),
    ]);
    expect(countTargets(session, sessionTargets(session, history))).toEqual({ hit: 3, total: 4 });
    expect(summarize(session, {}, new Date('2026-11-12T17:00:00Z'), {}, history).targets).toEqual({ hit: 3, total: 4 });
    expect(summarize(session).targets).toEqual({ hit: 0, total: 0 });
  });
});

describe('a movement never trained before', () => {
  const movementOf = (session: ReturnType<typeof model>) => session.movements.find((entry) => entry.exerciseId === 'fresh')!;

  it('says how to pick the first weight when nothing says where to start', () => {
    const session = model(unlogged(fresh));
    // Until the wider read lands, nothing is known about it.
    expect(firstTimeHint(movementOf(session), sessionTargets(session, history))).toBeNull();
    const targets = sessionTargets(session, history, { fresh: null });
    const movement = movementOf(session);
    expect(setTargetFor(movement.sets[0], movement.sets, targets)).toBeNull();
    expect(firstTimeHint(movement, targets)).toBe('First time · pick a weight you could do 12 times');
    // Bodyweight has no weight to pick.
    expect(firstTimeHint(movement, targets, true)).toBeNull();
    // A movement with history never reads as a first time, whatever the read says.
    expect(sessionTargets(session, { ...history, fresh: history.press }, { fresh: null }).get('fresh')?.firstTime).toBeUndefined();
  });

  it('gives the sets after the first their targets from the set before, reading its rating', () => {
    const first = { ...set(fresh, 1, 50, 12, true), rpe: 7 };
    const session = model([first, set(fresh, 2, null, null, false), set(fresh, 3, null, null, false)]);
    const targets = sessionTargets(session, history, { fresh: null });
    const movement = movementOf(session);
    expect(firstTimeHint(movement, targets)).toBeNull();
    const second = setTargetFor(movement.sets[1], movement.sets, targets)!;
    expect(targetFigures(second)).toBe('55 × 10');
    expect(targetLine(second)).toBe('Target · up 5 lb, set 1 had 3 in reserve');
    expect(targetLine(second, { lastSet: true })).toBe('Target, or more · up 5 lb, set 1 had 3 in reserve');
  });

  it('starts from a close relative, as a place to begin and not a target', () => {
    const session = model(unlogged(fresh));
    const targets = sessionTargets(session, history, { fresh: { weight: 105, reps: 8, from: 'Lat Pulldown', step: 10 } });
    const movement = movementOf(session);
    const start = setTargetFor(movement.sets[0], movement.sets, targets)!;
    expect(targetFigures(start)).toBe('105 × 8');
    expect(targetLine(start, { lastSet: true })).toBe('First time · light, from your Lat Pulldown');
    expect(firstTimeHint(movement, targets)).toBeNull();
    // Passing a start kept light on purpose is expected: no "Target hit", and nothing to count.
    expect(targetMoment({ weight: 105, reps: 12 }, start)).toBeNull();
    const logged = model([set(fresh, 1, 105, 12, true), set(fresh, 2, 105, 10, true), set(fresh, 3, null, null, false)]);
    const loggedTargets = sessionTargets(logged, history, { fresh: { weight: 105, reps: 8, from: 'Lat Pulldown', step: 10 } });
    expect(countTargets(logged, loggedTargets)).toEqual({ hit: 1, total: 1 });
    expect(summarize(logged, {}, new Date('2026-11-12T17:00:00Z'), {}, history, { fresh: null }).targets).toEqual({ hit: 1, total: 1 });
  });

  it('keeps the plain word when the weight comes down', () => {
    const down = { weight: 85, reps: 8, why: { kind: 'found' as const, move: 'down' as const, by: 15, set: 1, edge: 8 } };
    expect(targetLine(down, { lastSet: true })).toBe('Target · down 15 lb, set 1 came in under 8');
  });
});
