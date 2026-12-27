import * as dates from 'date-fns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

// Logging food through a dropped connection: the real client, the food
// logger and Fuel's store over a server that keeps its rows.

const backend = vi.hoisted(() => {
  const user = {
    id: 'user-1', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, created_at: '2026-09-30T00:00:00Z',
  };
  const session = {
    access_token: 'test-only-access-token', refresh_token: 'test-only-refresh-token',
    token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 360_000, user,
  };
  return { session };
});

vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { timedFetch } = await import('@/lib/timedFetch');
  const key = 'food-save-test';
  const storage = new Map([[key, JSON.stringify(backend.session)]]);
  return {
    supabase: createClient('https://food-save.test', 'test-only-public-key', {
      auth: {
        persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: key,
        storage: {
          getItem: async (name: string) => storage.get(name) ?? null,
          setItem: async (name: string, value: string) => { storage.set(name, value); },
          removeItem: async (name: string) => { storage.delete(name); },
        },
      },
      global: { fetch: timedFetch },
    }),
  };
});

import * as accountScope from '@/lib/accountScope';
import { AUTH_STEP_TIMEOUT_MS, recoverAuthSession } from '@/lib/authResume';
import * as loggerUtils from '@/lib/foodLoggerUtils';
import * as nutritionDay from '@/lib/nutritionDay';
import * as groupRules from '@/lib/nutritionGroups';
import * as macros from '@/lib/nutritionMacros';
import * as pendingIds from '@/lib/pendingEntryId';
import * as repeated from '@/lib/repeatEntries';
import * as savedEntries from '@/lib/savedEntry';
import * as entries from '@/lib/saveNutritionEntry';
import { SET_SAVE_TIMEOUT_MS } from '@/lib/saveWorkoutSet';
import * as sessionUser from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { REQUEST_TIMEOUT_MS } from '@/lib/timedFetch';
import { useAuthStore } from '@/stores/authStore';
import type { NutritionGroup } from '@/types';
import type { FoodLog } from '../native/src/lib/fuel';
import * as meals from '../native/src/lib/meals';
import { loadNativeModule } from './helpers/loadNativeModule';
import * as keptMonths from '../native/src/lib/keptMonths';

type Row = Record<string, unknown> & { id: string };
/** What the network does with the next writes to the food log, in order; then all is well. */
type Drop = 'lost' | 'answer lost' | 'refused' | number | { status: number; code?: string };

const DAY = '2026-11-04';
const lunch: NutritionGroup = { id: 'lunch', user_id: 'user-1', date: DAY, kind: 'meal', label: 'lunch', sort_order: 1 };
let rows: Map<string, Row>;
let drops: Drop[];
let writes: Array<{ method: string; onConflict: string | null; body: Row }>;

const fuel = loadNativeModule<typeof import('../native/src/lib/fuel')>('lib/fuel.ts', {
  './keptMonths': keptMonths,
  'date-fns': dates,
  zustand: { create },
  '@/lib/accountScope': accountScope,
  '@/lib/nutritionLogQueries': {
    fetchNutritionLogsWithFoods: async () => ({ data: [...rows.values()].map((row) => ({ ...row, food: null })), error: null }),
  },
  '@/lib/nutritionDay': { ...nutritionDay, ensureDefaultGroups: async () => null },
  '@/lib/nutritionGroups': groupRules,
  '@/lib/nutritionMacros': macros,
  '@/lib/repeatEntries': repeated,
  '@/lib/sessionUser': sessionUser,
  '@/lib/supabase': { supabase },
  './meals': meals,
});
const { saveFoodEntry } = loadNativeModule<typeof import('../native/src/lib/foodLogger')>('lib/foodLogger.ts', {
  'date-fns': dates,
  '@/lib/foodLoggerUtils': loggerUtils,
  '@/lib/pendingEntryId': pendingIds,
  '@/lib/savedEntry': savedEntries,
  '@/lib/saveNutritionEntry': entries,
  '@/lib/sessionUser': {},
  '@/lib/supabase': { supabase },
  '@/stores/authStore': { useAuthStore },
  './fuel': fuel,
  './meals': meals,
});
const store = fuel.useFuelStore;

function answer(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  if (url.pathname === '/auth/v1/token') return Promise.resolve(Response.json(backend.session));
  if (url.pathname !== '/rest/v1/nutrition_logs') return Promise.resolve(Response.json([]));
  const method = String(init?.method ?? 'GET');
  const target = url.searchParams.get('id')?.replace('eq.', '') ?? '';
  if (method === 'DELETE') {
    rows.delete(target);
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  const body = JSON.parse(String(init?.body)) as Row;
  writes.push({ method, onConflict: url.searchParams.get('on_conflict'), body });
  const land = () => {
    if (method === 'PATCH') {
      const row = rows.get(target);
      if (row) rows.set(target, { ...row, ...body });
      return;
    }
    const id = body.id ?? `server-${rows.size}`;
    rows.set(id, { ...rows.get(id), ...body, id });
  };
  const hang = () => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });
  const done = () => {
    land();
    if (method === 'PATCH' && url.searchParams.has('select')) return Response.json(rows.has(target) ? [{ id: target }] : []);
    return new Response(null, { status: 201 });
  };
  const drop = drops.shift();
  if (drop === 'lost') return hang();
  if (drop === 'answer lost') { land(); return hang(); }
  if (drop === 'refused') return Promise.reject(new TypeError('Network request failed'));
  if (typeof drop === 'number') return new Promise((resolve) => setTimeout(() => resolve(done()), drop));
  if (drop) return Promise.resolve(Response.json({ code: drop.code, message: 'refused' }, { status: drop.status }));
  return Promise.resolve(done());
}

function saving(promise: Promise<void>) {
  const state = { done: null as 'saved' | 'failed' | null, error: undefined as unknown };
  promise.then(() => { state.done = 'saved'; }, (error) => { state.done = 'failed'; state.error = error; });
  return state;
}

const newEntry = (pending = pendingIds.createPendingEntryId(), more: Partial<Parameters<typeof saveFoodEntry>[0]> = {}) => ({
  foodId: 'food-1', servings: 1.5, source: 'manual',
  when: { date: new Date(2026, 10, 4), time: '13:05', groupId: lunch.id },
  groups: [lunch], pending, ...more,
});
/** A read of the month, as another save or a pull to refresh starts. */
const readFuel = async () => { await store.getState().refresh(); };
const only = () => { expect(rows.size).toBe(1); return [...rows.values()][0]; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 10, 4, 13, 5) });
  vi.stubGlobal('fetch', vi.fn(answer));
  rows = new Map();
  drops = [];
  writes = [];
  fuel.resetFuel();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('logging a new food when the signal drops', () => {
  it.each(['lost', 'answer lost'] as const)('saves by itself with one entry (%s)', async (drop) => {
    drops = [drop];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS - 1);
    expect(save.done).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(save.done).toBe('saved');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(only()).toMatchObject({
      user_id: 'user-1', food_id: 'food-1', servings: 1.5, date: DAY, group_id: 'lunch', meal_type: 'lunch',
      logged_at: new Date(2026, 10, 4, 13, 5).toISOString(),
    });
  });

  it.each(['lost', 'answer lost'] as const)('reuses one entry after two timeouts and another tap (second %s)', async (second) => {
    drops = ['answer lost', second];
    const input = newEntry(undefined, second === 'answer lost' ? { groups: [] } : {});
    const save = saving(saveFoodEntry(input));
    await vi.advanceTimersByTimeAsync(2 * SET_SAVE_TIMEOUT_MS + 100);
    expect(save.done).toBe('failed');
    // The meal builder shows this message. It must not speak of a set.
    expect(save.error).toMatchObject({ message: 'Could not save this entry.' });
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ method: 'POST', onConflict: 'id', body: { id: expect.any(String) } });
    expect(only().id).toBe(writes[0].body.id);

    await saveFoodEntry(input);
    expect(writes).toEqual([writes[0], writes[0], writes[0]]);
    expect(only().id).toBe(writes[0].body.id);
  });

  it('logs one entry when the person taps again during the second try', async () => {
    drops = ['answer lost', 500];
    const pending = pendingIds.createPendingEntryId();
    const first = saving(saveFoodEntry(newEntry(pending)));
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS + 100);
    expect(writes).toHaveLength(2);
    const second = saving(saveFoodEntry(newEntry(pending)));
    await vi.advanceTimersByTimeAsync(1_000);
    expect([first.done, second.done]).toEqual(['saved', 'saved']);
    only();
  });

  it('leaves a slow answer alone up to its limit', async () => {
    drops = [SET_SAVE_TIMEOUT_MS - 500];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS);
    expect(save.done).toBe('saved');
    expect(writes).toHaveLength(1);
  });

  it('never runs past the limit one request has, however long the sign-in takes to recover', async () => {
    // Each step just inside its own limit, for a recovery already running and the save's own.
    const slowly = () => new Promise<void>((resolve) => { setTimeout(resolve, AUTH_STEP_TIMEOUT_MS - 100); });
    vi.spyOn(supabase.auth, 'stopAutoRefresh').mockImplementation(slowly);
    vi.spyOn(supabase.auth, 'startAutoRefresh').mockImplementation(slowly);
    vi.spyOn(supabase.auth, 'refreshSession').mockImplementation(() => new Promise(() => {}));
    void recoverAuthSession(supabase.auth);
    drops = ['lost', 'lost'];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(save.done).toBe('failed');
    expect(writes).toHaveLength(1);
  });

  it('gives up rather than start a second try that could pass that limit', async () => {
    // Asleep in a pocket for a minute, as the clock sees it.
    drops = ['lost'];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(1_000);
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS);
    expect(save.done).toBe('failed');
    expect(save.error).toMatchObject({ message: 'Could not save this entry.' });
    expect(writes).toHaveLength(1);
  });
});

// Each name reads on from this one: a second try never ...
describe('a second try never', () => {
  it.each([400, 401, 403, 409])('repeats a save the server refused (%s)', async (status) => {
    drops = [{ status }];
    await expect(saveFoodEntry(newEntry())).rejects.toMatchObject({ message: 'refused' });
    expect(writes).toHaveLength(1);
    expect(rows.size).toBe(0);
  });

  it('loses the entry when its meal was deleted: it is saved without the meal', async () => {
    drops = ['lost', { status: 409, code: '23503' }];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS + 100);
    expect(save.done).toBe('saved');
    expect(new Set(writes.map((write) => write.body.id)).size).toBe(1);
    expect(only()).toMatchObject({ group_id: null, meal_type: null, date: DAY, logged_at: writes[0].body.logged_at });
  });

  it('doubles an insert that has no phone-made id', async () => {
    const payload = entries.buildEntryPayload({ foodId: 'food-1', servings: 1, source: 'manual', entryDate: new Date(2026, 10, 4), time: '13:05', group: null });
    drops = ['answer lost'];
    const save = saving(entries.persistNutritionEntry(payload));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100);
    expect(save.done).toBe('failed');
    expect(writes).toHaveLength(1);
    only();
  });

  it('repeats an edit, whose late copy could undo a newer one', async () => {
    rows.set('entry', { id: 'entry', user_id: 'user-1', servings: 1 });
    drops = ['lost'];
    const save = saving(saveFoodEntry(newEntry(undefined, { editingId: 'entry', servings: 2 })));
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS + 100);
    expect(save.done).toBeNull();
    rows.get('entry')!.servings = 3;
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(save.done).toBe('failed');
    expect(writes).toHaveLength(1);
    expect(only().servings).toBe(3);
  });

  it('writes for an account that signed out meanwhile', async () => {
    drops = ['lost'];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(1_000);
    accountScope.invalidateAccountScope();
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS);
    expect(save.done).toBe('failed');
    expect(save.error).toMatchObject({ message: expect.stringContaining('account changed') });
    expect(writes).toHaveLength(1);
    expect(rows.size).toBe(0);
  });

  it('brings back an entry seen and deleted before the second try', async () => {
    drops = ['answer lost'];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(1_000);
    await readFuel();
    expect(store.getState().logs).toHaveLength(1);
    expect(await store.getState().deleteEntry(only().id)).toBe(true);
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS);
    expect(save.done).toBe('saved');
    expect(writes).toHaveLength(1);
    expect(rows.size).toBe(0);
  });

  it('undoes an edit made to the entry before the second try', async () => {
    drops = ['answer lost'];
    const save = saving(saveFoodEntry(newEntry()));
    await vi.advanceTimersByTimeAsync(1_000);
    await readFuel();
    const { id } = only();
    // The edit's own save, from the entry's sheet.
    await saveFoodEntry(newEntry(undefined, { editingId: id, servings: 4 }));
    await readFuel();
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS);
    expect(save.done).toBe('saved');
    expect(only().servings).toBe(4);
  });

  it('takes an older version of the entry for this save', async () => {
    // The first tap landed but looked failed; the amount was then corrected.
    drops = ['answer lost', 'lost'];
    const pending = pendingIds.createPendingEntryId();
    const first = saving(saveFoodEntry(newEntry(pending)));
    await vi.advanceTimersByTimeAsync(2 * SET_SAVE_TIMEOUT_MS + 100);
    expect(first.done).toBe('failed');
    await readFuel();
    drops = ['lost'];
    const second = saving(saveFoodEntry(newEntry(pending, { servings: 3 })));
    await readFuel();
    expect((store.getState().logs[0] as FoodLog).servings).toBe(1.5);
    await vi.advanceTimersByTimeAsync(SET_SAVE_TIMEOUT_MS + 100);
    expect(second.done).toBe('saved');
    expect(only().servings).toBe(3);
  });
});
