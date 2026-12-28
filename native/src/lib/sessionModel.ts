// Pure: the live workout as the screens need it. No React, no React Native, so
// the root test suite can cover it (tests/nativeSessionModel.test.ts). Order,
// targets, swaps and superset rounds follow the shared session plan rules
// (src/lib/sessionPlan).
import { savedMovementName, shownName } from '@/lib/exerciseNames';
import { nextWorkoutSet } from '@/lib/workoutFocus';
import {
  orderSessionSets,
  sessionExercises,
  sessionOrder,
  sessionPlanItems,
  sessionSetRanges,
  sessionSubstitutions,
  supersetFlows,
  supersetLogBlock,
  type SessionExercise,
  type SupersetFlow,
  type SupersetRole,
} from '@/lib/sessionPlan';
import type { SetRangeNotesResult } from '@/lib/setRangeNotes';
import { parseWorkoutNotes } from '@/lib/workoutNotes';

import { formatRepRange } from './format';
import type { ExerciseSubstitution, Split, Workout, WorkoutDayPlan, WorkoutSet } from '@/types';

export type Movement = {
  exerciseId: string;
  name: string;
  sets: WorkoutSet[];
  done: number;
  plan: SessionExercise | null;
  /** The planned movement this one replaces for this session only. */
  substitutesFor: ExerciseSubstitution | null;
  /** The program's set range, shown for reference; it does not limit changes. */
  range: SetRangeNotesResult | null;
  /** Whether a set can be added, or an unfinished one removed (see MAX_SETS). */
  canAddSet: boolean;
  canRemoveSet: boolean;
  /** The saved movement note ('' when there is none). */
  note: string;
  /** The superset this movement belongs to, with its partner, when it is one of a pair. */
  superset: { groupId: string; role: SupersetRole; partnerId: string; partnerName: string } | null;
  /**
   * Skipped for this workout only: it stays in the list, but its unlogged
   * sets are out of the count and never come up next. Only a movement with
   * sets left can be skipped.
   */
  skipped: boolean;
  /**
   * Skipped after at least one set was logged: the movement ends there, its
   * logged sets kept and counted. It reads as ended early, not skipped.
   */
  endedEarly: boolean;
  /**
   * Added to a planned session during it: not on the program day and not a
   * swap. It can be taken out again, as any movement of a flexible session can.
   */
  added: boolean;
};

export type SessionModel = {
  workoutId: string;
  date: string;
  dayName: string;
  /** A flexible session: built as it goes, so movements can be added, removed and paired. */
  flexible: boolean;
  startedAt: Date;
  /**
   * Every set in session order: movement by movement, set by set. A skipped
   * movement's unlogged sets are left out; its logged ones stay.
   */
  sets: WorkoutSet[];
  doneCount: number;
  movements: Movement[];
  /** The movement and set the next "Log set" applies to, or null when all are done. */
  current: {
    movement: Movement;
    set: WorkoutSet;
    /** 1-based position of the set within its movement. */
    setNumber: number;
    /** 0-based position in `sets`. */
    index: number;
    /** Why this set cannot be logged yet (a superset round out of turn), or null. */
    blocked: string | null;
  } | null;
  /** Superset pairs by exercise id, for what comes after a logged set. */
  pairings: ReadonlyMap<string, SupersetFlow>;
};

/**
 * A movement may hold 1 to 12 sets in a session, whatever its program says
 * (the owner's call). Only unfinished sets are ever removed.
 */
export const MAX_SETS = 12;

export type SessionSources = {
  split: Split | null;
  /** Every loaded program: a session keeps its day after another program is set active. */
  splits?: readonly Split[];
  /** The workout's own session plan, when it has one (swaps, reorders, flexible sessions, skips). */
  plan?: WorkoutDayPlan | null;
  /** Skips still saving, by exercise id (true skipped, false brought back); they win over the plan. */
  skips?: Readonly<Record<string, boolean>>;
  /** The set the person is already working on, by id: it stays up while it is unlogged. */
  held?: string | null;
};

/** Whether a workout is in progress: exactly when buildSessionModel gives a model. */
export function isLiveWorkout(workout: Workout | null | undefined): workout is Workout {
  return Boolean(workout && !workout.completed);
}

/**
 * buildSessionModel for the latest inputs, kept until they change. Every
 * screen showing the live workout (the tab layout, each tab page, the workout
 * bar, the sheets) reads the same store values, so they share one build and
 * one model per change instead of each building its own.
 */
export function sessionModelCache() {
  let last: {
    workout: Workout | null;
    split: Split | null;
    splits: readonly Split[] | undefined;
    plan: WorkoutDayPlan | null | undefined;
    skips: Readonly<Record<string, boolean>> | undefined;
    held: string | null | undefined;
    focused: string | null;
    model: SessionModel | null;
  } | null = null;
  return (workout: Workout | null, { split, splits, plan, skips, held }: SessionSources, focused: string | null): SessionModel | null => {
    if (
      last &&
      last.workout === workout &&
      last.split === split &&
      last.splits === splits &&
      last.plan === plan &&
      last.skips === skips &&
      last.held === held &&
      last.focused === focused
    ) {
      return last.model;
    }
    const model = buildSessionModel(workout, { split, splits, plan, skips, held }, focused);
    last = { workout, split, splits, plan, skips, held, focused, model };
    return model;
  };
}

/**
 * Groups the workout's sets into movements in session order, and picks the set
 * the next log applies to: the set already being worked on, the first unlogged
 * set of the focused movement, or else the next one in turn, with superset rounds alternating A1, B1, A2, B2.
 */
export function buildSessionModel(
  workout: Workout | null,
  { split, splits = [], plan = null, skips = {}, held = null }: SessionSources,
  focusedExerciseId: string | null,
  now = Date.now(),
): SessionModel | null {
  if (!isLiveWorkout(workout)) return null;
  const isSessionDay = (candidate: { id: string }) => candidate.id === workout.split_day_id;
  const day = split?.days.find(isSessionDay) ?? splits.flatMap((program) => program.days).find(isSessionDay) ?? null;
  const items = sessionPlanItems(plan, workout.id);
  const flexible = workout.split_day_id === null && items !== undefined;
  const planned = sessionExercises(items, day?.exercises);
  const plans = new Map(planned.map((exercise) => [exercise.exercise_id, exercise]));
  // A swap keeps the planned movement's name as it was saved; the program's own row says what it is called now.
  const dayRows = new Map(day?.exercises?.map((entry) => [entry.exercise_id, entry.exercise]));
  const substitutions = new Map([...sessionSubstitutions(items)].map(([exerciseId, planned]) => [
    exerciseId,
    { ...planned, exercise_name: shownName(dayRows.get(planned.exercise_id)) ?? savedMovementName(planned) },
  ]));
  const ranges = sessionSetRanges(planned);
  const notes = parseWorkoutNotes(workout.notes).movementNotes;
  // A movement taken out of the session keeps its logged sets in the totals
  // but leaves the list.
  const removed = new Set(planned.filter((exercise) => exercise.hidden).map((exercise) => exercise.exercise_id));
  // A planned session's movements that are on its program day.
  const dayIds = day ? new Set(day.exercises?.map((exercise) => exercise.exercise_id)) : null;
  // Skipped for this workout, as saved in the plan or still saving.
  const markedSkipped = (exerciseId: string) => skips[exerciseId] ?? plans.get(exerciseId)?.skipped === true;

  // Grouped in session order; a Map keeps the order sets first appear in.
  const allSets = orderSessionSets(workout.sets, sessionOrder(planned));
  const byExercise = new Map<string, WorkoutSet[]>();
  for (const set of allSets) {
    const list = byExercise.get(set.exercise_id) ?? [];
    list.push(set);
    byExercise.set(set.exercise_id, list);
  }
  const order = [...byExercise.keys()].filter((exerciseId) => !removed.has(exerciseId));
  const names = new Map([...byExercise].map(([exerciseId, sets]) => [exerciseId, shownName(sets.find((set) => set.exercise)?.exercise) ?? 'Exercise']));
  // A movement with every set logged is done, whatever its mark says.
  const skipped = new Set(
    order.filter((exerciseId) => markedSkipped(exerciseId) && (byExercise.get(exerciseId) ?? []).some((set) => !set.completed)),
  );
  const active = order.filter((exerciseId) => !skipped.has(exerciseId));

  // Skipping one of a superset leaves its partner as a movement of its own.
  const groups = new Map(
    planned.flatMap((exercise) => (exercise.superset_group_id && !exercise.hidden ? [[exercise.exercise_id, exercise.superset_group_id] as const] : [])),
  );
  const pairings = supersetFlows(active, groups);

  const movements: Movement[] = order.map((exerciseId) => {
    const sets = byExercise.get(exerciseId) ?? [];
    const flow = pairings.get(exerciseId);
    const range = ranges.get(exerciseId);
    return {
      exerciseId,
      name: names.get(exerciseId) ?? 'Exercise',
      sets,
      done: sets.filter((set) => set.completed).length,
      plan: plans.get(exerciseId) ?? null,
      substitutesFor: substitutions.get(exerciseId) ?? null,
      range: range ?? null,
      canAddSet: sets.length < MAX_SETS,
      canRemoveSet: sets.length > 1 && sets.some((set) => !set.completed),
      // A quick start copies its notes into the session plan. Read the
      // same clean text as History until this workout supplies its own.
      note: notes[exerciseId] ?? (flexible ? range?.baseNotes ?? '' : ''),
      superset: flow
        ? { groupId: flow.groupId, role: flow.role, partnerId: flow.partnerExerciseId, partnerName: names.get(flow.partnerExerciseId) ?? 'Exercise' }
        : null,
      skipped: skipped.has(exerciseId),
      endedEarly: skipped.has(exerciseId) && sets.some((set) => set.completed),
      added: !flexible && dayIds !== null && !dayIds.has(exerciseId) && !substitutions.has(exerciseId),
    };
  });

  // What is left to do: everything but the skipped movements.
  const sets = movements.flatMap((movement) => (movement.skipped ? [] : movement.sets));
  const counted = allSets.filter((set) => set.completed || !skipped.has(set.exercise_id));
  const focused = movements.find((movement) => movement.exerciseId === focusedExerciseId && !movement.skipped);
  const nextSet = sets.find((set) => set.id === held && !set.completed) ?? focused?.sets.find((set) => !set.completed) ?? nextWorkoutSet(sets, active, undefined, undefined, pairings) ?? null;
  const chosen = nextSet ? movements.find((movement) => movement.exerciseId === nextSet.exercise_id) ?? null : null;

  return {
    workoutId: workout.id,
    date: workout.date,
    dayName: day?.day_name ?? (items && plan?.day_label ? plan.day_label : 'Workout'),
    flexible,
    startedAt: new Date(workout.created_at ?? now),
    sets: counted,
    doneCount: counted.filter((set) => set.completed).length,
    movements,
    current:
      chosen && nextSet
        ? {
            movement: chosen,
            set: nextSet,
            setNumber: chosen.sets.indexOf(nextSet) + 1,
            index: counted.indexOf(nextSet),
            blocked: supersetLogBlock(nextSet, pairings.get(chosen.exerciseId), sets),
          }
        : null,
    pairings,
  };
}

/**
 * After a set is logged: the movement that is up next (a superset's partner
 * for the same round, else more of the same movement, else the next in turn),
 * and whether to rest. A superset rests only after B. The workout's last set
 * starts no rest: nothing is left to rest for, and its timer would ping the
 * phone after the workout. A flexible session still rests, since its next
 * movement is usually added after the last set.
 */
export function afterLoggedSet(
  session: Pick<SessionModel, 'movements' | 'pairings'> & Partial<Pick<SessionModel, 'flexible'>>,
  logged: WorkoutSet,
  latestSets: readonly WorkoutSet[],
): { nextExerciseId: string | null; rest: boolean } {
  const order = session.movements.filter((movement) => !movement.skipped).map((movement) => movement.exerciseId);
  const flow = session.pairings.get(logged.exercise_id);
  const listed = latestSets.filter((set) => order.includes(set.exercise_id));
  const next = nextWorkoutSet(listed, order, logged, flow, session.pairings);
  const more = next !== undefined || Boolean(session.flexible);
  return { nextExerciseId: next?.exercise_id ?? null, rest: more && (!flow || flow.role === 'B') };
}

/** "Skipped Row.", "Ended Row and Curl early.", or how many. */
function namesLine(names: string[], verb: string, after = ''): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${verb} ${names[0]}${after}.`;
  if (names.length === 2) return `${verb} ${names[0]} and ${names[1]}${after}.`;
  return `${verb} ${names.length} movements${after}.`;
}

/**
 * What Finish says about skipped movements: their names, or how many. One
 * skipped after a set was logged is named as ended early instead.
 */
export function skippedLine(session: Pick<SessionModel, 'movements'>): string | null {
  const marked = session.movements.filter((movement) => movement.skipped);
  const lines = [
    namesLine(marked.filter((movement) => !movement.endedEarly).map((movement) => movement.name), 'Skipped'),
    namesLine(marked.filter((movement) => movement.endedEarly).map((movement) => movement.name), 'Ended', ' early'),
  ].filter(Boolean);
  return lines.length > 0 ? lines.join(' ') : null;
}

/**
 * The movement sheet's line under the name: how a skip ended, else "Instead
 * of Bench Press" for a swap or the superset, then the rep target it still
 * asks for; with neither, the set count.
 */
export function movementLine(movement: Movement): string {
  if (movement.endedEarly) return `Ended early · ${movement.done} of ${movement.sets.length} sets`;
  if (movement.skipped) return 'Skipped for this workout';
  const pairing = movement.substitutesFor
    ? `Instead of ${movement.substitutesFor.exercise_name ?? 'the planned movement'}`
    : movement.superset
      ? `Superset ${movement.superset.role} with ${movement.superset.partnerName}`
      : null;
  const target = formatRepRange(movement.plan?.target_reps_min, movement.plan?.target_reps_max);
  const sets = movement.sets.length;
  return [pairing, target].filter(Boolean).join(' · ') || `${sets} ${sets === 1 ? 'set' : 'sets'}`;
}
