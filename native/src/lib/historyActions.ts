// What can be done with a workout or an activity in History, the same from a
// row's swipe and a piece's held menu.
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';

import { formatActivityStartTime, resolveActivityTitle } from '@/lib/activitySessions';
import { historyWorkoutTitle, type HistoryWorkout } from '@/lib/historyMonth';
import type { ActivitySession } from '@/types';
import { showActionSheet } from '~/components/HoldMenu';

import { announce } from './accessibility';
import { haptics } from './haptics';
import { confirmDeleteActivity, confirmDeleteWorkout, historyActivityName, mergeActivities, syncActivities } from './history';
import { activityMergeMessage } from './historyDay';
import type { MenuAction } from './menu';

export function workoutActions(workout: HistoryWorkout) {
  const title = historyWorkoutTitle(workout);
  const open = () => router.push({ pathname: '/train/past', params: { id: workout.id } });
  const remove = () => void confirmDeleteWorkout(title, workout.id, { onDeleted: () => announce(`${title} deleted`) });
  const menu: MenuAction[] = [
    { title: 'Open', symbol: 'arrow.up.right.square', run: open },
    { title: 'Delete workout', symbol: 'trash', destructive: true, run: remove },
  ];
  return { open, remove, menu };
}

function confirmMerge(first: ActivitySession, second: ActivitySession) {
  const message = activityMergeMessage(first, second);
  if (!message) return;
  Alert.alert('Merge activities?', message, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Merge',
      style: 'destructive',
      onPress: async () => {
        if (await mergeActivities([first, second])) haptics.success();
        else {
          haptics.error();
          Alert.alert('Not merged', 'Check your connection and try again.');
        }
      },
    },
  ]);
}

/** `sameDay`: the day's activities, to merge one WHOOP split into several. `merge` is null with nothing to merge. */
export function activityActions(activity: ActivitySession, sameDay: readonly ActivitySession[]) {
  const title = historyActivityName(activity, sameDay);
  const others = sameDay.filter((entry) => entry.id !== activity.id);
  const open = () => router.push({ pathname: '/train/activity-view', params: { id: activity.id } });
  const edit = () => router.push({ pathname: '/activity', params: { id: activity.id } });
  const remove = () => void confirmDeleteActivity(activity, { onDeleted: () => announce(`${title} deleted`) });
  const mergeChoices: MenuAction[] = others.map((entry) => {
    const name = historyActivityName(entry, sameDay);
    return {
      title: name,
      subtitle: name === resolveActivityTitle(entry) ? formatActivityStartTime(entry.started_at) ?? undefined : undefined,
      run: () => confirmMerge(activity, entry),
    };
  });
  const merge = others.length === 0 ? null : () =>
    showActionSheet(
      `Merge ${title} with`,
      mergeChoices.map((choice) => ({ ...choice, title: choice.subtitle ? `${choice.title} · ${choice.subtitle}` : choice.title })),
      'For one session WHOOP recorded as several.',
    );
  const menu: MenuAction[] = [
    { title: 'Open', symbol: 'arrow.up.right.square', run: open },
    { title: 'Edit', symbol: 'pencil', run: edit },
    ...(others.length > 0 ? [{ title: 'Merge with', symbol: 'arrow.triangle.merge', children: mergeChoices }] : []),
    { title: 'Delete', symbol: 'trash', destructive: true, run: remove },
  ];
  return { open, remove, merge, menu };
}

/** Reads WHOOP again. A sync that worked shows itself; only a failure needs words, and VoiceOver hears either. */
export function useWhoopSync() {
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    const message = await syncActivities();
    setSyncing(false);
    if (message === 'Sync failed' || message === 'Sync unavailable') {
      haptics.error();
      Alert.alert(message);
    } else {
      haptics.success();
      announce(message);
    }
  };
  return { syncing, sync };
}
