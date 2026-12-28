// The exercises a person made, on native: what an edit changes on the screens
// already open, and hiding one from its row. The rules and the save are shared
// (src/lib/ownExercises.ts).
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';

import { isPendingExerciseId } from '@/lib/customExercises';
import { getExerciseLibrary, onExerciseLibraryEdit, peekExerciseLibrary, replaceInExerciseLibrary } from '@/lib/exerciseLibrary';
import { invalidateMovementHistoryCache } from '@/lib/movementHistory';
import { setExerciseHidden } from '@/lib/ownExercises';
import { withExerciseRow } from '@/lib/splitDraft';
import { useAppStore } from '@/stores/appStore';
import { useSplitEditStore } from '@/stores/splitEditStore';
import type { Exercise } from '@/types';

import { announce } from './accessibility';
import { useWorkoutsRevision } from './accountData';
import { haptics } from './haptics';
import { loadHistoryMonth, useHistoryStore } from './history';
import { renewInLineups } from './lineup';
import { errorMessage } from './movement';

/**
 * Puts a saved edit on every screen: the lists, the program, the workout under
 * way and a program being edited hold copies of the row, so those change at
 * once; History, Lifts and the weekly counts are read again.
 */
export function showEditedExercise(row: Exercise) {
  replaceInExerciseLibrary(row);
  invalidateMovementHistoryCache();
  renewInLineups(row);
  useAppStore.setState((state) => {
    const workout = state.currentWorkout;
    return {
      splits: state.splits.map((split) => withExerciseRow(split, row)),
      activeSplit: state.activeSplit && withExerciseRow(state.activeSplit, row),
      currentWorkout: workout?.sets.some((set) => set.exercise_id === row.id)
        ? { ...workout, sets: workout.sets.map((set) => (set.exercise_id === row.id ? { ...set, exercise: row } : set)) }
        : workout,
      historyRevision: state.historyRevision + 1,
    };
  });
  // An edit under way keeps its own copy; its unsaved mark is about the program, not this.
  useSplitEditStore.setState(({ draft, undo, awaitingRefresh }) => ({
    draft: draft && withExerciseRow(draft, row),
    undo: undo && { ...undo, draft: withExerciseRow(undo.draft, row) },
    awaitingRefresh: awaitingRefresh && withExerciseRow(awaitingRefresh, row),
  }));
  void useAppStore.getState().calculateWeeklyVolume();
  useWorkoutsRevision.getState().bump();
  if (useHistoryStore.getState().loaded) void loadHistoryMonth();
}

/** Whether this row can be edited: the person's own, and already in their library. */
export const isOwnExercise = (exercise: Pick<Exercise, 'id' | 'user_id'>) => Boolean(exercise.user_id) && !isPendingExerciseId(exercise.id);

export const editOwnExercise = (exercise: Pick<Exercise, 'id'>) => router.push({ pathname: '/own-exercise', params: { id: exercise.id } });

/** Hides one from the lists or puts it back, and says how it went. Resolves to whether it did. */
export async function hideOwnExercise(exercise: Pick<Exercise, 'id' | 'name'>, hidden: boolean): Promise<boolean> {
  try {
    showEditedExercise(await setExerciseHidden(exercise.id, hidden));
  } catch (error) {
    haptics.error();
    Alert.alert(hidden ? 'Not hidden' : 'Still hidden', errorMessage(error, 'Check your connection and try again.'));
    return false;
  }
  haptics.success();
  announce(hidden ? `${exercise.name} hidden` : `${exercise.name} is back in the lists`);
  return true;
}

/** The exercise library, following edits made anywhere. Read again on opening: another phone may have added one. */
export function useExerciseLibrary() {
  const [library, setLibrary] = useState<Exercise[] | null>(() => peekExerciseLibrary());
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      const rows = await getExerciseLibrary({ force: true });
      // An edit saved while this was read is only in the kept copy.
      setLibrary(peekExerciseLibrary() ?? rows);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    return onExerciseLibraryEdit(() => setLibrary(peekExerciseLibrary()));
  }, [load]);
  return { library, failed, load };
}
