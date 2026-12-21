// Replaces ../src/lib/restNotifications.ts (see metro.config.js): the "Rest
// over" notification, scheduled for the rest's end so it reaches you with the
// phone locked or the app in the background, in a single slot. Local only: the
// app asks for no push permission.
import * as Notifications from 'expo-notifications';
import { Alert } from 'react-native';

import { adaptive } from '~/lib/adaptive';
import { isFuelReminderId } from '~/lib/fuelReminderPlan';

/** One slot: scheduling again replaces the pending one. */
const REST_NOTIFICATION_ID = 'hyper-rest-over';

// The app's one notification handler. With the app in front, rest ends with a
// haptic and the sound, no banner: the screen already shows it. The fuel
// reminder goes quietly to Notification Center (no banner, no sound): Fuel
// and Today already show the figures, and it is there once you leave.
// Anything else presents normally.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const id = notification.request.identifier;
    const rest = id === REST_NOTIFICATION_ID;
    const reminder = isFuelReminderId(id);
    return { shouldPlaySound: !reminder, shouldSetBadge: false, shouldShowBanner: !rest && !reminder, shouldShowList: !rest };
  },
});

let permissionRequested = false;
const DEFERRED_AT = 'hyper.rest-alerts-deferred-at';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** This is a device prompt. Relaunching tomorrow shouldn't interrupt another set. */
function deferredRecently() {
  try {
    const when = Number(globalThis.localStorage?.getItem(DEFERRED_AT));
    const elapsed = Date.now() - when;
    return when > 0 && elapsed >= 0 && elapsed < WEEK_MS;
  } catch {
    return false;
  }
}

/**
 * Says why before iOS asks: its own prompt names only the app, and it came up
 * the moment the first set was logged with nothing to say it was the rest
 * timer. Not now leaves iOS's question for a later week.
 */
function explainRestAlerts(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert('Rest alerts', 'hyPer can tell you when rest is over, even with your phone locked.', [
      { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Continue', onPress: () => resolve(true) },
    ]);
  });
}

// Adaptive explains this in the resting workout. Scheduling must never wait
// for a person to answer, since a pause, extension or stop can come first.
export async function canOfferRestAlerts() {
  if (permissionRequested || deferredRecently()) return false;
  const status = await Notifications.getPermissionsAsync();
  return !status.granted && status.canAskAgain && !permissionRequested;
}

export async function answerRestAlerts(allow: boolean) {
  if (permissionRequested) return false;
  permissionRequested = true;
  if (!allow) {
    try {
      globalThis.localStorage?.setItem(DEFERRED_AT, String(Date.now()));
    } catch {
      // Still defer until the next launch if storage is unavailable.
    }
    return false;
  }
  const requested = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowSound: true, allowBadge: false },
  });
  return requested.granted;
}

/** Ask once, the first time a rest runs, so the iOS prompt appears in context. */
async function ensurePermission(): Promise<boolean> {
  const status = await Notifications.getPermissionsAsync();
  if (status.granted) return true;
  if (adaptive || permissionRequested || !status.canAskAgain || deferredRecently()) return false;
  return answerRestAlerts(await explainRestAlerts());
}

// Schedule and cancel run in call order, so a pause right after a start can
// never leave the start's notification behind.
let tail: Promise<void> = Promise.resolve();
function inOrder(step: () => Promise<void>): Promise<void> {
  tail = tail.then(step).catch(() => {
    // A safety net, not the timer itself: fail quietly.
  });
  return tail;
}

/** Schedules "Rest over" for the rest's end, naming the set that's up. */
export function scheduleRestEndNotification(endsAtIso: string, nextUpLabel?: string | null): Promise<void> {
  const endsAt = new Date(endsAtIso).getTime();
  return inOrder(async () => {
    if (!Number.isFinite(endsAt) || endsAt <= Date.now()) return;
    if (!(await ensurePermission()) || endsAt <= Date.now()) return;
    await Notifications.scheduleNotificationAsync({
      identifier: REST_NOTIFICATION_ID,
      content: { title: 'Rest over', body: nextUpLabel || 'Next set', sound: 'default' },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: endsAt },
    });
  });
}

export function cancelRestEndNotification(): Promise<void> {
  return inOrder(() => Notifications.cancelScheduledNotificationAsync(REST_NOTIFICATION_ID));
}

/** Clears a delivered "Rest over" from the lock screen once the app is back in front. */
export function dismissDeliveredRestNotification(): Promise<void> {
  return inOrder(() => Notifications.dismissNotificationAsync(REST_NOTIFICATION_ID));
}
