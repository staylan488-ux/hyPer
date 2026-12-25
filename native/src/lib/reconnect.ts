import { useEffect } from 'react';

import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { relearnTargets, reloadAccount } from './accountData';
import { loadHistoryMonth, useHistoryStore } from './history';
import { saveTargetEdits } from './targetEdits';
import { refreshTodayPlan } from './today';
import { loadYou } from './you';

/** What a launch asks the server for, asked again: the day, You, quick starts, and History if it was opened. */
async function askAgain() {
  refreshTodayPlan();
  void saveTargetEdits();
  void loadYou();
  void useAppStore.getState().fetchFlexTemplates({ force: true });
  if (useHistoryStore.getState().failed) void loadHistoryMonth();
  await reloadAccount();
  relearnTargets();
}

/**
 * An offline launch opens on the phone's copy while the sign-in waits to be
 * refreshed (authStore's `reconnecting`), and everything it asked the server
 * for has failed by then. Once the sign-in is back, asks for it all again.
 */
export function useReloadOnReconnect() {
  useEffect(() => useAuthStore.subscribe((state, previous) => {
    if (!previous.reconnecting || state.reconnecting) return;
    if (!state.user || state.user.id !== previous.user?.id) return;
    askAgain().catch((error) => console.error('Reload after reconnecting failed:', error));
  }), []);
}
