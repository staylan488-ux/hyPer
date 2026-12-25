import { router } from 'expo-router';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { Alert, Keyboard } from 'react-native';
import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { prepareWorkoutFinish } from '@/lib/workoutFinish';

import { adaptive } from './adaptive';
import { summarize, useFinishedStore } from './finished';
import { haptics } from './haptics';
import { deletePastWorkout } from './history';
import { flushNotes } from './notes';
import { stopRest, useRestStore } from './rest';
import { ensurePriorRecords } from './records';
import { liveSessionModel, previousHistoryFor, previousStartsFor, previousTargetsFor } from './session';
import { skippedLine, type SessionModel } from './sessionModel';
import { keepGlassPlace, layersSeen } from './workoutGlass';

// One finish at a time across every Finish button (Today and Train are both
// mounted): a second tap anywhere while it saves does nothing.
type FinishAttempt = { userId: string };
const useClosing = create<{ attempt: FinishAttempt | null }>(() => ({ attempt: null }));
// The page the workout was finished from stays up, as it was, until the
// finished block has faded in over it. Otherwise Train would turn to the next
// workout first, and the glass would blink out on its way.
type Leaving = { userId: string; session: SessionModel; rest: ReturnType<typeof useRestStore.getState>['session'] };
export const useLeaving = create<{ page: Leaving | null }>(() => ({ page: null }));
const LEAVING_MS = 700;

/** Sign-out drops both the visible handover and any pending finish immediately. */
export function resetLeaving() {
  useLeaving.setState({ page: null });
  useClosing.setState({ attempt: null });
}

useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) resetLeaving();
});
type FinishChoice = 'finish' | 'template' | 'discard';

/**
 * Finishing the live workout, wherever Finish is tapped (Train's header, its
 * "All sets logged" card, Today's session card): ask (unless a program
 * session is fully logged with nothing skipped), save the notes, close it,
 * then show the summary. `finish` keeps its identity, so a header built
 * once can call it; a second tap while it saves does nothing.
 */
export function useFinishWorkout(session: SessionModel | null) {
  const latest = useRef(session);
  useLayoutEffect(() => { latest.current = session; }, [session]);
  const userId = useAuthStore((state) => state.user?.id);
  const closing = useClosing((state) => !!userId && state.attempt?.userId === userId);

  const finish = useCallback(() => {
    const current = latest.current;
    if (!current || !userId || useClosing.getState().attempt) return;
    const attempt = { userId };
    const currentScope = captureAccountScope();
    const isCurrentAccount = () => currentScope() && useAuthStore.getState().user?.id === userId;
    const sameWorkout = () => {
      const workout = useAppStore.getState().currentWorkout;
      return isCurrentAccount() && workout?.id === current.workoutId && workout.user_id === userId;
    };
    const isCurrentWorkout = () => sameWorkout() && useClosing.getState().attempt === attempt;
    const clearPage = () => {
      if (useLeaving.getState().page?.session.workoutId === current.workoutId && useClosing.getState().attempt === attempt) {
        useLeaving.setState({ page: null });
      }
    };
    const prepare = prepareWorkoutFinish(current.workoutId, liveSessionModel);

    const closeWorkout = async (choice: FinishChoice) => {
      if (!isCurrentWorkout()) return;
      // Notes typed during the workout land before it closes.
      const notesSaved = await flushNotes();
      if (!isCurrentWorkout()) return;
      if (!notesSaved) {
        haptics.error();
        Alert.alert('Note not saved', 'The workout is still open. Check your connection and try again.');
        return;
      }
      // A set still saving lands first and counts in the summary. One that
      // fails keeps the workout open, with Retry on its card.
      const prepared = await prepare();
      if (!isCurrentWorkout()) return;
      if (prepared.kind === 'save-failed') {
        haptics.error();
        Alert.alert('Not saved', 'The workout is still open. Check your connection and try again.');
        return;
      }
      if (prepared.kind === 'changed') return;
      const finished = prepared.session;
      if (choice === 'discard') {
        // The question was about an empty session. A pending log can
        // land while it's open. Never apply that choice to a saved set.
        if (finished.doneCount > 0 || finished.sets.some((set) => set.completed)) {
          Alert.alert('Set saved', 'The workout is still open with your logged sets.');
          return;
        }
        const removed = await deletePastWorkout(finished.workoutId);
        if (!isCurrentAccount()) return;
        if (!removed) {
          haptics.error();
          Alert.alert('Couldn’t discard workout', 'The workout is still open. Check your connection and try again.');
        } else if (!useAppStore.getState().currentWorkout) {
          stopRest();
          haptics.success();
        }
        return;
      }
      const saveTemplate = choice === 'template';
      const finishedAt = new Date();
      const exerciseIds = [...new Set(finished.sets.filter((set) => set.completed).map((set) => set.exercise_id))];
      const { historyRevision } = useAppStore.getState();
      const prior = await ensurePriorRecords(finished.workoutId, exerciseIds, useAppStore.getState().currentWorkout?.user_id);
      if (!isCurrentWorkout()) return;
      const previous = previousTargetsFor(finished.workoutId);
      const history = previousHistoryFor(finished.workoutId);
      const starts = previousStartsFor(finished.workoutId);
      const layers = layersSeen(finished.workoutId);
      const skipped = finished.movements.filter((movement) => movement.skipped).map((movement) => movement.exerciseId);
      const store = useAppStore.getState();
      // A flexible session can be kept as a quick start, notes included.
      if (saveTemplate) await store.saveFlexibleTemplateFromCurrentWorkout();
      // Saving the quick start can outlast an account or workout change.
      // completeWorkout reads the current store, so never hand it a new one.
      if (!isCurrentWorkout()) return;
      // Skipped movements' unlogged sets leave before the workout closes, so
      // History counts what was done; their logged sets stay. A failure keeps
      // the workout open, so Finish can be tried again.
      if (skipped.length) await store.removeUnloggedSets(finished.workoutId, skipped);
      if (!isCurrentWorkout()) return;
      const timer = useRestStore.getState().session;
      const rest = timer?.workoutId === finished.workoutId && timer.status !== 'completed' ? timer : null;
      const page = { userId, session: finished, rest };
      if (adaptive) useLeaving.setState({ page });
      await store.completeWorkout();
      if (!isCurrentAccount() || useClosing.getState().attempt !== attempt || useAppStore.getState().currentWorkout) {
        clearPage();
        return;
      }
      if (saveTemplate) void useAppStore.getState().fetchFlexTemplates({ force: true });
      // An edit to History while closing invalidates even a finished read.
      const records = historyRevision === useAppStore.getState().historyRevision ? prior : {};
      const summary = summarize(finished, previous, finishedAt, records, history, starts, layers);
      useFinishedStore.getState().set(saveTemplate ? { ...summary, savedQuickStart: true } : summary);
      stopRest();
      haptics.success();
      if (adaptive) keepGlassPlace(finished.workoutId, rest);
      router.push('/session-done');
      if (adaptive) setTimeout(() => {
        if (isCurrentAccount() && useLeaving.getState().page === page) useLeaving.setState({ page: null });
      }, LEAVING_MS);
    };
    const close = async (choice: FinishChoice) => {
      if (useClosing.getState().attempt || !sameWorkout()) return;
      useClosing.setState({ attempt });
      Keyboard.dismiss();
      await closeWorkout(choice).catch(() => {
        clearPage();
        if (isCurrentWorkout()) {
          haptics.error();
          Alert.alert('Not saved', 'The workout is still open. Check your connection and try again.');
        }
      }).finally(() => {
        if (useClosing.getState().attempt === attempt) useClosing.setState({ attempt: null });
      });
    };

    // A program session with every set logged and nothing skipped has nothing
    // to warn about or choose: Finish finishes, without asking first.
    const skipped = skippedLine(current);
    if (!current.flexible && current.sets.length > 0 && current.doneCount >= current.sets.length && !skipped) {
      void close('finish');
      return;
    }

    // Keeping it as a quick start replaces one with the same name.
    const state = useAppStore.getState();
    const label = state.currentWorkoutDayPlan?.day_label.trim() ?? '';
    const replaces = current.flexible && label !== '' && state.flexTemplates.some((template) => template.label === label);
    // Logged, but the save failed: finishing now leaves it out.
    const failed = current.movements.flatMap(({ sets }) => sets).filter((set) => !set.completed && state.unsavedSets[set.id]?.failed).length;
    const notSaved = failed > 0 && `${failed} ${failed === 1 ? 'set is' : 'sets are'} not saved and would be left out.`;
    const empty = current.doneCount === 0 && !failed;
    const counted = empty
      ? 'No sets logged. Finish to save this workout to History, or discard it along with any notes.'
      : [`${current.doneCount} of ${current.sets.length} sets logged.`, notSaved, skipped].filter(Boolean).join(' ');
    Alert.alert('Finish workout?', replaces ? `${counted} Saving as a quick start replaces your “${current.dayName}” quick start.` : counted, [
      ...(current.flexible && current.movements.length > 0
        ? [{ text: 'Finish and save as quick start', onPress: () => void close('template') }]
        : []),
      { text: 'Finish', onPress: () => void close('finish') },
      ...(empty ? [{ text: 'Discard workout', style: 'destructive' as const, onPress: () => void close('discard') }] : []),
      { text: 'Keep going', style: 'cancel' as const },
    ]);
  }, [userId]);

  return { finish, closing };
}
