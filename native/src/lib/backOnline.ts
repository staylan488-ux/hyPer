import { useEffect } from 'react';

import { onSignalBack } from '@/lib/signal';
import { todayKey } from '@/lib/todayRefresh';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { relearnTargets, reloadAccount } from './accountData';
import { useFuelStore } from './fuel';
import { loadHistoryBests, loadHistoryMonth, useHistoryStore } from './history';
import { saveTargetEdits } from './targetEdits';
import { refreshTodayPlan } from './today';
import { loadWeekCheckIn, useWeekCheckInStore } from './weekCheckIn';
import { loadAgentActions, loadAgentGrants, loadTargets, loadWeights, loadYouMeals, useAgentActionsStore, useAgentGrantsStore, useTargetsStore, useWeightStore, useYouMealsStore } from './you';

/**
 * Asks again for what could not load without a signal. The account load (the
 * day, the program, the live workout, targets) keeps what is on screen without
 * a word when it fails, so it runs again whenever `reads` failed, with the
 * profile and WHOOP, as quiet. The rest say so in their stores. Pages that read
 * for themselves use useRetryWhenBack or useSignalReturns.
 */
async function askAgain({ reads }: { reads: boolean }) {
  const { user, profile, fetchProfile, earlyAccess } = useAuthStore.getState();
  if (!user) return;
  void saveTargetEdits();
  const history = useHistoryStore.getState();
  if (history.failed) void loadHistoryMonth();
  if (history.bestsFailed) void loadHistoryBests(history.workouts);
  const weights = useWeightStore.getState();
  if (weights.failed || weights.allFailed) void loadWeights({ all: true });
  if (useYouMealsStore.getState().failed) void loadYouMeals();
  if (useTargetsStore.getState().status === 'error') void loadTargets();
  if (useWeekCheckInStore.getState().failed) void loadWeekCheckIn(todayKey(new Date()));
  if (useAgentGrantsStore.getState().failed) void loadAgentGrants();
  if (useAgentActionsStore.getState().failed) void loadAgentActions();
  if (!reads) return;
  refreshTodayPlan();
  if (!profile) void fetchProfile();
  const { fetchFlexTemplates, fetchWhoopConnection, whoopConnection } = useAppStore.getState();
  void fetchFlexTemplates({ force: true });
  // Early access syncs as well (useWhoopForegroundSync), from its own read.
  if (whoopConnection && !earlyAccess) void fetchWhoopConnection();
  await reloadAccount();
  relearnTargets();
  // The month Fuel shows, when it is not the one today is in.
  if (useFuelStore.getState().status === 'error') await useFuelStore.getState().refresh();
}

/** Mounted once, in the tab layout. */
export function useReloadWhenBack() {
  useEffect(() => onSignalBack((lost) => {
    askAgain(lost).catch((error) => console.error('Reload with the signal back failed:', error));
  }), []);
}
