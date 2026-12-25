import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import type { PlanSchedule } from '@/lib/planSchedule';
import type { HeroState } from '@/lib/todayModel';
import type { Split, SplitDay } from '@/types';

import { buildWidgetSnapshot, widgetDaysAhead, widgetPlanFromToday, WIDGET_PLAN_DAYS, type WidgetDaysAheadInput } from '../native/src/lib/widgetPlan';

// The home-screen widgets read a snapshot the native app writes: today by the
// same rule as Today's card, then the program's schedule ahead.

const day = (id: string, name: string, movements: number): SplitDay => ({
  id,
  split_id: 'split-1',
  day_name: name,
  day_order: Number(id.slice(-1)),
  exercises: Array.from({ length: movements }, (_, index) => ({ id: `${id}-${index}` })) as SplitDay['exercises'],
}) as SplitDay;

const split = {
  id: 'split-1',
  name: 'Upper Lower',
  days_per_week: 3,
  days: [day('day-1', 'Upper A', 6), day('day-2', 'Lower A', 5), day('day-3', 'Upper B', 6)],
} as unknown as Split;

// Monday, Wednesday and Friday from Monday 26 October.
const schedule: PlanSchedule = { splitId: 'split-1', startDate: '2026-10-26', mode: 'fixed', weekdays: [1, 3, 5] };

const base = {
  dayKey: '2026-10-27',
  workoutMode: 'split' as const,
  activeSplit: split,
  schedule,
  scheduleWorkouts: [],
  adaptiveSchedulingEnabled: false,
  aheadKnown: true,
};

/** Today and the days ahead together, as lib/widgets.ts writes them. */
const widgetPlan = ({ hero, ...ahead }: WidgetDaysAheadInput & { hero: HeroState }) => {
  const later = widgetDaysAhead(ahead);
  return later && widgetPlanFromToday(hero, ahead.dayKey, later);
};

describe('widget plan', () => {
  it('writes today as Today shows it, then the schedule ahead', () => {
    const plan = widgetPlan({ ...base, hero: { kind: 'rest' } })!;
    expect(plan).toHaveLength(WIDGET_PLAN_DAYS);
    expect(plan[0]).toEqual({ day: '2026-10-27', title: 'Rest day', detail: 'Next: Tomorrow · Lower A', kind: 'rest' });
    expect(plan[1]).toEqual({ day: '2026-10-28', title: 'Lower A', detail: '5 movements', kind: 'planned' });
    expect(plan[2]).toEqual({ day: '2026-10-29', title: 'Rest day', detail: 'Next: Tomorrow · Upper B', kind: 'rest' });
    expect(plan[3].title).toBe('Upper B');
    // Saturday names Monday's session by its weekday.
    expect(plan[4]).toEqual({ day: '2026-10-31', title: 'Rest day', detail: 'Next: Mon · Upper A', kind: 'rest' });
  });

  it('marks a live session and a session already done', () => {
    const live = widgetPlan({
      ...base,
      hero: { kind: 'resume', completedSets: 2, totalSets: 18, title: 'Session in progress', dayName: 'Upper A', exerciseCount: 6, elapsed: '12 min', nextExercise: null, nextSet: null },
    })!;
    expect(live[0]).toEqual({ day: '2026-10-27', title: 'Upper A', detail: 'In progress', kind: 'live' });
    const done = widgetPlan({ ...base, hero: { kind: 'done', title: 'Upper A' } })!;
    expect(done[0]).toEqual({ day: '2026-10-27', title: 'Trained today', detail: 'Next: Tomorrow · Lower A', kind: 'done' });
  });

  it('writes nothing while today is loading, so the widget keeps its last plan', () => {
    expect(widgetPlan({ ...base, hero: { kind: 'loading' } })).toBeNull();
    expect(widgetPlan({ ...base, hero: { kind: 'schedule-error', retry: () => {} } })).toBeNull();
  });

  it('writes nothing for a live or trained day until its completions load, so the last good plan stays', () => {
    const live = { kind: 'resume', completedSets: 2, totalSets: 18, title: 'Session in progress', dayName: 'Upper A', exerciseCount: 6, elapsed: '12 min', nextExercise: null, nextSet: null } as const;
    expect(widgetPlan({ ...base, aheadKnown: false, hero: { kind: 'done', title: 'Upper A' } })).toBeNull();
    expect(widgetPlan({ ...base, aheadKnown: false, hero: live })).toBeNull();
    // Nothing ahead comes from the completions without a schedule or in flexible mode.
    expect(widgetPlan({ ...base, aheadKnown: false, schedule: null, hero: { kind: 'done', title: 'Upper A' } })).toHaveLength(1);
    expect(widgetPlan({ ...base, aheadKnown: false, workoutMode: 'flexible', hero: { kind: 'done', title: 'Upper A' } })).toHaveLength(WIDGET_PLAN_DAYS);
  });

  it('has only today without a schedule, and every day in flexible mode', () => {
    expect(widgetPlan({ ...base, schedule: null, hero: { kind: 'no-schedule' } })).toEqual([
      { day: '2026-10-27', title: 'Choose today’s session', detail: null, kind: 'setup' },
    ]);
    const flexible = widgetPlan({ ...base, workoutMode: 'flexible', hero: { kind: 'flexible' } })!;
    expect(flexible).toHaveLength(WIDGET_PLAN_DAYS);
    expect(flexible.every((entry) => entry.kind === 'flexible')).toBe(true);
  });

  it('carries Fuel only with a calorie target', () => {
    const plan = widgetPlan({ ...base, hero: { kind: 'rest' } })!;
    expect(buildWidgetSnapshot({ fuelDay: '2026-10-27', target: { calories: 3125, protein: 150 }, totals: { calories: 1884.6, protein: 95.5 }, plan }).fuel).toEqual({
      calories: 1885,
      protein: 96,
      calorieTarget: 3125,
      proteinTarget: 150,
      gaining: false,
    });
    // Bulking, the widget shows calories past target as extra, not red.
    expect(buildWidgetSnapshot({ fuelDay: '2026-10-27', target: { calories: 2800, protein: 160 }, totals: { calories: 3000, protein: 170 }, goal: 'bulk', plan }).fuel?.gaining).toBe(true);
    expect(buildWidgetSnapshot({ fuelDay: '2026-10-27', target: null, totals: { calories: 0, protein: 0 }, plan }).fuel).toBeNull();
  });
});

describe('round lock-screen Fuel widget', () => {
  // Swift is not compiled in this suite: check the source says what the other sizes say.
  it('shows what is over target as a figure with its word, never a negative number', () => {
    const swift = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../native/targets/widgets/HomeWidgets.swift'), 'utf8');
    const fuel = swift.slice(swift.indexOf('private struct FuelView'));
    const circular = fuel.slice(fuel.indexOf('case .accessoryCircular:'), fuel.indexOf('case .accessoryRectangular:'));
    expect(circular).toContain('leftWord(fuel.left, gaining: fuel.gaining)');
    expect(circular).toContain('whole(abs(fuel.left))');
    expect(circular).toContain('abs(fuel.left) / 1_000');
    expect(circular).not.toMatch(/whole\(fuel\.left\)|[^(]fuel\.left \/ 1_000/);
  });
});
