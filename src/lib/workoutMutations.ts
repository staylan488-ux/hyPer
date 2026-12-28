import { exerciseName, shownName } from '@/lib/exerciseNames';
import { createSupersetGroupId } from '@/lib/splitDraft';
import { supabase } from '@/lib/supabase';
import { getAccountScopeGeneration } from '@/lib/accountScope';
import { createKeyedSingleFlight } from '@/lib/singleFlight';
import { parseExerciseSubstitution, withoutSessionMarks } from '@/lib/exerciseSubstitution';
import type {
  Exercise,
  FlexiblePlanItem,
  SplitExercise,
  Workout,
  WorkoutDayPlan,
  WorkoutSet,
} from '@/types';

/** Compares plain store data (primitives, arrays and records) without serializing it. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }

  const isArrA = Array.isArray(a);
  const isArrB = Array.isArray(b);
  if (isArrA || isArrB) {
    if (!isArrA || !isArrB || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

// The workout row with its sets and each set's exercise.
export const WORKOUT_WITH_SETS_SELECT = '*, sets(*, exercise:exercises!exercise_id(*))';
// Same workout select plus its embedded day plan so live restore needs one roundtrip.
export const WORKOUT_WITH_SETS_AND_PLAN_SELECT = `${WORKOUT_WITH_SETS_SELECT}, workout_day_plans(id, workout_id, day_label, items)`;

export const START_WORKOUT_ERROR = "Couldn't start the workout. Check your connection and try again.";

export interface DayPlanRow {
  id: string;
  workout_id: string;
  day_label: string;
  items: unknown;
}

export function normalizeFlexiblePlanItems(raw: unknown): FlexiblePlanItem[] {
  if (!Array.isArray(raw)) return [];

  return raw
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      const exerciseId = typeof value.exercise_id === 'string' ? value.exercise_id : null;
      if (!exerciseId) return null;

      const order = typeof value.order === 'number' && Number.isFinite(value.order)
        ? value.order
        : index;

      const substitution = parseExerciseSubstitution(value.substitutes_for);
      return {
        exercise_id: exerciseId,
        order,
        exercise_name: typeof value.exercise_name === 'string' ? value.exercise_name : null,
        target_sets: typeof value.target_sets === 'number' ? value.target_sets : null,
        target_reps_min: typeof value.target_reps_min === 'number' ? value.target_reps_min : null,
        target_reps_max: typeof value.target_reps_max === 'number' ? value.target_reps_max : null,
        notes: typeof value.notes === 'string' ? value.notes : null,
        hidden: Boolean(value.hidden),
        superset_group_id: typeof value.superset_group_id === 'string' ? value.superset_group_id : null,
        ...(substitution ? { substitutes_for: substitution } : {}),
        ...(value.skipped === true ? { skipped: true } : {}),
      } as FlexiblePlanItem;
    })
    .filter((item): item is FlexiblePlanItem => Boolean(item))
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({ ...item, order: index }));
}

export function toDayPlan(row: DayPlanRow): WorkoutDayPlan {
  return {
    id: row.id,
    workout_id: row.workout_id,
    day_label: row.day_label,
    items: normalizeFlexiblePlanItems(row.items),
  };
}

/**
 * Extracts an embedded `workout_day_plans` relation from a workout row (object
 * or 1-element array) and strips the extra key so `currentWorkout` keeps the
 * clean `Workout` shape. `hasEmbeddedPlan` is false when a mock omitted the
 * field, allowing callers to fall back to a separate `workout_day_plans` read.
 */
export function extractEmbeddedDayPlan(raw: unknown): {
  workout: Workout;
  hasEmbeddedPlan: boolean;
  plan: WorkoutDayPlan | null;
} {
  const row = raw as Record<string, unknown>;
  if (!('workout_day_plans' in row)) {
    return { workout: raw as Workout, hasEmbeddedPlan: false, plan: null };
  }
  const { workout_day_plans: rawPlan, ...rest } = row;
  const planRow = (Array.isArray(rawPlan) ? rawPlan[0] : rawPlan) as DayPlanRow | null | undefined;
  return {
    workout: rest as unknown as Workout,
    hasEmbeddedPlan: true,
    plan: planRow ? toDayPlan(planRow) : null,
  };
}

export function normalizeTargetSets(value: number | null | undefined): number {
  if (!value || !Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(12, Math.round(value)));
}

export function normalizeWorkoutPlanItems(items: FlexiblePlanItem[]): FlexiblePlanItem[] {
  return items
    .map((item, index) => ({
      ...item,
      order: Number.isFinite(item.order) ? item.order : index,
      target_sets: normalizeTargetSets(item.target_sets),
      target_reps_min: typeof item.target_reps_min === 'number' ? item.target_reps_min : 8,
      target_reps_max: typeof item.target_reps_max === 'number' ? item.target_reps_max : 12,
      notes: item.notes ?? null,
      hidden: Boolean(item.hidden),
      superset_group_id: item.superset_group_id ?? null,
    }))
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({ ...item, order: index }));
}

export type ProgramDayRow = Pick<SplitExercise, 'exercise_id'> & {
  target_sets?: number | null;
  target_reps_min?: number | null;
  target_reps_max?: number | null;
  notes?: string | null;
  superset_group_id?: string | null;
  exercise?: Parameters<typeof shownName>[0];
};

/**
 * A program workout's own plan as it starts out: the program day's movements in
 * their order, then any movement that only has sets.
 */
export function buildDayPlanItems(
  programDay: readonly ProgramDayRow[],
  sets: ReadonlyArray<{ exercise_id: string; exercise?: Parameters<typeof shownName>[0] }>,
): FlexiblePlanItem[] {
  const setCounts = new Map<string, number>();
  const setNames = new Map<string, string>();
  for (const { exercise_id: id, exercise } of sets) {
    setCounts.set(id, (setCounts.get(id) ?? 0) + 1);
    const name = shownName(exercise);
    if (name) setNames.set(id, name);
  }
  const planned = new Map(programDay.map((row) => [row.exercise_id, row]));
  return [...new Set([...programDay, ...sets].map((row) => row.exercise_id))].map((id, order) => {
    const row = planned.get(id);
    return {
      exercise_id: id,
      exercise_name: shownName(row?.exercise) ?? setNames.get(id) ?? null,
      order,
      target_sets: normalizeTargetSets(row?.target_sets ?? setCounts.get(id) ?? 1),
      target_reps_min: row?.target_reps_min ?? 8,
      target_reps_max: row?.target_reps_max ?? 12,
      notes: row?.notes ?? null,
      hidden: false,
      superset_group_id: row?.superset_group_id ?? null,
    };
  });
}

/** Adds a workout's own plan. A workout holds one, so a second is refused (`23505`). */
export async function insertDayPlan(plan: Pick<WorkoutDayPlan, 'workout_id' | 'day_label' | 'items'> & { id?: string }) {
  const { data, error } = await supabase
    .from('workout_day_plans')
    .insert(plan)
    .select('id, workout_id, day_label, items')
    .single();
  return { plan: data ? toDayPlan(data) : null, error, taken: error?.code === '23505' };
}

export function resolveWorkoutCompletedAt(
  sets: Array<Pick<WorkoutSet, 'completed' | 'completed_at'>>,
  fallback = new Date().toISOString(),
): string {
  const latestCompletedAt = sets
    .filter((set) => set.completed && typeof set.completed_at === 'string')
    .map((set) => new Date(set.completed_at as string).getTime())
    .filter((timestamp) => Number.isFinite(timestamp))
    .sort((a, b) => b - a)[0];

  if (!latestCompletedAt) return fallback;
  return new Date(latestCompletedAt).toISOString();
}

export interface PlaceholderSetSpec {
  exerciseId: string;
  from: number;
  to: number;
}

// Creates empty sets in one request. Rows keep plan order, then set_number,
// exactly as the old one-insert-per-set loops did. Callers must check `error`.
export async function insertPlaceholderSets(
  workoutId: string,
  specs: PlaceholderSetSpec[],
  pending?: Map<string, string>,
): Promise<{ data: WorkoutSet[]; error: unknown }> {
  const rows: { id?: string; workout_id: string; exercise_id: string; set_number: number; completed: boolean }[] = [];
  const keys = new Map<string, string>();
  for (const { exerciseId, from, to } of specs) {
    for (let setNumber = from; setNumber <= to; setNumber += 1) {
      const row = { workout_id: workoutId, exercise_id: exerciseId, set_number: setNumber, completed: false };
      if (pending) {
        const key = `${workoutId}:${exerciseId}:${setNumber}`;
        const id = pending.get(key) ?? crypto.randomUUID();
        pending.set(key, id);
        keys.set(id, key);
        rows.push({ ...row, id });
      } else {
        rows.push(row);
      }
    }
  }

  if (rows.length === 0) return { data: [], error: null };

  const select = '*, exercise:exercises!exercise_id(*)';
  const insert = (batch: typeof rows) => supabase.from('sets').insert(batch).select(select);
  let { data, error } = await insert(rows);
  if (pending && error?.code === '23505') {
    // Some or all of this tap may already be saved. Never overwrite a set
    // logged on another phone, even if the retry now asks for a larger group.
    const read = await supabase.from('sets').select(select)
      .eq('workout_id', workoutId).in('id', [...keys.keys()]);
    if (read.error) return { data: [], error: read.error };
    const found = new Map((read.data ?? []).map(row => [row.id, row]));
    const missing = rows.filter(row => !found.has(row.id));
    if (missing.length === rows.length) return { data: [], error };
    if (missing.length > 0) {
      const extra = await insert(missing);
      if (extra.error) return { data: [], error: extra.error };
      for (const row of extra.data ?? []) found.set(row.id, row);
    }
    data = rows.map(row => found.get(row.id));
    if (data.some((row, i) => row?.exercise_id !== rows[i].exercise_id)) return { data: [], error };
    error = null;
  }
  if (pending && !error) {
    for (const [id, key] of keys) if (pending.get(key) === id) pending.delete(key);
  }
  return { data: (data ?? []) as WorkoutSet[], error };
}

/**
 * Deletes only sets still uncompleted on the server and reconciles any ids
 * absent from the delete response (already removed by an earlier lost-answer
 * attempt vs logged meanwhile). Returns the ids confirmed gone.
 */
export async function deleteUncompletedSetsSafely(
  setIds: string[],
  errorMessage: string,
): Promise<string[]> {
  if (setIds.length === 0) return [];

  const { data: deletedRows, error: deleteError } = await supabase
    .from('sets')
    .delete()
    .eq('completed', false)
    .in('id', setIds)
    .select('id');
  if (deleteError) throw new Error(errorMessage);

  const deletedIds = (deletedRows ?? []).map((row) => row.id);
  // A set not deleted was logged meanwhile, or an earlier attempt whose
  // answer was lost already deleted it. Only a set that is gone leaves.
  const missing = setIds.filter((id) => !deletedIds.includes(id));
  if (missing.length > 0) {
    const { data: still, error: readError } = await supabase
      .from('sets')
      .select('id, completed')
      .in('id', missing);
    if (!readError && still) {
      const present = new Set(still.map((row) => row.id));
      deletedIds.push(...missing.filter((id) => !present.has(id)));
    }
  }

  return deletedIds;
}

// Sends a split day's exercise read now, so it can run beside the earlier
// steps of a start. Awaiting the result still sees its data, error or throw;
// the handler only keeps a read nobody awaits (a resumed workout, a failed
// check) from reporting an unhandled rejection.
export function readSplitDayExercises(splitDayId: string) {
  const read = Promise.resolve().then(() => supabase
    .from('split_exercises')
    .select('*, exercise:exercises(*)')
    .eq('split_day_id', splitDayId)
    .order('exercise_order'));
  read.catch(() => {});
  return read;
}

// Same fire-early helper for a flexible template so it overlaps the resume check.
export function readFlexTemplate(userId: string, label: string) {
  const read = Promise.resolve().then(() => supabase
    .from('flex_day_templates')
    .select('items')
    .eq('user_id', userId)
    .eq('label', label)
    .maybeSingle());
  read.catch(() => {});
  return read;
}

// Automatic recovery must never cascade-delete a set, note or plan that
// another phone saved after the earlier read. A missing reply is not consent
// to try a broader delete.
export async function discardStartedWorkout(workoutId: string, splitDayId: string | null): Promise<boolean> {
  const { data, error } = await supabase.rpc('discard_empty_workout', {
    p_workout_id: workoutId, p_split_day_id: splitDayId,
  });
  if (error || typeof data !== 'boolean') throw new Error(START_WORKOUT_ERROR);
  return data;
}

// A lost response leaves either a whole usable plan, or a genuinely empty
// start. Never guess whether an older empty plan needs its sets rebuilt.
export async function startPlannedWorkout(workoutId: string, label: string, items: FlexiblePlanItem[]) {
  if (!items.length) {
    const { plan, error } = await insertDayPlan({ workout_id: workoutId, day_label: label, items });
    if (!error && plan?.workout_id === workoutId) return { plan, sets: [] as WorkoutSet[] };
  } else {
    const { data, error } = await supabase.rpc('start_planned_workout', {
      p_workout_id: workoutId, p_day_label: label, p_items: items,
    });
    if (!error && data?.plan?.workout_id === workoutId && Array.isArray(data.sets)) {
      const plan = toDayPlan(data.plan);
      if (deepEqual(plan.items, normalizeFlexiblePlanItems(items))) return { plan, sets: data.sets as WorkoutSet[] };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pure plan-item transformations shared by live-session and history mutations
// ---------------------------------------------------------------------------

export function buildAddedExercisePlanItems(
  items: FlexiblePlanItem[],
  exercise: Pick<Exercise, 'id' | 'name'>,
  defaultTargetSets: number,
): { existing: FlexiblePlanItem | undefined; nextItems: FlexiblePlanItem[] } {
  const existing = items.find((item) => item.exercise_id === exercise.id);

  const nextItems = existing
    ? items.map((item) => (
        // Adding a removed movement again is a choice, not a swap.
        item.exercise_id === exercise.id
          ? {
              ...withoutSessionMarks(item),
              hidden: false,
              exercise_name: exerciseName(exercise),
              ...(defaultTargetSets === 1 ? { target_sets: item.target_sets ?? 1 } : {}),
            }
          : item
      ))
    : [
        ...items,
        {
          exercise_id: exercise.id,
          exercise_name: exerciseName(exercise),
          order: items.length,
          target_sets: defaultTargetSets,
          target_reps_min: 8,
          target_reps_max: 12,
          notes: null,
          hidden: false,
          superset_group_id: null,
        },
      ];

  const ordered = nextItems
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({ ...item, order: index }));

  return { existing, nextItems: ordered };
}

export function buildAddedSupersetPlanItems(
  planItems: FlexiblePlanItem[],
  baseExerciseId: string,
  partner: Pick<Exercise, 'id' | 'name'>,
  defaultTargetSets: number,
): { nextItems: FlexiblePlanItem[]; partnerItem: FlexiblePlanItem } | null {
  if (planItems.some((item) => !item.hidden && item.exercise_id === partner.id)) return null;
  // A removed copy of the partner gives way; left in, it would hide the new one.
  const items = planItems.filter((item) => item.exercise_id !== partner.id);

  const baseIndex = items.findIndex((item) => !item.hidden && item.exercise_id === baseExerciseId);
  if (baseIndex < 0) return null;

  const baseItem = items[baseIndex];
  if (baseItem.superset_group_id) {
    const members = items.filter((item) => !item.hidden && item.superset_group_id === baseItem.superset_group_id);
    if (members.length >= 2) return null;
  }

  const groupId = baseItem.superset_group_id || createSupersetGroupId();
  const nextItems = items.map((item) => (
    item.exercise_id === baseExerciseId
      ? { ...item, superset_group_id: groupId }
      : item
  ));

  const partnerItem: FlexiblePlanItem = {
    exercise_id: partner.id,
    exercise_name: exerciseName(partner),
    order: (baseItem.order ?? baseIndex) + 1,
    target_sets: defaultTargetSets === 1
      ? normalizeTargetSets(baseItem.target_sets ?? 1)
      : (baseItem.target_sets ?? defaultTargetSets),
    target_reps_min: baseItem.target_reps_min ?? 8,
    target_reps_max: baseItem.target_reps_max ?? 12,
    notes: null,
    hidden: false,
    superset_group_id: groupId,
  };

  nextItems.splice(baseIndex + 1, 0, partnerItem);
  const normalizedItems = nextItems
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({ ...item, order: index }));

  return { nextItems: normalizedItems, partnerItem };
}

export function buildClearedSupersetPlanItems(
  items: FlexiblePlanItem[],
  exerciseId: string,
): FlexiblePlanItem[] | null {
  const target = items.find((item) => item.exercise_id === exerciseId);
  if (!target?.superset_group_id) return null;

  return items.map((item) => (
    item.superset_group_id === target.superset_group_id
      ? { ...item, superset_group_id: null }
      : item
  ));
}

export function buildRemovedExercisePlanItems(
  items: FlexiblePlanItem[],
  exerciseId: string,
): FlexiblePlanItem[] {
  const removing = items.find((item) => item.exercise_id === exerciseId);
  const removingGroupId = removing?.superset_group_id || null;

  return items.map((item) => {
    if (item.exercise_id === exerciseId) {
      return { ...item, hidden: true, superset_group_id: null };
    }
    if (removingGroupId && item.superset_group_id === removingGroupId) {
      return { ...item, superset_group_id: null };
    }
    return item;
  });
}

// ---------------------------------------------------------------------------
// Shared (workoutId, ...) mutation helpers unifying live & history pairs
// ---------------------------------------------------------------------------

export interface CurrentWorkoutStoreAccess {
  getCurrentWorkout: () => Workout | null;
  patchCurrentWorkout: (updater: (current: Workout) => Workout) => void;
  setCurrentWorkoutDayPlan: (plan: WorkoutDayPlan) => void;
  setSessionState: (patch: { currentWorkout?: Workout; currentWorkoutDayPlan?: WorkoutDayPlan }) => void;
}

export async function updateDayPlanItemsRow(
  planId: string,
  items: FlexiblePlanItem[],
  errorMessage: string,
  logContext: string,
): Promise<WorkoutDayPlan> {
  const { data: updatedPlan, error: planError } = await supabase
    .from('workout_day_plans')
    .update({ items })
    .eq('id', planId)
    .select('id, workout_id, day_label, items')
    .single();

  if (planError || !updatedPlan) {
    if (planError) console.error(logContext, planError);
    throw new Error(errorMessage);
  }

  return toDayPlan(updatedPlan);
}

// A double tap must join the pending add, before either caller can allocate
// the same set number. Live workout and History additions share this guard.
const workoutSetAddFlight = createKeyedSingleFlight<WorkoutSet | null>();

function workoutSetAddKey(workoutId: string, exerciseId: string): string {
  return JSON.stringify([getAccountScopeGeneration(), workoutId, exerciseId]);
}

export type SetLog = Pick<WorkoutSet, 'weight' | 'reps' | 'rpe' | 'completed' | 'completed_at'>;

/**
 * Shared single-set append for both `addWorkoutSet` (live) and `addSetToWorkout`
 * (history). Patches `currentWorkout` whenever `workoutId === currentWorkout?.id`.
 */
export async function addSingleSetForWorkout(
  workoutId: string,
  exerciseId: string,
  options: {
    isAccountCurrent: () => boolean;
    access: CurrentWorkoutStoreAccess;
    /** When provided (live session), derives next set number in memory without an extra SELECT. */
    knownSets?: WorkoutSet[];
    /** History can insert the recorded set in one write, without a blank row first. */
    log?: SetLog;
    /** One identity per + or open History form, shared by its retries. */
    additionId?: string;
    errorLog: string;
  },
): Promise<WorkoutSet | null> {
  const { isAccountCurrent, access, knownSets, log, additionId, errorLog } = options;

  return workoutSetAddFlight.run(workoutSetAddKey(workoutId, exerciseId), async () => {
    let nextSetNumber: number;
    if (knownSets) {
      const existingSets = knownSets.filter((set) => set.exercise_id === exerciseId);
      nextSetNumber = existingSets.length > 0
        ? Math.max(...existingSets.map((set) => set.set_number)) + 1
        : 1;
    } else {
      const { data: existingSets, error: fetchError } = await supabase
        .from('sets')
        .select('set_number')
        .eq('workout_id', workoutId)
        .eq('exercise_id', exerciseId)
        .order('set_number', { ascending: true });

      if (fetchError) {
        console.error('Error fetching existing sets:', fetchError);
        return null;
      }

      nextSetNumber = existingSets && existingSets.length > 0
        ? Math.max(...existingSets.map((set) => Number(set.set_number) || 0)) + 1
        : 1;
    }

    if (!isAccountCurrent()) return null;
    const inserted = await supabase
      .from('sets')
      .insert({
        ...(additionId && { id: additionId }),
        workout_id: workoutId,
        exercise_id: exerciseId,
        set_number: nextSetNumber,
        completed: log?.completed ?? false,
        ...(log && { weight: log.weight, reps: log.reps, rpe: log.rpe, completed_at: log.completed_at }),
      })
      .select('*, exercise:exercises!exercise_id(*)')
      .single();

    // A retry can find its own row already saved. Read it back rather than
    // overwriting its number or any figures logged since the original tap.
    const { data: createdSet, error } = inserted.error?.code === '23505' && additionId && isAccountCurrent()
      ? await supabase.from('sets').select('*, exercise:exercises!exercise_id(*)')
        .eq('id', additionId).eq('workout_id', workoutId).eq('exercise_id', exerciseId).single()
      : inserted;

    if (error || !createdSet) {
      if (error) console.error(errorLog, error);
      return null;
    }

    const latestWorkout = access.getCurrentWorkout();
    if (!isAccountCurrent()) return knownSets ? null : (createdSet as WorkoutSet);

    // A concurrent workout read may already contain the inserted row.
    // Keep that row (and any later logged values) instead of duplicating it.
    if (latestWorkout && latestWorkout.id === workoutId && !latestWorkout.sets.some((row) => row.id === createdSet.id)) {
      access.patchCurrentWorkout((current) => ({
        ...current,
        sets: [...current.sets, createdSet as WorkoutSet],
      }));
    }

    return createdSet as WorkoutSet;
  });
}

/**
 * Shared exercise addition for both `addSessionExercise` (live, 3 placeholder
 * sets) and `addExerciseToWorkout` (history, 1 set).
 */
export async function addExerciseForWorkout(
  workoutId: string,
  exercise: Exercise,
  options:
    | {
        mode: 'session';
        isAccountCurrent: () => boolean;
        access: CurrentWorkoutStoreAccess;
        plan: WorkoutDayPlan;
        knownSets: WorkoutSet[];
      }
    | {
        mode: 'history';
        addSet: (workoutId: string, exerciseId: string) => Promise<WorkoutSet | null>;
        ensurePlan: (workoutId: string) => Promise<WorkoutDayPlan | null>;
        savePlanItems: (workoutId: string, items: FlexiblePlanItem[], plan: WorkoutDayPlan) => Promise<WorkoutDayPlan | null>;
      },
): Promise<WorkoutSet | null> {
  if (options.mode === 'history') {
    const createdSet = await options.addSet(workoutId, exercise.id);
    if (!createdSet) return null;

    const plan = await options.ensurePlan(workoutId);
    if (!plan) return createdSet;

    const { nextItems } = buildAddedExercisePlanItems(plan.items, exercise, 1);
    await options.savePlanItems(workoutId, nextItems, plan);
    return createdSet;
  }

  const { isAccountCurrent, access, plan, knownSets } = options;
  const { existing, nextItems } = buildAddedExercisePlanItems(plan.items, exercise, 3);
  const updatedPlan = await updateDayPlanItemsRow(
    plan.id,
    nextItems,
    'Could not add the exercise. Try again.',
    'Error adding a movement to the workout:',
  );

  const existingSetsCount = knownSets.filter((set) => set.exercise_id === exercise.id).length;
  if (existingSetsCount === 0) {
    const targetSets = normalizeTargetSets(existing?.target_sets ?? 3);
    const { data: createdSets, error: setsError } = await insertPlaceholderSets(
      workoutId,
      [{ exerciseId: exercise.id, from: 1, to: targetSets }],
    );

    if (setsError) {
      console.error("Error creating the added movement's sets:", setsError);
      throw new Error('Could not add the exercise sets. Try again.');
    }

    // Merge instead of refetching so a set logged meanwhile stays logged.
    if (isAccountCurrent() && access.getCurrentWorkout()?.id === workoutId) {
      access.patchCurrentWorkout((latest) => ({
        ...latest,
        sets: [...latest.sets, ...createdSets],
      }));
    }
  }

  if (isAccountCurrent() && access.getCurrentWorkout()?.id === workoutId) {
    access.setCurrentWorkoutDayPlan(updatedPlan);
  }
  return null;
}

/**
 * Shared superset pairing for both `addFlexibleSuperset` (live) and
 * `addSupersetToWorkout` (history). Uses `insertPlaceholderSets` in both paths
 * and patches `currentWorkout` when `workoutId === currentWorkout?.id`.
 */
export async function addSupersetForWorkout(
  workoutId: string,
  baseExerciseId: string,
  partner: Exercise,
  options: {
    isAccountCurrent: () => boolean;
    access: CurrentWorkoutStoreAccess;
    plan: WorkoutDayPlan;
    defaultTargetSets: number;
    savePlanItems: (nextItems: FlexiblePlanItem[], plan: WorkoutDayPlan) => Promise<WorkoutDayPlan | null>;
    deferPlanStateUpdate?: boolean;
    knownSets?: WorkoutSet[];
  },
): Promise<void> {
  const {
    isAccountCurrent,
    access,
    plan,
    defaultTargetSets,
    savePlanItems,
    deferPlanStateUpdate,
    knownSets,
  } = options;

  const built = buildAddedSupersetPlanItems(plan.items, baseExerciseId, partner, defaultTargetSets);
  if (!built) return;

  const updatedPlan = await savePlanItems(built.nextItems, plan);

  // A partner removed earlier keeps its finished sets; adding sets 1..N again
  // would duplicate their numbers, so it keeps what it has.
  let partnerHasSets: boolean;
  if (knownSets) {
    partnerHasSets = knownSets.some((set) => set.exercise_id === partner.id);
  } else {
    const { data: existingSets, error: existingError } = await supabase
      .from('sets')
      .select('id')
      .eq('workout_id', workoutId)
      .eq('exercise_id', partner.id);

    if (existingError) {
      console.error('Error checking partner exercise sets:', existingError);
      throw new Error('Could not load the superset sets. Try again.');
    }

    partnerHasSets = (existingSets || []).length > 0;
  }

  if (!partnerHasSets) {
    const targetSets = normalizeTargetSets(built.partnerItem.target_sets);
    const { data: createdSets, error: setsError } = await insertPlaceholderSets(
      workoutId,
      [{ exerciseId: partner.id, from: 1, to: targetSets }],
    );

    if (setsError) {
      console.error('Error creating superset sets:', setsError);
      throw new Error('Could not add the superset sets. Try again.');
    }

    if (createdSets.length > 0 && isAccountCurrent() && access.getCurrentWorkout()?.id === workoutId) {
      // Merge instead of refetching so a set logged meanwhile stays logged.
      access.patchCurrentWorkout((latest) => ({
        ...latest,
        sets: [...latest.sets, ...createdSets],
      }));
    }
  }

  if (deferPlanStateUpdate && updatedPlan && isAccountCurrent() && access.getCurrentWorkout()?.id === workoutId) {
    access.setCurrentWorkoutDayPlan(updatedPlan);
  }
}

/**
 * Shared superset unlink for both `clearFlexibleSuperset` (live) and
 * `clearWorkoutSuperset` (history).
 */
export async function clearSupersetForWorkout(
  workoutId: string,
  exerciseId: string,
  options: {
    plan: WorkoutDayPlan;
    savePlanItems: (workoutId: string, nextItems: FlexiblePlanItem[], plan: WorkoutDayPlan) => Promise<void>;
  },
): Promise<void> {
  const nextItems = buildClearedSupersetPlanItems(options.plan.items, exerciseId);
  if (!nextItems) return;
  await options.savePlanItems(workoutId, nextItems, options.plan);
}

/**
 * Shared exercise removal for both `removeSessionExercise` (live, keeps logged
 * sets) and `removeExerciseFromWorkout` (history, deletes all sets of the
 * movement). Patches `currentWorkout` whenever `workoutId === currentWorkout?.id`.
 */
export async function removeExerciseForWorkout(
  workoutId: string,
  exerciseId: string,
  options:
    | {
        mode: 'session';
        isAccountCurrent: () => boolean;
        access: CurrentWorkoutStoreAccess;
        plan: WorkoutDayPlan;
        knownSets: WorkoutSet[];
      }
    | {
        mode: 'history';
        isAccountCurrent: () => boolean;
        access: CurrentWorkoutStoreAccess;
        fetchPlan: (workoutId: string) => Promise<WorkoutDayPlan | null>;
        savePlanItems: (workoutId: string, items: FlexiblePlanItem[], plan: WorkoutDayPlan) => Promise<WorkoutDayPlan | null>;
      },
): Promise<void> {
  if (options.mode === 'session') {
    const { isAccountCurrent, access, plan, knownSets } = options;
    const nextItems = buildRemovedExercisePlanItems(plan.items, exerciseId);
    const updatedPlan = await updateDayPlanItemsRow(
      plan.id,
      nextItems,
      'Could not remove the exercise. Try again.',
      'Error removing a movement from the workout:',
    );

    const uncompletedSetIds = knownSets
      .filter((set) => set.exercise_id === exerciseId && !set.completed)
      .map((set) => set.id);

    const deletedIds = await deleteUncompletedSetsSafely(
      uncompletedSetIds,
      'Could not remove the exercise sets. Try again.',
    );

    const latest = access.getCurrentWorkout();
    if (isAccountCurrent() && latest?.id === workoutId) {
      const deletedSet = deletedIds.length > 0 ? new Set(deletedIds) : null;
      access.setSessionState({
        ...(deletedSet ? { currentWorkout: { ...latest, sets: latest.sets.filter((set) => !deletedSet.has(set.id)) } } : {}),
        currentWorkoutDayPlan: updatedPlan,
      });
    }
    return;
  }

  const { isAccountCurrent, access, fetchPlan, savePlanItems } = options;
  const startingWorkout = access.getCurrentWorkout();
  const requestedIds = startingWorkout?.id === workoutId
    ? startingWorkout.sets.filter((row) => row.exercise_id === exerciseId).map((row) => row.id)
    : [];

  const { data: deletedRows, error } = await supabase
    .from('sets')
    .delete()
    .eq('workout_id', workoutId)
    .eq('exercise_id', exerciseId)
    .select('id');

  if (error) {
    console.error('Error removing exercise from workout:', error);
    throw new Error('Could not save that change.');
  }

  const current = access.getCurrentWorkout();
  const deletedIds = new Set([...requestedIds, ...(deletedRows ?? []).map((row) => row.id)]);
  if (isAccountCurrent() && current?.id === workoutId && deletedIds.size > 0) {
    // Include already-absent requested ids, but preserve new sets that
    // arrived after deletion and are outside both the request and response.
    access.patchCurrentWorkout((latest) => ({
      ...latest,
      sets: latest.sets.filter((row) => !deletedIds.has(row.id)),
    }));
  }
  if (!isAccountCurrent()) return;

  const plan = await fetchPlan(workoutId);
  if (plan) {
    const nextItems = buildRemovedExercisePlanItems(plan.items, exerciseId);
    await savePlanItems(workoutId, nextItems, plan);
  }
}
