import type { StoreApi } from 'zustand';
import { format } from 'date-fns';
import { supabase } from '@/lib/supabase';
import { getSessionUserId } from '@/lib/sessionUser';
import { captureAccountScope, getAccountScopeGeneration } from '@/lib/accountScope';
import { createKeyedSingleFlight } from '@/lib/singleFlight';
import type { FinishedRun } from '@/lib/runTracker';
import { canResumeWorkout, isAbandonedSplitStart, uniqueWorkoutMovements } from '@/lib/workoutSessions';
import { runSaveWithRetry, saveWorkoutSet } from '@/lib/saveWorkoutSet';
import { trackWorkoutSetSave, waitForWorkoutSetSaves } from '@/lib/workoutFinish';
import { forgetSet, keepSet } from '@/lib/keptSets';
import { computeWeeklyVolume, trainingWeekRange, type WeeklyVolumeWorkoutRow } from '@/lib/weeklyVolume';
import { planSetCountChange } from '@/lib/workoutPlanOps';
import { planExerciseSubstitution } from '@/lib/exerciseSubstitution';
import { getExerciseLibrary } from '@/lib/exerciseLibrary';
import { invalidateMovementHistoryCache } from '@/lib/movementHistory';
import { invalidatePreviousMovementNotesCache } from '@/lib/previousSetTargets';
import { CLEARED_WHOOP_STATS, whoopStatsFor } from '@/lib/workoutWhoop';
import * as activityDb from '@/lib/activityDb';
import {
  START_WORKOUT_ERROR,
  WORKOUT_WITH_SETS_AND_PLAN_SELECT,
  WORKOUT_WITH_SETS_SELECT,
  addExerciseForWorkout,
  addSingleSetForWorkout,
  addSupersetForWorkout,
  buildDayPlanItems,
  clearSupersetForWorkout,
  deepEqual,
  deleteUncompletedSetsSafely,
  discardStartedWorkout,
  extractEmbeddedDayPlan,
  insertDayPlan,
  insertPlaceholderSets,
  normalizeFlexiblePlanItems,
  normalizeTargetSets,
  normalizeWorkoutPlanItems,
  readFlexTemplate,
  readSplitDayExercises,
  removeExerciseForWorkout,
  resolveWorkoutCompletedAt,
  toDayPlan,
  updateDayPlanItemsRow,
  type CurrentWorkoutStoreAccess,
  type PlaceholderSetSpec,
  type SetLog,
} from '@/lib/workoutMutations';
import type {
  ActivitySegment,
  ActivitySession,
  ActivitySessionInput,
  Exercise,
  FlexiblePlanItem,
  MuscleVolume,
  Workout,
  WorkoutDayPlan,
  WorkoutSet,
} from '@/types';
import type { AppState, HydrationPart } from '@/stores/appStore';

// Moves when an action that writes the live workout or its day plan starts,
// and again when it settles. A read that overlapped such a write may hold the
// rows from before it (a logged set as unlogged, a finished workout as
// active), so fetchCurrentWorkout and fetchCurrentWorkoutDayPlan drop their
// result when this moved while they ran. The store already holds the newer
// state, and the next screen mount reads again.
let workoutMutationSeq = 0;

/** How long a set may save before it says so. */
export const SET_SAVE_SLOW_MS = 2_000;

/**
 * A logged set the server is not known to have. Either its save is slow (the
 * set still shows as logged), or it failed (the set is unlogged again, and
 * these are the numbers and the time to try again with).
 */
export type UnsavedSet = SetLog & { failed: boolean };

// Sets shown as logged while their save is on its way, by set id. `saved` is
// the row as the server last confirmed it, `shown` what the app shows in its
// place. One set is written once at a time, so its latest tap lands last.
type SetSave = {
  saved: SetLog;
  shown: SetLog;
  turn: number;
  writing: Promise<unknown>;
  latest: Promise<void>;
  slow?: ReturnType<typeof setTimeout>;
};
const setSaves = new Map<string, SetSave>();
// A failed + can mean only its reply was lost. Keep that set's identity
// until the save is confirmed or a later workout read shows it.
const pendingLiveAdds = new Map<string, string>();

/** Whether a logged set is still on its way to the server. */
export const isSetSaving = (setId: string): boolean => setSaves.has(setId);

const setLogOf = ({ weight, reps, rpe, completed, completed_at }: SetLog): SetLog => ({ weight, reps, rpe, completed, completed_at });

/** Rows read while a set is saving may predate it: what was logged stays shown. */
function keepPendingSets(workout: Workout): Workout {
  if (setSaves.size === 0) return workout;
  return { ...workout, sets: workout.sets.map((row) => ({ ...row, ...setSaves.get(row.id)?.shown })) };
}

/** A set that failed to save has its numbers only here: they would go with its row. */
function refuseUnsavedSets({ currentWorkout, unsavedSets }: AppState, exerciseIds: string[], doing: string) {
  if (currentWorkout?.sets.some((row) => !row.completed && unsavedSets[row.id]?.failed && exerciseIds.includes(row.exercise_id))) {
    throw new Error(`The set could not save. Retry it before ${doing}.`);
  }
}

/** A live workout as read from the server, with its day plan. */
function readLiveWorkout(row: unknown) {
  const read = extractEmbeddedDayPlan(row);
  return { ...read, workout: keepPendingSets(read.workout) };
}

const currentWorkoutFlight = createKeyedSingleFlight<void>();
const workoutDayPlanFlight = createKeyedSingleFlight<void>();
// Every Start route shares one attempt for this account. A rejected attempt
// releases the gate, so the next tap can retry normally.
const workoutStartFlight = createKeyedSingleFlight<Workout | null>();

/**
 * The current workout write sequence. A value saved before a read and compared
 * later tells whether any workout was started, logged, finished or deleted in
 * between (Today uses it to know whether a remembered "done today" still holds).
 */
export function getWorkoutWriteSeq() {
  return workoutMutationSeq;
}

export function resetWorkoutSlice() {
  workoutMutationSeq += 1;
  setSaves.clear();
  pendingLiveAdds.clear();
}

function writesWorkout<Args extends unknown[], Result>(action: (...args: Args) => Promise<Result>) {
  return async (...args: Args): Promise<Result> => {
    workoutMutationSeq += 1;
    try {
      return await action(...args);
    } finally {
      workoutMutationSeq += 1;
      invalidateMovementHistoryCache();
    }
  };
}

/** Whether two plans hold the same movements in the same order, with the same marks. */
const isSamePlan = (a: readonly FlexiblePlanItem[], b: readonly FlexiblePlanItem[]) => {
  const shape = (items: readonly FlexiblePlanItem[]) => items.map((item) => [item.exercise_id, Boolean(item.hidden), Boolean(item.skipped), item.superset_group_id ?? null]);
  return JSON.stringify(shape(a)) === JSON.stringify(shape(b));
};

/**
 * Only the latest call may write: `isLatest` tells a call whether a newer one
 * has started since. A call that was overtaken then waits for the newer one,
 * so whoever awaited it still sees fresh data.
 */
function latestWins(action: (isLatest: () => boolean) => Promise<void>): () => Promise<void> {
  let request = 0;
  let latest: Promise<void> = Promise.resolve();
  return () => {
    const mine = ++request;
    const run = action(() => mine === request).then(async () => {
      if (mine !== request) await latest.catch(() => {});
    });
    latest = run;
    return run;
  };
}

function startsWorkout<Args extends unknown[]>(action: (...args: Args) => Promise<Workout | null>, flexible = false) {
  const write = writesWorkout(action);
  return async (...args: Args): Promise<Workout | null> => {
    const isCurrentAccount = captureAccountScope();
    const workout = await workoutStartFlight.run(String(getAccountScopeGeneration()), () => write(...args));
    if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
    // Flexible Start has always asked the person to finish a program session
    // first. Preserve that result when it joins a program Start in flight.
    return flexible && workout?.split_day_id != null ? null : workout;
  };
}

function tracksSetSave(
  get: StoreApi<AppState>['getState'],
  action: WorkoutSlice['logSet'],
): WorkoutSlice['logSet'] {
  return (...args) => {
    const workoutId = get().currentWorkout?.id;
    const save = action(...args);
    return workoutId ? trackWorkoutSetSave(workoutId, save) : save;
  };
}

/**
 * The live workout with its own session plan, which adding or removing a
 * movement edits. A planned session gets one from its program day the first
 * time it needs it, as a swap does; a flexible session always has one. Both
 * are null when there is no open workout or no plan for it.
 */
async function liveSessionPlan(
  get: StoreApi<AppState>['getState'],
): Promise<{ currentWorkout: Workout | null; currentWorkoutDayPlan: WorkoutDayPlan | null }> {
  const none = { currentWorkout: null, currentWorkoutDayPlan: null };
  const { currentWorkout, currentWorkoutDayPlan } = get();
  if (!currentWorkout || currentWorkout.completed) return none;
  if (currentWorkoutDayPlan?.workout_id === currentWorkout.id) return { currentWorkout, currentWorkoutDayPlan };
  if (currentWorkout.split_day_id === null) return none;
  const plan = await get().ensureWorkoutDayPlan(currentWorkout.id);
  const latest = get().currentWorkout;
  if (!plan || latest?.id !== currentWorkout.id || latest.completed) return none;
  return { currentWorkout: latest, currentWorkoutDayPlan: plan };
}

export interface WorkoutSlice {
  currentWorkout: Workout | null;
  currentWorkoutDayPlan: WorkoutDayPlan | null;
  /** Logged sets whose save is slow or failed, by set id. */
  unsavedSets: Record<string, UnsavedSet | undefined>;
  weeklyVolume: MuscleVolume[];
  /** Monday 'yyyy-MM-dd' week key the last successful `weeklyVolume` read belongs to. */
  weeklyVolumeWeekKey: string | null;
  historyRevision: number;
  /** Successful reads (including an empty result), independent of the other
   * account data. Failed refreshes keep the last successful values. */
  workoutLoadedForUserId: string | null;

  // Workout actions
  /**
   * Starts a program day. `items` is the day as changed before starting (order,
   * swaps, skips, additions): saved as this workout's own plan, never the program's.
   */
  startWorkout: (splitDayId: string, items?: FlexiblePlanItem[], onCreated?: (id: string) => void) => Promise<Workout | null>;
  startFlexibleWorkout: (dayLabel: string, templateLabel?: string | null) => Promise<Workout | null>;
  fetchCurrentWorkout: () => Promise<void>;
  fetchCurrentWorkoutDayPlan: (workoutId?: string) => Promise<void>;
  /** Swaps a movement's unfinished sets to another exercise for this session only. */
  substituteWorkoutExercise: (exerciseId: string, replacement: Exercise) => Promise<void>;
  /** Returns a swapped movement to the exercise it replaced. */
  switchBackWorkoutExercise: (exerciseId: string) => Promise<void>;
  addWorkoutSet: (exerciseId: string) => Promise<void>;
  removeLastUncompletedSet: (exerciseId: string) => Promise<void>;
  /**
   * Shows the set as logged at once and saves behind it. Resolves once the set
   * is saved; rejects when it is not, with the last saved numbers put back.
   */
  logSet: (setId: string, weight: number, reps: number, rpe?: number) => Promise<void>;
  updateSet: (setId: string, updates: Partial<WorkoutSet>) => Promise<void>;
  completeWorkout: () => Promise<void>;
  fetchWorkoutsByMonth: (month: Date) => Promise<Workout[]>;
  fetchWorkoutById: (workoutId: string) => Promise<Workout | null>;
  deleteWorkout: (workoutId: string) => Promise<void>;
  addSetToWorkout: (workoutId: string, exerciseId: string, log?: SetLog, additionId?: string) => Promise<WorkoutSet | null>;
  removeSetFromWorkout: (workoutId: string, exerciseId: string, setId: string) => Promise<void>;
  addExerciseToWorkout: (workoutId: string, exercise: Exercise) => Promise<WorkoutSet | null>;
  removeExerciseFromWorkout: (workoutId: string, exerciseId: string) => Promise<void>;
  syncWorkoutCompletion: (workoutId: string) => Promise<{ totalSets: number; completedSets: number; completed: boolean }>;
  updateWorkoutNotes: (workoutId: string, notes: string | null) => Promise<void>;
  fetchWorkoutDayPlanByWorkoutId: (workoutId: string, options?: { throwOnError?: boolean }) => Promise<WorkoutDayPlan | null>;
  ensureWorkoutDayPlan: (workoutId: string, fallbackLabel?: string) => Promise<WorkoutDayPlan | null>;
  updateWorkoutDayPlanItems: (workoutId: string, items: FlexiblePlanItem[], preloadedPlan?: WorkoutDayPlan) => Promise<WorkoutDayPlan | null>;
  addSupersetToWorkout: (workoutId: string, baseExerciseId: string, partner: Exercise) => Promise<void>;
  clearWorkoutSuperset: (workoutId: string, exerciseId: string) => Promise<void>;
  reorderWorkoutExercises: (workoutId: string, exerciseIds: string[]) => Promise<void>;
  /** Skips a movement for this session only, or brings it back; the program is untouched. */
  skipWorkoutExercise: (workoutId: string, exerciseId: string, skipped: boolean) => Promise<void>;
  /** Deletes the unlogged sets of these movements (skipped ones, once the workout is finished). */
  removeUnloggedSets: (workoutId: string, exerciseIds: string[]) => Promise<void>;

  // Flexible live session actions
  setFlexibleWorkoutLabel: (label: string) => Promise<void>;
  /**
   * Adds a movement with three sets to the live workout, flexible or planned;
   * a planned session's program is untouched.
   */
  addSessionExercise: (exercise: Exercise) => Promise<void>;
  addFlexibleSuperset: (baseExerciseId: string, partner: Exercise) => Promise<void>;
  clearFlexibleSuperset: (exerciseId: string) => Promise<void>;
  updateFlexibleExerciseMeta: (exerciseId: string, updates: Partial<FlexiblePlanItem>) => Promise<void>;
  /** Takes a movement out of the live workout (its logged sets stay); the program is untouched. */
  removeSessionExercise: (exerciseId: string) => Promise<void>;

  // Activity & WHOOP workout stats linking
  fetchActivitySessionsByMonth: (month: Date) => Promise<ActivitySession[]>;
  createActivitySession: typeof activityDb.createActivitySession;
  updateActivitySession: (activityId: string, updates: Partial<ActivitySessionInput>) => Promise<ActivitySession | null>;
  deleteActivitySession: (activityId: string) => Promise<void>;
  mergeActivitySessions: (sessions: ActivitySession[]) => Promise<ActivitySession | null>;
  // true when WHOOP-imported segments still reference the session; deleting
  // such a session must tombstone instead so re-sync cannot resurrect it
  hasLinkedWhoopSegments: (sessionId: string) => Promise<boolean>;
  // null means the load failed (or nobody is signed in); [] means no segments.
  fetchActivitySegmentsBySessionIds: (sessionIds: string[]) => Promise<ActivitySegment[] | null>;
  saveTrackedRun: (run: FinishedRun) => Promise<ActivitySession | null>;
  /** Copy a WHOOP record's physiology onto a workout and tombstone the record. */
  attachWhoopToWorkout: (workout: Workout, session: ActivitySession) => Promise<Workout | null>;
  /** Undo that: clear the stats and return the WHOOP record to the activity list. */
  detachWhoopFromWorkout: (workout: Workout) => Promise<Workout | null>;

  // Volume
  calculateWeeklyVolume: () => Promise<void>;
}

export const initialWorkoutData = {
  currentWorkout: null as Workout | null,
  currentWorkoutDayPlan: null as WorkoutDayPlan | null,
  unsavedSets: {} as Record<string, UnsavedSet | undefined>,
  weeklyVolume: [] as MuscleVolume[],
  weeklyVolumeWeekKey: null as string | null,
  historyRevision: 0,
  workoutLoadedForUserId: null as string | null,
};

export function createWorkoutSlice(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  markHydrated: (userId: string, part: HydrationPart) => void,
): WorkoutSlice {
  // An edit may have committed before a later read or renumber failed.
  // Invalidate records after the shared movement cache has been cleared.
  function writesHistory<Args extends unknown[], Result>(action: (...args: Args) => Promise<Result>) {
    const write = writesWorkout(action);
    return async (...args: Args) => {
      const current = captureAccountScope();
      try {
        return await write(...args);
      } finally {
        if (current()) set((state) => ({ historyRevision: state.historyRevision + 1 }));
      }
    };
  }

  const access: CurrentWorkoutStoreAccess = {
    getCurrentWorkout: () => get().currentWorkout,
    getCurrentWorkoutDayPlan: () => get().currentWorkoutDayPlan,
    patchCurrentWorkout: (updater) => {
      const latest = get().currentWorkout;
      if (latest) set({ currentWorkout: updater(latest) });
    },
    setCurrentWorkoutDayPlan: (plan) => set({ currentWorkoutDayPlan: plan }),
    setSessionState: (patch) => set(patch),
  };

  /**
   * What the last swap still has to do on the server: take its old sets out, or
   * (`undoes`) take back what a swap that failed may have saved. When it cannot
   * get through, the next swap or read of the live workout does it first; until
   * then a read leaves out the unlogged `sets` it is taking out.
   */
  let swapCleanup: {
    workoutId: string;
    sets: string[];
    undoes: boolean;
    isAccountCurrent: () => boolean;
    run: () => Promise<boolean>;
    running?: Promise<boolean>;
  } | null = null;
  const withoutSwapped = (workout: Workout): Workout => {
    const leaving = swapCleanup?.workoutId === workout.id ? swapCleanup.sets : [];
    return leaving.length === 0 ? workout
      : { ...workout, sets: workout.sets.filter((entry) => entry.completed || !leaving.includes(entry.id)) };
  };
  const cleanUpSwap = async (): Promise<boolean> => {
    const cleanup = swapCleanup;
    if (!cleanup) return true;
    if (!cleanup.isAccountCurrent()) {
      swapCleanup = null;
      return true;
    }
    cleanup.running ??= cleanup.run().finally(() => { cleanup.running = undefined; });
    const done = await cleanup.running;
    if (done && swapCleanup === cleanup) swapCleanup = null;
    return done;
  };

  /**
   * The plan the live workout is following while it has none of its own: its
   * program day, as the screen shows it. Null when it has one, or when the
   * phone's copy of that day is missing or holds other movements than the workout.
   */
  const programDayPlan = (workoutId: string): Omit<WorkoutDayPlan, 'id'> | null => {
    const { currentWorkout, currentWorkoutDayPlan, activeSplit, splits } = get();
    if (currentWorkout?.id !== workoutId || currentWorkout.completed || !currentWorkout.split_day_id) return null;
    if (currentWorkoutDayPlan?.workout_id === workoutId) return null;
    const day = [activeSplit, ...splits].flatMap((split) => split?.days ?? []).find((entry) => entry.id === currentWorkout.split_day_id);
    const inDay = new Set(day?.exercises.map((entry) => entry.exercise_id));
    const inWorkout = new Set(currentWorkout.sets.map((entry) => entry.exercise_id));
    if (!day || inDay.size === 0 || inDay.size !== inWorkout.size || [...inWorkout].some((id) => !inDay.has(id))) return null;
    return {
      workout_id: workoutId,
      day_label: day.day_name || 'Workout',
      items: normalizeWorkoutPlanItems(buildDayPlanItems(day.exercises, currentWorkout.sets)),
    };
  };

  // Both start buttons can find an interrupted flexible start. A flexible
  // workout needs a plan even when it does not have its first movement yet.
  async function resumeFlexibleWorkout(
    { workout, hasEmbeddedPlan, plan: embeddedPlan }: ReturnType<typeof readLiveWorkout>,
    label: string,
    userId: string,
    isCurrentAccount: () => boolean,
  ): Promise<Workout | null> {
    let plan = hasEmbeddedPlan
      ? embeddedPlan
      : await get().fetchWorkoutDayPlanByWorkoutId(workout.id, { throwOnError: true });
    if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);

    if (!plan) {
      if (!Array.isArray(workout.sets)) throw new Error(START_WORKOUT_ERROR);
      if (!workout.sets.length && !workout.notes?.trim()) {
        // Only an empty row is safe to replace with the requested start.
        const { error } = await supabase.from('workouts').delete()
          .eq('id', workout.id).eq('user_id', userId).eq('completed', false);
        if (error || !isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
        return null;
      }
      plan = await get().ensureWorkoutDayPlan(workout.id, label);
      if (!plan || !isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
    }
    set({ currentWorkout: workout, currentWorkoutDayPlan: plan, workoutLoadedForUserId: userId });
    return workout;
  }

  return {
    ...initialWorkoutData,

    fetchCurrentWorkoutDayPlan: async (workoutId) => {
      const targetWorkoutId = workoutId || get().currentWorkout?.id;
      if (!targetWorkoutId) {
        set({ currentWorkoutDayPlan: null });
        return;
      }

      const readSeq = workoutMutationSeq;
      return workoutDayPlanFlight.run(`${targetWorkoutId}:${readSeq}`, async () => {
        const { data, error } = await supabase
          .from('workout_day_plans')
          .select('id, workout_id, day_label, items')
          .eq('workout_id', targetWorkoutId)
          .maybeSingle();

        if (error) {
          console.error('Error fetching workout day plan:', error);
          return;
        }

        // A plan edit overlapped this read (see workoutMutationSeq).
        if (workoutMutationSeq !== readSeq) return;

        if (!data) {
          set({ currentWorkoutDayPlan: null });
          return;
        }

        set({ currentWorkoutDayPlan: toDayPlan(data) });
      });
    },

    startWorkout: startsWorkout(async (splitDayId, items, onCreated) => {
      const isCurrentAccount = captureAccountScope();
      const changed = items?.length ? normalizeWorkoutPlanItems(uniqueWorkoutMovements(items)) : null;
      const userId = await getSessionUserId();
      if (!userId || !isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);

      // The day's exercises depend only on the day, so they load while the
      // resume check runs. A resumed workout ignores them.
      const splitExercisesRead = changed ? null : readSplitDayExercises(splitDayId);

      // Resume the latest in-progress workout even if it started before midnight.
      const { data: existing, error: existingError } = await supabase
        .from('workouts')
        .select(WORKOUT_WITH_SETS_AND_PLAN_SELECT)
        .eq('user_id', userId)
        .eq('completed', false)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingError) {
        console.error('Error checking existing workout:', existingError);
        throw new Error(START_WORKOUT_ERROR);
      }
      if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);

      if (existing && canResumeWorkout(existing as Workout)) {
        const live = readLiveWorkout(existing);
        if (live.workout.split_day_id === null) {
          const resumed = await resumeFlexibleWorkout(live, 'Flexible workout', userId, isCurrentAccount);
          if (resumed) return resumed;
        } else if (isAbandonedSplitStart(live.workout)) {
          // An earlier start saved the workout but never added its sets.
          await discardStartedWorkout(live.workout.id);
        } else {
          set({ currentWorkout: live.workout, currentWorkoutDayPlan: live.plan, workoutLoadedForUserId: userId });
          return live.workout;
        }
      }

      const today = format(new Date(), 'yyyy-MM-dd');

      const { data: workout, error } = await supabase
        .from('workouts')
        .insert({
          user_id: userId,
          split_day_id: splitDayId,
          date: today,
          completed: false,
        })
        .select()
        .single();

      if (error || !workout) {
        console.error('Error creating workout:', error);
        throw new Error(START_WORKOUT_ERROR);
      }

      // Create placeholder sets for the split day's exercises and return them
      // with their exercises in one request instead of re-fetching the workout.
      const { data: splitExercises, error: splitExercisesError } = (await splitExercisesRead) ?? { data: null, error: null };
      const planned = changed
        ? changed.filter((item) => !item.hidden).map((item) => ({ exerciseId: item.exercise_id, from: 1, to: normalizeTargetSets(item.target_sets) }))
        : uniqueWorkoutMovements(splitExercises || []).map((se) => ({ exerciseId: se.exercise_id, from: 1, to: se.target_sets }));

      // Never leave a workout that is missing sets: it would resume for a day.
      // One changed before starting needs its plan as well, or the changes are lost.
      const { activeSplit, splits } = get();
      const dayLabel = [activeSplit, ...splits].flatMap((split) => split?.days ?? []).find((day) => day.id === splitDayId)?.day_name;
      // A split start without sets can be replaced safely on retry. Once
      // sets exist, resuming must already have the order, swaps and skips.
      const planResult = changed ? await supabase
        .from('workout_day_plans')
        .insert({ workout_id: workout.id, day_label: dayLabel || 'Workout', items: changed })
        .select('id, workout_id, day_label, items')
        .single() : null;
      const plan = planResult?.data ? toDayPlan(planResult.data) : null;
      if (changed && (planResult?.error || plan?.workout_id !== workout.id || !deepEqual(plan?.items, normalizeFlexiblePlanItems(changed)))) {
        await discardStartedWorkout(workout.id);
        throw new Error(START_WORKOUT_ERROR);
      }
      if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
      const { data: insertedSets, error: setsError } = splitExercisesError
        ? { data: [] as WorkoutSet[], error: splitExercisesError }
        : await insertPlaceholderSets(workout.id, planned, true);
      if (setsError) {
        console.error('Error creating workout sets:', setsError);
        await discardStartedWorkout(workout.id);
        throw new Error(START_WORKOUT_ERROR);
      }

      if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
      const completeWorkout: Workout = { ...(workout as Workout), sets: insertedSets };
      set({
        currentWorkout: completeWorkout,
        currentWorkoutDayPlan: plan,
        workoutLoadedForUserId: userId,
      });
      if (plan) onCreated?.(completeWorkout.id);
      return completeWorkout;
    }),

    startFlexibleWorkout: startsWorkout(async (dayLabel, templateLabel) => {
      const isCurrentAccount = captureAccountScope();
      const label = dayLabel.trim();
      if (!label) return null;

      const userId = await getSessionUserId();
      if (!userId || !isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);

      // Overlap the template lookup with the resume check (ignored if resuming).
      const trimmedTemplate = templateLabel?.trim() || null;
      const templateRead = trimmedTemplate ? readFlexTemplate(userId, trimmedTemplate) : null;

      const { data: existing, error: existingError } = await supabase
        .from('workouts')
        .select(WORKOUT_WITH_SETS_AND_PLAN_SELECT)
        .eq('user_id', userId)
        .eq('completed', false)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingError) {
        console.error('Error checking existing workout:', existingError);
        throw new Error(START_WORKOUT_ERROR);
      }
      if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);

      if (existing && canResumeWorkout(existing as Workout)) {
        const live = readLiveWorkout(existing);
        if (live.workout.split_day_id !== null) return null;
        const resumed = await resumeFlexibleWorkout(live, label, userId, isCurrentAccount);
        if (resumed) return resumed;
      }

      let templateItems: FlexiblePlanItem[] = [];
      if (templateRead) {
        const { data: template, error: templateError } = await templateRead;
        if (templateError || !template) {
          throw new Error(START_WORKOUT_ERROR);
        }
        templateItems = normalizeFlexiblePlanItems(template?.items);
      }

      const today = format(new Date(), 'yyyy-MM-dd');

      const { data: workout, error } = await supabase
        .from('workouts')
        .insert({
          user_id: userId,
          split_day_id: null,
          date: today,
          completed: false,
        })
        .select()
        .single();

      if (error || !workout) {
        console.error('Error creating flexible workout:', error);
        throw new Error(START_WORKOUT_ERROR);
      }

      // Both the day plan and placeholder sets depend only on workout.id and
      // templateItems, so write them together and build the live workout directly.
      const [planResult, setsResult] = await Promise.all([
        supabase
          .from('workout_day_plans')
          .insert({
            workout_id: workout.id,
            day_label: label,
            items: templateItems,
          })
          .select('id, workout_id, day_label, items')
          .single(),
        insertPlaceholderSets(
          workout.id,
          templateItems
            .filter((item) => !item.hidden)
            .map((item) => ({ exerciseId: item.exercise_id, from: 1, to: normalizeTargetSets(item.target_sets) })),
          true,
        ),
      ]);

      const { data: createdPlan, error: planError } = planResult;
      const { data: insertedSets, error: setsError } = setsResult;

      if (planError || !createdPlan) {
        console.error('Error creating flexible workout plan:', planError);
        await discardStartedWorkout(workout.id);
        throw new Error(START_WORKOUT_ERROR);
      }

      if (setsError) {
        console.error('Error creating flexible workout sets:', setsError);
        await discardStartedWorkout(workout.id);
        throw new Error(START_WORKOUT_ERROR);
      }

      if (!isCurrentAccount()) throw new Error(START_WORKOUT_ERROR);
      const completeWorkout: Workout = { ...(workout as Workout), sets: insertedSets };
      set({
        currentWorkout: completeWorkout,
        currentWorkoutDayPlan: toDayPlan(createdPlan),
        workoutLoadedForUserId: userId,
      });
      return completeWorkout;
    }, true),

    fetchCurrentWorkout: async () => {
      if (swapCleanup) await cleanUpSwap();
      const readSeq = workoutMutationSeq;
      const userId = await getSessionUserId();
      if (!userId) return;

      return currentWorkoutFlight.run(`${userId}:${readSeq}`, async () => {
        const { data: workout, error } = await supabase
          .from('workouts')
          .select(WORKOUT_WITH_SETS_AND_PLAN_SELECT)
          .eq('user_id', userId)
          .eq('completed', false)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (error) {
          console.error('Error fetching current workout:', error);
          return;
        }

        // A workout write overlapped this read, so its rows may predate the write.
        if (workoutMutationSeq !== readSeq) return;

        if (workout && canResumeWorkout(workout as Workout)) {
          const { workout: readWorkout, hasEmbeddedPlan, plan: embeddedPlan } = readLiveWorkout(workout);
          const nextWorkout = withoutSwapped(readWorkout);
          if (!nextWorkout.split_day_id) {
            let resolvedPlan = embeddedPlan;
            let planError: unknown = null;

            if (!hasEmbeddedPlan) {
              const planRead = await supabase
                .from('workout_day_plans')
                .select('id, workout_id, day_label, items')
                .eq('workout_id', nextWorkout.id)
                .maybeSingle();

              if (workoutMutationSeq !== readSeq) return;
              planError = planRead.error;
              resolvedPlan = planRead.data ? toDayPlan(planRead.data) : null;
            }

            // Flexible sessions need their plan to accept edits. Keep a usable
            // warm copy, or leave Start available to recover the durable row.
            if (planError || !resolvedPlan) {
              if (planError) console.error('Error restoring workout day plan:', planError);
              const { currentWorkout, currentWorkoutDayPlan } = get();
              const hasWarmSession = currentWorkout?.id === nextWorkout.id
                && currentWorkout.user_id === userId
                && canResumeWorkout(currentWorkout)
                && currentWorkoutDayPlan?.workout_id === nextWorkout.id;
              if (!hasWarmSession) set({ currentWorkout: null, currentWorkoutDayPlan: null });
              if (!planError) markHydrated(userId, 'workout');
              return;
            }

            set({ currentWorkout: nextWorkout, currentWorkoutDayPlan: resolvedPlan });
            markHydrated(userId, 'workout');
            return;
          }

          if (hasEmbeddedPlan) {
            set({ currentWorkout: nextWorkout, currentWorkoutDayPlan: embeddedPlan });
            markHydrated(userId, 'workout');
            return;
          }

          set({ currentWorkout: nextWorkout });
          markHydrated(userId, 'workout');

          await get().fetchCurrentWorkoutDayPlan(nextWorkout.id);
        } else {
          set({ currentWorkout: null, currentWorkoutDayPlan: null });
          markHydrated(userId, 'workout');
        }
      });
    },

    substituteWorkoutExercise: writesWorkout(async (exerciseId, replacement) => {
      const isAccountCurrent = captureAccountScope();
      const initial = get().currentWorkout;
      if (!initial || initial.completed) throw new Error('No active workout.');
      // Count only after Log set has landed. Otherwise its still-unfinished
      // local row gets a replacement as well as the completed original.
      if (!await waitForWorkoutSetSaves(initial.id)) throw new Error('The set could not save. Retry it before swapping.');
      if (!isAccountCurrent() || get().currentWorkout?.id !== initial.id || get().currentWorkout?.completed) {
        throw new Error('This workout is no longer open.');
      }
      // Or this swap would come on top of one that may have landed.
      if (swapCleanup?.workoutId === initial.id && !await cleanUpSwap()) throw new Error('Could not add the replacement. Please try again.');
      const preparedPlan = get().currentWorkoutDayPlan?.workout_id === initial.id
        ? get().currentWorkoutDayPlan
        : programDayPlan(initial.id) ? null : await get().ensureWorkoutDayPlan(initial.id);
      if (!await waitForWorkoutSetSaves(initial.id)) throw new Error('The set could not save. Retry it before swapping.');
      refuseUnsavedSets(get(), [exerciseId], 'swapping');
      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (!isAccountCurrent() || !currentWorkout || currentWorkout.id !== initial.id || currentWorkout.completed) {
        throw new Error('This workout is no longer open.');
      }
      const sourceSets = currentWorkout.sets.filter((entry) => entry.exercise_id === exerciseId);
      if (!sourceSets.some((entry) => !entry.completed)) throw new Error('This movement has no remaining sets.');

      const saved = currentWorkoutDayPlan?.workout_id === currentWorkout.id
        ? currentWorkoutDayPlan
        : preparedPlan;
      // Without a plan of its own yet, the workout gets one with the swap already in it.
      const fresh = saved ? null : programDayPlan(currentWorkout.id);
      const plan: WorkoutDayPlan | null = saved ?? (fresh && { id: crypto.randomUUID(), ...fresh });
      if (!plan) throw new Error('Could not prepare the workout. Please try again.');

      // Rejects a duplicate before anything is written. The replacement's loads
      // come from its own history through the usual target/autofill path.
      const { items: plannedItems, setNumbers } = planExerciseSubstitution({
        items: plan.items,
        sets: currentWorkout.sets,
        sourceId: exerciseId,
        sourceName: sourceSets[0]?.exercise?.name ?? null,
        replacement,
        splitSession: Boolean(currentWorkout.split_day_id),
      });
      const nextItems = normalizeWorkoutPlanItems(plannedItems);
      const rows = setNumbers.map((setNumber) => ({
        id: crypto.randomUUID(), workout_id: currentWorkout.id,
        exercise_id: replacement.id, set_number: setNumber, completed: false,
        weight: null, reps: null, rpe: null, completed_at: null,
      }));
      // The new sets and the plan save together. The old sets go only once both
      // are in, behind the screen, so a swap cut short never leaves the movement
      // without sets.
      let taken = false;
      const addSets = async () => {
        const { error } = await supabase.from('sets').insert(rows);
        if (error) throw error;
      };
      const savePlan = async () => {
        if (fresh) {
          const created = await insertDayPlan({ ...plan, items: nextItems });
          taken = created.taken;
          if (!created.plan) throw created.error ?? new Error('No plan came back.');
          return;
        }
        const { error } = await supabase.from('workout_day_plans').update({ items: nextItems }).eq('id', plan.id);
        if (error) throw error;
      };
      const saves = await Promise.allSettled([addSets(), savePlan()]);
      if (saves.some((save) => save.status === 'rejected')) {
        const added: string[] = rows.map((row) => row.id);
        // What to put back: what the phone shows, unless a read brought the swap's own plan. A newer plan stays.
        const itemsToRestore = () => {
          const now = get().currentWorkoutDayPlan;
          if (now?.workout_id !== currentWorkout.id || isSamePlan(now.items, nextItems)) return plan.items;
          return isSamePlan(now.items, plan.items) ? now.items : null;
        };
        swapCleanup = { workoutId: currentWorkout.id, sets: added, undoes: true, isAccountCurrent, run: async () => {
          // Logged on another phone: the swap stands.
          if (get().currentWorkout?.sets.some((entry) => entry.completed && added.includes(entry.id))) return true;
          // By id, so a save whose answer was lost is taken back too.
          const undone = await Promise.allSettled([
            runSaveWithRetry((signal) => supabase.from('sets').delete().in('id', added).eq('completed', false).abortSignal(signal)),
            runSaveWithRetry(async (signal) => {
              const items = itemsToRestore();
              return items ? supabase.from('workout_day_plans').update({ items }).eq('id', plan.id).abortSignal(signal) : { error: null, status: 200 };
            }),
          ]);
          if (undone.some((result) => result.status === 'rejected' || result.value.error)) return false;
          const now = get().currentWorkoutDayPlan;
          if (now?.id === plan.id && isSamePlan(now.items, nextItems)) set({ currentWorkoutDayPlan: { ...now, items: plan.items } });
          return true;
        } };
        // A read during the save may have shown the new sets.
        const shown = get().currentWorkout;
        if (isAccountCurrent() && shown?.id === currentWorkout.id) set({ currentWorkout: withoutSwapped(shown) });
        // The workout already had a plan the phone had not seen: with it read, swap in that one.
        if (await cleanUpSwap() && taken && isAccountCurrent() && await get().fetchWorkoutDayPlanByWorkoutId(currentWorkout.id, { throwOnError: true })) {
          return get().substituteWorkoutExercise(exerciseId, replacement);
        }
        throw new Error(saves[0].status === 'rejected' ? 'Could not add the replacement. Please try again.' : 'Could not swap the exercise. Please try again.');
      }

      // Both are in, so the swap stands and shows. Undoing it after a delete whose
      // answer was lost would leave the movement with no sets at all.
      const replaced = sourceSets.filter((entry) => !entry.completed).map((entry) => entry.id);
      swapCleanup = { workoutId: currentWorkout.id, sets: replaced, undoes: false, isAccountCurrent, run: () => runSaveWithRetry((signal) => supabase
        .from('sets').delete().in('id', replaced).eq('completed', false).abortSignal(signal))
        .then(({ error }) => !error, () => false) };
      void cleanUpSwap();

      const latest = get().currentWorkout;
      if (!isAccountCurrent() || !latest || latest.id !== currentWorkout.id) return;
      set({
        currentWorkout: {
          ...latest,
          sets: [
            // A read during the save may have brought the new sets already.
            ...latest.sets.filter((entry) => (entry.exercise_id !== exerciseId || entry.completed) && !rows.some((row) => row.id === entry.id)),
            ...rows.map((row) => ({ ...row, exercise: replacement } as WorkoutSet)),
          ],
        },
        currentWorkoutDayPlan: { ...plan, items: nextItems },
      });
    }),

    switchBackWorkoutExercise: async (exerciseId) => {
      const { currentWorkout, currentWorkoutDayPlan, activeSplit, splits } = get();
      const origin = currentWorkout && currentWorkoutDayPlan?.workout_id === currentWorkout.id
        ? currentWorkoutDayPlan.items.find((item) => item.exercise_id === exerciseId)?.substitutes_for
        : null;
      if (!origin) throw new Error('This movement is not a swap.');

      // Any copy of the planned exercise already on hand, else the library.
      const known = currentWorkout?.sets.find((entry) => entry.exercise_id === origin.exercise_id && entry.exercise)?.exercise
        ?? [activeSplit, ...splits].flatMap((split) => split?.days ?? []).flatMap((day) => day.exercises ?? [])
          .find((entry) => entry.exercise_id === origin.exercise_id && entry.exercise)?.exercise;
      const planned = known
        ?? (await getExerciseLibrary().catch(() => [] as Exercise[])).find((entry) => entry.id === origin.exercise_id);
      if (!planned) {
        throw new Error(`Could not load ${origin.exercise_name ?? 'the planned exercise'}. Check your connection and try again.`);
      }
      await get().substituteWorkoutExercise(exerciseId, planned);
    },

    addWorkoutSet: writesWorkout(async (exerciseId) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout } = get();
      if (!currentWorkout) return;

      const key = `${currentWorkout.id}:${exerciseId}`;
      const pending = pendingLiveAdds.get(key);
      const additionId = pending && !currentWorkout.sets.some((row) => row.id === pending) ? pending : crypto.randomUUID();
      pendingLiveAdds.set(key, additionId);
      const saved = await addSingleSetForWorkout(currentWorkout.id, exerciseId, {
        isAccountCurrent,
        access,
        additionId,
        knownSets: currentWorkout.sets,
        errorLog: 'Error adding workout set:',
      });
      if (saved && pendingLiveAdds.get(key) === additionId) pendingLiveAdds.delete(key);
    }),

    setFlexibleWorkoutLabel: writesWorkout(async (label) => {
      const isCurrentAccount = captureAccountScope();
      const trimmed = label.trim();
      if (!trimmed) return;

      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (!currentWorkout || currentWorkout.split_day_id !== null || !currentWorkoutDayPlan) return;

      const { data, error } = await supabase
        .from('workout_day_plans')
        .update({ day_label: trimmed })
        .eq('id', currentWorkoutDayPlan.id)
        .select('id, workout_id, day_label, items')
        .single();

      if (error || !data) {
        if (error) console.error('Error updating flexible day label:', error);
        throw new Error('Could not save the workout name. Try again.');
      }

      if (!isCurrentAccount() || get().currentWorkout?.id !== currentWorkout.id) return;
      set({ currentWorkoutDayPlan: toDayPlan(data) });
    }),

    addSessionExercise: writesWorkout(async (exercise) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout, currentWorkoutDayPlan } = await liveSessionPlan(get);
      if (!currentWorkout || !currentWorkoutDayPlan) return;

      await addExerciseForWorkout(currentWorkout.id, exercise, {
        mode: 'session',
        isAccountCurrent,
        access,
        plan: currentWorkoutDayPlan,
        knownSets: currentWorkout.sets,
      });
    }),

    addFlexibleSuperset: writesWorkout(async (baseExerciseId, partner) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (!currentWorkout || currentWorkout.split_day_id !== null || !currentWorkoutDayPlan) return;

      await addSupersetForWorkout(currentWorkout.id, baseExerciseId, partner, {
        isAccountCurrent,
        access,
        plan: currentWorkoutDayPlan,
        defaultTargetSets: 3,
        knownSets: currentWorkout.sets,
        deferPlanStateUpdate: true,
        savePlanItems: (nextItems, plan) => updateDayPlanItemsRow(
          plan.id,
          nextItems,
          'Could not add the superset. Try again.',
          'Error adding flexible superset:',
        ),
      });
    }),

    clearFlexibleSuperset: writesWorkout(async (exerciseId) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkoutDayPlan } = get();
      if (!currentWorkoutDayPlan) return;

      await clearSupersetForWorkout(currentWorkoutDayPlan.workout_id, exerciseId, {
        plan: currentWorkoutDayPlan,
        savePlanItems: async (_workoutId, nextItems, plan) => {
          const updatedPlan = await updateDayPlanItemsRow(
            plan.id,
            nextItems,
            'Could not unlink the superset. Try again.',
            'Error clearing flexible superset:',
          );
          if (isAccountCurrent() && get().currentWorkoutDayPlan?.id === plan.id) {
            set({ currentWorkoutDayPlan: updatedPlan });
          }
        },
      });
    }),

    updateFlexibleExerciseMeta: writesWorkout(async (exerciseId, updates) => {
      const isCurrentAccount = captureAccountScope();
      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (!currentWorkout || currentWorkout.split_day_id !== null || !currentWorkoutDayPlan) return;
      const workout = currentWorkout;

      const source = currentWorkoutDayPlan.items.find((item) => item.exercise_id === exerciseId);
      const sourceGroupId = source?.superset_group_id || null;
      const hasSetUpdate = typeof updates.target_sets === 'number' && Number.isFinite(updates.target_sets);

      const nextItems = currentWorkoutDayPlan.items.map((item) => {
        if (item.exercise_id === exerciseId) {
          const next = { ...item, ...updates };
          if (hasSetUpdate) {
            next.target_sets = normalizeTargetSets(updates.target_sets);
          }
          return next;
        }

        if (hasSetUpdate && sourceGroupId && item.superset_group_id === sourceGroupId) {
          return { ...item, target_sets: normalizeTargetSets(updates.target_sets) };
        }

        return item;
      });
      if (hasSetUpdate) {
        // Fewer sets, here and for a superset partner, whose items changed with it.
        const fewer = nextItems.filter((item, index) => item !== currentWorkoutDayPlan.items[index]
          && workout.sets.filter((row) => row.exercise_id === item.exercise_id).length > normalizeTargetSets(updates.target_sets));
        refuseUnsavedSets(get(), fewer.map((item) => item.exercise_id), 'removing a set');
      }

      const updatedPlan = await updateDayPlanItemsRow(
        currentWorkoutDayPlan.id,
        nextItems,
        'Could not save the exercise targets. Try again.',
        'Error updating flexible exercise metadata:',
      );

      if (hasSetUpdate) {
        const desiredSets = normalizeTargetSets(updates.target_sets);
        const affectedExerciseIds = sourceGroupId
          ? currentWorkoutDayPlan.items
              .filter((item) => item.superset_group_id === sourceGroupId)
              .map((item) => item.exercise_id)
          : [exerciseId];

        const additions: PlaceholderSetSpec[] = [];
        const removedIds: string[] = [];

        for (const affectedExerciseId of affectedExerciseIds) {
          const { insertNumbers, deleteIds } = planSetCountChange(
            workout.sets.filter((set) => set.exercise_id === affectedExerciseId),
            desiredSets,
          );
          if (insertNumbers.length > 0) {
            additions.push({ exerciseId: affectedExerciseId, from: insertNumbers[0], to: insertNumbers[insertNumbers.length - 1] });
          }
          removedIds.push(...deleteIds);
        }

        const { data: createdSets, error: setsError } = await insertPlaceholderSets(workout.id, additions, true);
        if (setsError) throw new Error('Could not add the workout sets. Try again.');

        // An uneven pair can add on one side and remove on the other. Show
        // confirmed additions first so a failed removal cannot hide them.
        const afterAdd = get().currentWorkout;
        if (!isCurrentAccount() || afterAdd?.id !== workout.id) return;
        if (createdSets.length > 0) {
          const known = new Set(afterAdd.sets.map((entry) => entry.id));
          set({
            currentWorkout: { ...afterAdd, sets: [...afterAdd.sets, ...createdSets.filter((entry) => !known.has(entry.id))] },
            currentWorkoutDayPlan: updatedPlan,
          });
          if (removedIds.length === 0) return;
        }

        const deletedIds = await deleteUncompletedSetsSafely(
          removedIds,
          createdSets.length > 0
            ? 'The added sets were saved. Check both movements before changing the set count again.'
            : 'Could not remove the workout sets. Try again.',
        );

        // Merge instead of refetching so a set logged meanwhile stays logged.
        const latest = get().currentWorkout;
        if (isCurrentAccount() && latest?.id === workout.id && deletedIds.length > 0) {
          set({
            currentWorkout: {
              ...latest,
              sets: latest.sets.filter((entry) => !deletedIds.includes(entry.id)),
            },
          });
        }
      }

      if (isCurrentAccount() && get().currentWorkout?.id === workout.id) {
        set({ currentWorkoutDayPlan: updatedPlan });
      }
    }),

    removeSessionExercise: writesWorkout(async (exerciseId) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout: open } = await liveSessionPlan(get);
      if (!open) return;
      // A set shown as logged stays behind. Were its save to fail after that,
      // it would be left unlogged in a movement that is no longer listed.
      if (!await waitForWorkoutSetSaves(open.id)) throw new Error('The set could not save. Retry it before removing the exercise.');
      refuseUnsavedSets(get(), [exerciseId], 'removing the exercise');
      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (!isAccountCurrent() || currentWorkout?.id !== open.id || currentWorkoutDayPlan?.workout_id !== open.id) return;

      await removeExerciseForWorkout(currentWorkout.id, exerciseId, {
        mode: 'session',
        isAccountCurrent,
        access,
        plan: currentWorkoutDayPlan,
        knownSets: currentWorkout.sets,
      });
    }),

    removeLastUncompletedSet: writesWorkout(async (exerciseId) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout } = get();
      if (!currentWorkout) return;
      refuseUnsavedSets(get(), [exerciseId], 'removing a set');

      const removableSet = currentWorkout.sets
        .filter((set) => set.exercise_id === exerciseId && !set.completed)
        .sort((a, b) => b.set_number - a.set_number)[0];

      if (!removableSet) return;

      // Only while it is still unlogged on the server: a set whose Log set is
      // still saving must survive.
      const { data: deleted, error } = await supabase
        .from('sets')
        .delete()
        .eq('id', removableSet.id)
        .eq('completed', false)
        .select('id');

      if (error) {
        console.error('Error removing workout set:', error);
        return;
      }
      if (!deleted?.some((row) => row.id === removableSet.id)) {
        // Nothing deleted: it was logged meanwhile, or an earlier attempt whose
        // answer was lost already deleted it. Only a set that is gone leaves.
        const { data: still, error: readError } = await supabase
          .from('sets')
          .select('id, completed')
          .eq('id', removableSet.id)
          .maybeSingle();
        if (readError || still) return;
      }

      const latestWorkout = get().currentWorkout;
      if (!isAccountCurrent() || !latestWorkout || latestWorkout.id !== currentWorkout.id) return;

      set({
        currentWorkout: {
          ...latestWorkout,
          sets: latestWorkout.sets.filter((set) => set.id !== removableSet.id),
        },
      });
    }),

    logSet: tracksSetSave(get, writesWorkout(async (setId, weight, reps, rpe) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout } = get();
      if (!currentWorkout) throw new Error('No active workout to log this set.');
      // Numbers are display/round metadata: concurrent additions or History
      // compaction can duplicate or change them. Only the row id is identity.
      const target = currentWorkout.sets.find((s) => s.id === setId);
      if (!target) throw new Error('This set is no longer in the workout.');

      const values = { weight, reps, rpe: rpe ?? null };
      const unsaved = get().unsavedSets[setId];
      // When the set was done: neither a correction nor a later Retry moves it.
      const doneAt = target.completed ? target.completed_at : unsaved?.completed_at;
      const shown: SetLog = { ...values, completed: true, completed_at: doneAt ?? new Date().toISOString() };
      const show = (log: SetLog, notSaved?: UnsavedSet) => {
        const latest = get().currentWorkout;
        // A slow response must never write into a different workout opened meanwhile.
        if (!isAccountCurrent() || latest?.id !== currentWorkout.id) return;
        set({
          currentWorkout: { ...latest, sets: latest.sets.map((row) => (row.id === setId ? { ...row, ...log } : row)) },
          unsavedSets: { ...get().unsavedSets, [setId]: notSaved },
        });
      };

      const save: SetSave = setSaves.get(setId)
        ?? { saved: setLogOf(target), shown, turn: 0, writing: Promise.resolve(), latest: Promise.resolve() };
      setSaves.set(setId, save);
      save.slow ??= setTimeout(() => show(save.shown, { ...save.shown, failed: false }), SET_SAVE_SLOW_MS);
      save.shown = shown;
      const turn = (save.turn += 1);
      // On the phone until the server has it, in case the app is closed first.
      const { id: workoutId, user_id: userId } = currentWorkout;
      const keep = (failed: boolean) => {
        if (save.saved.completed) forgetSet(userId, workoutId, setId);
        else keepSet(userId, workoutId, setId, { ...values, completed_at: shown.completed_at!, failed });
      };
      keep(false);
      show(shown, unsaved && !unsaved.failed ? { ...shown, failed: false } : undefined);
      const settle = (failed: boolean) => {
        clearTimeout(save.slow);
        if (setSaves.get(setId) === save) setSaves.delete(setId);
        keep(failed);
        // A failed correction leaves the set logged as it was, and its editor open to try again.
        show(save.saved, failed && !save.saved.completed ? { ...shown, failed: true } : undefined);
      };

      const latest = (async (): Promise<void> => {
        await save.writing;
        // A newer tap on this set decides how both end.
        if (turn !== save.turn) return save.latest;
        try {
          if (!isAccountCurrent()) throw new Error('The signed-in account changed.');
          const write = saveWorkoutSet({ ...target, ...shown }, values);
          save.writing = write.catch(() => undefined);
          save.saved = setLogOf(await write);
        } catch (error) {
          if (turn !== save.turn) return save.latest;
          settle(true);
          throw error;
        }
        if (turn === save.turn) settle(false);
      })();
      save.latest = latest;
      return latest;
    })),

    updateSet: writesHistory(async (setId, updates) => {
      const isAccountCurrent = captureAccountScope();
      const { error } = await supabase.from('sets').update(updates).eq('id', setId);
      if (error) {
        console.error('Error updating set:', error);
        throw new Error('Could not save that change.');
      }

      const { currentWorkout } = get();
      if (!currentWorkout || !isAccountCurrent()) return;
      if (!currentWorkout.sets.some((set) => set.id === setId)) return;

      const updatedSets = currentWorkout.sets.map((set) => (
        set.id === setId ? { ...set, ...updates } : set
      ));

      set({ currentWorkout: { ...currentWorkout, sets: updatedSets } });
    }),

    completeWorkout: writesWorkout(async () => {
      const isCurrentAccount = captureAccountScope();
      const { currentWorkout } = get();
      if (!currentWorkout) return;

      const completedAt = resolveWorkoutCompletedAt(currentWorkout.sets);

      // Bound the save so a stalled request on weak signal turns into the retry
      // message instead of a silent wait. The payload is the same on each try.
      let error: unknown;
      try {
        ({ error } = await runSaveWithRetry((signal) => supabase
          .from('workouts')
          .update({ completed: true, completed_at: completedAt })
          .eq('id', currentWorkout.id)
          .abortSignal(signal)));
      } catch (caught) {
        error = caught;
      }

      // Keep the session open when the save fails so the user can retry.
      if (error) {
        console.error('Error completing workout:', error);
        throw new Error("Couldn't finish the workout. Check your connection and try again.");
      }

      if (!isCurrentAccount() || get().currentWorkout?.id !== currentWorkout.id) return;
      invalidatePreviousMovementNotesCache();
      set({ currentWorkout: null, currentWorkoutDayPlan: null, workoutLoadedForUserId: currentWorkout.user_id });
      // Screens that show volume recompute it on mount; don't hold the finish on it.
      void get().calculateWeeklyVolume().catch(() => {});
    }),

    deleteWorkout: writesHistory(async (workoutId) => {
      const isAccountCurrent = captureAccountScope();
      // Attaching WHOOP stats hid their activity. It comes back to its day
      // before the workout goes, as when the stats are removed: a failure or a
      // lost answer after that shows it beside the workout until a retry,
      // instead of leaving it hidden with nothing holding its stats.
      const { data: linked, error: linkError } = await supabase
        .from('workouts')
        .select('whoop_session_id, user_id')
        .eq('id', workoutId)
        .maybeSingle();
      if (linkError) {
        console.error('Error reading the workout before deleting it:', linkError);
        throw linkError;
      }
      const link = linked as { whoop_session_id: string | null; user_id: string } | null;
      if (link?.whoop_session_id) {
        const { error: restoreError } = await supabase
          .from('activity_sessions')
          .update({ dismissed_at: null, updated_at: new Date().toISOString() })
          .eq('id', link.whoop_session_id)
          .eq('user_id', link.user_id);
        if (restoreError) {
          console.error('Error restoring the WHOOP session:', restoreError);
          throw restoreError;
        }
      }

      // One statement: sets and the day plan go with it via ON DELETE CASCADE,
      // so a failure part-way can no longer leave a workout with its sets wiped.
      const removeWorkout = () => supabase.from('workouts').delete().eq('id', workoutId);
      let { error } = await removeWorkout();

      // Foreign-key violation means a database without the cascade. Nothing was
      // deleted, so fall back to removing the sets first, stopping if that fails.
      if (error?.code === '23503') {
        const { error: setsError } = await supabase.from('sets').delete().eq('workout_id', workoutId);
        if (setsError) {
          console.error('Error deleting workout sets:', setsError);
          throw setsError;
        }
        ({ error } = await removeWorkout());
      }

      if (error) {
        console.error('Error deleting workout:', error);
        throw error;
      }

      // A deleted in-progress workout must not stay on the Workout tab.
      invalidatePreviousMovementNotesCache();
      if (isAccountCurrent() && get().currentWorkout?.id === workoutId) {
        set({ currentWorkout: null, currentWorkoutDayPlan: null });
      }
    }),

    // Stateless DB reads & mutations delegated to src/lib/activityDb.ts
    fetchWorkoutsByMonth: activityDb.fetchWorkoutsByMonth,
    fetchWorkoutById: activityDb.fetchWorkoutById,
    fetchActivitySessionsByMonth: activityDb.fetchActivitySessionsByMonth,
    createActivitySession: activityDb.createActivitySession,
    updateActivitySession: activityDb.updateActivitySession,
    deleteActivitySession: activityDb.deleteActivitySession,
    mergeActivitySessions: (sessions) => activityDb.mergeActivitySessions(sessions, {
      updateActivitySession: get().updateActivitySession,
    }),
    hasLinkedWhoopSegments: activityDb.hasLinkedWhoopSegments,
    fetchActivitySegmentsBySessionIds: activityDb.fetchActivitySegmentsBySessionIds,
    saveTrackedRun: (run) => activityDb.saveTrackedRun(run, {
      createActivitySession: get().createActivitySession,
      updateActivitySession: get().updateActivitySession,
      deleteActivitySession: get().deleteActivitySession,
    }),

    attachWhoopToWorkout: writesWorkout(async (workout, session) => {
      const userId = await getSessionUserId();
      if (!userId) throw new Error('You are signed out. Sign in and try again.');

      const stats = whoopStatsFor(session);
      const { data, error } = await supabase
        .from('workouts')
        .update(stats)
        .eq('id', workout.id)
        .eq('user_id', userId)
        .select(WORKOUT_WITH_SETS_SELECT)
        .single();

      if (error || !data) {
        console.error('Error attaching WHOOP stats to workout:', error);
        throw new Error(`Could not attach the WHOOP stats: ${error?.message ?? 'unknown error'}`);
      }

      // Tombstone the WHOOP session rather than deleting it. dismissed_at is the
      // marker re-sync already respects, so the record will not be recreated as a
      // duplicate, and clearing it later restores the activity intact.
      const { error: dismissError } = await supabase
        .from('activity_sessions')
        .update({ dismissed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', session.id)
        .eq('user_id', userId);

      const updated = data as Workout;
      const showLive = (row: Workout) => set((state) => ({
        currentWorkout: state.currentWorkout?.id === row.id ? keepPendingSets(row) : state.currentWorkout,
      }));
      showLive(updated);
      // Unanswered, the hide may still have landed. The activity is shown again
      // first, and only then do the stats come off the workout, so the workout
      // offers Add once more; if it cannot be shown, the workout keeps the stats
      // (and offers Remove, which brings it back). Never hidden with no workout
      // holding its stats; either way a retry finishes the job.
      if (dismissError) {
        console.error('Error tombstoning the absorbed WHOOP session:', dismissError);
        const { error: unhideError } = await supabase
          .from('activity_sessions')
          .update({ dismissed_at: null, updated_at: new Date().toISOString() })
          .eq('id', session.id)
          .eq('user_id', userId);
        if (unhideError) {
          console.error('Error showing the WHOOP session again:', unhideError);
          throw new Error('Could not finish attaching the WHOOP stats. Try again.');
        }
        const { data: cleared, error: clearError } = await supabase
          .from('workouts')
          .update(CLEARED_WHOOP_STATS)
          .eq('id', workout.id)
          .eq('user_id', userId)
          .eq('whoop_session_id', session.id)
          .select(WORKOUT_WITH_SETS_SELECT)
          .maybeSingle();
        if (clearError) console.error('Error taking the WHOOP stats back off the workout:', clearError);
        else if (cleared) showLive(cleared as Workout);
        throw new Error('Could not finish attaching the WHOOP stats. Try again.');
      }
      return updated;
    }),

    detachWhoopFromWorkout: writesWorkout(async (workout) => {
      const userId = await getSessionUserId();
      if (!userId) throw new Error('You are signed out. Sign in and try again.');

      // The activity comes back before the stats go: a failure between the two
      // then shows it twice until a retry, instead of losing the WHOOP session.
      const sessionId = workout.whoop_session_id ?? null;
      if (sessionId) {
        const { error: restoreError } = await supabase
          .from('activity_sessions')
          .update({ dismissed_at: null, updated_at: new Date().toISOString() })
          .eq('id', sessionId)
          .eq('user_id', userId);
        if (restoreError) {
          console.error('Error restoring the WHOOP session:', restoreError);
          throw new Error(`Could not remove the WHOOP stats: ${restoreError.message}`);
        }
      }

      const { data, error } = await supabase
        .from('workouts')
        .update(CLEARED_WHOOP_STATS)
        .eq('id', workout.id)
        .eq('user_id', userId)
        .select(WORKOUT_WITH_SETS_SELECT)
        .single();

      if (error || !data) {
        console.error('Error detaching WHOOP stats from workout:', error);
        throw new Error(`Could not remove the WHOOP stats: ${error?.message ?? 'unknown error'}`);
      }

      const updated = data as Workout;
      set((state) => ({
        currentWorkout: state.currentWorkout?.id === updated.id ? keepPendingSets(updated) : state.currentWorkout,
      }));
      return updated;
    }),

    addSetToWorkout: writesHistory(async (workoutId, exerciseId, log?: SetLog, additionId?: string) => {
      const isAccountCurrent = captureAccountScope();
      return addSingleSetForWorkout(workoutId, exerciseId, {
        isAccountCurrent,
        access,
        log,
        additionId,
        errorLog: 'Error adding set to workout:',
      });
    }),

    removeSetFromWorkout: writesHistory(async (workoutId, exerciseId, setId) => {
      const isAccountCurrent = captureAccountScope();
      const { data: deletedRows, error: deleteError } = await supabase
        .from('sets')
        .delete()
        .eq('id', setId)
        .eq('workout_id', workoutId)
        .eq('exercise_id', exerciseId)
        .select('id');

      if (deleteError) {
        console.error('Error removing set from workout:', deleteError);
        throw new Error('Could not save that change.');
      }

      // The delete has already committed even if the following read or a later
      // renumber fails. Do not leave its dead id available to the live editor.
      const current = get().currentWorkout;
      // A repeated DELETE can succeed with no rows if a prior attempt already
      // removed it. Its requested absence still clears that local ghost.
      const deletedIds = new Set([setId, ...(deletedRows ?? []).map((row) => row.id)]);
      if (isAccountCurrent() && current?.id === workoutId) {
        set({
          currentWorkout: {
            ...current,
            sets: current.sets.filter((row) => row.exercise_id !== exerciseId || !deletedIds.has(row.id)),
          },
        });
      }
      if (!isAccountCurrent()) return;

      const mergeSetNumbers = (confirmedRows: Array<Pick<WorkoutSet, 'id' | 'set_number'>>) => {
        const latest = get().currentWorkout;
        if (!isAccountCurrent() || latest?.id !== workoutId || confirmedRows.length === 0) return;
        const numbers = new Map(confirmedRows.map((row) => [row.id, row.set_number]));
        set({
          currentWorkout: {
            ...latest,
            sets: latest.sets.map((row) => (numbers.has(row.id)
              ? { ...row, set_number: numbers.get(row.id)! }
              : row)),
          },
        });
      };

      const { data: remainingSets, error: remainingError } = await supabase
        .from('sets')
        .select('id, set_number')
        .eq('workout_id', workoutId)
        .eq('exercise_id', exerciseId)
        .order('set_number', { ascending: true });

      if (remainingError) {
        console.error('Error fetching remaining sets for compaction:', remainingError);
        throw new Error('Could not save that change.');
      }

      mergeSetNumbers(remainingSets ?? []);
      if (!isAccountCurrent()) return;

      const toRenumber = (remainingSets || [])
        .map((row, index) => ({ row, desiredSetNumber: index + 1 }))
        .filter(({ row, desiredSetNumber }) => (row.set_number as number) !== desiredSetNumber);

      if (toRenumber.length === 0) return;

      // Each update targets a distinct set id and set_number has no uniqueness
      // constraint, so compacting all shifted rows in parallel cuts N RTTs to 1.
      const results = await Promise.all(
        toRenumber.map(async ({ row, desiredSetNumber }) => {
          try {
            return await supabase
              .from('sets')
              .update({ set_number: desiredSetNumber })
              .eq('id', row.id)
              .eq('workout_id', workoutId)
              .eq('exercise_id', exerciseId)
              .select('id, set_number');
          } catch (caught) {
            return { data: null, error: caught };
          }
        }),
      );

      const confirmed: Array<Pick<WorkoutSet, 'id' | 'set_number'>> = [];
      let firstError: unknown = null;
      for (const { data: renumberedRows, error: renumberError } of results) {
        if (renumberError) {
          if (!firstError) firstError = renumberError;
        } else if (renumberedRows?.length) {
          confirmed.push(...renumberedRows);
        }
      }

      // Reflect every confirmed update separately from rows added after the read,
      // keeping partial successes even if another renumber failed.
      mergeSetNumbers(confirmed);

      if (firstError) {
        console.error('Error compacting set numbers:', firstError);
        throw new Error('Could not save that change.');
      }
    }),

    addExerciseToWorkout: writesHistory(async (workoutId, exercise) => addExerciseForWorkout(workoutId, exercise, {
      mode: 'history',
      addSet: (id, exerciseId) => get().addSetToWorkout(id, exerciseId),
      ensurePlan: (id) => get().ensureWorkoutDayPlan(id),
      savePlanItems: (id, items, plan) => get().updateWorkoutDayPlanItems(id, items, plan),
    })),

    removeExerciseFromWorkout: writesHistory(async (workoutId, exerciseId) => {
      const isAccountCurrent = captureAccountScope();
      await removeExerciseForWorkout(workoutId, exerciseId, {
        mode: 'history',
        isAccountCurrent,
        access,
        fetchPlan: (id) => get().fetchWorkoutDayPlanByWorkoutId(id, { throwOnError: true }),
        savePlanItems: (id, items, plan) => get().updateWorkoutDayPlanItems(id, items, plan),
      });
    }),

    syncWorkoutCompletion: writesHistory(async (workoutId) => {
      const isCurrentAccount = captureAccountScope();
      // Read the workout's own completion state with its sets so an edit can
      // only move it toward complete. A workout finished with skipped sets stays
      // finished; un-finishing is never a side effect of editing.
      const { data: workout, error } = await supabase
        .from('workouts')
        .select('completed, completed_at, sets(id, completed, completed_at)')
        .eq('id', workoutId)
        .maybeSingle();

      if (error || !workout) {
        if (error) console.error('Error syncing workout completion:', error);
        throw new Error('Could not refresh workout completion. Try again.');
      }

      const sets = (workout.sets || []) as Array<Pick<WorkoutSet, 'completed' | 'completed_at'>>;
      const totalSets = sets.length;
      const completedSets = sets.filter((set) => Boolean(set.completed)).length;
      const wasCompleted = Boolean(workout.completed);
      const existingCompletedAt = typeof workout.completed_at === 'string'
        && Number.isFinite(new Date(workout.completed_at).getTime())
        ? workout.completed_at
        : null;

      let completed = wasCompleted;
      let completedAt: string | null = workout.completed_at ?? null;
      if (wasCompleted) {
        completedAt = existingCompletedAt ?? resolveWorkoutCompletedAt(sets);
      } else if (totalSets > 0 && completedSets === totalSets) {
        completed = true;
        completedAt = resolveWorkoutCompletedAt(sets);
      }

      if (completed !== wasCompleted || completedAt !== (workout.completed_at ?? null)) {
        const { error: updateError } = await supabase
          .from('workouts')
          .update({ completed, completed_at: completedAt })
          .eq('id', workoutId);

        if (updateError) {
          console.error('Error persisting workout completion state:', updateError);
          throw new Error('Could not save workout completion. Try again.');
        }
      }

      const { currentWorkout } = get();
      if (isCurrentAccount() && currentWorkout?.id === workoutId) {
        set({ currentWorkout: { ...currentWorkout, completed, completed_at: completedAt } });
      }

      return { totalSets, completedSets, completed };
    }),

    updateWorkoutNotes: writesWorkout(async (workoutId, notes) => {
      const isCurrentAccount = captureAccountScope();
      const { error } = await supabase
        .from('workouts')
        .update({ notes })
        .eq('id', workoutId);

      if (error) {
        console.error('Error updating workout notes:', error);
        throw new Error('Could not save that change.');
      }

      invalidatePreviousMovementNotesCache();
      const { currentWorkout } = get();
      if (isCurrentAccount() && currentWorkout?.id === workoutId) {
        set({ currentWorkout: { ...currentWorkout, notes } });
      }
    }),

    fetchWorkoutDayPlanByWorkoutId: async (workoutId, options) => {
      const isCurrentAccount = captureAccountScope();
      const { data, error } = await supabase
        .from('workout_day_plans')
        .select('id, workout_id, day_label, items')
        .eq('workout_id', workoutId)
        .maybeSingle();

      if (error) {
        console.error('Error fetching workout day plan by workout id:', error);
        if (options?.throwOnError) throw new Error('Could not load the workout plan. Try again.');
        return null;
      }

      if (!data) return null;

      const plan = toDayPlan(data);

      const { currentWorkoutDayPlan, currentWorkout } = get();
      if (isCurrentAccount() && currentWorkout?.id === workoutId && currentWorkoutDayPlan?.id !== plan.id) {
        set({ currentWorkoutDayPlan: plan });
      }

      return plan;
    },

    ensureWorkoutDayPlan: writesWorkout(async (workoutId, fallbackLabel) => {
      const isCurrentAccount = captureAccountScope();
      // Or a change would build on the plan of a swap that failed.
      if (swapCleanup?.undoes && swapCleanup.workoutId === workoutId && !await cleanUpSwap()) {
        throw new Error('Could not create the workout plan. Try again.');
      }
      // The live workout on its program day: the phone holds all a first plan needs.
      const shown = programDayPlan(workoutId);
      if (shown) {
        const created = await insertDayPlan(shown);
        if (!isCurrentAccount()) throw new Error('The signed-in account changed.');
        if (created.plan) return created.plan;
        if (!created.taken) {
          console.error('Error creating workout day plan:', created.error);
          throw new Error('Could not create the workout plan. Try again.');
        }
        // It has one the phone had not seen (another device's, or a save whose answer was lost).
      }
      const existing = await get().fetchWorkoutDayPlanByWorkoutId(workoutId, { throwOnError: true });
      if (!isCurrentAccount()) throw new Error('The signed-in account changed.');
      if (existing) return existing;

      const [workoutResult, setsResult] = await Promise.all([
        supabase
          .from('workouts')
          .select('id, split_day_id')
          .eq('id', workoutId)
          .maybeSingle(),
        supabase
          .from('sets')
          .select('exercise_id, set_number, exercise:exercises!exercise_id(id, name)')
          .eq('workout_id', workoutId)
          .order('set_number', { ascending: true }),
      ]);

      const { data: workout, error: workoutError } = workoutResult;
      const { data: workoutSets, error: setsError } = setsResult;

      if (workoutError || !workout) {
        if (workoutError) console.error('Error fetching workout for day plan creation:', workoutError);
        throw new Error('Could not load the workout. Try again.');
      }

      if (setsError) {
        console.error('Error fetching workout sets for day plan creation:', setsError);
        throw new Error('Could not load the workout sets. Try again.');
      }

      const splitDayId = (workout.split_day_id as string | null) ?? null;
      let dayLabel = fallbackLabel?.trim() || 'Workout';
      let splitExerciseRows: Array<{
        exercise_id: string;
        target_sets: number | null;
        target_reps_min: number | null;
        target_reps_max: number | null;
        notes: string | null;
        exercise_order: number;
        superset_group_id: string | null;
        exercise: { name?: string } | null;
      }> = [];

      if (splitDayId) {
        const [splitDayResult, splitExercisesResult] = await Promise.all([
          supabase
            .from('split_days')
            .select('day_name')
            .eq('id', splitDayId)
            .maybeSingle(),
          supabase
            .from('split_exercises')
            .select('exercise_id, target_sets, target_reps_min, target_reps_max, notes, exercise_order, superset_group_id, exercise:exercises!exercise_id(name)')
            .eq('split_day_id', splitDayId)
            .order('exercise_order', { ascending: true }),
        ]);

        if (splitDayResult.data?.day_name) {
          dayLabel = splitDayResult.data.day_name;
        }

        if (splitExercisesResult.error) {
          console.error('Error fetching split exercise metadata for day plan creation:', splitExercisesResult.error);
          throw new Error('Could not load the program exercises. Try again.');
        } else {
          splitExerciseRows = (splitExercisesResult.data || []) as typeof splitExerciseRows;
        }
      }

      if (!isCurrentAccount()) throw new Error('The signed-in account changed.');
      const items = buildDayPlanItems(splitExerciseRows, (workoutSets ?? []) as unknown as Parameters<typeof buildDayPlanItems>[1]);
      const created = await insertDayPlan({ workout_id: workoutId, day_label: dayLabel, items: normalizeWorkoutPlanItems(items) });
      if (!created.plan) {
        if (created.error) console.error('Error creating workout day plan:', created.error);
        throw new Error('Could not create the workout plan. Try again.');
      }
      return created.plan;
    }),

    // Pass the plan the caller just loaded to skip reading it again.
    updateWorkoutDayPlanItems: writesWorkout(async (workoutId, items, preloadedPlan) => {
      const isCurrentAccount = captureAccountScope();
      const existingPlan = preloadedPlan ?? await get().ensureWorkoutDayPlan(workoutId);
      if (!existingPlan || !isCurrentAccount()) throw new Error('Could not load the workout plan. Try again.');

      const normalizedItems = normalizeWorkoutPlanItems(items);
      const nextPlan = await updateDayPlanItemsRow(
        existingPlan.id,
        normalizedItems,
        'Could not save the workout plan. Try again.',
        'Error updating workout day plan items:',
      );

      // The live workout takes the plan too when it had none yet (one History
      // just made for a program session), as a skip or reorder does.
      const { currentWorkout, currentWorkoutDayPlan } = get();
      if (
        isCurrentAccount()
        && currentWorkout?.id === workoutId
        && (currentWorkoutDayPlan?.workout_id !== workoutId || currentWorkoutDayPlan.id === existingPlan.id)
      ) {
        set({ currentWorkoutDayPlan: nextPlan });
      }

      return nextPlan;
    }),

    addSupersetToWorkout: writesHistory(async (workoutId, baseExerciseId, partner) => {
      const isAccountCurrent = captureAccountScope();
      const plan = await get().ensureWorkoutDayPlan(workoutId);
      if (!plan) return;

      await addSupersetForWorkout(workoutId, baseExerciseId, partner, {
        isAccountCurrent,
        access,
        plan,
        defaultTargetSets: 1,
        savePlanItems: (nextItems, loadedPlan) => get().updateWorkoutDayPlanItems(workoutId, nextItems, loadedPlan),
      });
    }),

    clearWorkoutSuperset: writesWorkout(async (workoutId, exerciseId) => {
      const plan = await get().fetchWorkoutDayPlanByWorkoutId(workoutId, { throwOnError: true });
      if (!plan) throw new Error('Could not load the workout plan. Try again.');

      await clearSupersetForWorkout(workoutId, exerciseId, {
        plan,
        savePlanItems: async (id, nextItems, loadedPlan) => {
          await get().updateWorkoutDayPlanItems(id, nextItems, loadedPlan);
        },
      });
    }),

    reorderWorkoutExercises: writesWorkout(async (workoutId, exerciseIds) => {
      const isAccountCurrent = captureAccountScope();
      const currentPlan = get().currentWorkoutDayPlan;
      const plan = currentPlan?.workout_id === workoutId
        ? currentPlan
        : await get().ensureWorkoutDayPlan(workoutId);
      if (!plan) throw new Error('Could not load the workout order. Please try again.');

      const planAtSave = get().currentWorkoutDayPlan;
      const orderedMap = new Map(exerciseIds.map((id, index) => [id, index]));
      const nextItems = [...plan.items]
        .sort((a, b) => {
          const orderA = orderedMap.get(a.exercise_id) ?? Number.MAX_SAFE_INTEGER;
          const orderB = orderedMap.get(b.exercise_id) ?? Number.MAX_SAFE_INTEGER;
          if (orderA !== orderB) return orderA - orderB;
          return a.order - b.order;
        })
        .map((item, index) => ({ ...item, order: index }));

      // Reordering changes only session-plan order, never set data or the program.
      const { data: updatedPlan, error } = await supabase
        .from('workout_day_plans')
        .update({ items: nextItems })
        .eq('id', plan.id)
        .select('id, workout_id, day_label, items')
        .single();
      if (error) throw error;
      if (!updatedPlan) throw new Error('Could not save the workout order. Please try again.');

      // Do not replace a different session (or newer plan edit) after a slow save.
      const latest = get();
      if (isAccountCurrent() && latest.currentWorkout?.id === workoutId && latest.currentWorkoutDayPlan === planAtSave && (!planAtSave || planAtSave.id === plan.id)) {
        set({
          currentWorkoutDayPlan: {
            ...plan,
            items: normalizeFlexiblePlanItems(updatedPlan.items),
          },
        });
      }
    }),

    skipWorkoutExercise: writesWorkout(async (workoutId, exerciseId, skipped) => {
      const isAccountCurrent = captureAccountScope();
      // A program session gets its own plan the first time, as a reorder does.
      const currentPlan = get().currentWorkoutDayPlan;
      const plan = currentPlan?.workout_id === workoutId
        ? currentPlan
        : await get().ensureWorkoutDayPlan(workoutId);
      if (!plan || !isAccountCurrent()) throw new Error('Could not load the workout plan. Try again.');
      if (!plan.items.some((item) => item.exercise_id === exerciseId && !item.hidden)) {
        throw new Error('This movement is no longer in the workout.');
      }

      // Only the mark changes: never the sets, the order or the program.
      const planAtSave = get().currentWorkoutDayPlan;
      const nextItems = plan.items.map((item) => {
        if (item.exercise_id !== exerciseId) return item;
        const { skipped: wasSkipped, ...rest } = item;
        void wasSkipped;
        return skipped ? { ...rest, skipped: true } : rest;
      });
      const updatedPlan = await updateDayPlanItemsRow(
        plan.id,
        nextItems,
        skipped ? 'Could not skip the movement. Try again.' : 'Could not bring the movement back. Try again.',
        'Error saving a skipped movement:',
      );

      // Do not replace a different session (or newer plan edit) after a slow save.
      const latest = get();
      if (
        isAccountCurrent()
        && latest.currentWorkout?.id === workoutId
        && latest.currentWorkoutDayPlan === planAtSave
        && (!planAtSave || planAtSave.workout_id !== workoutId || planAtSave.id === plan.id)
      ) {
        set({ currentWorkoutDayPlan: updatedPlan });
      }
    }),

    removeUnloggedSets: writesWorkout(async (workoutId, exerciseIds) => {
      if (exerciseIds.length === 0) return;
      const isAccountCurrent = captureAccountScope();
      // Logged sets are never touched.
      const { error } = await supabase
        .from('sets')
        .delete()
        .eq('workout_id', workoutId)
        .in('exercise_id', exerciseIds)
        .eq('completed', false);
      if (error) {
        console.error('Error removing unlogged sets:', error);
        throw new Error('Could not save that change.');
      }

      const { currentWorkout } = get();
      if (!isAccountCurrent() || currentWorkout?.id !== workoutId) return;
      const removing = new Set(exerciseIds);
      set({
        currentWorkout: {
          ...currentWorkout,
          sets: currentWorkout.sets.filter((set) => set.completed || !removing.has(set.exercise_id)),
        },
      });
    }),

    // An earlier read (started before an edit) that answers late would show the
    // volume from before it, so only the latest read sets it.
    calculateWeeklyVolume: latestWins(async (isLatest) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;

      const { weekStart, weekEnd } = trainingWeekRange(new Date());

      // Get all completed sets from this week, regardless of whether
      // the parent workout was explicitly marked complete.
      const { data: workouts } = await supabase
        .from('workouts')
        .select(`
          id,
          date,
          sets!inner (
            exercise_id,
            completed,
            completed_at,
            exercise:exercises (name, muscle_group, muscle_group_secondary)
          )
        `)
        .eq('user_id', userId)
        .eq('sets.completed', true)
        .gte('date', weekStart)
        .lte('date', weekEnd);

      if (!workouts || !isAccountCurrent() || !isLatest()) return;

      const weeklyVolume = computeWeeklyVolume(workouts as unknown as WeeklyVolumeWorkoutRow[]);

      // The first read always lands, even an empty week: Progress tells "not read
      // yet" from "nothing trained" by the initial list and tracks the Monday week key.
      const stored = get();
      const volumeChanged = stored.weeklyVolume === initialWorkoutData.weeklyVolume || !deepEqual(stored.weeklyVolume, weeklyVolume);
      if (volumeChanged || stored.weeklyVolumeWeekKey !== weekStart) {
        set(volumeChanged ? { weeklyVolume, weeklyVolumeWeekKey: weekStart } : { weeklyVolumeWeekKey: weekStart });
      }
    }),
  };
}
