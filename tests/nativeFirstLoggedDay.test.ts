import { beforeEach, describe, expect, it, vi } from 'vitest';

// The first day with food logged (native/src/lib/fuelHistory.ts), which ends
// the food diary's Show earlier weeks, kept so the diary opened again knows it at once.

const answer = vi.hoisted(() => ({ read: async (): Promise<{ data: { date: string }[] | null; error: unknown }> => ({ data: [], error: null }) }));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => 'u1' }));
vi.mock('@/lib/supabase', () => {
  const query = { select: () => query, eq: () => query, order: () => query, limit: () => answer.read() };
  return { supabase: { from: () => query } };
});

import { invalidateAccountScope } from '@/lib/accountScope';
import { lastFirstLoggedDay, readFirstLoggedDay } from '../native/src/lib/fuelHistory';

beforeEach(() => {
  invalidateAccountScope();
  answer.read = async () => ({ data: [{ date: '2026-03-02' }], error: null });
});

describe('the first day with food logged', () => {
  it('is known again at once, through a later read that fails', async () => {
    expect(lastFirstLoggedDay()).toBeUndefined();
    await expect(readFirstLoggedDay()).resolves.toBe('2026-03-02');
    expect(lastFirstLoggedDay()).toBe('2026-03-02');
    answer.read = async () => ({ data: null, error: new Error('offline') });
    await expect(readFirstLoggedDay()).resolves.toBeUndefined();
    expect(lastFirstLoggedDay()).toBe('2026-03-02');
    answer.read = async () => ({ data: [], error: null });
    await readFirstLoggedDay();
    // All of it deleted: not known, rather than none, while the next read runs.
    expect(lastFirstLoggedDay()).toBeUndefined();
  });

  it('is never another account’s, even when its read lands late', async () => {
    await readFirstLoggedDay();
    invalidateAccountScope();
    expect(lastFirstLoggedDay()).toBeUndefined();
    let land!: () => void;
    answer.read = () => new Promise((resolve) => { land = () => resolve({ data: [{ date: '2026-03-02' }], error: null }); });
    const reading = readFirstLoggedDay();
    await Promise.resolve();
    invalidateAccountScope();
    land();
    await reading;
    expect(lastFirstLoggedDay()).toBeUndefined();
  });
});
