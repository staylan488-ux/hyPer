import { addDays, format } from 'date-fns';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import { plannedWeekDays } from '@/lib/muscleVolume';
import { createScheduleResolver, type PlanSchedule, type ScheduleWorkout } from '@/lib/planSchedule';
import { nextPlannedDay } from '@/lib/todayModel';
import { getWorkoutStartDateKey } from '@/lib/workoutSessions';
import type { Split, SplitDay } from '@/types';

import { widgetDaysAhead } from '../native/src/lib/widgetPlan';

// Planning the days ahead reads every workout since the schedule was saved, so
// it reads them once per plan, not once per planned day.

const days: SplitDay[] = ['Upper A', 'Lower A', 'Upper B', 'Lower B'].map((name, index) => ({
  id: `day-${index}`, split_id: 'split', day_name: name, day_order: index, exercises: [],
}));
const split = { id: 'split', name: 'Upper Lower', days_per_week: 4, is_active: true, days } as unknown as Split;
const fixed: PlanSchedule = { splitId: 'split', startDate: '2026-01-05', mode: 'fixed', weekdays: [1, 2, 4, 5] };
const flex: PlanSchedule = { splitId: 'split', startDate: '2026-01-05', mode: 'flex', weekdays: [], flexAnchorIndex: 0, updatedAt: '2026-01-05T06:00:00Z' };

const done = (date: string, dayIndex: number, extra: Partial<ScheduleWorkout> = {}): ScheduleWorkout => ({
  id: `w-${date}-${dayIndex}`, date, split_day_id: `day-${dayIndex}`, completed: true, created_at: `${date}T12:00:00Z`, ...extra,
});

const savedZone = process.env.TZ;
afterEach(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
});
// Daylight saving starts at midnight in Santiago (6 September) and at 2 AM in
// New York and Auckland; Kolkata has none and is half an hour off.
const ZONES = ['UTC', 'America/New_York', 'Pacific/Auckland', 'Asia/Kolkata', 'America/Santiago'];

describe('one read of the past workouts per plan', () => {
  // Monday, Tuesday, Thursday and Friday sessions for half a year.
  const past = Array.from({ length: 26 * 7 }, (_, offset) => addDays(new Date(2026, 0, 5), offset))
    .filter((date) => fixed.weekdays.includes(date.getDay()))
    .map((date, index) => done(format(date, 'yyyy-MM-dd'), index % 4));

  /** The same workouts, counting how often one is looked at. */
  function counted() {
    const seen = { reads: 0 };
    const workouts = past.map((workout) => Object.defineProperty({ ...workout }, 'completed', {
      enumerable: true,
      get: () => { seen.reads += 1; return true; },
    }));
    return { seen, workouts };
  }

  // Friday 3 July: the last session. The next one is Monday, three days on.
  const plan = { activeSplit: split, adaptiveSchedulingEnabled: true, dayKey: '2026-07-03' };

  it('reads them once for the widget’s two weeks', () => {
    for (const schedule of [fixed, flex]) {
      const { seen, workouts } = counted();
      const ahead = widgetDaysAhead({ ...plan, workoutMode: 'split', schedule, scheduleWorkouts: workouts, aheadKnown: true });
      expect(ahead).toHaveLength(13);
      expect(seen.reads).toBe(past.length);
    }
  });

  it('reads them once for the next planned day', () => {
    const { seen, workouts } = counted();
    expect(nextPlannedDay({ ...plan, schedule: fixed, scheduleWorkouts: workouts })?.label).toBe('Mon · Upper A');
    expect(seen.reads).toBe(past.length);
  });

  it('reads them once for the planned week', () => {
    const { seen, workouts } = counted();
    const week = plannedWeekDays({ splitDays: days, daysPerWeek: 4, schedule: fixed, scheduleWorkouts: workouts, adaptiveSchedulingEnabled: true, dayKey: plan.dayKey });
    expect(week.map((day) => day.day_name)).toEqual(['Upper A', 'Lower A', 'Upper B', 'Lower B']);
    expect(seen.reads).toBe(past.length);
  });
});

describe('the schedule in any time zone', () => {
  const names = (from: Date, count: number, schedule: PlanSchedule, history: ScheduleWorkout[]) => {
    const plannedOn = createScheduleResolver(days, schedule, 0, history);
    return Array.from({ length: count }, (_, offset) => plannedOn(addDays(from, offset))?.day_name ?? 'Rest');
  };

  it.each(ZONES)('keeps the days in step across daylight saving in %s', (zone) => {
    process.env.TZ = zone;
    // Each is done a day late, on the days the clocks change around.
    for (const [monday, tuesday] of [['2026-03-09', '2026-03-10'], ['2026-04-06', '2026-04-07'], ['2026-09-07', '2026-09-08'], ['2026-09-28', '2026-09-29'], ['2026-11-02', '2026-11-03']]) {
      const [year, month, date] = monday.split('-').map(Number);
      // 11:59 PM belongs to the day it ends, midnight to the day it starts.
      for (const [hour, minute] of [[0, 0], [23, 59]]) {
        expect(names(new Date(year, month - 1, date - 2, hour, minute), 9, { ...fixed, startDate: '2026-03-02' }, [done(tuesday, 0)])).toEqual([
          'Rest', 'Rest', expect.any(String), 'Upper A', 'Lower A', 'Rest', 'Upper B', 'Lower B', 'Rest',
        ]);
      }
    }
  });

  it('orders two workouts on one day by when they started, then by id', () => {
    const early = done('2026-07-03', 3, { id: 'b', created_at: '2026-07-03T08:00:00Z' });
    const late = done('2026-07-03', 1, { id: 'a', created_at: '2026-07-03T18:00:00Z' });
    // The day after the later one, whichever the read lists first.
    for (const history of [[early, late], [late, early]]) {
      expect(names(new Date(2026, 6, 4), 4, flex, history)[0]).toBe('Upper B');
      expect(names(new Date(2026, 6, 3), 4, fixed, history)).toEqual(['Lower A', 'Rest', 'Upper B', 'Lower B']);
    }
    const tied = { ...late, id: 'c', created_at: early.created_at };
    for (const history of [[early, tied], [tied, early]]) expect(names(new Date(2026, 6, 4), 1, flex, history)).toEqual(['Upper B']);
  });

  it('plans from today when the schedule was saved today, and ignores the sessions before it', () => {
    const saved: PlanSchedule = { ...fixed, startDate: '2026-07-01', weekdays: [3, 4, 6, 0], updatedAt: '2026-07-01T09:00:00Z' };
    const history = [done('2026-06-30', 2), done('2026-07-01', 3, { created_at: '2026-07-01T08:00:00Z' })];
    expect(names(new Date(2026, 5, 30), 6, saved, history)).toEqual(['Rest', 'Upper A', 'Lower A', 'Rest', 'Upper B', 'Lower B']);
  });

  it('reads a day that is not on the calendar as unknown, never as the day it would roll into', () => {
    // 30 February is not 2 March: its workout counts as the program's first Lower A.
    const history = [done('2026-02-26', 2), done('2026-02-30', 1)];
    expect(names(new Date(2026, 1, 26), 1, fixed, history)).toEqual(['Upper B']);
    expect(names(new Date(2026, 2, 5), 3, fixed, history)).toEqual(['Rest', 'Rest', 'Rest']);
  });
});

describe('the local day a workout started', () => {
  it.each(ZONES)('is the day date-fns names in %s, every half hour of a year', (zone) => {
    process.env.TZ = zone;
    for (let time = Date.UTC(2026, 0, 1); time < Date.UTC(2027, 0, 1); time += 1_800_000) {
      const key = getWorkoutStartDateKey({ created_at: new Date(time).toISOString(), date: '2020-01-01' });
      if (key !== format(time, 'yyyy-MM-dd')) expect(key).toBe(format(time, 'yyyy-MM-dd'));
    }
  });

  it('keeps an evening session on its own day, west and east of Greenwich', () => {
    const start = { created_at: '2026-07-04T03:30:00Z', date: '2026-01-01' };
    process.env.TZ = 'America/New_York';
    expect(getWorkoutStartDateKey(start)).toBe('2026-07-03');
    process.env.TZ = 'Pacific/Auckland';
    expect(getWorkoutStartDateKey(start)).toBe('2026-07-04');
  });

  it('falls back to the saved date, and to none without a real one', () => {
    expect(getWorkoutStartDateKey({ created_at: 'garbage', date: '2026-07-03' })).toBe('2026-07-03');
    expect(getWorkoutStartDateKey({ created_at: undefined, date: '2026-02-30' } as never)).toBeNull();
    expect(getWorkoutStartDateKey({ created_at: undefined, date: '' } as never)).toBeNull();
    expect(getWorkoutStartDateKey({ created_at: '0999-06-15T12:00:00Z', date: '' })).toBe('0999-06-15');
  });
});
