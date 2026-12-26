import { getAccountScopeGeneration } from '@/lib/accountScope';
import { supabase } from '@/lib/supabase';
import type { PreviousWorkoutSetMap } from '@/lib/setAutofill';
import type { MovementHistoryMap, PastSession } from '@/lib/setTargets';
import { parseWorkoutNotes } from '@/lib/workoutNotes';
import { toFiniteNumber, type PreviousSetSummary, type PreviousWorkoutSummary } from '@/lib/workoutProgress';
import type { WorkoutSet } from '@/types';

/**
 * Stable key for the session's unique exercise ids. The "last time" lookup
 * excludes the current workout, so only this list (not set values or order)
 * can change its result. Exercise ids are UUIDs, so a comma join is safe.
 */
export function previousTargetExerciseKey(sets: ReadonlyArray<Pick<WorkoutSet, 'exercise_id'>>): string {
  return Array.from(new Set(sets.map((set) => set.exercise_id))).sort().join(',');
}

export function exerciseIdsFromKey(key: string): string[] {
  return key ? key.split(',') : [];
}

/**
 * Changes when a set is added, removed, completed or un-completed. Train uses
 * it to retry a failed "last time" lookup on the next set log.
 */
export function previousTargetRetrySignal(sets: ReadonlyArray<Pick<WorkoutSet, 'completed'>>): string {
  let completed = 0;
  for (const set of sets) {
    if (set.completed) completed += 1;
  }
  return `${sets.length}:${completed}`;
}

/** Keeps the newest logged target for each movement's 1-based set position. */
export function buildPreviousSetTargets(workoutIds: string[], previousSets: PreviousSetSummary[]): PreviousWorkoutSetMap {
  const workoutRank = new Map(workoutIds.map((id, index) => [id, index]));
  const movements = new Map<string, PreviousSetSummary[]>();
  for (const set of previousSets) {
    if (!Number.isFinite(Number(set.set_number))) continue;
    const key = `${set.workout_id}:${set.exercise_id}`;
    const sets = movements.get(key) ?? [];
    sets.push(set);
    movements.set(key, sets);
  }
  const groupedTargets: PreviousWorkoutSetMap = {};
  const orderedMovements = [...movements.values()].sort((a, b) =>
    (workoutRank.get(a[0].workout_id) ?? Number.MAX_SAFE_INTEGER)
      - (workoutRank.get(b[0].workout_id) ?? Number.MAX_SAFE_INTEGER));
  for (const sets of orderedMovements) {
    // Superset swaps can start at round 2 or later; that is still this
    // movement's first set. Keep unlogged slots in the count, but never use
    // their values as targets. Never renumber the saved rows themselves.
    sets.sort((a, b) => Number(a.set_number) - Number(b.set_number));
    let position = 0;
    let previousNumber: number | undefined;
    for (const set of sets) {
      const number = Number(set.set_number);
      if (number !== previousNumber) position += 1;
      previousNumber = number;
      if (set.completed === false) continue;
      const targets = groupedTargets[set.exercise_id] ??= {};
      targets[position] ??= {
        weight: toFiniteNumber(set.weight),
        reps: toFiniteNumber(set.reps),
        rpe: toFiniteNumber(set.rpe),
      };
    }
  }
  return groupedTargets;
}

/**
 * Each movement's recent sessions, newest first, with its sets by the
 * movement's own set position (the same counting as buildPreviousSetTargets).
 * An unlogged slot is null. `workouts` is newest first. Sessions with nothing
 * logged on the movement are left out.
 */
export function buildMovementHistory(
  workouts: ReadonlyArray<{ id: string; date: string }>,
  previousSets: PreviousSetSummary[],
): MovementHistoryMap {
  const byWorkout = new Map<string, Map<string, PreviousSetSummary[]>>();
  for (const set of previousSets) {
    if (!Number.isFinite(Number(set.set_number))) continue;
    let byExercise = byWorkout.get(set.workout_id);
    if (!byExercise) {
      byExercise = new Map();
      byWorkout.set(set.workout_id, byExercise);
    }
    let sets = byExercise.get(set.exercise_id);
    if (!sets) {
      sets = [];
      byExercise.set(set.exercise_id, sets);
    }
    sets.push(set);
  }
  const history: MovementHistoryMap = {};
  for (const workout of workouts) {
    const byExercise = byWorkout.get(workout.id);
    if (!byExercise) continue;
    for (const [exerciseId, sets] of byExercise) {
      sets.sort((a, b) => Number(a.set_number) - Number(b.set_number));
      const slots: PastSession['sets'][number][] = [];
      let previousNumber: number | undefined;
      let logged = false;
      for (const set of sets) {
        const number = Number(set.set_number);
        if (number === previousNumber) {
          // Two rows on one slot: keep the logged one.
          if (set.completed !== false && slots[slots.length - 1] === null) {
            slots[slots.length - 1] = { weight: toFiniteNumber(set.weight), reps: toFiniteNumber(set.reps), rpe: toFiniteNumber(set.rpe) };
            logged = true;
          }
          continue;
        }
        previousNumber = number;
        if (set.completed === false) {
          slots.push(null);
          continue;
        }
        slots.push({ weight: toFiniteNumber(set.weight), reps: toFiniteNumber(set.reps), rpe: toFiniteNumber(set.rpe) });
        logged = true;
      }
      if (!logged) continue;
      (history[exerciseId] ??= []).push({ workoutId: workout.id, date: workout.date, sets: slots });
    }
  }
  return history;
}

/**
 * "Target to beat" for each set: completed sets from the last 30 workouts on
 * or before `date`, excluding the current one. History supplies a strict
 * `beforeCreatedAt` cutoff; null means the start is unknown, so only earlier
 * dates are safe. Returns `null` on a query error, versus no history (`{}`).
 */
export async function fetchPreviousSetTargets(input: PreviousTrainingQuery): Promise<PreviousWorkoutSetMap | null> {
  return (await fetchPreviousTraining(input))?.targets ?? null;
}

type PreviousTrainingQuery = {
  userId: string;
  /** The workout to leave out; null before one starts. */
  workoutId: string | null;
  date: string;
  beforeCreatedAt?: string | null;
  exerciseIds: string[];
};

export type PreviousTraining = {
  /** Last time's numbers per set: "last 100", Beat last time. */
  targets: PreviousWorkoutSetMap;
  /** Each movement's sessions from the same read, newest first, for set targets. */
  history: MovementHistoryMap;
};

type TrainingWorkout = PreviousWorkoutSummary & {
  date: string;
  sets: Omit<PreviousSetSummary, 'workout_id'>[];
};

// Bound the first reply even for large imports. A workout that fills this
// many slots is read in full separately, without repeating the other 29.
const SETS_PER_WORKOUT = 200;

/**
 * The same read, keeping every session it found per movement as well as the
 * newest set per position. Null on a query error.
 */
export async function fetchPreviousTraining({ userId, workoutId, date, beforeCreatedAt, exerciseIds }: PreviousTrainingQuery): Promise<PreviousTraining | null> {
  if (exerciseIds.length === 0) return { targets: {}, history: {} };
  // Filter only the sets inside each workout. Even a workout with no matching
  // movement counts toward the latest 30, and unlogged slots still count.
  let query = supabase
    .from('workouts')
    .select('id, date, sets(exercise_id, set_number, weight, reps, rpe, completed)')
    .eq('user_id', userId)
    .lte('date', date)
    .in('sets.exercise_id', exerciseIds);
  if (workoutId !== null) query = query.neq('id', workoutId);
  if (beforeCreatedAt === null) query = query.lt('date', date);
  else if (beforeCreatedAt !== undefined) query = query.lt('created_at', beforeCreatedAt);
  const { data: completedWorkouts, error: workoutsError } = await query
    .order('date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .order('id', { ascending: true, referencedTable: 'sets' })
    .limit(SETS_PER_WORKOUT, { referencedTable: 'sets' })
    .limit(30);

  if (workoutsError) {
    console.error('Error loading previous workouts for target-to-beat:', workoutsError);
    return null;
  }

  const workouts = (completedWorkouts ?? []) as TrainingWorkout[];
  const workoutIds = workouts.map((workout) => workout.id);
  const previousSets: PreviousSetSummary[] = [];
  const oversized: string[] = [];
  for (const workout of workouts) {
    if (workout.sets.length >= SETS_PER_WORKOUT) {
      oversized.push(workout.id);
      continue;
    }
    for (const set of workout.sets) previousSets.push({ ...set, workout_id: workout.id });
  }
  if (oversized.length > 0) {
    const extra = await readOversizedWorkouts(oversized, exerciseIds);
    if (!extra) return null;
    for (const set of extra) previousSets.push(set);
  }

  return { targets: buildPreviousSetTargets(workoutIds, previousSets), history: buildMovementHistory(workouts, previousSets) };
}

/** A single workout filled the reply limit. Read its sets in full by id
 * so an edit to an earlier page cannot shift a later set out of view. */
async function readOversizedWorkouts(workoutIds: string[], exerciseIds: string[]): Promise<PreviousSetSummary[] | null> {
  const previousSets: PreviousSetSummary[] = [];
  let after: string | null = null;
  for (;;) {
    let query = supabase
      .from('sets')
      .select('id, workout_id, exercise_id, set_number, weight, reps, rpe, completed')
      .in('workout_id', workoutIds)
      .in('exercise_id', exerciseIds);
    if (after !== null) query = query.gt('id', after);
    const { data, error: previousSetsError } = await query
      .order('id', { ascending: true })
      .limit(PREVIOUS_SETS_PAGE_SIZE);

    if (previousSetsError) {
      console.error('Error loading previous sets for target-to-beat:', previousSetsError);
      return null;
    }
    const page = (data || []) as Array<PreviousSetSummary & { id: string }>;
    previousSets.push(...page);
    if (page.length < PREVIOUS_SETS_PAGE_SIZE) break;
    after = page[page.length - 1].id;
  }

  return previousSets;
}

/** Rows per request for last time's sets: the API's own cap. */
const PREVIOUS_SETS_PAGE_SIZE = 1_000;

export type PreviousMovementNotes = Record<string, { note: string; date: string; workoutId: string }>;

/**
 * For each exercise, the note from the most recent earlier workout that has
 * one (`workouts` ordered newest first). Notes live in each workout's notes
 * JSON, keyed by exercise.
 */
export function buildPreviousMovementNotes(
  workouts: ReadonlyArray<{ id: string; date: string; notes: string | null }>,
  exerciseIds: ReadonlyArray<string>,
): PreviousMovementNotes {
  const wanted = new Set(exerciseIds);
  if (wanted.size === 0) return {};
  const found: PreviousMovementNotes = {};
  let foundCount = 0;
  for (const workout of workouts) {
    if (!workout.notes) continue;
    const { movementNotes } = parseWorkoutNotes(workout.notes);
    for (const [exerciseId, note] of Object.entries(movementNotes)) {
      if (wanted.has(exerciseId) && !found[exerciseId]) {
        found[exerciseId] = { note, date: workout.date, workoutId: workout.id };
        foundCount += 1;
      }
    }
    if (foundCount === wanted.size) break;
  }
  return found;
}

type PreviousNotesRow = { id: string; date: string; notes: string | null };
const PREVIOUS_NOTES_CACHE_TTL_MS = 60_000;
let previousNotesCacheVersion = 0;
let previousNotesCache: { key: string; rows: PreviousNotesRow[]; at: number } | null = null;

/** Clears cached earlier workout notes (called when workout notes change or on account reset). */
export function invalidatePreviousMovementNotesCache(): void {
  previousNotesCacheVersion += 1;
  previousNotesCache = null;
}

/**
 * Last time's note for each movement: from the last 30 workouts on or before
 * `date`, excluding the current one. Null on a query error.
 */
export async function fetchPreviousMovementNotes({ userId, workoutId, date, exerciseIds }: {
  userId: string;
  workoutId: string;
  date: string;
  exerciseIds: string[];
}): Promise<PreviousMovementNotes | null> {
  if (exerciseIds.length === 0) return {};
  const scopeGen = getAccountScopeGeneration();
  const version = previousNotesCacheVersion;
  const cacheKey = `${scopeGen}:${version}:${userId}:${workoutId}:${date}`;
  const now = Date.now();
  if (previousNotesCache && previousNotesCache.key === cacheKey && now - previousNotesCache.at < PREVIOUS_NOTES_CACHE_TTL_MS) {
    return buildPreviousMovementNotes(previousNotesCache.rows, exerciseIds);
  }
  const { data, error } = await supabase
    .from('workouts')
    .select('id, date, notes, created_at')
    .eq('user_id', userId)
    .lte('date', date)
    .neq('id', workoutId)
    .not('notes', 'is', null)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(30);
  if (error) return null;
  const rows = (data ?? []) as PreviousNotesRow[];
  if (getAccountScopeGeneration() === scopeGen && previousNotesCacheVersion === version) {
    previousNotesCache = { key: cacheKey, rows, at: Date.now() };
  }
  return buildPreviousMovementNotes(rows, exerciseIds);
}
