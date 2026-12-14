import { beforeEach, describe, expect, it, vi } from 'vitest';

type Result = { data: unknown; error: unknown };

const supabaseMock = vi.hoisted(() => {
  const state = {
    result: { data: [], error: null } as Result,
    filters: [] as Array<[string, string, unknown]>,
  };
  const from = (table: string) => {
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { state.filters.push([table, column, value]); return query; },
      limit: () => query,
      then: (resolve: (result: Result) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve(state.result).then(resolve, reject),
    };
    return query;
  };
  return { state, client: { from } };
});

vi.mock('@/lib/supabase', () => ({ supabase: supabaseMock.client }));

import { readTodayDone } from '@/lib/todayDay';

const DAY = '2026-09-30';

beforeEach(() => {
  supabaseMock.state.result = { data: [], error: null };
  supabaseMock.state.filters = [];
});

describe('readTodayDone', () => {
  it('reports a completed session for the user and local day', async () => {
    supabaseMock.state.result = { data: [{ id: 'w1', split_day_id: null }], error: null };

    await expect(readTodayDone('user-1', DAY)).resolves.toEqual({ title: 'Session complete' });
    expect(supabaseMock.state.filters).toContainEqual(['workouts', 'user_id', 'user-1']);
    expect(supabaseMock.state.filters).toContainEqual(['workouts', 'date', DAY]);
    expect(supabaseMock.state.filters).toContainEqual(['workouts', 'completed', true]);
  });

  it('returns null when no workout was completed today', async () => {
    await expect(readTodayDone('user-1', DAY)).resolves.toBeNull();
  });

  it('throws when the workout read errors', async () => {
    supabaseMock.state.result = { data: null, error: { message: 'Failed to fetch' } };

    await expect(readTodayDone('user-1', DAY)).rejects.toEqual({ message: 'Failed to fetch' });
  });
});
