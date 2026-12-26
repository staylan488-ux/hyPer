// What can be done with a workout or an activity in History, the same from a
// row's swipe and a piece's held menu.
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';

import { captureAccountScope } from '@/lib/accountScope';
import { formatActivityStartTime, resolveActivityTitle } from '@/lib/activitySessions';
import { historyWorkoutTitle, type HistoryWorkout } from '@/lib/historyMonth';
import { useAppStore } from '@/stores/appStore';
import type { ActivitySession } from '@/types';
import { showActionSheet } from '~/components/HoldMenu';
import { isPreviewActive } from '~/platform/previewFlag';

import { announce } from './accessibility';
import { haptics } from './haptics';
import {
  confirmDeleteActivity,
  confirmDeleteWorkout,
  historyActivityName,
  inspectWorkoutMovementRemoval,
  mergeActivities,
  removePastMovement,
  syncActivities,
} from './history';
import { activityMergeMessage } from './historyDay';
import type { HistoryBase } from './historyRoutes';
import type { MenuAction } from './menu';

/** `base`: the tab History is open in, so what it opens goes back there. */
export function workoutActions(workout: HistoryWorkout, base: HistoryBase = '/train') {
  const title = historyWorkoutTitle(workout);
  const open = () => router.push({ pathname: `${base}/past`, params: { id: workout.id } });
  const remove = () => void confirmDeleteWorkout(title, workout.id, { onDeleted: () => announce(`${title} deleted`) });
  const menu: MenuAction[] = [
    { title: 'Open', symbol: 'arrow.up.right.square', run: open },
    { title: 'Delete workout', symbol: 'trash', destructive: true, run: remove },
  ];
  return { open, remove, menu };
}

/** How long the question waits to learn what else is in the workout before it is asked without that. */
const INSPECT_MS = 1500;
/** A second swipe on the same movement while its lookup runs asks nothing. */
const inspecting = new Set<string>();

type MovementRemoval = {
  workoutId: string;
  exerciseId: string;
  /** The movement, as the page names it. */
  name: string;
  /** Which workout, from outside it: "Mon, Aug 3", or "today". Null on the workout's own page. */
  when: string | null;
  /** Runs once Remove is chosen, before it has gone through. */
  onConfirmed?: () => void;
  /** False once the caller left the screen, so a late alert never appears over another page. */
  stillHere?: () => boolean;
};

/** What the question says would be left: `others` is how many movements that is, or null when it could not be read. */
export function removalMessage(name: string, when: string | null, others: number | null): string {
  if (others === null) return when ? `Its sets are removed from ${when}’s workout.` : 'Its sets are removed from this workout.';
  if (others > 0) {
    return when
      ? `Only ${name} is removed from ${when}. The rest of that workout stays.`
      : `Only ${name} is removed. The rest of this workout stays.`;
  }
  return when
    ? `It’s the only movement in ${when}’s workout. Removing it leaves that workout empty.`
    : 'It’s the only movement in this workout. Removing it leaves the workout empty.';
}

/**
 * Asks before taking one movement out of one past workout, saying what stays,
 * then removes it. The same from the movement's own page and the workout's.
 * Resolves true once removed, false when kept or not removed.
 */
export async function confirmRemoveMovement({ workoutId, exerciseId, name, when, onConfirmed, stillHere }: MovementRemoval): Promise<boolean> {
  const key = `${workoutId}:${exerciseId}`;
  if (inspecting.has(key)) return false;
  const isCurrent = captureAccountScope();
  const active = () => isCurrent() && (!stillHere || stillHere());
  inspecting.add(key);
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let left: { otherMovementCount: number } | null;
  try {
    left = await Promise.race([
      inspectWorkoutMovementRemoval(workoutId, exerciseId).catch(() => null),
      new Promise<null>((resolve) => {
        waiting = setTimeout(() => resolve(null), INSPECT_MS);
      }),
    ]);
  } finally {
    clearTimeout(waiting);
    inspecting.delete(key);
  }
  if (!active()) return false;
  return new Promise((resolve) => {
    Alert.alert(
      `Remove ${name}?`,
      removalMessage(name, when, left?.otherMovementCount ?? null),
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (!isCurrent()) {
              resolve(false);
              return;
            }
            onConfirmed?.();
            void removePastMovement(workoutId, exerciseId).then((removed) => {
              if (!isCurrent()) {
                resolve(false);
                return;
              }
              if (removed) {
                haptics.success();
                announce(when ? `${name} removed from ${when}` : `${name} removed`);
              } else {
                haptics.error();
                Alert.alert('Not removed', 'Check your connection and try again.');
              }
              resolve(removed);
            });
          },
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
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
export function activityActions(activity: ActivitySession, sameDay: readonly ActivitySession[], base: HistoryBase = '/train') {
  const title = historyActivityName(activity, sameDay);
  const others = sameDay.filter((entry) => entry.id !== activity.id);
  const open = () => router.push({ pathname: `${base}/activity-view`, params: { id: activity.id } });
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
export function useWhoopSyncMenu() {
  const whoop = useAppStore((state) => state.whoopConnection);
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
  if (!isPreviewActive() && !whoop) return [];
  // Pulling down reloads History itself. Only this action syncs WHOOP.
  return [{
    type: 'menu' as const,
    label: 'History options',
    icon: { type: 'sfSymbol' as const, name: 'ellipsis' as const },
    menu: {
      items: [{
        type: 'action' as const,
        label: syncing ? 'Syncing…' : 'Sync WHOOP',
        icon: { type: 'sfSymbol' as const, name: 'arrow.triangle.2.circlepath' as const },
        disabled: syncing,
        onPress: () => { haptics.tap(); void sync(); },
      }],
    },
  }];
}
