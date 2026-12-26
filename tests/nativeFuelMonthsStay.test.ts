import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string; date: string; user_id: string; food_id: string; group_id: string | null; servings: number; food: { calories: number; protein: number; carbs: number; fat: number } };
type Answer = { data: Row[] | null; error: unknown };

// The server: its rows, and every month read, answered when the test says.
const server = vi.hoisted(() => ({
  rows: [] as unknown[],
  groups: [] as { id: string; date: string }[],
  reads: [] as { from: string; land: () => Promise<void>; fail: () => Promise<void> }[],
  held: false,
  delete: async (): Promise<boolean> => true,
  make: async () => {},
  defaults: async (): Promise<unknown> => null,
  session: async (): Promise<string | null> => 'u1',
}));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: () => server.session() }));
vi.mock('@/lib/repeatEntries', async (original) => ({
  ...(await original<typeof import('@/lib/repeatEntries')>()),
  saveRepeatedEntries: async (_user: string, entries: { date: string }[], ids: string[]) => {
    entries.forEach((entry, index) => server.rows.push({ ...row(ids[index], entry.date), ...entry }));
    return { ok: true };
  },
}));
vi.mock('@/lib/nutritionLogQueries', () => ({
  fetchNutritionLogsWithFoods: (_user: string, { from, to }: { from: string; to: string }) => {
    const rows = (server.rows as Row[]).filter((row) => row.date >= from && row.date <= to);
    return new Promise<Answer>((resolve) => {
      const settle = async (answer: Answer) => { resolve(answer); await flush(); };
      const read = { from: from.slice(0, 7), land: () => settle({ data: rows, error: null }), fail: () => settle({ data: null, error: new Error('offline') }) };
      server.reads.push(read);
      if (!server.held) void read.land();
    });
  },
}));
vi.mock('@/lib/nutritionDay', async (original) => ({
  ...(await original<typeof import('@/lib/nutritionDay')>()),
  ensureDefaultGroups: () => server.defaults(),
  deleteNutritionEntry: () => server.delete(),
  createNutritionGroup: async (_user: string, date: string) => {
    await server.make();
    const made = { id: `made-${date}`, date, label: 'Snack', sort_order: 9 };
    server.groups.push(made);
    return { ok: true, groups: [made], created: made };
  },
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      const range = { from: '', to: '' };
      const query = {
        select: () => query, eq: () => query, update: () => query,
        maybeSingle: async () => ({ data: { id: 'changed' }, error: null }),
        gte: (_column: string, value: string) => { range.from = value; return query; },
        lte: (_column: string, value: string) => { range.to = value; return query; },
        order: async () => ({ data: server.groups.filter((group) => group.date >= range.from && group.date <= range.to), error: null }),
      };
      return query;
    },
  },
}));

import { invalidateAccountScope } from '@/lib/accountScope';
import {
  fuelMonthBeside, isFuelMonthFromCopy, isFuelMonthFromPhone, keptFuelLogs, prepareFuelMonth, resetFuel, restoreFuelCopy, todayLogsInMatchingMeal, useFuelStore,
} from '../native/src/lib/fuel';

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const row = (id: string, date: string, calories = 100): Row => ({
  id, date, user_id: 'u1', food_id: `food-${id}`, group_id: null, servings: 1, food: { calories, protein: 1, carbs: 1, fat: 1 },
});
const fuel = () => useFuelStore.getState();
const shown = () => ({ month: fuel().loadedMonth, ids: fuel().logs.map((log) => log.id), status: fuel().status });
const TODAY = '2026-12-03';
const go = async (key: string) => { fuel().select(key); await flush(); };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T10:00:00`));
  invalidateAccountScope();
  server.rows = [row('dec', TODAY), row('nov', '2026-11-28'), row('oct', '2026-10-28')];
  server.groups = [];
  server.reads = [];
  server.held = false;
  server.delete = async () => true;
  server.make = async () => {};
  server.defaults = async () => null;
  server.session = async () => 'u1';
  resetFuel();
  await fuel().loadToday(TODAY);
  expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
});
afterEach(() => vi.useRealTimers());

describe('Fuel months already read', () => {
  it('shows today at once on the way back from another month, and reads it again behind', async () => {
    await go('2026-11-28');
    server.held = true;
    server.rows = [...server.rows, row('elsewhere', TODAY, 300)];
    fuel().select(TODAY);
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
    expect(isFuelMonthFromCopy()).toBe(true);
    await flush();
    await server.reads.at(-1)!.land();
    // What another device logged meanwhile.
    expect(shown().ids).toEqual(['dec', 'elsewhere']);
    expect(isFuelMonthFromCopy()).toBe(false);
    expect(fuel().todayTotals.calories).toBe(400);
  });

  it('goes back and forth at once, however quickly', async () => {
    await go('2026-11-28');
    server.held = true;
    for (const [key, id] of [[TODAY, 'dec'], ['2026-11-28', 'nov'], [TODAY, 'dec'], ['2026-11-28', 'nov']]) {
      fuel().select(key);
      expect(shown()).toEqual({ month: key.slice(0, 7), ids: [id], status: 'ready' });
      await flush();
    }
  });

  it('keeps showing it when there is no signal, and says a month never read could not load', async () => {
    await go('2026-11-28');
    server.held = true;
    await go(TODAY);
    await server.reads.at(-1)!.fail();
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
    await go('2026-10-28');
    expect(shown().status).toBe('loading');
    await server.reads.at(-1)!.fail();
    expect(shown().status).toBe('error');
  });

  it('never shows a month from before a change to the food log', async () => {
    await go('2026-11-28');
    server.held = true;
    fuel().invalidateTotals();
    fuel().select(TODAY);
    expect(shown().month).toBe('2026-11');
    await flush();
    expect(shown().status).toBe('loading');
  });

  it('does not keep a month whose change has not been read back yet', async () => {
    server.held = true;
    // Logged here, its read still on the way, and the month left.
    fuel().invalidateTotals();
    void fuel().refresh();
    await go('2026-11-28');
    await server.reads.at(-1)!.land();
    fuel().select(TODAY);
    expect(shown().month).toBe('2026-11');
  });

  it('does not bring back an entry deleted while its month was left', async () => {
    let answer!: (ok: boolean) => void;
    server.delete = () => new Promise((resolve) => { answer = resolve; });
    const deleting = fuel().deleteEntry('dec');
    expect(shown().ids).toEqual([]);
    await go('2026-11-28');
    server.held = true;
    server.rows = server.rows.filter((entry) => (entry as Row).id !== 'dec');
    answer(true);
    await deleting;
    await go(TODAY);
    expect(shown().month).toBe('2026-11');
    await server.reads.at(-1)!.land();
    expect(shown()).toEqual({ month: '2026-12', ids: [], status: 'ready' });
  });

  it('leaves out an entry still being deleted when its month was read ahead', async () => {
    server.delete = () => new Promise(() => {});
    void fuel().deleteEntry('dec');
    // A change elsewhere: December is only what a new read finds, and the server still has the entry.
    await go('2026-11-28');
    fuel().invalidateTotals();
    prepareFuelMonth('2026-12');
    await flush();
    expect(keptFuelLogs('2026-12')).toHaveLength(1);
    server.held = true;
    fuel().select(TODAY);
    expect(shown()).toEqual({ month: '2026-12', ids: [], status: 'ready' });
  });

  it('does not keep a month whose read left before a meal was added', async () => {
    server.held = true;
    void fuel().refresh();
    await flush();
    await fuel().addGroup('snack');
    await server.reads.at(-1)!.land();
    await go('2026-11-28');
    await server.reads.at(-1)!.land();
    fuel().select(TODAY);
    expect(shown().month).toBe('2026-11');
  });

  it('drops a month read ahead while a meal was being added to it', async () => {
    let finish!: () => void;
    server.make = () => new Promise((resolve) => { finish = resolve; });
    const adding = fuel().addGroup('snack');
    await go('2026-11-28');
    prepareFuelMonth('2026-12');
    await flush();
    finish();
    await adding;
    server.held = true;
    fuel().select(TODAY);
    expect(shown().month).toBe('2026-11');
  });

  it('keeps an edit made on a kept month when the read behind it left first', async () => {
    await go('2026-11-28');
    server.held = true;
    await go(TODAY);
    const before = server.reads.at(-1)!;
    const deleting = fuel().deleteEntry('dec');
    server.rows = server.rows.filter((entry) => (entry as Row).id !== 'dec');
    await deleting;
    await flush();
    await before.land();
    expect(shown()).toEqual({ month: '2026-12', ids: [], status: 'ready' });
    expect(server.reads.at(-1)).not.toBe(before);
    await server.reads.at(-1)!.land();
    expect(shown().ids).toEqual([]);
  });

  it('forgets every kept month after a new meal, which its own month would lack', async () => {
    await fuel().addGroup('snack');
    expect(fuel().groups.map((group) => group.id)).toEqual([`made-${TODAY}`]);
    await go('2026-11-28');
    server.held = true;
    fuel().select(TODAY);
    expect(shown().month).toBe('2026-11');
  });

  it('leaves nothing for the next account', async () => {
    await go('2026-11-28');
    expect(keptFuelLogs('2026-12')).toHaveLength(1);
    invalidateAccountScope();
    expect(keptFuelLogs('2026-12')).toBeNull();
    resetFuel();
    server.held = true;
    fuel().select('2026-12-01');
    expect(shown()).toMatchObject({ month: null, ids: [] });
  });

  it('comes back to the month on screen when another was still on its way', async () => {
    server.held = true;
    await go('2026-10-28');
    const late = server.reads.at(-1)!;
    await go(TODAY);
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
    await late.land();
    // It used to replace December under December's own day, which then never loaded.
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
  });

  it('does the same while the sign-in is still being renewed', async () => {
    let renew!: (userId: string) => void;
    const renewed = new Promise<string>((resolve) => { renew = resolve; });
    server.session = () => renewed;
    await go('2026-10-28');
    expect(shown()).toMatchObject({ month: '2026-12', status: 'loading' });
    await go(TODAY);
    renew('u1');
    await flush();
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
  });

  it('says a month could not load when the sign-in ran out and could not be renewed', async () => {
    server.session = async () => null;
    await go('2026-10-28');
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'error' });
    await go(TODAY);
    expect(shown().ids).toEqual(['dec']);
    server.session = async () => 'u1';
    await go('2026-10-28');
    expect(shown()).toEqual({ month: '2026-10', ids: ['oct'], status: 'ready' });
  });

  it('never shows today without the food just copied to it', async () => {
    await go('2026-11-28');
    server.held = true;
    const copying = fuel().copyToToday(fuel().logs, null);
    await flush();
    expect(fuel().selected).toBe(TODAY);
    expect(shown()).toMatchObject({ month: '2026-11', status: 'loading' });
    await server.reads.at(-1)!.fail();
    expect(await copying).toBe(true);
    // Saved, and today says it could not load. A second copy knows it can't tell what today holds.
    expect(shown().status).toBe('error');
    expect(todayLogsInMatchingMeal(null)).toBeNull();
    await go(TODAY);
    await server.reads.at(-1)!.land();
    expect(shown().ids).toHaveLength(2);
  });

  it('counts today from its newest read when something was logged elsewhere meanwhile', async () => {
    await go('2026-11-28');
    server.rows.push(row('elsewhere', TODAY, 300));
    await fuel().loadToday(TODAY);
    expect(fuel().todayTotals.calories).toBe(400);
    server.held = true;
    fuel().select(TODAY);
    // The month kept from before would have made 400 less 100 nothing.
    expect(shown().month).toBe('2026-11');
    await flush();
    await server.reads.at(-1)!.land();
    server.held = false;
    await fuel().deleteEntry('dec');
    expect(fuel().todayTotals.calories).toBe(300);
  });

  it('keeps today’s month when its newest read found the same', async () => {
    await go('2026-11-28');
    await fuel().loadToday(TODAY);
    server.held = true;
    fuel().select(TODAY);
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
  });

  it('keeps a month read back after a portion changed in it', async () => {
    server.rows = (server.rows as Row[]).map((entry) => (entry.id === 'dec' ? { ...entry, servings: 2 } : entry));
    expect(await fuel().changePortion(fuel().logs[0], 2)).toBe(true);
    await flush();
    await go('2026-11-28');
    expect(keptFuelLogs('2026-12')?.map((log) => log.servings)).toEqual([2]);
  });

  it('stays on the month moved on to when the last one could not make its meals', async () => {
    let answer!: (result: unknown) => void;
    server.defaults = () => new Promise((resolve) => { answer = resolve; });
    await go('2026-12-02');
    server.defaults = async () => null;
    await go('2026-11-28');
    answer({ ok: false, inserted: false });
    await flush();
    expect(shown()).toEqual({ month: '2026-11', ids: ['nov'], status: 'ready' });
  });

  it('keeps no month that is still the copy from another launch', async () => {
    resetFuel();
    server.held = true;
    const log = row('old', TODAY) as never;
    expect(restoreFuelCopy({ todayKey: TODAY, totals: { calories: 1, protein: 0, carbs: 0, fat: 0 }, month: { month: '2026-12', logs: [log], groups: [] } })).toBe(true);
    expect([isFuelMonthFromCopy(), isFuelMonthFromPhone()]).toEqual([true, true]);
    await go('2026-11-28');
    expect(keptFuelLogs('2026-12')).toBeNull();
  });
});

describe('Fuel months read ahead', () => {
  it('shows a month read ahead at once', async () => {
    prepareFuelMonth('2026-11');
    await flush();
    server.held = true;
    fuel().select('2026-11-28');
    expect(shown()).toEqual({ month: '2026-11', ids: ['nov'], status: 'ready' });
    expect([isFuelMonthFromCopy(), isFuelMonthFromPhone()]).toEqual([true, false]);
  });

  it('shows it as soon as it lands when the day was chosen first', async () => {
    server.held = true;
    prepareFuelMonth('2026-11');
    await flush();
    const ahead = server.reads.at(-1)!;
    await go('2026-11-28');
    expect(shown().status).toBe('loading');
    await ahead.land();
    expect(shown()).toEqual({ month: '2026-11', ids: ['nov'], status: 'ready' });
  });

  it('never replaces the month moved on to', async () => {
    server.held = true;
    prepareFuelMonth('2026-11');
    await flush();
    const ahead = server.reads.at(-1)!;
    await go('2026-11-28');
    await go('2026-10-28');
    await ahead.land();
    expect(shown()).toMatchObject({ month: '2026-12', status: 'loading' });
    await server.reads.at(-1)!.land();
    expect(shown()).toEqual({ month: '2026-10', ids: ['oct'], status: 'ready' });
  });

  it('drops a read that a change to the food log overtook', async () => {
    server.held = true;
    prepareFuelMonth('2026-11');
    await flush();
    const ahead = server.reads.at(-1)!;
    fuel().invalidateTotals();
    await ahead.land();
    expect(keptFuelLogs('2026-11')).toBeNull();
    // Not again after every change, only once a few minutes have passed.
    prepareFuelMonth('2026-11');
    await flush();
    expect(server.reads.at(-1)).toBe(ahead);
    vi.setSystemTime(new Date(`${TODAY}T10:05:00`));
    prepareFuelMonth('2026-11');
    await flush();
    expect(server.reads.at(-1)).not.toBe(ahead);
  });

  it('reads a month once, and never the one on screen', async () => {
    server.reads = [];
    prepareFuelMonth('2026-12');
    prepareFuelMonth('2026-11');
    prepareFuelMonth('2026-11');
    await flush();
    prepareFuelMonth('2026-11');
    await flush();
    expect(server.reads.map((read) => read.from)).toEqual(['2026-11']);
  });

  it('is only wanted within a week of a month’s edge, and never past today', () => {
    expect(fuelMonthBeside('2026-12-03')).toBe('2026-11');
    expect(fuelMonthBeside('2026-12-07')).toBe('2026-11');
    expect(fuelMonthBeside('2026-12-08')).toBeNull();
    expect(fuelMonthBeside('2026-11-28')).toBe('2026-12');
    expect(fuelMonthBeside('2026-12-28')).toBeNull();
  });

  it('includes the whole previous and next weeks when visible, even across New Year', () => {
    vi.setSystemTime(new Date('2027-01-20T12:00:00'));
    expect(fuelMonthBeside('2027-01-10', true)).toBe('2026-12');
    expect(fuelMonthBeside('2026-12-21', true)).toBe('2027-01');
    expect(fuelMonthBeside('2027-01-11', true)).toBeNull();
    expect(fuelMonthBeside('2027-01-20', true)).toBeNull();
  });

  it('updates visible marks after an edit without waiting for the read-ahead timer', async () => {
    expect(await prepareFuelMonth('2026-11', true)).toHaveLength(1);
    server.rows.push(row('another', '2026-11-30'));
    fuel().invalidateTotals();
    expect(await prepareFuelMonth('2026-11', true)).toHaveLength(2);
    expect(shown()).toEqual({ month: '2026-12', ids: ['dec'], status: 'ready' });
  });
});
