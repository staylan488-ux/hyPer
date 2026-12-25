// @vitest-environment happy-dom
import * as dateFns from 'date-fns';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';

const mocks = vi.hoisted(() => ({ loadPlanSchedule: vi.fn(), loadWithBackgroundSync: vi.fn(), loadScheduleWorkouts: vi.fn() }));
vi.mock('@/lib/planSchedule', async (original) => ({ ...(await original<typeof import('@/lib/planSchedule')>()), ...mocks }));

import * as planScheduleHook from '@/hooks/usePlanSchedule';
import * as scheduleWorkoutsHook from '@/hooks/useScheduleWorkouts';
import type { PlanSchedule, ScheduleWorkout } from '@/lib/planSchedule';
import * as todayModel from '@/lib/todayModel';
import type { Split, SplitDay, Workout, WorkoutMode } from '@/types';

import * as launchSnapshot from '../native/src/lib/launchSnapshot';
import * as widgetRules from '../native/src/lib/widgetPlan';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The widget keeps the days ahead between logged sets (lib/widgets.ts), on top
// of the app's own plan and completion reads: everything that changes those
// days must still reach the Home Screen.

const TODAY = '2026-11-04'; // a Wednesday
const day = (id: string, name: string, order: number): SplitDay => ({ id, split_id: 'split-1', day_name: name, day_order: order, exercises: [] });
const split = {
  id: 'split-1', user_id: 'user-1', name: 'Upper Lower', description: null, days_per_week: 3, is_active: true,
  days: [day('day-1', 'Upper A', 0), day('day-2', 'Lower A', 1), day('day-3', 'Upper B', 2)],
} as Split;
const other = { ...split, id: 'split-2', name: 'Push Pull', days: [day('day-8', 'Push', 0), day('day-9', 'Pull', 1)] } as Split;
const schedule: PlanSchedule = { splitId: 'split-1', startDate: '2026-11-02', mode: 'fixed', weekdays: [1, 3, 5], updatedAt: '2026-11-01T08:00:00.000Z' };

let reads = 0;
/** A saved completion that counts how often planning looks at it. */
const done = (date: string, dayId: string): ScheduleWorkout => ({
  id: `w-${date}-${dayId}`, date, split_day_id: dayId, created_at: `${date}T17:00:00.000Z`,
  get completed() { reads += 1; return true; },
});
const live = (dayId: string, logged: number): Workout => ({
  id: 'live', user_id: 'user-1', split_day_id: dayId, date: TODAY, notes: null, completed: false, created_at: `${TODAY}T17:00:00.000Z`,
  sets: Array.from({ length: 6 }, (_, index) => ({
    id: `set-${index}`, workout_id: 'live', exercise_id: 'ex-1', set_number: index + 1, weight: 100, reps: 8, rpe: null,
    completed: index < logged, completed_at: null,
  })),
});

const auth = zustand.create(() => ({ user: { id: 'user-1' } }));
const adaptive = zustand.create(() => ({ on: true }));
const account = zustand.create(() => ({ dayKey: TODAY, refreshedAt: 1, loading: false }));
const workoutsRevision = zustand.create(() => ({ revision: 0 }));
const app = zustand.create(() => ({
  activeSplit: split as Split | null, currentWorkout: null as Workout | null, currentWorkoutDayPlan: null, splits: [split, other],
  workoutMode: 'split' as WorkoutMode, hydratedForUserId: 'user-1', workoutLoadedForUserId: 'user-1',
  macroTargetLoadedForUserId: 'user-1', nutritionProfileLoadedForUserId: 'user-1', macroTarget: { calories: 2000, protein: 150 }, nutritionProfile: null,
}));
const fuel = zustand.create(() => ({
  todayKey: TODAY, todayLoadedForUserId: 'user-1', todayLoadedKey: TODAY, todayTotals: { calories: 500, protein: 40 },
}));
const setSnapshot = vi.fn<(json: string) => Promise<void>>(async () => {});

/** What the account has saved; the reads below answer from it. */
let completions: ScheduleWorkout[];
let saved: PlanSchedule;
let root: Root;
let host: HTMLDivElement;
let scheduleSaved: () => void;

const change = async (apply: () => void) => {
  await act(async () => { apply(); });
  // Past the pause before a write.
  await act(async () => { await vi.advanceTimersByTimeAsync(601); });
};
const widget = () => (JSON.parse(setSnapshot.mock.lastCall![0]) as widgetRules.WidgetSnapshot).plan;
/** The first sessions ahead, as "Fri Upper B". */
const ahead = (count = 3) => widget().slice(1).filter((entry) => entry.kind === 'planned').slice(0, count)
  .map((entry) => `${dateFns.format(dateFns.parseISO(entry.day), 'EEE')} ${entry.title}`);

beforeEach(async () => {
  vi.useFakeTimers();
  setSnapshot.mockClear();
  completions = [done('2026-11-02', 'day-1')];
  saved = schedule;
  adaptive.setState({ on: true });
  account.setState({ dayKey: TODAY });
  workoutsRevision.setState({ revision: 0 });
  app.setState({ activeSplit: split, currentWorkout: null, workoutMode: 'split' });
  fuel.setState({ todayKey: TODAY, todayLoadedKey: TODAY });
  mocks.loadPlanSchedule.mockImplementation((_userId: string, splitId: string) => ({ ...saved, splitId }));
  mocks.loadWithBackgroundSync.mockImplementation(() => ({ cached: null, cancel: () => {}, done: Promise.resolve() }));
  mocks.loadScheduleWorkouts.mockImplementation(async () => [...completions]);

  const accountData = { useAccountDay: account, useWorkoutsRevision: workoutsRevision };
  // Both as the app ships them, memoized by the React Compiler.
  const today = loadNativeModule<{ useScheduleRevision: { getState: () => { bump: () => void } } }>('lib/today.ts', {
    zustand,
    'date-fns': dateFns,
    '@/lib/todayModel': todayModel,
    '@/hooks/useAdaptiveSplitScheduling': { useAdaptiveSplitScheduling: () => adaptive((state) => state.on) },
    '@/hooks/usePlanSchedule': planScheduleHook,
    '@/hooks/useScheduleWorkouts': scheduleWorkoutsHook,
    '@/hooks/useWeekSessions': { useWeekSessions: () => ({ dates: null }) },
    '@/lib/todayDay': {
      readTodayDone: async (_userId: string, dayKey: string) => (completions.some((workout) => workout.date === dayKey) ? { title: 'Session' } : null),
    },
    '@/lib/historyMonth': {},
    '@/lib/workoutSessions': {},
    '@/stores/appStore': { useAppStore: app },
    '@/stores/authStore': { useAuthStore: auth },
    './accountData': accountData,
    './history': {},
    './launchCache': { useLaunchHint: zustand.create(() => ({ seed: null, holdPlan: false })), noteTodayPlan: () => {} },
    './launchSnapshot': launchSnapshot,
  }, { compile: true });
  scheduleSaved = () => today.useScheduleRevision.getState().bump();
  const { useWidgetSnapshot } = loadNativeModule<{ useWidgetSnapshot: () => void }>('lib/widgets.ts', {
    '@/stores/appStore': { useAppStore: app },
    '@/stores/authStore': { useAuthStore: auth },
    '../../modules/hyper-widget-data': { setSnapshot, clear: async () => {} },
    './accountData': accountData,
    './fuel': { useFuelStore: fuel },
    './today': today,
    './widgetPlan': widgetRules,
  }, { compile: true });
  const Probe = () => { useWidgetSnapshot(); return null; };
  host = document.createElement('div');
  root = createRoot(host);
  await change(() => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('the widget’s days ahead', () => {
  it('starts from the program as planned', () => {
    expect(widget()[0]).toMatchObject({ day: TODAY, title: 'Lower A', kind: 'planned' });
    expect(ahead()).toEqual(['Fri Upper B', 'Mon Upper A', 'Wed Lower A']);
  });

  it('logging a set plans nothing again and leaves the widget as it was', async () => {
    await change(() => app.setState({ currentWorkout: live('day-3', 0) }));
    expect(widget()[0]).toMatchObject({ title: 'Upper B', kind: 'live' });
    const before = { reads, writes: setSnapshot.mock.calls.length };
    for (const logged of [1, 2, 3]) await change(() => app.setState({ currentWorkout: live('day-3', logged) }));
    expect({ reads, writes: setSnapshot.mock.calls.length }).toEqual(before);
  });

  it('follows a workout that starts, then finishes on another day of the program', async () => {
    await change(() => app.setState({ currentWorkout: live('day-3', 0) }));
    expect(widget()[0]).toMatchObject({ title: 'Upper B', kind: 'live' });
    expect(ahead()).toEqual(['Fri Upper B', 'Mon Upper A', 'Wed Lower A']);

    // Upper B two days early brings the rest days after it along.
    completions.push(done(TODAY, 'day-3'));
    await change(() => app.setState({ currentWorkout: null }));
    expect(widget()[0]).toMatchObject({ title: 'Trained today', kind: 'done', detail: 'Next: Sat · Upper A' });
    expect(ahead()).toEqual(['Sat Upper A', 'Mon Lower A', 'Wed Upper B']);
  });

  it('goes back to the plan when the live workout is discarded', async () => {
    await change(() => app.setState({ currentWorkout: live('day-3', 2) }));
    await change(() => app.setState({ currentWorkout: null }));
    expect(widget()[0]).toMatchObject({ title: 'Lower A', kind: 'planned' });
    expect(ahead()).toEqual(['Fri Upper B', 'Mon Upper A', 'Wed Lower A']);
  });

  it('goes back to the plan when today’s finished workout is deleted in History', async () => {
    completions.push(done(TODAY, 'day-3'));
    await change(() => workoutsRevision.setState({ revision: 1 }));
    expect(ahead()).toEqual(['Sat Upper A', 'Mon Lower A', 'Wed Upper B']);
    completions.pop();
    await change(() => workoutsRevision.setState({ revision: 2 }));
    expect(widget()[0]).toMatchObject({ title: 'Lower A', kind: 'planned' });
    expect(ahead()).toEqual(['Fri Upper B', 'Mon Upper A', 'Wed Lower A']);
  });

  it('follows an edited program, during a workout too', async () => {
    await change(() => app.setState({ currentWorkout: live('day-2', 1) }));
    const days = split.days.map((entry) => (entry.id === 'day-3' ? { ...entry, day_name: 'Arms' } : entry));
    await change(() => app.setState({ activeSplit: { ...split, days } }));
    expect(widget()[0].kind).toBe('live');
    expect(ahead()).toEqual(['Fri Arms', 'Mon Upper A', 'Wed Lower A']);
  });

  it('follows another program and flexible mode', async () => {
    await change(() => app.setState({ activeSplit: other }));
    expect(ahead()).toEqual(['Fri Push', 'Mon Pull', 'Wed Push']);
    await change(() => app.setState({ workoutMode: 'flexible' }));
    expect(widget().map((entry) => entry.kind)).toEqual(Array(widgetRules.WIDGET_PLAN_DAYS).fill('flexible'));
  });

  it('follows a schedule saved again, during a workout too', async () => {
    await change(() => app.setState({ currentWorkout: live('day-2', 1) }));
    saved = { ...schedule, startDate: TODAY, weekdays: [3, 4, 6], updatedAt: '2026-11-04T12:00:00.000Z' };
    await change(() => scheduleSaved());
    expect(widget()[0].kind).toBe('live');
    expect(ahead()).toEqual(['Thu Lower A', 'Sat Upper B', 'Wed Upper A']);
  });

  it('follows adaptive scheduling turned off', async () => {
    completions = [done('2026-11-02', 'day-2')];
    await change(() => workoutsRevision.setState({ revision: 1 }));
    expect(ahead(2)).toEqual(['Sat Upper A', 'Mon Lower A']);
    await change(() => adaptive.setState({ on: false }));
    expect(ahead(2)).toEqual(['Fri Upper B', 'Mon Upper A']);
  });

  it('moves on at midnight, during a workout too', async () => {
    await change(() => app.setState({ currentWorkout: live('day-2', 1) }));
    await change(() => {
      account.setState({ dayKey: '2026-11-05' });
      fuel.setState({ todayKey: '2026-11-05', todayLoadedKey: '2026-11-05' });
    });
    expect(widget().map((entry) => entry.day)).toEqual(
      Array.from({ length: widgetRules.WIDGET_PLAN_DAYS }, (_, offset) => dateFns.format(new Date(2026, 10, 5 + offset), 'yyyy-MM-dd')),
    );
    expect(ahead()).toEqual(['Fri Upper B', 'Mon Upper A', 'Wed Lower A']);
  });
});
