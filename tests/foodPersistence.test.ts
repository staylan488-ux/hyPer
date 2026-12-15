import { beforeEach, describe, expect, it, vi } from 'vitest';

// Each supabase.from() call starts a chain that records its method calls and,
// when awaited (directly or via single/maybeSingle), resolves to the next
// queued result.
const mocks = vi.hoisted(() => ({
  chains: [] as Array<Array<[string, ...unknown[]]>>,
  results: [] as Array<{ data?: unknown; error?: unknown }>,
}));

vi.mock('@/lib/supabase', () => {
  const from = (table: string) => {
    const calls: Array<[string, ...unknown[]]> = [['from', table]];
    mocks.chains.push(calls);
    const settle = () => Promise.resolve({ data: null, error: null, ...(mocks.results.shift() ?? {}) });
    const chain: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => settle().then(resolve, reject),
    };
    for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order', 'limit']) {
      chain[method] = (...args: unknown[]) => { calls.push([method, ...args]); return chain; };
    }
    for (const method of ['single', 'maybeSingle']) {
      chain[method] = (...args: unknown[]) => { calls.push([method, ...args]); return settle(); };
    }
    return chain;
  };
  return { supabase: { from } };
});

vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: vi.fn(async () => 'user-1') }));

import { DEVICE_ONLY_FOOD_NAME, forgetDeviceFoodsForTest, readDeviceFood } from '@/lib/deviceFoods';
import { ensureFoodRow, insertOneServingFood, persistExternalFood } from '@/lib/foodPersistence';
import {
  SAVED_MEAL_FETCH_LIMIT,
  SAVED_MEAL_SOURCES,
  dedupeSavedMealsByName,
  insertSavedMeal,
  listSavedMealRows,
  replaceSavedMeal,
  retireSavedMeal,
} from '@/lib/savedMeals';

const values = { name: 'Oats', calories: 300, protein: 10, carbs: 50, fat: 6 };
const missingServingSize = { message: 'column "serving_size" of relation "foods" does not exist' };

beforeEach(() => {
  mocks.chains.length = 0;
  mocks.results.length = 0;
  forgetDeviceFoodsForTest();
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('saved meal list', () => {
  it('queries the user\'s saved and custom foods newest first with the caller\'s columns', async () => {
    const rows = [{ id: 'a', name: 'Oats' }];
    mocks.results.push({ data: rows });

    const result = await listSavedMealRows('user-a', 'id, name');

    expect(result).toEqual({ data: rows, error: null });
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      ['select', 'id, name'],
      ['eq', 'user_id', 'user-a'],
      ['in', 'source', ['saved_meal', 'custom']],
      ['order', 'created_at', { ascending: false }],
      ['limit', 150],
    ]]);
    expect(SAVED_MEAL_SOURCES).toEqual(['saved_meal', 'custom']);
    // one limit for the logger and Settings, so both list the same meals
    expect(SAVED_MEAL_FETCH_LIMIT).toBe(150);
  });

  it('passes a query error through', async () => {
    const error = { message: 'offline' };
    mocks.results.push({ error });
    expect(await listSavedMealRows('user-a', 'id')).toEqual({ data: null, error });
  });

  it('keeps the newest row per normalized name and skips empty names', () => {
    const rows = [
      { id: 'new', name: '  Protein   Shake ' },
      { id: 'blank', name: '   ' },
      { id: 'none', name: null },
      { id: 'old', name: 'protein shake' },
      { id: 'oats', name: 'Oats' },
    ];
    expect(dedupeSavedMealsByName(rows, (row) => row.id)).toEqual(['new', 'oats']);
    expect(dedupeSavedMealsByName(null, (row: { name: string }) => row)).toEqual([]);
  });
});

describe('saved meal writes', () => {
  it('inserts a saved meal as one serving', async () => {
    mocks.results.push({ data: { id: 'meal-1' } });

    expect(await insertSavedMeal('user-a', values)).toEqual({ id: 'meal-1', error: null });
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      ['insert', { user_id: 'user-a', ...values, source: 'saved_meal', serving_size: 1, serving_unit: 'serving' }],
      ['select', 'id'],
      ['single'],
    ]]);
  });

  it('retries once without serving columns only when the database lacks them', async () => {
    mocks.results.push({ error: missingServingSize }, { data: { id: 'meal-2' } });

    expect(await insertOneServingFood('user-a', values, 'manual_entry')).toEqual({ id: 'meal-2', error: null });
    expect(mocks.chains).toHaveLength(2);
    expect(mocks.chains[1][1]).toEqual(['insert', { user_id: 'user-a', ...values, source: 'manual_entry' }]);
  });

  it('does not retry other insert errors and returns them', async () => {
    const error = { message: 'permission denied' };
    mocks.results.push({ error });

    expect(await insertSavedMeal('user-a', values)).toEqual({ id: null, error });
    expect(mocks.chains).toHaveLength(1);
  });

  it('retires a saved meal to manual_entry for that user and never deletes it', async () => {
    expect(await retireSavedMeal('user-a', 'meal-1')).toEqual({ error: null });
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      // a deleted product no longer answers a scan of its barcode
      ['update', { source: 'manual_entry', external_source: null, external_id: null }],
      ['eq', 'id', 'meal-1'],
      ['eq', 'user_id', 'user-a'],
      ['in', 'source', ['saved_meal', 'custom']],
    ]]);
  });

  it('returns a retire error', async () => {
    const error = { message: 'offline' };
    mocks.results.push({ error });
    expect(await retireSavedMeal('user-a', 'meal-1')).toEqual({ error });
  });
});

describe('replacing a saved meal', () => {
  const read = [
    ['from', 'foods'],
    ['select', 'serving_size, serving_unit, external_source, external_id'],
    ['eq', 'id', 'old'],
    ['eq', 'user_id', 'user-a'],
    ['maybeSingle'],
  ];
  const retire = [
    ['from', 'foods'],
    ['update', { source: 'manual_entry', external_source: null, external_id: null }],
    ['eq', 'id', 'old'],
    ['eq', 'user_id', 'user-a'],
    ['in', 'source', ['saved_meal', 'custom']],
  ];

  it('keeps the serving basis of the meal it replaces', async () => {
    mocks.results.push({ data: { serving_size: 250, serving_unit: 'g', external_source: null, external_id: null } }, { data: { id: 'new' } });

    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains).toEqual([
      read,
      [['from', 'foods'], ['insert', { user_id: 'user-a', ...values, source: 'saved_meal', serving_size: 250, serving_unit: 'g' }], ['select', 'id'], ['single']],
      retire,
    ]);
  });

  it('moves a barcode to the new meal, so a scan logs the edited numbers', async () => {
    mocks.results.push(
      { data: { serving_size: '6.00', serving_unit: 'piece', external_source: 'barcode', external_id: '0123456789012' } },
      {},
      { data: { id: 'new' } },
    );

    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains).toEqual([
      read,
      // one row per barcode: the old row lets go of it before the new one takes it
      [['from', 'foods'], ['update', { external_source: null, external_id: null }], ['eq', 'id', 'old'], ['eq', 'user_id', 'user-a']],
      [
        ['from', 'foods'],
        ['insert', { user_id: 'user-a', ...values, source: 'saved_meal', external_source: 'barcode', external_id: '0123456789012', serving_size: 6, serving_unit: 'piece' }],
        ['select', 'id'],
        ['single'],
      ],
      retire,
    ]);
  });

  it('gives the barcode back to the old meal when the new one cannot be saved', async () => {
    mocks.results.push(
      { data: { serving_size: 1, serving_unit: 'serving', external_source: 'barcode', external_id: '0123456789012' } },
      {},
      { error: { message: 'offline' } },
    );

    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    expect(mocks.chains).toHaveLength(4);
    expect(mocks.chains[3]).toEqual([
      ['from', 'foods'],
      ['update', { external_source: 'barcode', external_id: '0123456789012' }],
      ['eq', 'id', 'old'],
      ['eq', 'user_id', 'user-a'],
    ]);
  });

  // Recovery is persisted before the barcode is released.
  const barcode = { external_source: 'barcode', external_id: '0123456789012' };
  const bound = { data: { serving_size: 1, serving_unit: 'serving', ...barcode } };
  const empty = { data: { serving_size: 1, serving_unit: 'serving', external_source: null, external_id: null } };
  const insert = (kept: object = {}) => [
    ['from', 'foods'],
    ['insert', { user_id: 'user-a', ...values, source: 'saved_meal', ...kept, serving_size: 1, serving_unit: 'serving' }],
    ['select', 'id'],
    ['single'],
  ];
  const lookup = [['from', 'foods'], ['select', 'id'], ['eq', 'user_id', 'user-a'], ['eq', 'external_source', 'barcode'], ['eq', 'external_id', '0123456789012'], ['maybeSingle']];
  const release = [['from', 'foods'], ['update', { external_source: null, external_id: null }], ['eq', 'id', 'old'], ['eq', 'user_id', 'user-a']];
  // The old row lets go of the barcode, the insert fails, and giving it back fails too.
  const loseBarcode = async () => {
    mocks.results.push(bound, {}, { error: { message: 'offline' } }, { error: { message: 'offline' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    mocks.chains.length = 0;
  };

  it('keeps a barcode it could not give back, and the next try from any caller saves it on the new meal', async () => {
    await loseBarcode();

    // The old row no longer has it; a fresh caller passes nothing and the new meal still takes it.
    mocks.results.push(empty, {}, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains).toEqual([read, lookup, insert(barcode), retire]);

    // Saved on the new meal, so it is not kept for another try.
    mocks.chains.length = 0;
    mocks.results.push(empty, { data: { id: 'newer' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'newer', retireFailed: false });
    expect(mocks.chains[1]).toEqual(insert());
  });

  it('keeps that barcode while a retry fails, and lets it go once the old meal has it back', async () => {
    await loseBarcode();
    mocks.results.push({ error: { message: 'offline' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });

    mocks.chains.length = 0;
    mocks.results.push(empty, {}, { error: { message: 'offline' } }, {});
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    expect(mocks.chains[2]).toEqual(insert(barcode));
    expect(mocks.chains[3]).toEqual([['from', 'foods'], ['update', barcode], ['eq', 'id', 'old'], ['eq', 'user_id', 'user-a']]);

    // The old row has it again, so nothing is kept for the next try.
    mocks.chains.length = 0;
    mocks.results.push(empty, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains[1]).toEqual(insert());
  });

  it('retains recovery on a unique clash, since the insert may have committed', async () => {
    await loseBarcode();
    mocks.results.push(empty, {}, { error: { code: '23505' } }, { error: { code: '23505' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });

    mocks.chains.length = 0;
    mocks.results.push(empty, {}, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains[2]).toEqual(insert(barcode));
  });

  it('keeps a barcode whose release failed, in case the release landed and only its answer was lost', async () => {
    mocks.results.push(bound, { error: { message: 'offline' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    expect(mocks.chains).toEqual([read, release]);

    // It had landed: the old row reads empty, and the new meal still takes the barcode.
    mocks.chains.length = 0;
    mocks.results.push(empty, {}, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains).toEqual([read, lookup, insert(barcode), retire]);

    // A barcode still on the old row wins over the one kept, and moves as usual.
    mocks.chains.length = 0;
    const other = { external_source: 'barcode', external_id: '9876543210987' };
    mocks.results.push(bound, { error: { message: 'offline' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    mocks.chains.length = 0;
    mocks.results.push({ data: { serving_size: 1, serving_unit: 'serving', ...other } }, {}, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains).toEqual([read, release, insert(other), retire]);
  });

  it('changes nothing when the old meal cannot be read', async () => {
    mocks.results.push({ error: { message: 'offline' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: null, retireFailed: false });
    expect(mocks.chains).toHaveLength(1);
  });

  it('still saves as one serving when the old row is gone', async () => {
    mocks.results.push({ data: null }, { data: { id: 'new' } });
    expect(await replaceSavedMeal('user-a', 'old', values)).toEqual({ id: 'new', retireFailed: false });
    expect(mocks.chains[1][1]).toEqual(['insert', { user_id: 'user-a', ...values, source: 'saved_meal', serving_size: 1, serving_unit: 'serving' }]);
  });
});

describe('barcode provider foods', () => {
  const food = {
    name: 'Bar', calories: 200, protein: 20, carbs: 22, fat: 7,
    serving_size: 0, serving_unit: '', external_id: '0123456789',
  };
  // FatSecret's identity is its food ID and serving ID.
  const brand = { ...food, serving_size: 45, serving_unit: 'g', serving_label: '1 bar', external_id: '4411:5522' };

  it.each([['open_food_facts', food], ['fatsecret', brand]] as const)('reuses the existing %s row', async (source, item) => {
    mocks.results.push({ data: { id: 'existing' } });

    expect(await persistExternalFood(item, 'user-a', source)).toBe('existing');
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      ['select', 'id'],
      ['eq', 'user_id', 'user-a'],
      ['eq', 'external_source', source],
      ['eq', 'external_id', item.external_id],
      ['limit', 1],
      ['maybeSingle'],
    ]]);
  });

  it('creates an Open Food Facts row on a miss', async () => {
    mocks.results.push({ data: null }, { data: { id: 'created' } });

    expect(await persistExternalFood(food, 'user-a', 'open_food_facts')).toBe('created');
    expect(mocks.chains[1]).toEqual([
      ['from', 'foods'],
      ['insert', {
        user_id: 'user-a', name: 'Bar', calories: 200, protein: 20, carbs: 22, fat: 7,
        serving_size: 1, serving_unit: 'serving',
        source: 'open_food_facts', fdc_id: null, external_source: 'open_food_facts', external_id: '0123456789',
      }],
      ['select', 'id'],
      ['single'],
    ]);
  });

  it('saves a FatSecret food as its IDs alone and keeps what it is on the phone', async () => {
    mocks.results.push({ data: null }, { data: { id: 'created' } });

    expect(await persistExternalFood(brand, 'user-a', 'fatsecret')).toBe('created');
    // FatSecret's terms: IDs may stay on the server, the name and numbers may not.
    expect(mocks.chains[1]).toEqual([
      ['from', 'foods'],
      ['insert', {
        user_id: 'user-a', name: DEVICE_ONLY_FOOD_NAME, calories: 0, protein: 0, carbs: 0, fat: 0,
        serving_size: 1, serving_unit: 'serving',
        source: 'fatsecret', fdc_id: null, external_source: 'fatsecret', external_id: '4411:5522',
      }],
      ['select', 'id'],
      ['single'],
    ]);
    expect(JSON.stringify(mocks.chains)).not.toContain('Bar');
    expect(readDeviceFood('fatsecret:4411:5522')).toEqual({
      name: 'Bar', calories: 200, protein: 20, carbs: 22, fat: 7, serving_size: 45, serving_unit: 'g', serving_label: '1 bar',
    });
  });

  it('logs a FatSecret food again from its stub without overwriting what the phone holds', async () => {
    mocks.results.push({ data: null }, { data: { id: 'created' } }, { data: { id: 'created' } });
    await persistExternalFood(brand, 'user-a', 'fatsecret');

    const stub = { name: DEVICE_ONLY_FOOD_NAME, calories: 0, protein: 0, carbs: 0, fat: 0, serving_size: 1, serving_unit: 'serving', external_id: '4411:5522' };
    expect(await persistExternalFood(stub, 'user-a', 'fatsecret')).toBe('created');
    expect(readDeviceFood('fatsecret:4411:5522')?.name).toBe('Bar');
  });

  it('does not save a FatSecret food that has no IDs to keep it under', async () => {
    expect(await persistExternalFood(food, 'user-a', 'fatsecret')).toBeNull();
    expect(mocks.chains).toHaveLength(0);
    expect(console.error).toHaveBeenCalledWith('FatSecret food without its IDs was not saved');
  });

  it('still inserts after a failed lookup, and returns null when the insert fails', async () => {
    mocks.results.push({ error: { message: 'lookup failed' } }, { error: { message: 'insert failed' } });

    expect(await persistExternalFood({ ...food, serving_size: 45, serving_unit: 'g' }, 'user-a', 'open_food_facts')).toBeNull();
    expect(mocks.chains).toHaveLength(2);
    expect(mocks.chains[1][1][1]).toMatchObject({ serving_size: 45, serving_unit: 'g' });
    expect(console.error).toHaveBeenCalledWith('Error looking up Open Food Facts food:', { message: 'lookup failed' });
    expect(console.error).toHaveBeenCalledWith('Error creating Open Food Facts food:', { message: 'insert failed' });
  });
});

describe('USDA foods', () => {
  const usda = { id: 'usda-171287', name: 'Egg, whole, raw', calories: 143, protein: 12.6, carbs: 0.7, fat: 9.5, serving_size: 50, serving_unit: 'g', source: 'usda' as const, fdc_id: '171287', user_id: null };

  it('reuses only the user\'s own row for the same food and serving', async () => {
    mocks.results.push({ data: { id: 'mine' } });
    expect(await ensureFoodRow(usda)).toBe('mine');
    expect(mocks.chains[0]).toContainEqual(['eq', 'user_id', 'user-1']);
    expect(mocks.chains[0]).toContainEqual(['eq', 'fdc_id', '171287']);
    expect(mocks.chains).toHaveLength(1);
  });

  it('inserts a row owned by the user, never a shared one', async () => {
    mocks.results.push({ data: null }, { data: { id: 'new-row' } });
    expect(await ensureFoodRow(usda)).toBe('new-row');
    const insert = mocks.chains[1].find(([method]) => method === 'insert');
    expect(insert?.[1]).toMatchObject({ user_id: 'user-1', source: 'usda', fdc_id: '171287', serving_size: 50, serving_unit: 'g' });
  });

  it('reuses an already-persisted user-owned USDA row without a pre-SELECT', async () => {
    const ownedUsda = { ...usda, id: 'persisted-uuid', user_id: 'user-1' };
    expect(await ensureFoodRow(ownedUsda)).toBe('persisted-uuid');
    expect(mocks.chains).toHaveLength(0);
  });
});

describe('custom, saved meal and manual entry foods', () => {
  const baseCustom = {
    id: 'saved-meal-uuid',
    user_id: 'user-1',
    name: 'Overnight Oats',
    calories: 400,
    protein: 25,
    carbs: 50,
    fat: 10,
    serving_size: 1,
    serving_unit: 'serving',
    source: 'saved_meal' as const,
    fdc_id: null,
  };

  it.each(['custom', 'saved_meal', 'manual_entry'] as const)(
    'reuses a user-owned %s row directly without a pre-SELECT roundtrip',
    async (source) => {
      expect(await ensureFoodRow({ ...baseCustom, source })).toBe('saved-meal-uuid');
      expect(mocks.chains).toHaveLength(0);
    },
  );

  it('still checks existence for a non-owned custom id and inserts if absent', async () => {
    mocks.results.push({ data: null }, { data: { id: 'created-custom' } });
    expect(await ensureFoodRow({ ...baseCustom, user_id: null, source: 'custom' })).toBe('created-custom');
    expect(mocks.chains).toHaveLength(2);
    expect(mocks.chains[0]).toContainEqual(['select', 'id']);
    expect(mocks.chains[1][1][0]).toBe('insert');
  });

  it('skips pre-SELECT and inserts directly for temporary photo ids', async () => {
    mocks.results.push({ data: { id: 'created-photo' } });
    expect(await ensureFoodRow({ ...baseCustom, id: 'photo-123', user_id: null, source: 'manual_entry' })).toBe('created-photo');
    expect(mocks.chains).toHaveLength(1);
    expect(mocks.chains[0][1][0]).toBe('insert');
  });

  it('recovers the existing row id on a concurrent 23505 unique conflict in persistExternalFood', async () => {
    mocks.results.push({ data: null }, { error: { code: '23505', message: 'duplicate key' } }, { data: { id: 'raced-id' } });
    const item = { name: 'Bar', calories: 200, protein: 20, carbs: 22, fat: 7, serving_size: 45, serving_unit: 'g', external_id: '999888777' };
    expect(await persistExternalFood(item, 'user-a', 'open_food_facts')).toBe('raced-id');
    expect(mocks.chains).toHaveLength(3);
  });
});
