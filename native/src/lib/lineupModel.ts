// Pure: a program day as it will be trained next, with any changes made before
// starting (order, swaps, skips, additions). They are for that one workout and
// never touch the program. No React and no storage, so the root test suite
// covers it (tests/nativeLineup.test.ts). What is kept is a session plan, the
// same shape a swap or a reorder saves during a workout, so the workout that
// starts from it needs nothing worked out again.
import { differenceInCalendarDays, parseISO } from 'date-fns';

import { exerciseName, shownName } from '@/lib/exerciseNames';
import { planExerciseSubstitution } from '@/lib/exerciseSubstitution';
import { parseSetRangeNotes } from '@/lib/setRangeNotes';
import { uniqueWorkoutMovements } from '@/lib/workoutSessions';
import type { Exercise, FlexiblePlanItem, SplitDay, Workout, WorkoutSet } from '@/types';

import { buildSessionModel, type SessionModel } from './sessionModel';

export type Lineup = {
  dayId: string;
  /** The day it was last changed (yyyy-MM-dd). */
  savedOn: string;
  /** The program day it was changed from: editing that day in Program wins over it. */
  base: string;
  items: FlexiblePlanItem[];
  /** The exercises it brings in, which the program day does not carry. */
  exercises: Exercise[];
};

/** Changes are for the next time the day is trained: by the same weekday a week later the day is as planned again. */
const KEPT_DAYS = 7;
/** An added movement starts with as many sets as one added during a workout. */
const ADDED_SETS = 3;

const inOrder = (items: FlexiblePlanItem[]) => items.map((item, order) => ({ ...item, order }));

/** The program day as a session plan, each movement once. */
export function dayItems(day: Pick<SplitDay, 'exercises'>): FlexiblePlanItem[] {
  const items = uniqueWorkoutMovements([...day.exercises].sort((a, b) => a.exercise_order - b.exercise_order))
    .map((entry): FlexiblePlanItem => ({
      exercise_id: entry.exercise_id,
      exercise_name: shownName(entry.exercise),
      order: 0,
      target_sets: entry.target_sets,
      target_reps_min: entry.target_reps_min,
      target_reps_max: entry.target_reps_max,
      notes: entry.notes,
      hidden: false,
      superset_group_id: entry.superset_group_id ?? null,
    }));
  return inOrder(items);
}

/** What a change was made against. Names are left out: a renamed exercise is the same plan. */
export function dayBase(day: Pick<SplitDay, 'exercises'>): string {
  return JSON.stringify(dayItems(day).map((item) => {
    const { minSets, maxSets, baseNotes } = parseSetRangeNotes(item.notes, item.target_sets ?? ADDED_SETS);
    return [
      item.exercise_id, item.target_sets, item.target_reps_min, item.target_reps_max, item.superset_group_id,
      // Keep compatible lineups on phones where no range or cue was set.
      ...(minSets !== maxSets || baseNotes ? [minSets, maxSets, baseNotes] : []),
    ];
  }));
}

/** The kept changes for a day while they still hold, or null: train it as planned. */
export function heldLineup(kept: readonly Lineup[], day: SplitDay, today: string): Lineup | null {
  const lineup = kept.find((entry) => entry.dayId === day.id);
  if (!lineup || lineup.base !== dayBase(day)) return null;
  const age = differenceInCalendarDays(parseISO(today), parseISO(lineup.savedOn));
  if (!(age >= 0 && age < KEPT_DAYS)) return null;
  const items = uniqueWorkoutMovements(lineup.items);
  return items === lineup.items ? lineup : { ...lineup, items: inOrder(items) };
}

/** Whether a plan would be trained any differently from the day as planned. */
export function differsFromDay(items: readonly FlexiblePlanItem[], day: Pick<SplitDay, 'exercises'>): boolean {
  const essence = (list: readonly FlexiblePlanItem[]) =>
    JSON.stringify(list.map((item) => [item.exercise_id, item.target_sets, Boolean(item.skipped), item.superset_group_id ?? null]));
  return essence(items) !== essence(dayItems(day));
}

/** The plan in a new order of movements. */
export function reordered(items: readonly FlexiblePlanItem[], ids: readonly string[]): FlexiblePlanItem[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  const at = (item: FlexiblePlanItem) => place.get(item.exercise_id) ?? ids.length + item.order;
  return inOrder([...items].sort((a, b) => at(a) - at(b)));
}

export function withSkip(items: readonly FlexiblePlanItem[], id: string, skip: boolean): FlexiblePlanItem[] {
  return items.map((item) => {
    if (item.exercise_id !== id) return item;
    const { skipped, ...rest } = item;
    void skipped;
    return skip ? { ...rest, skipped: true } : rest;
  });
}

/** Swaps a movement as a swap during a workout does; choosing the planned movement again puts it back as it was. */
export function withSwap(items: readonly FlexiblePlanItem[], day: SplitDay, id: string, replacement: Pick<Exercise, 'id' | 'name'> & Partial<Exercise>): FlexiblePlanItem[] {
  const source = items.find((item) => item.exercise_id === id);
  const planned = source?.substitutes_for?.exercise_id === replacement.id
    ? dayItems(day).find((item) => item.exercise_id === replacement.id)
    : null;
  // Older phones allowed adding the original while its replacement was in
  // the lineup. Switch back restores it in its own slot exactly once.
  if (planned) return inOrder(items.filter((item) => item.exercise_id !== replacement.id)
    .map((item) => (item.exercise_id === id ? planned : item)));
  if (items.some((item) => item.exercise_id !== id && item.substitutes_for?.exercise_id === replacement.id)) {
    throw new Error('That exercise is already in this workout.');
  }
  return planExerciseSubstitution({ items, sets: plannedSets(items), sourceId: id, replacement, splitSession: true }).items;
}

export function withAdded(items: readonly FlexiblePlanItem[], exercise: Pick<Exercise, 'id' | 'name'> & Partial<Exercise>): FlexiblePlanItem[] {
  if (items.some((item) => item.exercise_id === exercise.id || item.substitutes_for?.exercise_id === exercise.id)) throw new Error('That exercise is already in this workout.');
  return inOrder([...items, {
    exercise_id: exercise.id,
    exercise_name: exerciseName(exercise),
    order: items.length,
    target_sets: ADDED_SETS,
    target_reps_min: 8,
    target_reps_max: 12,
    notes: null,
    hidden: false,
    superset_group_id: null,
  }]);
}

/** Takes out a movement that was added. A planned one is skipped instead, so it can come back. */
export function withoutMovement(items: readonly FlexiblePlanItem[], id: string): FlexiblePlanItem[] {
  return inOrder(items.filter((item) => item.exercise_id !== id));
}

function plannedSets(items: readonly FlexiblePlanItem[]) {
  return items.flatMap((item) => Array.from({ length: Math.max(1, item.target_sets ?? ADDED_SETS) }, (_, index) => ({
    exercise_id: item.exercise_id, set_number: index + 1, completed: false,
  })));
}

/**
 * The workout as it will start, in the live workout's own model, so its
 * first movement, targets, supersets and skips are read by the same rules
 * before Start and after it.
 */
export function lineupSession(day: SplitDay, lineup: Lineup | null, date: string): SessionModel {
  const items = lineup ? uniqueWorkoutMovements(lineup.items) : dayItems(day);
  const known = new Map([
    ...day.exercises.flatMap((entry) => (entry.exercise ? [[entry.exercise_id, entry.exercise] as const] : [])),
    ...(lineup?.exercises ?? []).map((exercise) => [exercise.id, exercise] as const),
  ]);
  const id = `planned:${day.id}`;
  const sets = plannedSets(items).map((set): WorkoutSet => ({
    ...set, id: `${set.exercise_id}:${set.set_number}`, workout_id: id, exercise: known.get(set.exercise_id),
    weight: null, reps: null, rpe: null, completed_at: null,
  }));
  const workout: Workout = { id, user_id: '', split_day_id: day.id, date, notes: null, completed: false, sets };
  const split = { id: day.split_id, days: [day] } as Parameters<typeof buildSessionModel>[1]['split'];
  const plan = { id, workout_id: id, day_label: day.day_name, items };
  return buildSessionModel(workout, { split, plan }, null) as SessionModel;
}

/** A name inside a sentence: "Lateral Raise", without a trailing "(Machine)". */
const spokenName = (name: string) => name.replace(/\s+\([^()]*\)$/, '') || name;

/** The movements after the first, by name, for the page's sentence; a skipped one is named after it. */
export function restOfDay(session: Pick<SessionModel, 'movements' | 'current'>): { then: string[]; skipped: string[] } {
  const first = session.current?.movement.exerciseId;
  const others = session.movements.filter((movement) => movement.exerciseId !== first);
  const short = session.movements.map(({ name }) => spokenName(name));
  const label = ({ name }: { name: string }) => {
    const simple = spokenName(name);
    return short.indexOf(simple) === short.lastIndexOf(simple) ? simple : name;
  };
  return {
    then: others.filter((movement) => !movement.skipped).map(label),
    skipped: others.filter((movement) => movement.skipped).map(label),
  };
}

/** What a list of names puts before the one at `index`: nothing, a comma or "and". */
export function joiner(index: number, count: number): string {
  if (index === 0) return '';
  return index === count - 1 ? ' and ' : ', ';
}
