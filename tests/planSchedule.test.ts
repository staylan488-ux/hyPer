import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { deferred } from './helpers/deferred';
import { createChain, fromTables } from './helpers/queryChain';
import { memoryStorage } from './memoryStorage';

const supabaseMock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@/lib/supabase', () => ({
  supabase: supabaseMock,
}));

import {
  buildFixedWeekdays,
  buildPlanSchedule,
  loadPlanSchedule,
  loadWithBackgroundSync,
  createScheduleResolver,
  plannedDayForDate,
  savePlanSchedule,
  orderTrainingWeekdays,
  type PlanSchedule,
} from '../src/lib/planSchedule';
import type { SplitDay } from '@/types';

function sampleSchedule(changes: Partial<PlanSchedule> = {}): PlanSchedule {
  return { splitId: 'test', startDate: '2024-01-01', mode: 'fixed', weekdays: [1, 3, 5], ...changes };
}

function localDate(yyyyMmDd: string): Date {
  const [year, month, day] = yyyyMmDd.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

describe('planSchedule', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    supabaseMock.from.mockReset().mockImplementation(fromTables({ plan_schedules: createChain() }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('buildFixedWeekdays', () => {
    it('suggests training days starting on Monday', () => {
      expect(buildFixedWeekdays(3)).toEqual([1, 3, 5]);
      expect(buildFixedWeekdays(4)).toEqual([1, 2, 4, 5]);
      expect(buildFixedWeekdays(5)).toEqual([1, 2, 3, 5, 6]);
      expect(buildFixedWeekdays(6)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(buildFixedWeekdays(7)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    });

    it('clamps days per week to valid range', () => {
      expect(buildFixedWeekdays(1)).toEqual([1, 4]);
      expect(buildFixedWeekdays(8)).toEqual([1, 2, 3, 4, 5, 6, 0]);
      expect(buildFixedWeekdays(-5)).toEqual([1, 4]);
    });

    it('spaces two days three days apart', () => {
      expect(buildFixedWeekdays(2)).toEqual([1, 4]);
    });
  });

  describe('normalizeWeekdayOrder (via loadPlanSchedule)', () => {
    it('normalizes negative weekday values', () => {
      const schedule = sampleSchedule({ weekdays: [-1, -2] });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.weekdays).toEqual([6, 5]);
    });

    it('normalizes weekday values > 6', () => {
      const schedule = sampleSchedule({ weekdays: [7, 8, 14] });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.weekdays).toEqual([0, 1]);
    });

    it('preserves order of first occurrence for duplicates', () => {
      const schedule = sampleSchedule({ weekdays: [5, 5, 3, 1, 3, 5, 1, 1] });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.weekdays).toEqual([5, 3, 1]);
    });
  });

  describe('loadPlanSchedule', () => {
    it('returns null when no schedule exists', () => {
      const result = loadPlanSchedule('user1', 'nonexistent');
      expect(result).toBeNull();
    });

    it('returns null for malformed JSON', () => {
      localStorage.setItem('plan-schedule:user1:test', 'not valid json');
      const result = loadPlanSchedule('user1', 'test');
      expect(result).toBeNull();
    });

    it('returns null for missing required fields', () => {
      localStorage.setItem('plan-schedule:user1:test', JSON.stringify({ splitId: 'test' }));
      expect(loadPlanSchedule('user1', 'test')).toBeNull();

      localStorage.setItem('plan-schedule:user1:test', JSON.stringify({
        splitId: 'test',
        startDate: '2024-01-01',
      }));
      expect(loadPlanSchedule('user1', 'test')).toBeNull();

      localStorage.setItem('plan-schedule:user1:test', JSON.stringify({
        splitId: 'test',
        startDate: '2024-01-01',
        mode: 'fixed',
      }));
      expect(loadPlanSchedule('user1', 'test')).toBeNull();
    });

    it('returns null for fixed mode with empty weekdays', () => {
      const schedule = sampleSchedule({ weekdays: [] });
      savePlanSchedule('user1', schedule);
      expect(loadPlanSchedule('user1', 'test')).toBeNull();
    });

    it('allows flex mode with no weekdays and defaults its missing anchor to zero', () => {
      const schedule = sampleSchedule({ mode: 'flex', weekdays: [] });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded).not.toBeNull();
      expect(loaded?.weekdays).toEqual([]);
      expect(loaded?.anchorDay).toBe(0);
    });

    it('normalizes anchorDay to valid range', () => {
      const schedule = sampleSchedule({ anchorDay: -1 });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.anchorDay).toBe(6);
    });

    it('normalizes anchorDay > 6', () => {
      const schedule = sampleSchedule({ anchorDay: 8 });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.anchorDay).toBe(1);
    });

    it('defaults anchorDay to first weekday when not specified', () => {
      const schedule = sampleSchedule({ weekdays: [3, 5, 1] });
      savePlanSchedule('user1', schedule);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.anchorDay).toBe(3);
    });

    it('handles non-numeric anchorDay by using default', () => {
      const raw = JSON.stringify({
        splitId: 'test',
        startDate: '2024-01-01',
        mode: 'fixed',
        weekdays: [1, 3, 5],
        anchorDay: 'invalid',
      });
      localStorage.setItem('plan-schedule:user1:test', raw);
      const loaded = loadPlanSchedule('user1', 'test');
      expect(loaded?.anchorDay).toBe(1);
    });

    it('handles null localStorage gracefully', () => {
      vi.stubGlobal('localStorage', undefined);
      expect(loadPlanSchedule('user1', 'test')).toBeNull();
    });
  });

  describe('plannedDayForDate', () => {
    const mockSplitDays: SplitDay[] = [
      { id: 'day-1', split_id: 'test', day_name: 'Day A', day_order: 0, exercises: [] },
      { id: 'day-2', split_id: 'test', day_name: 'Day B', day_order: 1, exercises: [] },
      { id: 'day-3', split_id: 'test', day_name: 'Day C', day_order: 2, exercises: [] },
    ];

    it('returns null for empty splitDays', () => {
      const schedule = sampleSchedule();
      const result = plannedDayForDate(localDate('2024-01-01'), [], schedule);
      expect(result).toBeNull();
    });

    describe('fixed mode', () => {
      it('returns correct split day for matching weekday', () => {
        const schedule = sampleSchedule();
        expect(plannedDayForDate(localDate('2024-01-01'), mockSplitDays, schedule)?.day_name).toBe('Day A');
        expect(plannedDayForDate(localDate('2024-01-03'), mockSplitDays, schedule)?.day_name).toBe('Day B');
        expect(plannedDayForDate(localDate('2024-01-05'), mockSplitDays, schedule)?.day_name).toBe('Day C');
      });

      it('returns null for non-scheduled weekday', () => {
        const schedule = sampleSchedule();
        expect(plannedDayForDate(localDate('2024-01-02'), mockSplitDays, schedule)).toBeNull();
        expect(plannedDayForDate(localDate('2024-01-07'), mockSplitDays, schedule)).toBeNull();
      });

      it('cycles through split days when weekdays > splitDays', () => {
        const schedule = sampleSchedule({ weekdays: [1, 2, 3, 4, 5, 6] });
        const twoDays: SplitDay[] = [
          { id: 'day-1', split_id: 'test', day_name: 'Upper', day_order: 0, exercises: [] },
          { id: 'day-2', split_id: 'test', day_name: 'Lower', day_order: 1, exercises: [] },
        ];
        expect(plannedDayForDate(localDate('2024-01-01'), twoDays, schedule)?.day_name).toBe('Upper');
        expect(plannedDayForDate(localDate('2024-01-02'), twoDays, schedule)?.day_name).toBe('Lower');
        expect(plannedDayForDate(localDate('2024-01-03'), twoDays, schedule)?.day_name).toBe('Upper');
        expect(plannedDayForDate(localDate('2024-01-04'), twoDays, schedule)?.day_name).toBe('Lower');
        expect(plannedDayForDate(localDate('2024-01-05'), twoDays, schedule)?.day_name).toBe('Upper');
        expect(plannedDayForDate(localDate('2024-01-06'), twoDays, schedule)?.day_name).toBe('Lower');
      });

      it('handles week boundaries correctly', () => {
        const schedule = sampleSchedule({ weekdays: [0, 6] });
        expect(plannedDayForDate(localDate('2024-01-06'), mockSplitDays, schedule)?.day_name).toBe('Day B');
        // Three split days across two weekly slots must continue to Day C.
        expect(plannedDayForDate(localDate('2024-01-07'), mockSplitDays, schedule)?.day_name).toBe('Day C');
      });
    });

    describe('flex mode', () => {
      it('starts on the first day without history', () => {
        const schedule = sampleSchedule({ mode: 'flex', weekdays: [] });
        const date = localDate('2024-01-15');

        expect(plannedDayForDate(date, mockSplitDays, schedule)?.day_name).toBe('Day A');
      });

      it('respects anchorDay offset when in flex mode', () => {
        const schedule = sampleSchedule({ mode: 'flex', weekdays: [], anchorDay: 2 });
        const date = localDate('2024-01-15');

        expect(plannedDayForDate(date, mockSplitDays, schedule)?.day_name).toBe('Day C');
      });

      it('wraps to the first day after completing the rotation', () => {
        const schedule = sampleSchedule({ mode: 'flex', weekdays: [] });
        const history = mockSplitDays.map(({ id }, i) => ({
          id, split_day_id: id, completed: true, date: `2024-01-0${i + 1}`, created_at: `2024-01-0${i + 1}T12:00:00Z`,
        }));
        expect(plannedDayForDate(localDate('2024-01-04'), mockSplitDays, schedule, history)?.day_name).toBe('Day A');
      });
    });
  });

  describe('loadWithBackgroundSync', () => {
    const remote = {
      split_id: 'split1', start_date: '2024-06-01', mode: 'fixed', weekdays: [1, 3, 5],
      anchor_day: 1, updated_at: '2024-06-01T12:00:00Z',
    };
    type Reply = { data: typeof remote | null; error: null };

    function sync(reply: Reply | Promise<Reply>) {
      const query = createChain({ maybeSingle: vi.fn().mockReturnValue(reply) });
      supabaseMock.from.mockImplementationOnce(fromTables({ plan_schedules: query }));
      const onUpdate = vi.fn();
      return { ...loadWithBackgroundSync('user1', 'split1', onUpdate), onUpdate, query };
    }

    function cache(changes: Partial<PlanSchedule>) {
      const schedule = sampleSchedule({ splitId: 'split1', startDate: '2024-06-01', ...changes });
      localStorage.setItem('plan-schedule:user1:split1', JSON.stringify(schedule));
    }

    it('starts empty and delivers the saved schedule before the read finishes', async () => {
      const { cached, done, onUpdate, query } = sync({ data: remote, error: null });
      expect(cached).toBeNull();
      await expect(done).resolves.toBe(true);
      expect(query.eq).toHaveBeenCalledWith('user_id', 'user1');
      expect(query.eq).toHaveBeenCalledWith('split_id', 'split1');
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
        splitId: 'split1', startDate: '2024-06-01', updatedAt: '2024-06-01T12:00:00Z',
      }));
    });

    it('keeps a newer local schedule', async () => {
      cache({ anchorDay: 1, updatedAt: '2024-06-02T12:00:00Z' });
      const { cached, done, onUpdate } = sync({ data: { ...remote, start_date: '2024-05-01' }, error: null });
      expect(cached?.startDate).toBe('2024-06-01');
      await done;
      expect(onUpdate).not.toHaveBeenCalled();
      expect(loadPlanSchedule('user1', 'split1')).toEqual(cached);
    });

    it('shows the local schedule immediately and then applies a newer remote schedule', async () => {
      cache({ startDate: '2024-05-01', anchorDay: 1, updatedAt: '2024-06-01T12:00:00Z' });
      const newer = { ...remote, start_date: '2024-06-15', weekdays: [2, 4, 6], anchor_day: 2, updated_at: '2024-06-10T12:00:00Z' };
      const { cached, done, onUpdate } = sync({ data: newer, error: null });
      expect(cached?.startDate).toBe('2024-05-01');
      await done;
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2024-06-15', weekdays: [2, 4, 6] }));
    });

    it('leaves the phone alone when cancelled', async () => {
      const { cancel, done, onUpdate } = sync({ data: remote, error: null });
      cancel();
      await done;
      expect(onUpdate).not.toHaveBeenCalled();
      expect(loadPlanSchedule('user1', 'split1')).toBeNull();
    });

    it('finishes without an update when there is no remote schedule', async () => {
      const { done, onUpdate, query } = sync({ data: null, error: null });
      await expect(done).resolves.toBe(true);
      expect(query.maybeSingle).toHaveBeenCalledTimes(1);
      expect(onUpdate).not.toHaveBeenCalled();
    });

    it.each([false, true])('keeps a newly saved schedule when an older in-flight response arrives (initial cache: %s)', async (hasInitialCache) => {
      if (hasInitialCache) cache({ updatedAt: '2024-06-01T12:00:00Z' });
      const pending = deferred<Reply>();
      const { done, onUpdate } = sync(pending.promise);
      const newlySaved = savePlanSchedule('user1', {
        splitId: 'split1', startDate: '2024-06-15', mode: 'fixed', weekdays: [2, 4, 6], anchorDay: 2,
      });
      pending.resolve({ data: { ...remote, updated_at: '2024-06-02T12:00:00Z' }, error: null });
      await done;
      expect(onUpdate).not.toHaveBeenCalled();
      expect(loadPlanSchedule('user1', 'split1')).toEqual(newlySaved);
    });
  });
});

describe('buildPlanSchedule', () => {
  const split = { id: 'split-1', days: [{}, {}, {}] };

  it('saves the training days picked, Monday first, the first carrying the program’s first day', () => {
    expect(buildPlanSchedule(split, { startDate: '2026-10-27', mode: 'fixed', weekdays: [5, 1, 3], flexDayIndex: 1 })).toEqual({
      splitId: 'split-1',
      startDate: '2026-10-27',
      mode: 'fixed',
      weekdays: [1, 3, 5],
      anchorDay: 1,
      flexAnchorIndex: undefined,
    });
  });

  it('keeps a saved first weekday while it is still a training day', () => {
    // Saved as Wed, Fri, Sun (the old "start the week there" choice); Monday added.
    expect(buildPlanSchedule(split, { startDate: '2026-10-27', mode: 'fixed', weekdays: [1, 3, 5, 0], firstWeekday: 3, flexDayIndex: 0 }))
      .toMatchObject({ weekdays: [3, 5, 0, 1], anchorDay: 3 });
    // Wednesday dropped: Monday-first again.
    expect(buildPlanSchedule(split, { startDate: '2026-10-27', mode: 'fixed', weekdays: [5, 0, 1], firstWeekday: 3, flexDayIndex: 0 }))
      .toMatchObject({ weekdays: [1, 5, 0], anchorDay: 1 });
  });

  it('keeps the next split day for a flexible order, wrapped into range', () => {
    expect(buildPlanSchedule(split, { startDate: '2026-10-27', mode: 'flex', weekdays: [1, 3, 5], flexDayIndex: 4 })).toEqual({
      splitId: 'split-1',
      startDate: '2026-10-27',
      mode: 'flex',
      weekdays: [],
      anchorDay: 0,
      flexAnchorIndex: 1,
    });
  });
});

describe('orderTrainingWeekdays', () => {
  it('orders any days Monday first, without repeats, with Sunday last', () => {
    expect(orderTrainingWeekdays([0, 6, 2, 2, 9])).toEqual([2, 6, 0]);
    expect(orderTrainingWeekdays([])).toEqual([]);
  });

  it('starts from the first day asked for when it is one of them', () => {
    expect(orderTrainingWeekdays([1, 3, 5], 5)).toEqual([5, 1, 3]);
    expect(orderTrainingWeekdays([1, 3, 5], 2)).toEqual([1, 3, 5]);
  });
});

describe('exact weekdays plan the days picked and rest the others', () => {
  const days = ['Push', 'Pull', 'Legs'].map((name, index) => ({
    id: `d${index}`, split_id: 'split-1', day_name: name, day_order: index, exercises: [],
  })) as SplitDay[];
  // Monday 2026-11-02 to Sunday 2026-11-08.
  const week = (schedule: PlanSchedule, program = days) => Array.from({ length: 14 }, (_, offset) =>
    plannedDayForDate(new Date(2026, 10, 2 + offset), program, schedule, [], false)?.day_name ?? 'rest');

  it('trains Tuesday, Thursday and Saturday in program order each week', () => {
    const schedule = buildPlanSchedule({ id: 'split-1', days }, { startDate: '2026-11-02', mode: 'fixed', weekdays: [6, 2, 4], flexDayIndex: 0 });
    expect(week(schedule)).toEqual([
      'rest', 'Push', 'rest', 'Pull', 'rest', 'Legs', 'rest',
      'rest', 'Push', 'rest', 'Pull', 'rest', 'Legs', 'rest',
    ]);
  });

  it('rotates four program days through three training days, each week picking up where the last left off', () => {
    const four = [...days, { ...days[0], id: 'd3', day_name: 'Arms', day_order: 3 }];
    const schedule = buildPlanSchedule({ id: 'split-1', days: four }, { startDate: '2026-11-02', mode: 'fixed', weekdays: [1, 3, 5], flexDayIndex: 0 });
    expect(week(schedule, four)).toEqual([
      'Push', 'rest', 'Pull', 'rest', 'Legs', 'rest', 'rest',
      'Arms', 'rest', 'Push', 'rest', 'Pull', 'rest', 'rest',
    ]);
  });

  it('keeps the saved calendar or follows a late Pull session when planning two weeks ahead', () => {
    const history = [
      { id: 'w1', date: '2026-11-02', split_day_id: 'd0', completed: true, created_at: '2026-11-02T17:00:00.000Z' },
      { id: 'w2', date: '2026-11-05', split_day_id: 'd1', completed: true, created_at: '2026-11-05T17:00:00.000Z' },
    ];
    const fixed = buildPlanSchedule({ id: 'split-1', days }, { startDate: '2026-11-02', mode: 'fixed', weekdays: [1, 3, 5], flexDayIndex: 0 });
    const flex = buildPlanSchedule({ id: 'split-1', days }, { startDate: '2026-11-02', mode: 'flex', weekdays: [], flexDayIndex: 0 });

    const calendar = (schedule: PlanSchedule, adaptive: boolean) => {
      const resolve = createScheduleResolver(days, schedule, history, adaptive);
      return Array.from({ length: 15 }, (_, i) => resolve(new Date(2026, 10, 1 + i))?.day_name ?? 'rest');
    };

    const week = ['Push', 'rest', 'Pull', 'rest', 'Legs', 'rest', 'rest'];
    expect(calendar(fixed, false)).toEqual(['rest', ...week, ...week]);
    expect(calendar(fixed, true)).toEqual([
      'rest', 'Push', 'rest', 'Pull', 'Pull', 'rest', 'Legs', 'rest',
      'rest', 'Push', 'rest', 'Pull', 'rest', 'Legs', 'rest',
    ]);
    // A flexible program waits for Legs until it is logged, on either setting.
    const flexible = ['rest', 'Push', 'Pull', 'Pull', 'Pull', ...Array(10).fill('Legs')];
    expect(calendar(flex, true)).toEqual(flexible);
    expect(calendar(flex, false)).toEqual(flexible);
  });
});
