import { beforeEach, describe, expect, it, vi } from 'vitest';

// The week's finished workouts with their sets, for Today's shelf (native/src/lib/weekBlocks.ts).

const calls: Array<[string, ...unknown[]]> = [];
let answer: { data: unknown; error: { message: string } | null } = { data: [], error: null };

vi.mock('@/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'gte', 'lte', 'order']) {
    query[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return query;
    };
  }
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(answer).then(resolve);
  return { supabase: { from: (table: string) => { calls.push(['from', table]); return query; } } };
});

import { readWeekWorkouts } from '@/lib/weekSessions';

describe('readWeekWorkouts', () => {
  beforeEach(() => {
    calls.length = 0;
    answer = { data: [], error: null };
  });

  it('reads only this account’s finished workouts in the Monday to Sunday week', async () => {
    answer = { data: [{ id: 'w', date: '2026-11-16', sets: [] }], error: null };
    await expect(readWeekWorkouts('me', '2026-11-18')).resolves.toEqual([{ id: 'w', date: '2026-11-16', sets: [] }]);
    expect(calls).toContainEqual(['from', 'workouts']);
    expect(calls).toContainEqual(['eq', 'user_id', 'me']);
    expect(calls).toContainEqual(['eq', 'completed', true]);
    expect(calls).toContainEqual(['gte', 'date', '2026-11-16']);
    expect(calls).toContainEqual(['lte', 'date', '2026-11-22']);
  });

  it('says when the read fails, so an empty shelf is never a guess', async () => {
    answer = { data: null, error: { message: 'offline' } };
    await expect(readWeekWorkouts('me', '2026-11-18')).rejects.toMatchObject({ message: 'offline' });
  });
});
