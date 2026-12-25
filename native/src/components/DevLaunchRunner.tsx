import { router, useNavigationContainerRef, usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';

import { buildPlanSchedule, savePlanSchedule } from '@/lib/planSchedule';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { summarize, useFinishedStore } from '~/lib/finished';
import { today, useFuelStore } from '~/lib/fuel';
import { checkFuelReminderSoon } from '~/lib/fuelReminder';
import { receiveLaunchPress } from '~/lib/launchActions';
import { setSkipped } from '~/lib/movement';
import { startRest, stopRest, useRestStore } from '~/lib/rest';
import { priorRecordsFor } from '~/lib/records';
import { liveSessionModel, previousHistoryFor, previousStartsFor, previousTargetsFor, useFocusStore } from '~/lib/session';
import { buildSessionModel } from '~/lib/sessionModel';
import { useScheduleRevision } from '~/lib/today';
import { useTargetsStore } from '~/lib/you';
import { devScrollTrace, readDevLaunch } from '~/platform/devLaunch';
import { followDevScreens } from '~/platform/devScreen';
import { isPreviewActive } from '~/platform/previewFlag';

/**
 * Debug builds only: opens the launch-argument route and runs a scripted
 * action through the real stores, so a screen state can be checked without
 * tapping. See src/platform/devLaunch.ts.
 */
export function DevLaunchRunner() {
  useEffect(() => {
    if (!__DEV__) return;
    const { route, then, action } = readDevLaunch();
    const timers: ReturnType<typeof setTimeout>[] = [];

    if (route) timers.push(setTimeout(() => router.navigate(route as never), 400));
    if (then) timers.push(setTimeout(() => router.push(then as never), 3000));

    if (action === 'probeTimeout') {
      // With EXPO_PUBLIC_SUPABASE_URL pointing at a server that never answers,
      // a request must fail at timedFetch's deadline instead of hanging.
      timers.push(
        setTimeout(() => {
          const startedAt = Date.now();
          void supabase
            .from('profiles')
            .select('id')
            .limit(1)
            .then(({ status, error }) => {
              console.log(`[probe] status=${status} error=${error?.message ?? 'none'} after ${Date.now() - startedAt} ms`);
            });
        }, 1000),
      );
    }

    if (action === 'previewSession' && isPreviewActive()) {
      timers.push(setTimeout(() => {
        const preview = () => useAuthStore.getState().user?.id === 'preview-user' && isPreviewActive();
        const run = async () => {
          const app = useAppStore.getState();
          const day = app.activeSplit?.days[0];
          if (!preview() || !day || app.currentWorkout?.id !== 'w_current') return;
          await app.deleteWorkout('w_current');
          if (!preview()) return;
          const started = await app.startWorkout(day.id);
          const current = liveSessionModel()?.current;
          if (!preview() || !started || !current) throw new Error('Preview start failed');
          const id = current.set.id;
          await app.logSet(id, 87.5, 9, 8);
          const saved = useAppStore.getState().currentWorkout?.sets.find((set) => set.id === id);
          if (!preview() || !saved?.completed || saved.reps !== 9 || Number(saved.weight) !== 87.5) {
            throw new Error('Preview set was not saved');
          }
          await app.completeWorkout();
          if (useAppStore.getState().currentWorkout) throw new Error('Preview did not finish');
          console.log('[previewSession] started, saved 87.5 × 9, finished');
        };
        void run();
      }, 1700));
    }

    if (action === 'previewMovement' && isPreviewActive()) {
      timers.push(setTimeout(() => {
        const current = liveSessionModel()?.current;
        if (current) router.push({ pathname: '/movement', params: { id: current.movement.exerciseId } });
      }, 1450));
    }

    if (action === 'adaptiveLoop' && isPreviewActive()) {
      // Exercise the same data changes as a save, end rest and finish. Never
      // start or complete a session on the owner's account from this probe.
      const preview = () => useAuthStore.getState().user?.id === 'preview-user' && isPreviewActive();
      timers.push(setTimeout(() => {
        if (!preview()) return;
        const app = useAppStore.getState();
        const current = liveSessionModel()?.current;
        if (!current || app.currentWorkout?.id !== 'w_current') return;
        const { id, exercise_id } = current.set;
        void app.logSet(id, 80, 9, 8).then(() => {
          if (preview() && useAppStore.getState().currentWorkout?.sets.some((set) => set.id === id && set.completed)) {
            startRest(exercise_id, id);
          }
        });
      }, 3100));
      timers.push(setTimeout(() => {
        if (preview() && useRestStore.getState().session?.workoutId === 'w_current') stopRest();
      }, 5900));
    }

    if (action === 'logSet' || action === 'logTwoSets') {
      const logNext = async () => {
        const workout = useAppStore.getState().currentWorkout;
        const next = workout?.sets.find((set) => !set.completed);
        if (!next) return;
        await useAppStore.getState().logSet(next.id, next.weight ?? 0, next.reps ?? 0, next.rpe ?? undefined);
        startRest(next.exercise_id, next.id);
      };
      timers.push(
        setTimeout(() => {
          void logNext().then(() => (action === 'logTwoSets' ? logNext() : undefined));
        }, 1500),
      );
    }

    if (action === 'logFood') {
      timers.push(setTimeout(() => router.push('/log-food'), 900));
    }

    if (action?.startsWith('launch:')) {
      // A press of the Snap a meal control, an App Shortcut or a quick action, as iOS hands it over.
      receiveLaunchPress({ action: action.slice('launch:'.length), atMs: Date.now() });
    }

    if (action === 'switchMovement') {
      // The same path as tapping another movement; the scroll trace shows
      // whether the screen moves.
      timers.push(
        setTimeout(() => {
          const app = useAppStore.getState();
          const session = buildSessionModel(app.currentWorkout, { split: app.activeSplit, plan: app.currentWorkoutDayPlan }, null);
          const other = session?.movements.find(
            (movement) => movement.exerciseId !== session.current?.movement.exerciseId && movement.done < movement.sets.length,
          );
          if (!other) return;
          devScrollTrace.enabled = true;
          console.log(`[switch] focusing ${other.name}`);
          useFocusStore.getState().focus(other.exerciseId);
          setTimeout(() => {
            devScrollTrace.enabled = false;
            console.log('[switch] trace end');
          }, 2500);
        }, 2500),
      );
    }

    if (action === 'skipMovement') {
      // The same path as Skip on the card, for the movement up now.
      timers.push(
        setTimeout(() => {
          const session = liveSessionModel();
          if (session?.current) void setSkipped(session.workoutId, session.current.movement, true);
        }, 1500),
      );
    }

    if (action === 'finish') {
      timers.push(
        setTimeout(() => {
          const app = useAppStore.getState();
          const session = buildSessionModel(app.currentWorkout, { split: app.activeSplit, plan: app.currentWorkoutDayPlan }, null);
          if (!session) return;
          const summary = summarize(session, previousTargetsFor(session.workoutId), new Date(), priorRecordsFor(session.workoutId), previousHistoryFor(session.workoutId), previousStartsFor(session.workoutId));
          void app.completeWorkout().then(() => {
            useFinishedStore.getState().set(summary);
            router.push('/session-done');
          });
        }, 1200),
      );
    }

    if (action === 'fuelReminder') {
      // Today's reminder a minute from now through the real setting and schedule
      // (tap Allow at the prompt); Metro logs what iOS then holds.
      checkFuelReminderSoon();
    }

    if (action === 'noWorkout') {
      // The sample account starts mid-workout; finish it quietly, so a run's
      // Live Activity can be checked on its own.
      timers.push(
        setTimeout(() => {
          if (useAppStore.getState().currentWorkout) void useAppStore.getState().completeWorkout();
        }, 1200),
      );
    }

    if (isPreviewActive() && (action === 'beforeWorkout' || action === 'restDay' || action === 'flexibleDay')) {
      // Only the in-memory sample account starts midway through w_current.
      // Pick weekdays relative to today so the same checks work on any date.
      timers.push(
        setTimeout(() => {
          const app = useAppStore.getState();
          const userId = useAuthStore.getState().user?.id;
          const split = app.activeSplit;
          if (userId !== 'preview-user' || !split || app.currentWorkout?.id !== 'w_current') return;
          const first = (new Date().getDay() + (action === 'restDay' ? 1 : 0)) % 7;
          const schedule = buildPlanSchedule(split, {
            mode: action === 'flexibleDay' ? 'flex' : 'fixed',
            startDate: today(),
            weekdays: [0, 1, 3, 4].map((offset) => (first + offset) % 7),
            firstWeekday: first,
            flexDayIndex: 0,
          });
          void app.deleteWorkout('w_current').then(() => {
            savePlanSchedule(userId, schedule);
            useScheduleRevision.getState().bump();
          });
        }, 600),
      );
    }

    if (action === 'blankAccount' && isPreviewActive()) {
      // Clears the in-memory preview sample data so Day-0 empty states can be checked on simulator.
      timers.push(
        setTimeout(() => {
          const userId = useAuthStore.getState().user?.id;
          if (!userId) return;
          void Promise.all([
            supabase.from('macro_targets').delete().eq('user_id', userId),
            supabase.from('nutrition_profiles').delete().eq('user_id', userId),
            supabase.from('nutrition_logs').delete().eq('user_id', userId),
            supabase.from('splits').delete().eq('user_id', userId),
            supabase.from('workouts').delete().eq('user_id', userId),
          ]).then(() => {
            useAppStore.setState({
              splits: [],
              activeSplit: null,
              currentWorkout: null,
              currentWorkoutDayPlan: null,
              macroTarget: null,
              nutritionProfile: null,
              weeklyVolume: [],
              macroTargetLoadedForUserId: userId,
              nutritionProfileLoadedForUserId: userId,
            });
            useFuelStore.setState({
              logs: [],
              todayTotals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
              status: 'ready',
            });
            useTargetsStore.setState({ status: 'ready' });
          });
        }, 250),
      );
    }

    return () => timers.forEach(clearTimeout);
  }, []);

  return null;
}

/**
 * Debug builds only: opens the screens asked for from the command line
 * (`curl 'localhost:8081/hyper/go?route=/train'`), once the app is past its
 * launch. See scripts/dev-screen.cjs.
 */
export function DevScreenFollower({ ready }: { ready: boolean }) {
  const navigation = useNavigationContainerRef();
  const pathname = usePathname();
  const shown = useRef(pathname);
  useEffect(() => {
    shown.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!__DEV__ || !ready) return;
    let navigatedAt = Date.now();
    const unlisten = navigation.addListener('state', () => {
      navigatedAt = Date.now();
    });
    const stop = followDevScreens(() => navigatedAt, () => shown.current);
    return () => {
      unlisten();
      stop();
    };
  }, [ready, navigation]);

  return null;
}
