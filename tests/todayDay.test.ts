import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAccountScope } from '@/lib/accountScope';
import { readTodayDone } from '@/lib/todayDay';
import { readWeekSessionDates } from '@/lib/weekSessions';

type Result = { data: { date: string }[] | null; error: unknown };
const replies: (Result | Promise<Result>)[] = [];
const queries: unknown[][] = [];

vi.mock('@/lib/supabase', () => ({ supabase: {
  from: (table: string) => {
    const steps: unknown[] = [table];
    queries.push(steps);
    const result = replies.shift() ?? { data: [], error: null };
    const query = {
      select: (columns: string) => { steps.push(columns); return query; },
      eq: (column: string, value: unknown) => { steps.push([column, value]); return query; },
      gte: (column: string, value: unknown) => { steps.push([column, '>=', value]); return query; },
      lte: (column: string, value: unknown) => { steps.push([column, '<=', value]); return query; },
      limit: (count: number) => { steps.push(count); return query; },
      then: (resolve: (answer: Result) => unknown) => Promise.resolve(result).then(resolve),
    };
    return query;
  },
} }));

const DAY = '2026-09-30';
const completed = { title: 'Session complete' };
const dates = (...days: string[]) => ({ data: days.map((date) => ({ date })), error: null });
const readBoth = () => Promise.all([readTodayDone('user-1', DAY, 'a'), readWeekSessionDates('user-1', DAY, 'a')]);

beforeEach(() => {
  replies.length = 0;
  queries.length = 0;
});

describe('Today and this week', () => {
  it('shares one read of the signed-in user’s completed workouts, counting two sessions on the same date', async () => {
    replies.push(dates(DAY, '2026-09-28', DAY));
    await expect(readBoth()).resolves.toEqual([completed, ['2026-09-28', DAY, DAY]]);
    expect(queries).toEqual([[
      'workouts', 'date', ['user_id', 'user-1'], ['completed', true],
      ['date', '>=', '2026-09-28'], ['date', '<=', '2026-10-04'], 1_000,
    ]]);
  });

  it('does not count yesterday as today, and reads again once a request has settled', async () => {
    replies.push(dates('2026-09-29'), dates(DAY));
    await expect(readBoth()).resolves.toEqual([null, ['2026-09-29']]);
    await expect(readBoth()).resolves.toEqual([completed, [DAY]]);
    expect(queries).toHaveLength(2);
  });

  it('does not share a pending read across an edit, a new day, another account or a new sign-in', async () => {
    replies.push(dates(), dates(DAY), dates(DAY), dates(), dates(DAY));
    const before = readTodayDone('user-1', DAY, 'a');
    const after = readTodayDone('user-1', DAY, 'b');
    const next = readTodayDone('user-1', '2026-10-01', 'a');
    const other = readTodayDone('user-2', DAY, 'a');
    invalidateAccountScope();
    const signedInAgain = readTodayDone('user-1', DAY, 'a');
    await expect(Promise.all([before, after, next, other, signedInAgain])).resolves.toEqual([
      null, completed, null, null, completed,
    ]);
    expect(queries).toHaveLength(5);
  });

  it('still shows a completed session when the weekly count fails, without inventing a count', async () => {
    const error = { message: 'Week timed out' };
    replies.push({ data: null, error }, dates(DAY));
    const results = await Promise.allSettled([readWeekSessionDates('user-1', DAY, 'a'), readTodayDone('user-1', DAY, 'a')]);
    expect(results).toEqual([{ status: 'rejected', reason: error }, { status: 'fulfilled', value: completed }]);
    expect(queries).toHaveLength(2);
    expect(queries[1]).toEqual(['workouts', 'date', ['user_id', 'user-1'], ['date', DAY], ['completed', true], 1]);
  });

  it('returns an empty day only after checking it and propagates a failed day check', async () => {
    const week = { data: null, error: { message: 'Week timed out' } };
    const error = { message: 'Day timed out' };
    replies.push(week, dates(), week, { data: null, error }, dates(DAY));
    await expect(readTodayDone('user-1', DAY, 'a')).resolves.toBeNull();
    await expect(readTodayDone('user-1', DAY, 'a')).rejects.toBe(error);
    expect(queries).toHaveLength(4);
    await expect(readBoth()).resolves.toEqual([completed, [DAY]]);
    expect(queries).toHaveLength(5);
  });

  it('starts a fresh read after finishing even when the pre-workout read is still pending', async () => {
    let finishOld!: (result: Result) => void;
    const previous = '2026-09-29';
    replies.push(new Promise((resolve) => { finishOld = resolve; }), dates(previous), dates(previous, DAY));
    const before = readBoth();
    const during = readTodayDone('user-1', DAY, 'live-workout');
    // Clearing the live workout puts the refresh key back to its pre-workout value.
    const after = readBoth();
    finishOld(dates(previous));
    await expect(before).resolves.toEqual([null, [previous]]);
    await expect(during).resolves.toBeNull();
    await expect(after).resolves.toEqual([completed, [previous, DAY]]);
    expect(queries).toHaveLength(3);
  });

  it('checks the exact day if the weekly reply could have cut it off', async () => {
    replies.push(dates(...Array(1_000).fill('2026-09-29')), dates(DAY));
    await expect(readTodayDone('user-1', DAY, 'a')).resolves.toEqual(completed);
    expect(queries[1]).toEqual(['workouts', 'date', ['user_id', 'user-1'], ['date', DAY], ['completed', true], 1]);
  });

  it.each([
    dates(...Array(1_000).fill('2026-09-29')),
    { data: null, error: { message: 'Week timed out' } },
  ])('does not start a follow-up check for a previous sign-in (case %#)', async (reply) => {
    replies.push(reply);
    const pending = readTodayDone('user-1', DAY, 'a');
    invalidateAccountScope();
    await expect(pending).rejects.toThrow('Account changed');
    expect(queries).toHaveLength(1);
  });
});
