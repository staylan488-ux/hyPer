// Changes to the live workout's movements: set counts, a swap for this workout
// only and switching it back, a skip, the order, adding a movement and taking an
// added one out again, and in a flexible session pairing movements and naming it. Writes go through the
// shared store actions after any notes typed before them have saved.
import { Alert } from 'react-native';

import { useAppStore } from '@/stores/appStore';
import type { Exercise } from '@/types';

import { haptics } from './haptics';
import { afterNotes } from './notes';
import { syncSkipRest } from './rest';
import { liveSessionModel, useFocusStore, usePendingSkips, type SessionModel } from './session';

const setCount = (exerciseId: string) =>
  useAppStore.getState().currentWorkout?.sets.filter((set) => set.exercise_id === exerciseId).length ?? 0;

/**
 * Adds a set, or removes the last unfinished one. The store gives up quietly
 * on a failed write, so this reports whether the count actually changed.
 * It waits its turn behind the workout's other changes: a flexible session
 * rewrites its whole plan, which would undo a skip, reorder or note still saving.
 */
export async function changeSetCount(workoutId: string, exerciseId: string, change: 'add' | 'remove'): Promise<boolean> {
  let changed = false;
  await changeWorkout(workoutId, async () => {
    const before = setCount(exerciseId);
    const store = useAppStore.getState();
    const flexibleItem = store.currentWorkout?.split_day_id === null
      ? store.currentWorkoutDayPlan?.items.find((item) => item.exercise_id === exerciseId)
      : undefined;
    if (flexibleItem) {
      // A flexible session keeps the count in its plan, so "save as quick start"
      // keeps it; a superset pair changes together.
      const target = change === 'add' ? before + 1 : before - 1;
      if (target < 1 || target > 12) return;
      await store.updateFlexibleExerciseMeta(exerciseId, { target_sets: target });
    } else {
      await (change === 'add' ? store.addWorkoutSet(exerciseId) : store.removeLastUncompletedSet(exerciseId));
    }
    const after = setCount(exerciseId);
    changed = change === 'add' ? after > before : after < before;
  });
  return changed;
}

/** Runs a change to this workout once earlier notes have saved; refuses once the workout has closed. */
function changeWorkout(workoutId: string, write: () => Promise<unknown>): Promise<void> {
  return afterNotes(workoutId, async () => {
    if (useAppStore.getState().currentWorkout?.id !== workoutId) throw new Error('This workout is no longer open.');
    await write();
  });
}

/** The replacement keeps the movement's turn when the movement was the one being worked on. */
function handOverFocus(fromId: string, toId: string, wasCurrent: boolean) {
  const focus = useFocusStore.getState();
  if (wasCurrent || focus.exerciseId === fromId) focus.focus(toId);
}

/**
 * Swaps a movement for another exercise for this workout only; the program is
 * untouched. Notes typed before the swap are saved first.
 */
export async function swapMovement(workoutId: string, exerciseId: string, replacement: Exercise, wasCurrent: boolean) {
  await changeWorkout(workoutId, () => useAppStore.getState().substituteWorkoutExercise(exerciseId, replacement));
  handOverFocus(exerciseId, replacement.id, wasCurrent);
}

/** Returns a swapped movement to the one it replaced. */
export async function switchBack(workoutId: string, exerciseId: string, plannedId: string, wasCurrent: boolean) {
  await changeWorkout(workoutId, () => useAppStore.getState().switchBackWorkoutExercise(exerciseId));
  handOverFocus(exerciseId, plannedId, wasCurrent);
}

// Skips save one after another, so a quick skip and undo land in the order tapped.
let skipWrites: Promise<unknown> = Promise.resolve();
let skipCount = 0;
const latestSkip = new Map<string, number>();

function showPendingSkip(workoutId: string, exerciseId: string, skipped: boolean | null) {
  usePendingSkips.setState((state) => {
    const skips = { ...(state.workoutId === workoutId ? state.skips : {}) };
    if (skipped === null) delete skips[exerciseId];
    else skips[exerciseId] = skipped;
    return { workoutId, skips };
  });
}

/**
 * Skips a movement for this workout only, or brings it back; the program is
 * untouched. The screen follows at once and the save comes after; a failed
 * save puts the movement back as it was and says so. Resolves to whether it
 * saved.
 */
export async function setSkipped(
  workoutId: string,
  movement: { exerciseId: string; name: string; done?: number },
  skipped: boolean,
): Promise<boolean> {
  const { exerciseId } = movement;
  const turn = ++skipCount;
  latestSkip.set(exerciseId, turn);
  showPendingSkip(workoutId, exerciseId, skipped);
  // A skipped movement is no longer the one chosen to do next.
  const focus = useFocusStore.getState();
  if (skipped && focus.exerciseId === exerciseId) focus.focus(null);
  syncSkipRest(workoutId, skipped);
  const write = skipWrites
    .catch(() => undefined)
    .then(() => changeWorkout(workoutId, () => useAppStore.getState().skipWorkoutExercise(workoutId, exerciseId, skipped)));
  skipWrites = write;
  try {
    await write;
    return true;
  } catch (error) {
    // Quiet when a newer tap changed it again, or the workout has closed.
    if (latestSkip.get(exerciseId) === turn && useAppStore.getState().currentWorkout?.id === workoutId) {
      haptics.error();
      Alert.alert(
        // A movement with sets logged ends early rather than being skipped.
        skipped ? `${movement.name} not ${movement.done ? 'ended early' : 'skipped'}` : `${movement.name} not brought back`,
        errorMessage(error, 'Check your connection and try again.'),
      );
    }
    return false;
  } finally {
    if (latestSkip.get(exerciseId) === turn) {
      latestSkip.delete(exerciseId);
      showPendingSkip(workoutId, exerciseId, null);
      syncSkipRest(workoutId, !skipped);
    }
  }
}

function firstRemaining(session: SessionModel) {
  return session.movements.find((movement) => !movement.skipped && movement.done < movement.sets.length)?.exerciseId;
}

/** Save this workout's order, keeping superset pairs together. */
export async function reorderMovements(workoutId: string, exerciseIds: string[], followOrder = false) {
  const choice = useFocusStore.getState();
  const before = followOrder && choice.exerciseId ? liveSessionModel() : null;
  await changeWorkout(workoutId, () => useAppStore.getState().reorderWorkoutExercises(workoutId, exerciseIds));
  // Logging pins the next lift. When a drag changes the first unfinished
  // movement, let the session resolve the new order (including A/B rounds).
  // Keep a later tap, an intervening log, or a drag further down the list.
  if (before?.workoutId !== workoutId || choice !== useFocusStore.getState()) return;
  const after = liveSessionModel();
  if (after?.workoutId !== workoutId || after.current?.set.id !== before.current?.set.id) return;
  if (firstRemaining(before) !== firstRemaining(after)) choice.focus(null);
}

const inPlan = (exerciseId: string) =>
  useAppStore.getState().currentWorkoutDayPlan?.items.some((item) => item.exercise_id === exerciseId && !item.hidden) ?? false;

/** Adds a movement with three sets, to any live workout; a planned session's program is untouched. */
export async function addMovement(workoutId: string, exercise: Exercise) {
  await changeWorkout(workoutId, () => useAppStore.getState().addSessionExercise(exercise));
  if (!inPlan(exercise.id)) throw new Error('Could not add the exercise. Try again.');
}

/** Flexible session: pairs a new movement with this one as a superset (this one leads). */
export async function addSupersetPartner(workoutId: string, exerciseId: string, partner: Exercise) {
  await changeWorkout(workoutId, () => useAppStore.getState().addFlexibleSuperset(exerciseId, partner));
  const plan = useAppStore.getState().currentWorkoutDayPlan;
  const group = plan?.items.find((item) => item.exercise_id === exerciseId)?.superset_group_id;
  if (!group || !plan?.items.some((item) => item.exercise_id === partner.id && item.superset_group_id === group)) {
    throw new Error('Could not add the superset. Try again.');
  }
}

/** Flexible session: the pair goes back to two separate movements. */
export function unlinkSuperset(workoutId: string, exerciseId: string) {
  return changeWorkout(workoutId, () => useAppStore.getState().clearFlexibleSuperset(exerciseId));
}

/**
 * Takes a movement out of a flexible session, or a movement added to a planned
 * one; its logged sets stay in the workout.
 */
export async function removeMovement(workoutId: string, exerciseId: string) {
  await changeWorkout(workoutId, () => useAppStore.getState().removeSessionExercise(exerciseId));
  if (inPlan(exerciseId)) throw new Error('Could not remove the exercise. Try again.');
  const focus = useFocusStore.getState();
  if (focus.exerciseId === exerciseId) focus.focus(null);
}

/**
 * Asks, then takes a movement out (from its sheet, or a swipe on its row): any
 * movement of a flexible session, or one added to a planned session. `onRemoved` runs once it is out.
 */
export function confirmRemoveMovement(
  workoutId: string,
  movement: { exerciseId: string; name: string; done: number },
  hooks: { onStart?: () => void; onRemoved?: () => void; onFailed?: () => void } = {},
) {
  Alert.alert(
    `Remove ${movement.name}?`,
    movement.done ? 'Its logged sets stay in this workout.' : 'It comes out of this workout only.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          hooks.onStart?.();
          try {
            await removeMovement(workoutId, movement.exerciseId);
            haptics.success();
            hooks.onRemoved?.();
          } catch (error) {
            haptics.error();
            hooks.onFailed?.();
            Alert.alert('Not removed', errorMessage(error, 'Could not remove the exercise. Try again.'));
          }
        },
      },
    ],
  );
}

/** Flexible session: renames it (an empty name keeps the old one). */
export function renameSession(workoutId: string, label: string) {
  return changeWorkout(workoutId, () => useAppStore.getState().setFlexibleWorkoutLabel(label));
}

/** A store error's own message (they are written for people), else a fallback. */
export const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;
