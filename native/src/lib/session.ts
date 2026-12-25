// The live workout as the screens need it, derived from the shared app store.
// Writes go through the store's own actions (startWorkout, logSet).
import { useEffect, useEffectEvent, useState } from 'react';
import { Alert } from 'react-native';
import { create } from 'zustand';

import { useSignalReturns } from '@/hooks/useRetryWhenBack';
import { onAppVisible } from '@/lib/appVisibility';
import { getExerciseLibrary, peekExerciseLibrary } from '@/lib/exerciseLibrary';
import { closeRelatives, readFirstTimes, type FirstTimeRead } from '@/lib/firstTimeTargets';
import { fetchMovementSets } from '@/lib/movementHistory';
import type { PreviousWorkoutSetMap } from '@/lib/setAutofill';
import { fetchPreviousMovementNotes, fetchPreviousTraining, type PreviousMovementNotes } from '@/lib/previousSetTargets';
import type { MovementHistoryMap, RepRange } from '@/lib/setTargets';
import type { Exercise, FlexiblePlanItem, Split, Workout } from '@/types';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { useWorkoutsRevision } from './accountData';
import { adaptive } from './adaptive';
import { haptics } from './haptics';
import { resetLineup, startingItems } from './lineup';
import { sessionModelCache, type SessionModel } from './sessionModel';

export { isLiveWorkout, type Movement, type SessionModel } from './sessionModel';

/**
 * The movement the person chose to work on next, if not the first unfinished
 * one. `heldSetId`: a set they started on while an earlier one was still
 * saving; it stays up until it is logged, even if that save fails.
 */
export const useFocusStore = create<{
  exerciseId: string | null;
  heldSetId: string | null;
  focus: (id: string | null) => void;
  hold: (setId: string) => void;
}>((set) => ({
  exerciseId: null,
  heldSetId: null,
  focus: (exerciseId) => set({ exerciseId, heldSetId: null }),
  hold: (heldSetId) => set({ heldSetId }),
}));

// A choice belongs to one workout: the next workout (or another account's)
// starts on its own first movement. A reload of the same workout keeps it.
let focusWorkoutId: string | null = null;
useAppStore.subscribe((state) => {
  const id = state.currentWorkout?.id ?? null;
  if (!id || id === focusWorkoutId) return;
  if (focusWorkoutId !== null) useFocusStore.setState({ exerciseId: null });
  focusWorkoutId = id;
});

/**
 * Skips and bring-backs still saving, by exercise id (true skipped, false
 * brought back), so the card moves on at once. Each clears once its save
 * lands, when the plan holds it, or fails.
 */
export const usePendingSkips = create<{ workoutId: string | null; skips: Record<string, boolean> }>(() => ({
  workoutId: null,
  skips: {},
}));

const NO_SPLITS: Split[] = [];
const NO_SKIPS: Record<string, boolean> = {};
const isActiveWorkout = (workout: Workout | null | undefined): workout is Workout => Boolean(workout && !workout.completed);

// One build of the model per change, shared by every screen that shows it.
const sharedSessionModel = sessionModelCache();

export function useSessionModel(): SessionModel | null {
  const workout = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.currentWorkout : null));
  const split = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.activeSplit : null));
  const splits = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.splits : NO_SPLITS));
  const plan = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.currentWorkoutDayPlan : null));
  const focused = useFocusStore((state) => (workout ? state.exerciseId : null));
  const held = useFocusStore((state) => (workout ? state.heldSetId : null));
  const skips = usePendingSkips((state) => (workout && state.workoutId === workout.id ? state.skips : NO_SKIPS));
  return sharedSessionModel(workout, { split, splits, plan, skips, held }, focused);
}

/** The same, outside a component. */
export function liveSessionModel(): SessionModel | null {
  const { currentWorkout, activeSplit, splits, currentWorkoutDayPlan } = useAppStore.getState();
  const pending = usePendingSkips.getState();
  const { exerciseId, heldSetId } = useFocusStore.getState();
  return sharedSessionModel(
    currentWorkout,
    { split: activeSplit, splits, plan: currentWorkoutDayPlan, skips: currentWorkout && pending.workoutId === currentWorkout.id ? pending.skips : NO_SKIPS, held: heldSetId },
    exerciseId,
  );
}

/**
 * Mounted once (tab layout): the live workout's day plan (swaps, order, a
 * flexible session's movements) follows the workout. Resuming through Start
 * leaves the store without one otherwise.
 */
export function useWorkoutDayPlan() {
  const workoutId = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.currentWorkout.id : null));
  const planWorkoutId = useAppStore((state) => (isActiveWorkout(state.currentWorkout) ? state.currentWorkoutDayPlan?.workout_id ?? null : null));
  useEffect(() => {
    if (workoutId && planWorkoutId !== workoutId) void useAppStore.getState().fetchCurrentWorkoutDayPlan(workoutId);
  }, [workoutId, planWorkoutId]);
}

/** Where each first-time movement starts, by exercise id: null when nothing says (see src/lib/firstTimeTargets). */
export type FirstTimeStarts = FirstTimeRead['starts'];

/**
 * Last time's weight, reps and RPE per exercise and set number for the live
 * workout, and each movement's recent sessions (for set targets), from one
 * read. Kept in a store so Train, the movement sheet and Finish (on Today
 * too) read the same lookup.
 *
 * A movement the recent read has nothing on gets one wider read: its older
 * sessions join `history` (`older` keeps them across a re-read), or, when it
 * has never been trained, `starts` holds where its first session begins.
 */
export const usePreviousTargetsStore = create<{
  workoutId: string | null;
  targets: PreviousWorkoutSetMap;
  history: MovementHistoryMap;
  older: MovementHistoryMap;
  starts: FirstTimeStarts;
}>(() => ({
  workoutId: null,
  targets: {},
  history: {},
  older: {},
  starts: {},
}));

const NO_TARGETS: PreviousWorkoutSetMap = {};
const NO_HISTORY: MovementHistoryMap = {};
const NO_STARTS: FirstTimeStarts = {};

type MissingMovement = { exercise: Exercise; range: RepRange | null };

/** The session's movements the recent read found nothing on, with what the wider read needs. */
function missingMovements(session: SessionModel, history: MovementHistoryMap): MissingMovement[] {
  return session.movements.flatMap((movement) => {
    if (history[movement.exerciseId]?.length) return [];
    const exercise = movement.sets.find((set) => set.exercise)?.exercise;
    if (!exercise) return [];
    const min = movement.plan?.target_reps_min;
    const max = movement.plan?.target_reps_max;
    const range = typeof min === 'number' && typeof max === 'number' && min > 0 && max >= min ? { min, max } : null;
    return [{ exercise, range }];
  });
}

/**
 * The wider read for movements with no recent history: every logged set of
 * each, and of its close relatives in the library. Null when a read fails.
 */
async function readMissing(missing: MissingMovement[], workoutId: string | null, date: string): Promise<FirstTimeRead | null> {
  // Without the library there are no relatives to start from; older sessions still read.
  const library = await getExerciseLibrary().catch(() => peekExerciseLibrary() ?? []);
  const ids = new Set(missing.map((entry) => entry.exercise.id));
  for (const entry of missing) {
    for (const relative of closeRelatives(entry.exercise, library)) ids.add(relative.id);
  }
  const rows = await fetchMovementSets([...ids]);
  if (!rows) return null;
  return readFirstTimes({
    movements: missing.map((entry) => entry.exercise),
    library,
    rows,
    workoutId: workoutId ?? '',
    date,
    ranges: Object.fromEntries(missing.map((entry) => [entry.exercise.id, entry.range])),
  });
}

/**
 * Mounted once (tab layout): looks up last time's numbers while a workout is
 * live, from the shared lookup. A failed lookup tries again on the next
 * logged set, or once the signal is back.
 */
export function usePreviousTargetsLookup(session: SessionModel | null) {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [failed, setFailed] = useState(false);
  const exerciseKey = session ? session.movements.map((movement) => movement.exerciseId).sort().join(',') : '';
  const workoutId = session?.workoutId ?? null;
  const date = session?.date ?? null;
  const returns = useSignalReturns();
  const retry = failed ? `${session?.doneCount ?? 0}:${returns}` : '';

  useEffect(() => {
    if (!userId || !workoutId || !date || !exerciseKey) return;
    let cancelled = false;
    void (async () => {
      const result = await fetchPreviousTraining({ userId, workoutId, date, exerciseIds: exerciseKey.split(',') });
      if (cancelled) return;
      if (!result) return setFailed(true);
      // What an earlier wider read of this workout found stays while this one runs.
      const before = usePreviousTargetsStore.getState();
      const kept = before.workoutId === workoutId ? { older: before.older, starts: before.starts } : { older: {}, starts: {} };
      usePreviousTargetsStore.setState({ workoutId, targets: result.targets, history: { ...kept.older, ...result.history }, ...kept });
      const live = liveSessionModel();
      const missing = live && live.workoutId === workoutId
        ? missingMovements(live, result.history).filter(({ exercise }) => !(exercise.id in kept.older) && !(exercise.id in kept.starts))
        : [];
      if (missing.length === 0) return setFailed(false);
      const read = await readMissing(missing, workoutId, date);
      if (cancelled) return;
      if (read) {
        usePreviousTargetsStore.setState((state) => (state.workoutId === workoutId
          ? { older: { ...state.older, ...read.history }, starts: { ...state.starts, ...read.starts }, history: { ...read.history, ...state.history } }
          : state));
      }
      setFailed(!read);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, workoutId, date, exerciseKey, retry]);
}

type UpcomingTraining = {
  dayId: string | null;
  key: string | null;
  date: string | null;
  /** The movements read so far: one not listed is still loading. */
  read: string[];
  targets: PreviousWorkoutSetMap;
  history: MovementHistoryMap;
  older: MovementHistoryMap;
  starts: FirstTimeStarts;
};
const NO_TRAINING: UpcomingTraining = { key: null, dayId: null, date: null, read: [], targets: {}, history: {}, older: {}, starts: {} };

/** The same read as the live workout's, for the day about to start. */
const useUpcomingTrainingStore = create<UpcomingTraining>(() => NO_TRAINING);

/** Leaves nothing of this account behind (sign-out). */
export function resetUpcomingTraining(): void {
  useUpcomingTrainingStore.setState(NO_TRAINING);
}

/**
 * Last time's numbers for a day before it starts (`session`: the day as a
 * workout, see lineupModel), so the page can say what its first set aims for.
 * Read again when a movement comes in or a workout changes elsewhere.
 */
export function useUpcomingTraining(dayId: string, session: SessionModel): UpcomingTraining {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const revision = useWorkoutsRevision((state) => state.revision);
  const [retry, setRetry] = useState(0);
  useEffect(() => onAppVisible(() => setRetry((value) => value + 1)), []);
  const exerciseKey = session.movements.map((movement) => movement.exerciseId).sort().join(',');
  const { date } = session;
  const missingFrom = useEffectEvent((history: MovementHistoryMap) => missingMovements(session, history));

  useEffect(() => {
    if (!userId || !exerciseKey) return;
    let cancelled = false;
    void (async () => {
      const ids = exerciseKey.split(',');
      const key = `${date}:${revision}`;
      const result = await fetchPreviousTraining({ userId, workoutId: null, date, exerciseIds: ids }).catch(() => null);
      if (cancelled) return;
      const before = useUpcomingTrainingStore.getState();
      if (!result) {
        // Keep the last good figures. A new revision can mean a deleted workout,
        // so the older history and first-time starts must be read again.
        const previous = before.date === date ? before : NO_TRAINING;
        const history = Object.fromEntries(Object.entries(previous.history).filter(([id]) => !(id in previous.older)));
        return useUpcomingTrainingStore.setState({
          ...(previous.key === key ? previous : { ...NO_TRAINING, targets: previous.targets, history }),
          dayId, date, key, read: ids,
        });
      }
      const missing = missingFrom(result.history);
      const waiting = new Set(missing.map(({ exercise }) => exercise.id));
      const kept = before.key === key ? { older: before.older, starts: before.starts } : { older: {}, starts: {} };
      useUpcomingTrainingStore.setState({
        dayId, date, key, targets: result.targets, history: { ...kept.older, ...result.history }, ...kept,
        read: ids.filter((id) => !waiting.has(id) || id in kept.older || id in kept.starts),
      });
      if (missing.length === 0) return;
      const wider = await readMissing(missing, null, date).catch(() => null);
      if (cancelled) return;
      useUpcomingTrainingStore.setState((state) => ({
        read: ids,
        older: { ...state.older, ...wider?.history },
        starts: { ...state.starts, ...wider?.starts },
        history: { ...wider?.history, ...state.history },
      }));
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, dayId, date, exerciseKey, revision, retry]);

  return useUpcomingTrainingStore((state) => (state.date === date ? state : NO_TRAINING));
}

// The workout that starts from that day opens on the same figures, without
// waiting for its own read (which still runs, and wins).
useAppStore.subscribe(({ currentWorkout: workout }) => {
  if (!isActiveWorkout(workout) || usePreviousTargetsStore.getState().workoutId === workout.id) return;
  const { dayId, date, targets, history, older, starts } = useUpcomingTrainingStore.getState();
  if (!dayId || workout.split_day_id !== dayId || workout.date !== date || workout.sets.some((set) => set.completed)) return;
  usePreviousTargetsStore.setState({ workoutId: workout.id, targets, history, older, starts });
});

/** Last time's numbers for this workout ({} until the lookup lands). */
export function usePreviousTargets(workoutId: string | null): PreviousWorkoutSetMap {
  return usePreviousTargetsStore((state) => (workoutId && state.workoutId === workoutId ? state.targets : NO_TARGETS));
}

/** The same, outside a component (Finish). */
export function previousTargetsFor(workoutId: string): PreviousWorkoutSetMap {
  const state = usePreviousTargetsStore.getState();
  return state.workoutId === workoutId ? state.targets : NO_TARGETS;
}

/** Each movement's recent sessions for this workout, for set targets ({} until the lookup lands). */
export function usePreviousHistory(workoutId: string | null): MovementHistoryMap {
  return usePreviousTargetsStore((state) => (workoutId && state.workoutId === workoutId ? state.history : NO_HISTORY));
}

/** The same, outside a component (Finish). */
export function previousHistoryFor(workoutId: string): MovementHistoryMap {
  const state = usePreviousTargetsStore.getState();
  return state.workoutId === workoutId ? state.history : NO_HISTORY;
}

/** Where this workout's first-time movements start ({} until the wider read lands). */
export function usePreviousStarts(workoutId: string | null): FirstTimeStarts {
  return usePreviousTargetsStore((state) => (workoutId && state.workoutId === workoutId ? state.starts : NO_STARTS));
}

/** The same, outside a component (Finish). */
export function previousStartsFor(workoutId: string): FirstTimeStarts {
  const state = usePreviousTargetsStore.getState();
  return state.workoutId === workoutId ? state.starts : NO_STARTS;
}

/**
 * Last time's note per movement, for the live workout. Kept in a store so the
 * movement sheet (its own screen) reads the same lookup Train made.
 */
export const usePreviousNotesStore = create<{ workoutId: string | null; notes: PreviousMovementNotes }>(() => ({
  workoutId: null,
  notes: {},
}));

export function usePreviousNotes(session: SessionModel | null): PreviousMovementNotes {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const exerciseKey = session ? session.movements.map((movement) => movement.exerciseId).sort().join(',') : '';
  const workoutId = session?.workoutId ?? null;
  const date = session?.date ?? null;
  const notes = usePreviousNotesStore((state) => (state.workoutId === workoutId ? state.notes : null));
  const returns = useSignalReturns();

  useEffect(() => {
    if (!userId || !workoutId || !date || !exerciseKey) return;
    let cancelled = false;
    void fetchPreviousMovementNotes({ userId, workoutId, date, exerciseIds: exerciseKey.split(',') }).then((result) => {
      if (!cancelled && result) usePreviousNotesStore.setState({ workoutId, notes: result });
    });
    return () => {
      cancelled = true;
    };
  }, [userId, workoutId, date, exerciseKey, returns]);

  return notes ?? {};
}

/** Re-renders every `intervalMs` while mounted. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

async function startDayWorkout(startWorkout: (dayId: string, items?: FlexiblePlanItem[], onCreated?: (id: string) => void) => Promise<Workout | null>, dayId: string): Promise<boolean> {
  try {
    // Changes made to the day before Start are saved with the workout. They
    // are kept until it has started, so a failed Start loses nothing.
    const items = adaptive ? startingItems(dayId) : undefined;
    let created: string | undefined;
    const workout = await startWorkout(dayId, items, (id) => { created = id; });
    if (!workout) return false;
    // Joining another start or resuming another device's workout does not
    // consume this phone's plan. Nor does a change made while Start ran.
    if (items && workout.id === created && workout.split_day_id === dayId
      && workout.user_id === useAuthStore.getState().user?.id && JSON.stringify(startingItems(dayId)) === JSON.stringify(items)) resetLineup(dayId);
    haptics.success();
    return true;
  } catch {
    return false;
  }
}

/** Starts a program day's session; the same feedback wherever it is started from. */
export function useStartSession() {
  const startWorkout = useAppStore((state) => state.startWorkout);
  const [starting, setStarting] = useState<string | null>(null);
  const start = async (dayId: string): Promise<boolean> => {
    setStarting(dayId);
    const ok = await startDayWorkout(startWorkout, dayId);
    setStarting(null);
    if (!ok) {
      haptics.error();
      Alert.alert('Could not start', 'Check your connection and try again.');
    }
    return ok;
  };
  return { starting, start };
}
