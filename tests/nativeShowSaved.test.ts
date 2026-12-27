import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A confirmed food shows in Fuel from what was just saved, while the month is
// read again behind it: the real food logger, food rows and Fuel store over a
// database that keeps its columns' decimals and answers reads when told to.

type Row = Record<string, unknown> & { id: string };
type Answer = { data: unknown; error: { code?: string; message: string } | null; status: number };

const db = vi.hoisted(() => ({
  user: 'user-1',
  tables: {} as Record<string, Row[]>,
  made: 0,
  /** Reads of the food log wait here once held; each leaves with the rows as they were. */
  held: null as null | (() => void)[],
  readsFail: false,
  savesFail: false,
  /** Runs once the next food log write has landed, before its answer is back. */
  afterSave: null as null | (() => unknown),
}));

vi.mock('@/lib/supabase', () => {
  const DECIMALS: Record<string, number> = { calories: 1, protein: 1, carbs: 1, fat: 1, serving_size: 2, servings: 2 };
  const DEFAULTS: Record<string, Record<string, unknown>> = {
    foods: { description: null, fdc_id: null, external_source: null, external_id: null },
    nutrition_logs: { sort_order: 0, external_id: null, import_batch_id: null },
  };
  /** numeric(10,1) and numeric(10,2) round half away from zero; timestamptz answers in its own spelling. */
  const stored = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined).map(([key, value]) => {
    if (key in DECIMALS) return [key, Number(`${Math.round(Number(`${value}e${DECIMALS[key]}`))}e-${DECIMALS[key]}`)];
    if (key === 'logged_at' && value) return [key, String(value).replace('.000Z', '+00:00')];
    return [key, value];
  }));
  class Query {
    private filters: ((row: Row) => boolean)[] = [];
    private write: null | (() => Row[]) = null;
    private one = false;
    private table: string;
    constructor(table: string) { this.table = table; }
    private rows() { return db.tables[this.table].filter((row) => this.filters.every((keep) => keep(row))); }
    private add(row: Record<string, unknown>) {
      const existing = db.tables[this.table].find((candidate) => candidate.id === row.id);
      if (existing) return Object.assign(existing, stored(row));
      const made = { id: `row-${++db.made}`, created_at: new Date().toISOString().replace('Z', '+00:00'), ...DEFAULTS[this.table], ...stored(row) };
      db.tables[this.table].push(made);
      return made;
    }
    select() { return this; }
    order() { return this; }
    limit() { return this; }
    abortSignal() { return this; }
    single() { this.one = true; return this; }
    maybeSingle() { this.one = true; return this; }
    eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
    gte(column: string, value: string) { this.filters.push((row) => String(row[column]) >= value); return this; }
    lte(column: string, value: string) { this.filters.push((row) => String(row[column]) <= value); return this; }
    in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this; }
    insert(rows: Row | Row[]) { this.write = () => [rows].flat().map((row) => this.add(row)); return this; }
    upsert(row: Row) { return this.insert(row); }
    update(patch: Row) { this.write = () => this.rows().map((row) => Object.assign(row, stored(patch))); return this; }
    delete() { this.write = () => { const gone = this.rows(); db.tables[this.table] = db.tables[this.table].filter((row) => !gone.includes(row)); return gone; }; return this; }
    async send(): Promise<Answer> {
      await Promise.resolve();
      const offline: Answer = { data: null, error: { message: 'offline' }, status: 0 };
      const log = this.table === 'nutrition_logs';
      if (this.write ? log && db.savesFail : db.readsFail) return offline;
      const rows = structuredClone(this.write ? this.write() : this.rows());
      if (this.write && log && db.afterSave) {
        const then = db.afterSave;
        db.afterSave = null;
        await then();
      }
      if (!this.write && log && db.held) await new Promise<void>((resolve) => { db.held!.push(resolve); });
      return { data: this.one ? rows[0] ?? null : rows, error: null, status: 200 };
    }
    then<T>(done: (value: Answer) => T, failed?: (reason: unknown) => T) { return this.send().then(done, failed); }
  }
  return { supabase: { from: (table: string) => new Query(table), auth: { getSession: async () => ({ data: { session: { user: { id: db.user } } } }) } } };
});
vi.mock('@/stores/authStore', async () => {
  const { create } = await import('zustand');
  return { useAuthStore: create(() => ({ user: { id: 'user-1' } })) };
});

import * as dates from 'date-fns';
import { invalidateAccountScope } from '@/lib/accountScope';
import { forgetDeviceFoodsForTest } from '@/lib/deviceFoods';
import { ensureFoodRow } from '@/lib/foodPersistence';
import * as nutritionLogUtils from '@/lib/nutritionLogUtils';
import * as nutritionMacros from '@/lib/nutritionMacros';
import { createPendingEntryId } from '@/lib/pendingEntryId';
import { useAuthStore } from '@/stores/authStore';
import type { Food, NutritionGroup } from '@/types';
import { saveMealFoods } from '@/lib/saveMealFoods';
import { saveFoodEntry, showSavedEntries } from '../native/src/lib/foodLogger';
import { resetFuel, restoreFuelCopy, useFuelStore, type FoodLog } from '../native/src/lib/fuel';
import * as meals from '../native/src/lib/meals';
import { loadNativeModule } from './helpers/loadNativeModule';

const { dayPeriods } = loadNativeModule<{ dayPeriods: (logs: FoodLog[]) => { entries: FoodLog[] }[] }>('fuel/dayPeriods.ts', {
  'date-fns': dates, '@/lib/nutritionLogUtils': nutritionLogUtils, '@/lib/nutritionMacros': nutritionMacros, '~/lib/meals': meals,
});

const DAY = '2026-11-04';
const oats: Food = { id: 'oats', user_id: 'user-1', name: 'Oats', description: null, calories: 380, protein: 13, carbs: 67, fat: 7, serving_size: 100, serving_unit: 'g', source: 'custom', fdc_id: null };
const meal = (label: NonNullable<NutritionGroup['label']>, date = DAY): NutritionGroup => ({
  id: `${date}-${label}`, user_id: 'user-1', date, kind: 'meal', label, sort_order: { breakfast: 0, lunch: 1, dinner: 2 }[label],
});
const fuel = () => useFuelStore.getState();
const onDay = (day = DAY) => fuel().logs.filter((log) => log.date === day);
const at = (day: string, time: string, groupId: string | null = null) => ({ date: new Date(`${day}T12:00:00`), time, groupId });
/** What a screen can show of an entry. */
const looks = (log: FoodLog) => ({
  id: log.id, user_id: log.user_id, date: log.date, time: new Date(log.logged_at!).getTime(), servings: log.servings, meal: log.meal_type, group: log.group_id, order: log.sort_order ?? 0, source: log.source,
  food: (({ id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, source, description = null, fdc_id = null, serving_label = null }) =>
    ({ id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, source, description, fdc_id, serving_label }))(log.food!),
});
type Extra = Partial<Omit<Parameters<typeof saveFoodEntry>[0], 'food' | 'foodId'>>;
/** Logs a food as the sheets do: its row, then the entry. */
async function log(food: Food, extra: Extra = {}) {
  const foodId = await ensureFoodRow(food);
  await saveFoodEntry({ foodId: foodId!, food, servings: 1, source: 'manual', when: at(DAY, '12:15', `${DAY}-lunch`), groups: fuel().groups, pending: createPendingEntryId(), ...extra });
}
const ticks = async () => { for (let turn = 0; turn < 50; turn += 1) await Promise.resolve(); };
const holdReads = () => { db.held = []; };
const letReadsLand = async () => {
  const waiting = db.held ?? [];
  db.held = null;
  for (const land of waiting) land();
  await ticks();
};
/** Reads the month behind the save, and checks that nothing on screen moves when it lands. */
async function settlesUnchanged(day = DAY) {
  const shown = onDay(day).map(looks);
  const totals = fuel().todayTotals;
  await fuel().refreshAfterWrite();
  expect(fuel().totalsNeedRefresh).toBe(false);
  expect(onDay(day).map(looks)).toEqual(shown);
  expect(fuel().todayTotals).toEqual(totals);
}

let watching = () => {};
let wrong: string[] = [];
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 4, 12, 15));
  db.user = 'user-1';
  db.made = 0;
  db.held = null;
  db.readsFail = false;
  db.savesFail = false;
  db.afterSave = null;
  db.tables = {
    foods: [{ ...oats }],
    nutrition_logs: [],
    nutrition_groups: [DAY, '2026-11-03'].flatMap((day) => (['breakfast', 'lunch', 'dinner'] as const).map((label) => ({ ...meal(label, day) }))),
  };
  useAuthStore.setState({ user: { id: 'user-1' } } as never);
  forgetDeviceFoodsForTest();
  resetFuel();
  await fuel().loadToday(DAY);
  // An entry never shows twice, and today's figures always follow the list.
  wrong = [];
  watching = useFuelStore.subscribe((state, before) => {
    if (new Set(state.logs.map(({ id }) => id)).size !== state.logs.length) wrong.push('an entry shown twice');
    if (state.todayTotals !== before.todayTotals && state.loadedMonth === state.todayKey.slice(0, 7)
      && state.todayTotals.calories !== nutritionMacros.sumMacros(state.logs.filter(({ date }) => date === state.todayKey)).calories) wrong.push('totals that are not the list’s');
  });
});
afterEach(() => {
  watching();
  expect(wrong).toEqual([]);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('a food just saved', () => {
  it.each(['usda', 'open_food_facts'] as const)('keeps the corrected %s scan at 220 calories on reload without rewriting the old entry', async (source) => {
    const bar: Food = {
      ...oats, source, id: 'catalog-result', user_id: null, name: 'Protein bar', calories: 220, serving_size: 55,
      ...(source === 'usda' ? { fdc_id: '123' } : { external_source: source, external_id: '042100005264' }),
    };
    const old = { ...bar, id: 'previous-scan', user_id: db.user, calories: 0 };
    db.tables.foods.push({ ...old });
    await log(old, { when: at('2026-11-03', '10:00') });
    await log(bar);
    expect(fuel().todayTotals.calories).toBe(220);
    await fuel().refreshAfterWrite();
    expect(fuel().todayTotals.calories).toBe(220);
    expect(onDay('2026-11-03')[0].food).toMatchObject({ id: old.id, calories: 0 });
    const corrected = onDay()[0].food!.id;
    expect(corrected).not.toBe(old.id);
    expect(await ensureFoodRow(bar)).toBe(corrected);
    expect(db.tables.foods.filter(food => food.name === bar.name)).toHaveLength(2);
  });

  it('shows with today’s totals before the month is read again, and the read changes nothing', async () => {
    holdReads();
    await log(oats, { servings: 1.5 });
    void fuel().refreshAfterWrite();
    await ticks();
    expect(onDay()).toHaveLength(1);
    expect(onDay()[0]).toMatchObject({ user_id: 'user-1', group_id: `${DAY}-lunch`, meal_type: 'lunch', servings: 1.5, food: { name: 'Oats' } });
    expect(fuel().todayTotals.calories).toBe(570);
    // Reminders and the widgets' owners still wait for the server's own answer.
    expect(fuel().totalsNeedRefresh).toBe(true);
    await letReadsLand();
    await settlesUnchanged();
  });

  it('stays when the read behind it fails', async () => {
    db.readsFail = true;
    await log(oats);
    await fuel().refreshAfterWrite();
    expect(onDay()).toHaveLength(1);
    expect(fuel()).toMatchObject({ status: 'ready', totalsNeedRefresh: true, todayTotals: { calories: 380 } });
  });

  it('never shows when its save failed', async () => {
    db.savesFail = true;
    await expect(log(oats)).rejects.toMatchObject({ message: 'offline' });
    expect(fuel().logs).toEqual([]);
    expect(fuel().todayTotals.calories).toBe(0);
  });

  it('is not put back as it was saved when it was changed before the answer came', async () => {
    // The save lands; Fuel shows it, and it is moved to last month; only then does the save hear back.
    db.afterSave = async () => {
      await fuel().refresh();
      const [{ id }] = onDay();
      await log(oats, { editingId: id, when: at('2026-10-30', '09:00') });
      holdReads();
    };
    await log(oats);
    expect(onDay()).toEqual([]);
    expect(fuel().todayTotals.calories).toBe(0);
  });

  it('is not taken away by a read that left before the save', async () => {
    holdReads();
    const older = fuel().refresh();
    await ticks();
    await log(oats);
    await letReadsLand();
    await older;
    expect(onDay()).toHaveLength(1);
    await settlesUnchanged();
  });

  it('shows a new search result to the decimals its row keeps', async () => {
    const usda: Food = { id: 'usda-9', user_id: null, name: 'Oats, raw', calories: 379.25, protein: 13.15, carbs: 67.704, fat: 6.52, serving_size: 40.555, serving_unit: 'g', serving_label: '1/2 cup', source: 'usda', fdc_id: '9' };
    await log(usda, { servings: 2.345, source: 'usda' });
    expect(onDay()[0]).toMatchObject({ servings: 2.35, food: { calories: 379.3, protein: 13.2, carbs: 67.7, fat: 6.5, serving_size: 40.56 } });
    await settlesUnchanged();
  });

  it('shows a food whose details live only on the phone with those details', async () => {
    const brand: Food = { id: 'fatsecret-7', user_id: null, name: 'Protein bar', calories: 212.35, protein: 20.25, carbs: 23, fat: 6.75, serving_size: 1, serving_unit: 'bar', serving_label: '1 bar', source: 'fatsecret', fdc_id: null, external_id: '7:8' };
    await log(brand, { servings: 2 });
    // The server holds a nameless row of zeros.
    expect(db.tables.foods.at(-1)).toMatchObject({ name: 'Brand food', calories: 0 });
    expect(onDay()[0].food).toMatchObject({ name: 'Protein bar', calories: 212.35 });
    expect(fuel().todayTotals.calories).toBe(424.7);
    await settlesUnchanged();
  });

  it('keeps its place among entries of the same minute', async () => {
    const order = () => dayPeriods(onDay()).flatMap(({ entries }) => entries.map(({ food }) => food!.name));
    for (const name of ['First', 'Second', 'Third']) {
      db.tables.foods.push({ ...oats, id: name, name });
      vi.advanceTimersByTime(4_000);
      await log({ ...oats, id: name, name });
      const shown = order();
      expect(shown[0]).toBe(name);
      await fuel().refreshAfterWrite();
      expect(order()).toEqual(shown);
    }
  });

  it.each(['Pacific/Auckland', 'America/Los_Angeles', 'Asia/Kolkata'])('goes on its own day, whatever the clock says: %s', async (zone) => {
    vi.stubEnv('TZ', zone);
    // 00:40, logged to yesterday, as a late night is.
    await log(oats, { when: at('2026-11-03', '00:40', '2026-11-03-dinner') });
    expect(onDay()).toEqual([]);
    expect(onDay('2026-11-03')).toHaveLength(1);
    expect(new Date(onDay('2026-11-03')[0].logged_at!).getHours()).toBe(0);
    expect(fuel().todayTotals.calories).toBe(0);
    await settlesUnchanged('2026-11-03');
  });

  it('stays off a month that is not on screen, and is there once that month is read', async () => {
    await log(oats, { when: at('2026-10-20', '09:00') });
    expect(fuel().logs).toEqual([]);
    fuel().select('2026-10-20');
    await vi.waitFor(() => expect(onDay('2026-10-20')).toHaveLength(1));
  });

  it('counts once in today’s totals while Fuel shows another month', async () => {
    fuel().select('2026-10-20');
    await vi.waitFor(() => expect(fuel().loadedMonth).toBe('2026-10'));
    await log(oats);
    expect(fuel().logs).toEqual([]);
    await fuel().refreshAfterWrite();
    expect(fuel().todayTotals.calories).toBe(380);
  });

  it('waits for the read when its meal is not on screen yet, rather than show under No meal', async () => {
    resetFuel();
    restoreFuelCopy({ todayKey: DAY, totals: nutritionMacros.sumMacros([]), month: { month: '2026-11', logs: [], groups: [meal('breakfast')] } });
    await log(oats, { groups: [meal('lunch')] });
    expect(onDay()).toEqual([]);
    await fuel().refreshAfterWrite();
    expect(onDay()[0].group_id).toBe(`${DAY}-lunch`);
  });

  it('shows under no meal when its meal was deleted elsewhere', async () => {
    const pending = createPendingEntryId();
    const upsert = vi.spyOn(await import('@/lib/saveNutritionEntry'), 'persistNutritionEntry');
    upsert.mockRejectedValueOnce({ code: '23503' });
    await log(oats, { pending });
    upsert.mockRestore();
    expect(onDay()[0]).toMatchObject({ group_id: null, meal_type: null });
    await settlesUnchanged();
  });
});

describe('an entry changed while the month is read behind its save', () => {
  /** Saves, then leaves the read behind it on its way with the entry as it was saved. */
  async function savedWithReadOnItsWay() {
    holdReads();
    await log(oats);
    void fuel().refreshAfterWrite();
    await ticks();
    return onDay()[0];
  }

  it('stays deleted', async () => {
    const entry = await savedWithReadOnItsWay();
    expect(await fuel().deleteEntry(entry.id)).toBe(true);
    await letReadsLand();
    expect(onDay()).toEqual([]);
    expect(fuel().todayTotals.calories).toBe(0);
  });

  it('comes back as it was when the delete is undone', async () => {
    const entry = await savedWithReadOnItsWay();
    await fuel().deleteEntry(entry.id);
    expect(await fuel().restoreEntry(entry)).toBe(true);
    await letReadsLand();
    expect(onDay().map(looks)).toEqual([looks(entry)]);
    await settlesUnchanged();
  });

  it('stays in the meal it was moved to', async () => {
    const entry = await savedWithReadOnItsWay();
    const seen: unknown[] = [];
    expect(await fuel().moveEntry(entry.id, `${DAY}-dinner`)).toBe(true);
    const stop = useFuelStore.subscribe(() => seen.push(onDay()[0]?.group_id));
    await letReadsLand();
    stop();
    expect(new Set(seen)).toEqual(new Set([`${DAY}-dinner`]));
    await settlesUnchanged();
  });

  it('keeps its new amount', async () => {
    const entry = await savedWithReadOnItsWay();
    expect(await fuel().changePortion(entry, 3)).toBe(true);
    expect(onDay()[0].servings).toBe(3);
    await letReadsLand();
    expect(onDay()[0].servings).toBe(3);
    expect(fuel().todayTotals.calories).toBe(1140);
  });
});

describe('a save that is sent again', () => {
  it('never doubles the entry, or undoes a change made since a read brought it', async () => {
    const pending = createPendingEntryId();
    // The first answer is lost, but the entry landed: a read brings it, and its amount is changed.
    db.tables.nutrition_logs.push({ id: pending.take(), user_id: 'user-1', date: DAY, logged_at: `${DAY}T12:15:00Z`, food_id: 'oats', servings: 1, meal_type: null, group_id: null, sort_order: 0, source: 'manual' });
    await fuel().refresh();
    await fuel().changePortion(onDay()[0], 2);
    await ticks();
    await log(oats, { pending });
    expect(onDay()).toHaveLength(1);
    expect(onDay()[0].servings).toBe(2);
  });
});

describe('an entry changed in the food sheet', () => {
  async function logged(extra: Extra = {}) {
    await log(oats, extra);
    await fuel().refreshAfterWrite();
    return onDay()[0];
  }

  it('shows its new amount and meal at once, in its place', async () => {
    const entry = await logged();
    await log(oats, { when: at(DAY, '12:20', `${DAY}-lunch`) });
    await fuel().refreshAfterWrite();
    holdReads();
    await log(oats, { editingId: entry.id, servings: 2, when: at(DAY, '12:15', `${DAY}-dinner`) });
    expect(onDay().map(({ id }) => id)[0]).toBe(entry.id);
    expect(onDay()[0]).toMatchObject({ servings: 2, group_id: `${DAY}-dinner`, created_at: entry.created_at });
    expect(fuel().todayTotals.calories).toBe(1140);
    db.held = null;
    await settlesUnchanged();
  });

  it('leaves the day, and the month, it was moved from', async () => {
    const entry = await logged();
    await log(oats, { editingId: entry.id, when: at('2026-11-03', '12:15') });
    expect(onDay()).toEqual([]);
    expect(onDay('2026-11-03')).toHaveLength(1);
    expect(fuel().todayTotals.calories).toBe(0);
    await log(oats, { editingId: entry.id, when: at('2026-10-30', '12:15') });
    expect(fuel().logs).toEqual([]);
    await settlesUnchanged();
  });

  it('never confirms an edit to an entry deleted elsewhere, even before the diary refreshes', async () => {
    const entry = await logged();
    db.tables.nutrition_logs = [];
    await expect(log(oats, { editingId: entry.id, servings: 2 })).rejects.toThrow(/no longer/i);
    expect(onDay()[0]).toMatchObject({ id: entry.id, servings: entry.servings });
    await fuel().refresh();
    await expect(log(oats, { editingId: entry.id, servings: 2 })).rejects.toThrow(/no longer/i);
    expect(fuel().logs).toEqual([]);
  });
});

describe('another account signing in', () => {
  const switchAccount = () => {
    invalidateAccountScope();
    resetFuel();
    db.user = 'user-2';
    useAuthStore.setState({ user: { id: 'user-2' } } as never);
    return fuel().loadToday(DAY);
  };

  it('never sees a food whose save was on its way', async () => {
    db.afterSave = switchAccount;
    await log(oats, { when: at(DAY, '12:15') });
    expect(fuel()).toMatchObject({ loadedMonth: '2026-11', logs: [], todayTotals: { calories: 0 } });
  });

  it('never sees a food whose read was on its way', async () => {
    holdReads();
    await log(oats);
    void fuel().refreshAfterWrite();
    await ticks();
    const waiting = db.held!;
    db.held = null;
    await switchAccount();
    for (const land of waiting) land();
    await ticks();
    expect(fuel()).toMatchObject({ logs: [], todayTotals: { calories: 0 } });
  });
});

describe('A meal of several foods just saved', () => {
  const plate = () => ['Rice', 'Beans', 'Salsa'].map((name, index) => ({ id: `new-${index}`, food: { ...oats, id: '', name, calories: 100.04 + index }, servings: index + 1, source: 'manual' }));
  const save = () => saveMealFoods({ foods: plate(), when: at(DAY, '12:15', `${DAY}-lunch`), groups: fuel().groups, onSaved: showSavedEntries });

  it('shows every food before the month is read again, and the read changes nothing', async () => {
    holdReads();
    await expect(save()).resolves.toBe(true);
    expect(onDay().map(({ food }) => food!.name)).toEqual(['Rice', 'Beans', 'Salsa']);
    expect(fuel().todayTotals.calories).toBeCloseTo(100 + 2 * 101 + 3 * 102);
    db.held = null;
    await settlesUnchanged();
  });

  it('takes the foods it replaces off the screen, when an earlier try had saved them after all', async () => {
    await expect(save()).resolves.toBe(true);
    const before = fuel().todayTotals.calories;
    holdReads();
    // The same plate again, now logged as one meal.
    const whole = { id: 'whole', food: { ...oats, id: '', name: 'Rice, Beans and Salsa', calories: 608 }, servings: 1, source: 'manual' };
    await expect(saveMealFoods({
      foods: [whole], unconfirmed: plate().map(({ id }) => id), when: at(DAY, '12:15', `${DAY}-lunch`), groups: fuel().groups, onSaved: showSavedEntries,
    })).resolves.toBe(true);
    expect(onDay().map(({ food }) => food!.name)).toEqual(['Rice, Beans and Salsa']);
    expect(before).toBeCloseTo(608);
    expect(fuel().todayTotals.calories).toBeCloseTo(608);
    db.held = null;
    await settlesUnchanged();
  });

  it('leaves them as they are when Fuel had already shown them', async () => {
    const onSaved = vi.fn();
    const watch = () => ({ seen: () => true, stop: () => {} });
    await expect(saveMealFoods({ foods: plate(), when: at(DAY, '12:15', `${DAY}-lunch`), groups: fuel().groups, onSaved, watch })).resolves.toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('shows none of them when the save failed', async () => {
    db.savesFail = true;
    await expect(save()).resolves.toBe(false);
    expect(onDay()).toEqual([]);
  });
});
