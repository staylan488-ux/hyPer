import { useEffect } from 'react';

import { forgetSet, readKeptSets } from '@/lib/keptSets';
import { useAppStore } from '@/stores/appStore';
import { isSetSaving } from '@/stores/workoutSlice';

/**
 * Picks up the sets that were not saved when the app was last closed, and
 * saves them now, as they were logged: the workout was just read, so there is
 * a signal. A set the server has logged stays as it is there.
 */
export function resumeKeptSets() {
  const { currentWorkout, unsavedSets, logSet } = useAppStore.getState();
  if (!currentWorkout) return;
  const { id: workoutId, user_id: userId, sets } = currentWorkout;
  const open = Object.entries(readKeptSets(userId, workoutId)).filter(([setId]) => {
    // Shown as logged, but by its own save: nothing the server has said yet.
    if (isSetSaving(setId)) return false;
    const row = sets.find(({ id }) => id === setId);
    if (row && !row.completed) return !unsavedSets[setId];
    forgetSet(userId, workoutId, setId);
    return false;
  });
  if (open.length === 0) return;
  // Unsaved first: logging a set from there keeps the time it was done.
  useAppStore.setState({
    unsavedSets: { ...unsavedSets, ...Object.fromEntries(open.map(([setId, set]) => [setId, { ...set, completed: true, failed: true }])) },
  });
  for (const [setId, { weight, reps, rpe }] of open) {
    // If it fails again it is "Not saved" with Retry, as any other.
    void logSet(setId, weight, reps, rpe ?? undefined).catch(() => {});
  }
}

/** Mounted once (tab layout): runs when a live workout is first read. */
export function useResumeKeptSets() {
  const workoutId = useAppStore((state) => state.currentWorkout?.id ?? null);
  useEffect(() => {
    if (workoutId) resumeKeptSets();
  }, [workoutId]);
}
