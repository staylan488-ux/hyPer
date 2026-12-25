import { useSegments } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useNativeHealthSync } from '@/hooks/useNativeHealthSync';
import { useWhoopForegroundSync } from '@/hooks/useWhoopForegroundSync';
import { useKeepAwakeWhile } from '@/lib/keepAwake';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { resetNutritionRange } from '~/components/ProgressCharts';
import { WorkoutAccessory } from '~/components/WorkoutAccessory';
import { adaptive } from '~/lib/adaptive';
import { useTabBarExpand, useWorkoutBarShown } from '~/lib/workoutBar';
import { useAccountData, useAccountDay } from '~/lib/accountData';
import { useReloadWhenBack } from '~/lib/backOnline';
import { useFinishedStore } from '~/lib/finished';
import { resetLeaving } from '~/lib/finishWorkout';
import { resetFuel } from '~/lib/fuel';
import { useFuelReminder } from '~/lib/fuelReminder';
import { haptics } from '~/lib/haptics';
import { useHealthCarryOver } from '~/lib/healthCarryOver';
import { resetHistory } from '~/lib/history';
import { useLaunchActionRunner } from '~/lib/launch';
import { useNotesStore } from '~/lib/notes';
import { useReloadOnReconnect } from '~/lib/reconnect';
import { resetLiftsSummary, usePriorRecordsLookup, usePriorRecordsStore } from '~/lib/records';
import { useResumeKeptSets } from '~/lib/resumeSets';
import { useRestFinish, useRestLifecycle, useRestPreferences, useRestStore } from '~/lib/rest';
import {
  useFocusStore,
  usePendingSkips,
  usePreviousNotesStore,
  resetUpcomingTraining,
  usePreviousTargetsLookup,
  usePreviousTargetsStore,
  useSessionModel,
  useWorkoutDayPlan,
} from '~/lib/session';
import { isLiveWorkout } from '~/lib/sessionModel';
import '~/lib/setSaveBackground';
import { useTargetEditSync } from '~/lib/targetEdits';
import { resetTodayPlan, useTodayPlan } from '~/lib/today';
import { resetTrainingHours } from '~/lib/trainingHours';
import { useWidgetSnapshot } from '~/lib/widgets';
import { resetWeekFit } from '~/lib/weekFit';
import { resetWeekMuscles } from '~/lib/weekMuscles';
import { useWorkoutActivity } from '~/lib/workoutActivity';
import { resetWeekCheckIn } from '~/lib/weekCheckIn';
import { loadWeights, resetYou, useHealthStore } from '~/lib/you';
import { dynamicInk } from '~/theme/blanc';

// Sheets that belong to the live workout; the screen stays awake under them too.
const WORKOUT_SHEETS = new Set(['movement', 'rest', 'warm-up', 'swap', 'session-done']);
const SELECTED_LABEL_STYLE = { selected: { color: dynamicInk } };
const TAB_SCREEN_LISTENERS = { tabPress: () => haptics.tap() };

export default function TabsLayout() {
  // Subscribe only to what NativeTabs actually renders: whether a workout is
  // live, whether the bottom accessory bar is shown, and temporary bar expand.
  // Sets, food logs, route transitions and sync hooks run in isolated siblings
  // so they never rebuild NativeTabs.
  const live = useAppStore((state) => isLiveWorkout(state.currentWorkout));
  const barShown = useWorkoutBarShown((state) => state.shown);
  const accessory = live && barShown;

  // A request to open the bar out: no shrinking for a moment, then as before.
  const expandRequests = useTabBarExpand((state) => state.requests);
  const [expanding, setExpanding] = useState(false);
  useEffect(() => {
    if (expandRequests === 0) return;
    const start = setTimeout(() => setExpanding(true), 600);
    const end = setTimeout(() => setExpanding(false), 3000);
    return () => {
      clearTimeout(start);
      clearTimeout(end);
    };
  }, [expandRequests]);

  return (
    <>
      <WidgetSyncEffects />
      <WorkoutEffects />
      <AccountSyncEffects />
      <NativeTabs
        tintColor={dynamicInk}
        labelStyle={SELECTED_LABEL_STYLE}
        // Let the bar minimize on long pages without adding travel to short summaries.
        minimizeBehavior={expanding ? 'never' : 'onScrollDown'}
        // iOS's tab bar has no tap feedback of its own, so a press gets one here.
        screenListeners={TAB_SCREEN_LISTENERS}>
        {accessory ? (
          <NativeTabs.BottomAccessory>
            <WorkoutAccessory />
          </NativeTabs.BottomAccessory>
        ) : null}

        <NativeTabs.Trigger name="today">
          <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} />
          <NativeTabs.Trigger.Label>Today</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="train">
          <NativeTabs.Trigger.Icon sf={{ default: 'dumbbell', selected: 'dumbbell.fill' }} />
          <NativeTabs.Trigger.Label>Train</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="fuel">
          <NativeTabs.Trigger.Icon sf="fork.knife" />
          <NativeTabs.Trigger.Label>Fuel</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>

        <NativeTabs.Trigger name="you">
          <NativeTabs.Trigger.Icon sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }} />
          <NativeTabs.Trigger.Label>You</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      </NativeTabs>
    </>
  );
}

/**
 * Keeps the shared Today plan store warm (first mounted, so every tab and sheet
 * reuses its single set of reads) and mirrors today's Fuel and Training figures
 * into the home-screen widgets.
 */
function WidgetSyncEffects() {
  return (
    <>
      <TodayPlanSync />
      <WidgetSnapshotSync />
    </>
  );
}

function TodayPlanSync() {
  useTodayPlan();
  return null;
}

function WidgetSnapshotSync() {
  // The home-screen widgets' Fuel and Training figures.
  useWidgetSnapshot();
  return null;
}

/**
 * Live-workout side effects, split by trigger so logged sets never re-run route
 * checks and route changes never rebuild the workout activity card.
 */
function WorkoutEffects() {
  return (
    <>
      <WorkoutSessionEffects />
      <WorkoutRouteEffects />
      <RestEffects />
    </>
  );
}

function WorkoutSessionEffects() {
  const session = useSessionModel();
  useWorkoutDayPlan();
  // Sets the app was closed on before they were saved.
  useResumeKeptSets();
  // Last time's numbers, for Train, the movement sheet and Finish wherever it is tapped.
  usePreviousTargetsLookup(session);
  // Each movement's records before this workout, so Session complete can name new ones.
  usePriorRecordsLookup(session);
  useWorkoutActivity(session);
  return null;
}

function WorkoutRouteEffects() {
  const live = useAppStore((state) => isLiveWorkout(state.currentWorkout));
  const segments = useSegments() as string[];
  const firstSegment = segments[0] ?? '';
  const secondSegment = segments[1] ?? '';
  const segmentCount = segments.length;

  // A live workout never lets the screen lock mid-set.
  const onTrain = firstSegment === '(tabs)' ? secondSegment === 'train' : WORKOUT_SHEETS.has(firstSegment);
  useKeepAwakeWhile(live && onTrain);

  // The bar repeats the live workout, so it steps aside on the two screens that
  // already show it: Today's live card and Train's set card. During a rest it
  // stays on Train too, with the countdown. A sheet over a screen keeps that
  // screen's choice, so the bar never pops in behind it.
  const resting = useRestStore((state) => state.session !== null && state.session.status !== 'completed');
  const showsWorkoutRef = useRef(false);
  useLayoutEffect(() => {
    const onTabRoot = firstSegment === '(tabs)'
      ? segmentCount === 2 && (secondSegment === 'today' || secondSegment === 'train')
      : null;
    if (onTabRoot !== null) {
      // The adaptive Train page already has the interactive countdown.
      showsWorkoutRef.current = onTabRoot && !(!adaptive && secondSegment === 'train' && resting);
    }
    const shown = live && !showsWorkoutRef.current;
    if (useWorkoutBarShown.getState().shown !== shown) {
      useWorkoutBarShown.setState({ shown });
    }
  }, [live, resting, firstSegment, secondSegment, segmentCount]);

  return null;
}

function RestEffects() {
  useRestLifecycle();
  useRestFinish();
  useRestPreferences();
  return null;
}

/** Account load, reminders, quick actions, WHOOP/Health sync and sign-out cleanup. */
function AccountSyncEffects() {
  useAccountData();
  useReloadOnReconnect();
  // The optional fuel reminder (You) follows today's food and targets.
  useFuelReminder();
  // Unsaved target changes kept on the phone restore at launch and retry when the app returns.
  useTargetEditSync();
  // What could not load without a signal loads once it is back.
  useReloadWhenBack();
  // Snap a meal, Log food or Train pressed outside the app, run once the app is up.
  useLaunchActionRunner();
  // WHOOP catches up when the app comes back, and Apple Health weights flow in
  // once turned on in You.
  const userId = useAuthStore((state) => state.user?.id);
  useWhoopForegroundSync(userId);
  // The released app turns Health sync back on once if the Capacitor app had it on.
  const healthReady = useHealthCarryOver(userId);
  // It follows the switch in You: Stop prevents further import pages (an
  // upload already sent may finish); turning it on needs no relaunch. New
  // weigh-ins reach You's body weight as they arrive.
  const healthOn = useHealthStore((state) => state.enabled);
  useNativeHealthSync(healthReady && healthOn ? userId : undefined, loadWeights);
  // The tabs unmount only on sign-out: leave nothing of this account behind.
  // (The rest, its notification and the lock-screen card are cleared by the
  // shared sign-out guard in useRestLifecycle. The fuel reminder clears itself
  // (useFuelReminder).)
  useEffect(
    () => () => {
      useFocusStore.getState().focus(null);
      usePendingSkips.setState({ workoutId: null, skips: {} });
      useNotesStore.setState({ workoutId: null, drafts: {}, base: null, status: {} });
      resetHistory();
      resetLiftsSummary();
      resetLeaving();
      resetYou();
      resetFuel();
      resetWeekCheckIn();
      resetTodayPlan();
      resetUpcomingTraining();
      resetWeekFit();
      resetTrainingHours();
      resetWeekMuscles();
      resetNutritionRange();
      useWorkoutBarShown.setState({ shown: false });
      useFinishedStore.setState({ summary: null });
      useAccountDay.setState({ loading: true });
      usePreviousNotesStore.setState({ workoutId: null, notes: {} });
      usePreviousTargetsStore.setState({ workoutId: null, targets: {}, history: {}, older: {}, starts: {} });
      usePriorRecordsStore.setState({ workoutId: null, records: {} });
    },
    [],
  );

  return null;
}
