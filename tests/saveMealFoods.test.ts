import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';

import { invalidateAccountScope } from '@/lib/accountScope';
import * as pendingIds from '@/lib/pendingEntryId';
import { buildEntryPayload } from '@/lib/saveNutritionEntry';
import { mealFoodsUnconfirmed, saveMealFoods, type MealFood } from '@/lib/saveMealFoods';
import type { Food, NutritionGroup } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';

// An AI estimate, a photo plate or Close the gap's picks, logged together:
// every food row in one request, then every diary entry in one. The database
// here keeps the rules the save leans on: an entry needs its food and its
// meal, a request lands whole or not at all, and an answer can be lost after
// the request landed.

type Row = Record<string, unknown> & { id: string };
type Answer = { data: unknown; error: { code?: string; message: string } | null; status: number };
/** What the network does to one request: it never arrives, or it lands and only its answer is lost. */
type Fault = 'refused' | 'answer lost' | null;

const db = vi.hoisted(() => ({
  user: 'user-1' as string | null,
  tables: {} as Record<string, Row[]>,
  requests: [] as string[],
  fault: (() => null) as (request: string, index: number) => Fault,
  afterRequest: (() => {}) as (request: string) => void,
}));

vi.mock('@/lib/supabase', () => {
  const landed = (data: unknown = null): Answer => ({ data, error: null, status: 200 });
  const refused = (code: string): Answer => ({ data: null, error: { code, message: code }, status: 409 });
  class Query {
    private filters: ((row: Row) => boolean)[] = [];
    private run: () => Answer = () => landed(this.rows());
    private verb = 'read';
    private one = false;
    private table: string;
    constructor(table: string) { this.table = table; }
    private all() { return db.tables[this.table]; }
    private rows() { return this.all().filter((row) => this.filters.every((keep) => keep(row))); }
    private write(rows: Row[]): Answer {
      if (rows.some((row) => row.user_id !== db.user)) return refused('42501');
      if (this.table === 'nutrition_logs') {
        if (rows.some((row) => !db.tables.foods.some((food) => food.id === row.food_id && food.user_id === db.user))) return refused('23503');
        if (rows.some((row) => row.group_id && !db.tables.nutrition_groups.some((group) => group.id === row.group_id))) return refused('23503');
      }
      for (const row of rows) {
        const existing = this.all().find((candidate) => candidate.id === row.id);
        if (existing) Object.assign(existing, row);
        else this.all().push({ ...row });
      }
      return landed(rows.map(({ id }) => ({ id })));
    }
    select() { return this; }
    limit() { return this; }
    abortSignal() { return this; }
    single() { this.one = true; return this; }
    maybeSingle() { this.one = true; return this; }
    eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
    in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this; }
    upsert(rows: Row[]) { this.verb = 'save'; this.run = () => this.write(rows); return this; }
    insert(row: Omit<Row, 'id'>) { this.verb = 'save'; this.run = () => this.write([{ ...row, id: `server-${this.all().length}` } as Row]); return this; }
    update(values: Partial<Row>) { this.verb = 'edit'; this.run = () => landed(this.rows().map((row) => Object.assign(row, values))); return this; }
    delete() {
      this.verb = 'remove';
      this.run = () => { const gone = new Set(this.rows()); db.tables[this.table] = this.all().filter((row) => !gone.has(row)); return landed(); };
      return this;
    }
    then<T>(resolve: (answer: Answer) => T) {
      return Promise.resolve().then(() => {
        const request = `${this.verb} ${this.table}`;
        const fault = db.fault(request, db.requests.push(request) - 1);
        let answer = fault === 'refused' ? landed() : this.run();
        if (fault) answer = { data: null, error: { message: 'TypeError: Network request failed' }, status: 0 };
        else if (this.one && Array.isArray(answer.data)) answer = { ...answer, data: answer.data[0] ?? null };
        db.afterRequest(request);
        return answer;
      }).then(resolve);
    }
  }
  return {
    supabase: {
      auth: { getSession: async () => ({ data: { session: db.user ? { user: { id: db.user } } : null } }) },
      from: (table: string) => new Query(table),
    },
  };
});

const dinner: NutritionGroup = { id: 'dinner', user_id: 'user-1', date: '2026-11-08', kind: 'meal', label: 'dinner', sort_order: 2 };
const estimate = (name: string, calories = 100): Food => ({
  id: 'photo-gemini-1', user_id: null, name, calories, protein: 10, carbs: 12, fat: 3,
  serving_size: 2, serving_unit: 'cup', source: 'manual_entry', fdc_id: null, description: 'Estimated nutrition.',
});
const plate = (count: number): MealFood[] => Array.from({ length: count }, (_, index) => ({
  id: `item-${index}`, food: estimate(`Food ${index}`), servings: 1, source: 'gemini_estimate',
}));
const tonight = { date: new Date('2026-11-08T12:00:00'), time: '19:30', groupId: 'dinner' };
const save = (foods: MealFood[], more: Partial<Parameters<typeof saveMealFoods>[0]> = {}) => saveMealFoods({ foods, when: tonight, groups: [dinner], ...more });
const entries = () => db.tables.nutrition_logs;
const loggedNames = () => entries().map((entry) => db.tables.foods.find((food) => food.id === entry.food_id)?.name);

beforeEach(() => {
  db.user = 'user-1';
  db.tables = { foods: [], nutrition_logs: [], nutrition_groups: [{ ...dinner }] };
  db.requests = [];
  db.fault = () => null;
  db.afterRequest = () => {};
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('logging several foods together', () => {
  it.each([1, 3, 5, 10])('takes two requests for %i foods: their rows, then their entries', async (count) => {
    await expect(save(plate(count))).resolves.toBe(true);
    expect(db.requests).toEqual(['save foods', 'save nutrition_logs']);
    expect(loggedNames()).toEqual(plate(count).map(({ food }) => food.name));
  });

  it('writes each food and entry as one food on its own is written', async () => {
    const [first] = plate(1);
    await save([first, { ...first, id: 'label', servings: 1.025, source: 'gemini_label' }]);
    expect({ ...db.tables.foods[0], fdc_id: null }).toEqual({ ...first.food, id: 'item-0', user_id: 'user-1' });
    const entry = (foodId: string, servings: number, source: string) => ({
      id: foodId, user_id: 'user-1',
      ...buildEntryPayload({ foodId, servings, source, entryDate: tonight.date, time: tonight.time, group: dinner }),
    });
    expect(entries()).toEqual([entry('item-0', 1, 'gemini_estimate'), entry('label', 1.025, 'gemini_label')]);
    expect(entries()[1]).toMatchObject({ servings: 1.03, meal_type: 'dinner', group_id: 'dinner', date: '2026-11-08' });
  });

  it('keeps the day and time chosen when the save runs past midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T23:59:59'));
    db.afterRequest = () => vi.setSystemTime(new Date('2026-11-09T00:00:02'));
    await save(plate(3), { when: { ...tonight, date: new Date(), time: '23:59' } });
    vi.useRealTimers();
    expect(entries().map((entry) => entry.date)).toEqual(['2026-11-08', '2026-11-08', '2026-11-08']);
    expect(new Set(entries().map((entry) => entry.logged_at))).toEqual(new Set([new Date('2026-11-08T23:59:00').toISOString()]));
  });

  it('logs every food Unassigned when the meal was deleted on another device', async () => {
    db.tables.nutrition_groups = [];
    await expect(save(plate(3))).resolves.toBe(true);
    expect(entries().map((entry) => [entry.group_id, entry.meal_type])).toEqual([[null, null], [null, null], [null, null]]);
  });

  it('uses the row of a food that already has one, and finds or makes a USDA food once', async () => {
    const mine: Food = { ...estimate('Shake'), id: 'shake', user_id: 'user-1', source: 'custom' };
    db.tables.foods.push({ ...mine } as unknown as Row);
    const rice: Food = { ...estimate('Rice'), id: '9', source: 'usda', fdc_id: '9', serving_size: 100, serving_unit: 'g' };
    const foods = [mine, rice, estimate('Soup'), rice].map((food, index) => ({ id: `item-${index}`, food, servings: index + 1, source: 'manual' }));
    await expect(save(foods)).resolves.toBe(true);
    expect(loggedNames()).toEqual(['Shake', 'Rice', 'Soup', 'Rice']);
    expect(db.tables.foods.map((food) => food.name).sort()).toEqual(['Rice', 'Shake', 'Soup']);
    expect(entries().map((entry) => entry.servings)).toEqual([1, 2, 3, 4]);
    expect(entries()[0].food_id).toBe('shake');
  });

  it('puts the one food in place of an edited entry, adding none', async () => {
    db.tables.foods.push({ id: 'old', user_id: 'user-1' });
    db.tables.nutrition_logs.push({ id: 'entry', user_id: 'user-1', food_id: 'old', servings: 2 });
    await expect(save(plate(1), { editingId: 'entry' })).resolves.toBe(true);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ id: 'entry', food_id: 'item-0', servings: 1 });
    await expect(save(plate(2), { editingId: 'entry' })).resolves.toBe(false);
    expect(entries()[0].food_id).toBe('item-0');
  });

  it('reports a missing entry to the photo or description editor and never shows it as saved', async () => {
    const onMissingEntry = vi.fn();
    const onSaved = vi.fn();
    await expect(save(plate(1), { editingId: 'removed', onMissingEntry, onSaved })).resolves.toBe(false);
    expect(onMissingEntry).toHaveBeenCalledWith(expect.stringContaining('no longer in your diary'));
    expect(onSaved).not.toHaveBeenCalled();
    expect(entries()).toEqual([]);
  });
});

describe('a connection that drops', () => {
  it('sends a request again by itself when only that one was dropped', async () => {
    db.fault = (_request, index) => (index === 1 ? 'refused' : null);
    await expect(save(plate(5))).resolves.toBe(true);
    expect(db.requests).toEqual(['save foods', 'save nutrition_logs', 'save nutrition_logs']);
    expect(entries()).toHaveLength(5);
  });

  it('logs nothing when it drops between the foods and the entries, then everything, as edited since, on a retry', async () => {
    db.fault = (request) => (request === 'save nutrition_logs' ? 'refused' : null);
    await expect(save(plate(5))).resolves.toBe(false);
    expect(entries()).toEqual([]);
    expect(db.tables.foods).toHaveLength(5);

    db.fault = () => null;
    const edited = plate(5).map((item, index) => (index === 2 ? { ...item, food: estimate('Brown rice', 250) } : item));
    await expect(save(edited)).resolves.toBe(true);
    expect(loggedNames()).toEqual(['Food 0', 'Food 1', 'Brown rice', 'Food 3', 'Food 4']);
    expect(db.tables.foods).toHaveLength(5);
    expect(db.tables.foods[2].calories).toBe(250);
  });

  it.each(['save foods', 'save nutrition_logs'])('doubles no food and no entry when the answer to "%s" is lost', async (lost) => {
    db.fault = (request) => (request === lost ? 'answer lost' : null);
    await expect(save(plate(5))).resolves.toBe(false);
    db.fault = () => null;
    await expect(save(plate(5))).resolves.toBe(true);
    expect(db.tables.foods).toHaveLength(5);
    expect(entries()).toHaveLength(5);
  });

  it('takes a food back out that was removed after a try whose answer was lost', async () => {
    db.tables.foods.push({ id: 'earlier', user_id: 'user-1' });
    db.tables.nutrition_logs.push({ id: 'earlier', user_id: 'user-1', food_id: 'earlier' });
    db.fault = (request) => (request === 'save nutrition_logs' ? 'answer lost' : null);
    await expect(save(plate(3))).resolves.toBe(false);
    db.fault = () => null;
    const [, ...rest] = plate(3);
    await expect(save(rest, { unconfirmed: plate(3).map(({ id }) => id) })).resolves.toBe(true);
    expect(entries().map((entry) => entry.id)).toEqual(['earlier', 'item-1', 'item-2']);
  });

  it('sends no entry when a food was not saved', async () => {
    db.fault = (request) => (request === 'save foods' ? 'refused' : null);
    await expect(save(plate(3))).resolves.toBe(false);
    expect(db.requests).toEqual(['save foods', 'save foods']);
  });
});

it('logs nothing to either account when the account changes during the save', async () => {
  db.afterRequest = (request) => { if (request === 'save foods') db.user = 'user-2'; };
  await expect(save(plate(3))).resolves.toBe(false);
  expect(entries()).toEqual([]);
  expect(db.requests).toEqual(['save foods']);
});

it('says what is not known, what is kept, and that a retry is safe', () => {
  expect(mealFoodsUnconfirmed(plate(1))).toBe('Couldn’t confirm Food 0 was logged. It’s still here, and trying again won’t log it twice.');
  expect(mealFoodsUnconfirmed(plate(5))).toBe('Couldn’t confirm these 5 foods were logged. They’re all still here, and trying again won’t log any twice.');
});

describe('Log all in Close the gap, left while its answer is out', () => {
  type Log = Row & { servings: number };
  const picks = ['yogurt', 'eggs', 'whey'].map((id) => ({
    key: id, food: { ...estimate(id), id, user_id: 'user-1', source: 'custom' as const }, servings: 1, source: 'manual',
  }));
  type LogAll = (input: {
    picks: typeof picks;
    storage: Record<string, (key: string, value?: unknown) => unknown>;
    resolveInitial: () => Promise<{ when: typeof tonight; groups: NutritionGroup[] }>;
  }) => Promise<boolean>;
  const fuel = zustand.create(() => ({ logs: [] as Log[], refreshAfterWrite: async () => {} }));
  const { executeQuickAddAll } = loadNativeModule<{ executeQuickAddAll: LogAll }>('fuel/useQuickAdd.ts', {
    '@/lib/foodPersistence': {}, '@/lib/mealComposition': {}, '@/lib/saveNutritionEntry': {},
    '@/lib/pendingEntryId': pendingIds, '@/lib/saveMealFoods': { saveMealFoods },
    '~/lib/accessibility': { announce: () => {} }, '~/lib/foodLogger': {}, '~/lib/haptics': { haptics: {} },
    '~/lib/fuel': { useFuelStore: fuel }, './context': {}, './quickAddStore': { quickAddStore: zustand.create(() => ({})) },
  });
  const logAll = () => {
    const pending = new Map<string, unknown>(), added = new Map<string, unknown>();
    return executeQuickAddAll({
      picks,
      storage: {
        getPending: (key) => pending.get(key), setPending: (key, value) => pending.set(key, value), deletePending: (key) => pending.delete(key),
        getAdded: (key) => added.get(key), setAdded: (key, value) => added.set(key, value), deleteAdded: (key) => added.delete(key),
        setState: () => {},
      },
      resolveInitial: async () => ({ when: tonight, groups: [dinner] }),
    });
  };
  /** The first save lands but its answer is lost; `meanwhile` is what happens before the second try. */
  const whileOut = (meanwhile: () => void) => {
    let first = true;
    db.fault = (request) => {
      if (request !== 'save nutrition_logs' || !first) return null;
      first = false;
      db.afterRequest = () => { db.afterRequest = () => {}; meanwhile(); };
      return 'answer lost';
    };
  };
  const readFuel = () => fuel.setState({ logs: structuredClone(entries()) as Log[] });

  beforeEach(() => {
    fuel.setState({ logs: [] });
    db.tables.foods = picks.map(({ food }) => ({ ...food }) as unknown as Row);
  });

  it('leaves a food deleted, and a portion changed, as the person left them', async () => {
    whileOut(() => {
      readFuel();
      db.tables.nutrition_logs = entries().filter(({ food_id }) => food_id !== 'eggs');
      entries().find(({ food_id }) => food_id === 'whey')!.servings = 3;
      readFuel();
    });
    await expect(logAll()).resolves.toBe(true);
    expect(entries().map(({ food_id, servings }) => [food_id, servings])).toEqual([['yogurt', 1], ['whey', 3]]);
    expect(db.requests.filter((request) => request === 'save nutrition_logs')).toHaveLength(1);
  });

  it('sends them again when Fuel has not shown them, and doubles none', async () => {
    whileOut(() => {});
    await expect(logAll()).resolves.toBe(true);
    expect(entries()).toHaveLength(3);
    expect(db.requests.filter((request) => request === 'save nutrition_logs')).toHaveLength(2);
  });

  it('is not sent again once the account has changed', async () => {
    whileOut(() => { db.user = 'user-2'; invalidateAccountScope(); });
    await expect(logAll()).resolves.toBe(false);
    expect(db.requests.filter((request) => request === 'save nutrition_logs')).toHaveLength(1);
  });
});
