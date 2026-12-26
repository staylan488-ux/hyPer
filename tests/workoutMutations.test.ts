import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createChain } from './helpers/queryChain';
import type { FlexiblePlanItem } from '@/types';

const supabaseMock = vi.hoisted(() => ({
  from: vi.fn(),
  auth: { getSession: vi.fn() },
}));

vi.mock('@/lib/supabase', () => ({ supabase: supabaseMock }));

import {
  buildAddedExercisePlanItems,
  buildAddedSupersetPlanItems,
  buildClearedSupersetPlanItems,
  buildRemovedExercisePlanItems,
  deepEqual,
} from '@/lib/workoutMutations';
import {
  activitySessionInsertRow,
  buildActivitySegmentRows,
  fetchWorkoutById,
  hasLinkedWhoopSegments,
} from '@/lib/activityDb';
import { buildActivitySegmentRows as whoopBuildActivitySegmentRows } from '@/lib/whoopSyncRunner';

const item = (exerciseId: string, order: number, overrides: Partial<FlexiblePlanItem> = {}): FlexiblePlanItem => ({
  exercise_id: exerciseId,
  exercise_name: exerciseId,
  order,
  target_sets: 3,
  target_reps_min: 8,
  target_reps_max: 12,
  notes: null,
  hidden: false,
  superset_group_id: null,
  ...overrides,
});

describe('deepEqual', () => {
  it('handles primitives, NaN, signed zero, null and undefined', () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual(+0, -0)).toBe(true);
    expect(deepEqual(NaN, NaN)).toBe(true);
    expect(deepEqual('hyPer', 'hyPer')).toBe(true);
    expect(deepEqual(null, null)).toBe(true);
    expect(deepEqual(undefined, undefined)).toBe(true);
    expect(deepEqual(1, '1')).toBe(false);
    expect(deepEqual(null, undefined)).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual(true, false)).toBe(false);
  });

  it('compares nested arrays and plain objects regardless of property order', () => {
    const a = {
      id: 'split-1',
      active: true,
      days: [
        { id: 'd1', exercises: [{ id: 'e1', order: 0, notes: null }] },
      ],
    };
    const b = {
      days: [
        { exercises: [{ notes: null, order: 0, id: 'e1' }], id: 'd1' },
      ],
      active: true,
      id: 'split-1',
    };
    expect(deepEqual(a, b)).toBe(true);

    const changed = structuredClone(a);
    changed.days[0].exercises[0].order = 1;
    expect(deepEqual(a, changed)).toBe(false);
  });

  it('distinguishes arrays from objects, mismatched lengths, and absent vs undefined keys', () => {
    expect(deepEqual([], {})).toBe(false);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(false);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(false);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1, b: undefined })).toBe(true);
  });

  it('compares Date and RegExp instances accurately', () => {
    expect(deepEqual(new Date('2026-11-04T12:00:00Z'), new Date('2026-11-04T12:00:00Z'))).toBe(true);
    expect(deepEqual(new Date('2026-11-04T12:00:00Z'), new Date('2026-11-05T12:00:00Z'))).toBe(false);
    expect(deepEqual(new Date(NaN), new Date(NaN))).toBe(true);
    expect(deepEqual(new Date('2026-11-04T12:00:00Z'), {})).toBe(false);
    expect(deepEqual(/abc/g, /abc/g)).toBe(true);
    expect(deepEqual(/abc/g, /abc/i)).toBe(false);
    expect(deepEqual(/abc/, {})).toBe(false);
  });
});

describe('shared workout plan item builders', () => {
  it('buildAddedExercisePlanItems appends new items and unhides/cleans re-added items', () => {
    const added = buildAddedExercisePlanItems([item('bench', 0)], { id: 'row', name: 'Row' }, 3);
    expect(added.existing).toBeUndefined();
    expect(added.nextItems.map((entry) => [entry.exercise_id, entry.order, entry.target_sets])).toEqual([
      ['bench', 0, 3],
      ['row', 1, 3],
    ]);

    const hiddenSwapped = item('row', 1, {
      hidden: true,
      skipped: true,
      substitutes_for: { exercise_id: 'pulldown', exercise_name: 'Pulldown' },
      target_sets: null,
    });
    const readded = buildAddedExercisePlanItems([item('bench', 0), hiddenSwapped], { id: 'row', name: 'Barbell Row' }, 1);
    expect(readded.existing).toBe(hiddenSwapped);
    expect(readded.nextItems[1]).toMatchObject({
      exercise_id: 'row',
      exercise_name: 'Barbell Row',
      hidden: false,
      target_sets: 1,
    });
    expect('skipped' in readded.nextItems[1]).toBe(false);
    expect('substitutes_for' in readded.nextItems[1]).toBe(false);
  });

  it('buildAddedSupersetPlanItems pairs movements, drops stale hidden partner copies, and guards full groups', () => {
    const start = [
      item('row', 0, { target_sets: 4, target_reps_min: 6, target_reps_max: 10 }),
      item('curl', 1, { hidden: true }),
      item('press', 2),
    ];
    const paired = buildAddedSupersetPlanItems(start, 'row', { id: 'curl', name: 'Curl' }, 3);
    expect(paired).not.toBeNull();
    expect(paired!.nextItems.map((entry) => [entry.exercise_id, entry.order, entry.hidden])).toEqual([
      ['row', 0, false],
      ['curl', 1, false],
      ['press', 2, false],
    ]);
    expect(paired!.nextItems[0].superset_group_id).toBeTruthy();
    expect(paired!.nextItems[1].superset_group_id).toBe(paired!.nextItems[0].superset_group_id);
    expect(paired!.partnerItem).toMatchObject({ target_sets: 4, target_reps_min: 6, target_reps_max: 10 });

    // Refuses a partner already visible or a base already in a pair of two.
    expect(buildAddedSupersetPlanItems(paired!.nextItems, 'press', { id: 'curl', name: 'Curl' }, 3)).toBeNull();
    expect(buildAddedSupersetPlanItems(paired!.nextItems, 'row', { id: 'dip', name: 'Dip' }, 3)).toBeNull();
  });

  it('buildClearedSupersetPlanItems unlinks only the targeted group', () => {
    const items = [
      item('a', 0, { superset_group_id: 'g1' }),
      item('b', 1, { superset_group_id: 'g1' }),
      item('c', 2, { superset_group_id: 'g2' }),
      item('d', 3),
    ];
    expect(buildClearedSupersetPlanItems(items, 'd')).toBeNull();
    const cleared = buildClearedSupersetPlanItems(items, 'b');
    expect(cleared?.map((entry) => [entry.exercise_id, entry.superset_group_id])).toEqual([
      ['a', null],
      ['b', null],
      ['c', 'g2'],
      ['d', null],
    ]);
  });

  it('buildRemovedExercisePlanItems hides the target and breaks only its superset partner', () => {
    const items = [
      item('a', 0, { superset_group_id: 'g1' }),
      item('b', 1, { superset_group_id: 'g1' }),
      item('c', 2, { superset_group_id: 'g2' }),
    ];
    const removed = buildRemovedExercisePlanItems(items, 'a');
    expect(removed).toEqual([
      expect.objectContaining({ exercise_id: 'a', hidden: true, superset_group_id: null }),
      expect.objectContaining({ exercise_id: 'b', hidden: false, superset_group_id: null }),
      expect.objectContaining({ exercise_id: 'c', hidden: false, superset_group_id: 'g2' }),
    ]);
  });
});

describe('activityDb and whoopSyncRunner row helpers', () => {
  beforeEach(() => {
    supabaseMock.from.mockReset();
    supabaseMock.auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } });
  });

  it('activitySessionInsertRow populates canonical column defaults', () => {
    expect(activitySessionInsertRow('user-1', { activity_type: 'run', date: '2026-11-04' })).toEqual({
      user_id: 'user-1',
      activity_type: 'run',
      custom_type: null,
      title: null,
      date: '2026-11-04',
      started_at: null,
      ended_at: null,
      duration_seconds: null,
      source: 'manual',
      notes: null,
      strain: null,
      avg_hr: null,
      max_hr: null,
      energy_kcal: null,
      distance_m: null,
      auto_grouped: false,
      user_edited: false,
      dismissed_at: null,
    });
  });

  it('buildActivitySegmentRows omits session_id and is re-exported by whoopSyncRunner', () => {
    expect(whoopBuildActivitySegmentRows).toBe(buildActivitySegmentRows);
    const [row] = buildActivitySegmentRows('user-1', [
      {
        source: 'whoop',
        external_id: 'ext-1',
        started_at: '2026-11-04T07:00:00.000Z',
        ended_at: '2026-11-04T07:45:00.000Z',
      },
    ]);
    expect(row).toMatchObject({
      user_id: 'user-1',
      source: 'whoop',
      external_id: 'ext-1',
      sport: null,
      strain: null,
    });
    expect('session_id' in row).toBe(false);
  });

  it('reads the requested workout even if it has no sets', async () => {
    const query = createChain({
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'w1', sets: [] }, error: null }),
    });
    supabaseMock.from.mockReturnValue(query);
    expect(await fetchWorkoutById('w1')).toEqual({ id: 'w1', sets: [] });
    expect(supabaseMock.from).toHaveBeenCalledWith('workouts');
    expect(query.eq).toHaveBeenCalledWith('id', 'w1');
  });

  it('looks for WHOOP segments only on this account and activity', async () => {
    const query = Object.assign(createChain(), { count: 2 });
    supabaseMock.from.mockReturnValue(query);
    expect(await hasLinkedWhoopSegments('s1')).toBe(true);
    expect(supabaseMock.from).toHaveBeenCalledWith('activity_segments');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'user-1');
    expect(query.eq).toHaveBeenCalledWith('session_id', 's1');
    expect(query.eq).toHaveBeenCalledWith('source', 'whoop');
  });
});
