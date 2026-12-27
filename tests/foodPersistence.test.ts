import { beforeEach, describe, expect, it, vi } from 'vitest';

const secure = vi.hoisted(() => {
  const items = new Map<string, string>();
  return {
    items,
    getSecureValue: async ({ key }: { key: string }) => ({ value: items.get(key) ?? null }),
    setSecureValue: async ({ key, value }: { key: string; value: string }) => { items.set(key, value); },
    removeSecureValue: async ({ key }: { key: string }) => { items.delete(key); },
  };
});
vi.mock('@/lib/mealKeychain', () => ({ mealKeychain: secure }));

// Each supabase.from() call starts a chain that records its method calls and,
// when awaited (directly or via single/maybeSingle), resolves to the next
// queued result.
const mocks = vi.hoisted(() => ({
  chains: [] as Array<Array<[string, ...unknown[]]>>,
  rpc: vi.fn(),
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
    for (const method of ['select', 'insert', 'update', 'delete', 'eq', 'is', 'in', 'order', 'limit']) {
      chain[method] = (...args: unknown[]) => { calls.push([method, ...args]); return chain; };
    }
    for (const method of ['single', 'maybeSingle']) {
      chain[method] = (...args: unknown[]) => { calls.push([method, ...args]); return settle(); };
    }
    return chain;
  };
  return { supabase: { from, rpc: mocks.rpc } };
});

vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: vi.fn(async () => 'user-1') }));

import { DEVICE_ONLY_FOOD_NAME, forgetDeviceFoodsForTest, readDeviceFood } from '@/lib/deviceFoods';
import { ensureFoodRow, insertOneServingFood, persistExternalFood } from '@/lib/foodPersistence';
import {
  dedupeSavedMealsByName,
  loadSavedMeals,
  replaceSavedMeal,
  retireSavedMeal,
} from '@/lib/savedMeals';

const values = { name: 'Oats', calories: 300, protein: 10, carbs: 50, fat: 6 };
const missingServingSize = { message: 'column "serving_size" of relation "foods" does not exist' };

beforeEach(() => {
  secure.items.clear();
  mocks.chains.length = 0;
  mocks.results.length = 0;
  mocks.rpc.mockImplementation((_name, { p_replacement }) => ({
    data: { status: 'saved', food: p_replacement }, error: null,
  }));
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
  it('queries the user\'s saved and custom foods newest first with serving details', async () => {
    const rows = [{ id: 'a', name: 'Oats' }];
    mocks.results.push({ data: rows });

    const result = await loadSavedMeals('user-a');

    expect(result).toMatchObject({ meals: [{ id: 'a', name: 'Oats' }], error: null });
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      ['select', expect.stringContaining('serving_size, serving_unit')],
      ['eq', 'user_id', 'user-a'],
      ['in', 'source', ['saved_meal', 'custom']],
      ['order', 'created_at', { ascending: false }],
      ['limit', 150],
    ]]);
  });

  it('passes a query error through', async () => {
    const error = { message: 'offline' };
    mocks.results.push({ error });
    expect(await loadSavedMeals('user-a')).toEqual({ meals: [], error });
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

    expect(await insertOneServingFood('user-a', values, 'saved_meal')).toEqual({ id: 'meal-1', error: null });
    expect(mocks.chains).toEqual([[
      ['from', 'foods'],
      ['insert', { user_id: 'user-a', ...values, source: 'saved_meal', serving_size: 1, serving_unit: 'serving' }],
      ['select', 'id'],
      ['single'],
    ]]);
  });

  it('never retries a failed insert without its serving details', async () => {
    mocks.results.push({ error: missingServingSize });
    expect(await insertOneServingFood('user-a', values, 'manual_entry')).toEqual({ id: null, error: missingServingSize });
    expect(mocks.chains).toHaveLength(1);
  });

  it('does not retry other insert errors and returns them', async () => {
    const error = { message: 'permission denied' };
    mocks.results.push({ error });

    expect(await insertOneServingFood('user-a', values, 'saved_meal')).toEqual({ id: null, error });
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
  const before = { id: 'old', user_id: 'user-a', ...values, source: 'saved_meal', serving_size: '250.00', serving_unit: 'g' };
  const barcode = { external_source: 'barcode', external_id: '0123456789012' };
  const recovery = 'hyper:saved-meal-barcode:user-a:old';
  const save = () => replaceSavedMeal('user-a', 'old', values);

  it.each([before, { ...before, ...barcode }])('moves the listing and keeps the serving basis in one operation', async old => {
    mocks.results.push({ data: [old] });
    const result = await save();
    expect(result).toEqual({ id: expect.any(String) });
    expect(mocks.chains[0]).toContainEqual(['eq', 'user_id', 'user-a']);
    expect(mocks.chains[0]).toContainEqual(['in', 'id', ['old']]);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('replace_saved_food', {
      p_previous: old, p_restore: false,
      p_replacement: { ...values, id: result.id, user_id: 'user-a', source: 'saved_meal', serving_size: 250, serving_unit: 'g' },
    });
    expect(mocks.chains).toHaveLength(1);
    expect(localStorage.getItem(recovery)).toBeNull();
  });

  it.each([{ data: [] }, { error: { message: 'offline' } }, { data: [{ ...before, source: 'manual_entry' }] }])(
    'never replaces an unavailable or retired food', async answer => {
      mocks.results.push(answer);
      expect((await save()).id).toBeNull();
      expect(mocks.rpc).not.toHaveBeenCalled();
    });

  it('reuses the request id after a failed save without releasing the barcode or changing the diary', async () => {
    const old = { ...before, ...barcode };
    mocks.results.push({ data: [old] }, { data: [old] });
    mocks.rpc.mockResolvedValueOnce({ error: { message: 'offline' } });
    expect((await save()).id).toBeNull();
    expect(localStorage.getItem(recovery)).toBeNull();
    const pending = JSON.parse(secure.items.get('hyper:meal-edit:user-a:old')!);
    // Recovery only needs the three opaque ids, never a name or nutrition.
    expect(pending).toEqual({ previous: 'old', next: expect.stringMatching(/^[a-f0-9-]{36}$/), attempt: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(JSON.stringify(pending)).not.toContain(values.name);
    expect((await save()).id).toEqual(pending.next);
    expect(secure.items.size).toBe(0);
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    expect(mocks.chains).toHaveLength(2);
    expect(localStorage.getItem(recovery)).toBeNull();
  });

  it('leaves an older interrupted transfer recoverable when the barcode is already on a different product', async () => {
    localStorage.setItem(recovery, JSON.stringify(barcode));
    mocks.results.push({ data: [before] }, { error: { code: '23505' } });
    expect((await save()).id).toBeNull();
    expect(mocks.chains).toHaveLength(2);
    expect(mocks.chains[1]).toContainEqual(['eq', 'id', 'old']);
    expect(mocks.chains[1]).toContainEqual(['is', 'external_id', null]);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(localStorage.getItem(recovery)).toBe(JSON.stringify(barcode));
  });

  it('prefers the current personal barcode over a recovery left by an older version', async () => {
    localStorage.setItem(recovery, JSON.stringify(barcode));
    const old = { ...before, ...barcode, external_id: '9876543210987' };
    mocks.results.push({ data: [old] });
    expect((await save()).id).not.toBeNull();
    expect(mocks.rpc.mock.calls[0][1].p_previous).toEqual(old);
    expect(mocks.chains).toHaveLength(1);
  });

  it('never reports an overlapping edit as saved', async () => {
    mocks.results.push({ data: [before] });
    mocks.rpc.mockResolvedValueOnce({ data: { status: 'changed' }, error: null });
    expect((await save()).id).toBeNull();
    expect(mocks.chains).toHaveLength(1);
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
      ['select', source === 'fatsecret' ? 'id' : 'id,source,calories'],
      ['eq', 'user_id', 'user-a'],
      ['eq', 'external_source', source],
      ['eq', 'external_id', item.external_id],
      ['limit', 1],
      ['maybeSingle'],
    ]]);
  });

  it.each(['custom', 'saved_meal'])('does not overwrite a personal %s zero with provider calories', async source => {
    mocks.results.push({ data: { id: 'my-label', source, calories: 0 } });
    expect(await persistExternalFood(food, 'user-a', 'open_food_facts')).toBe('my-label');
    expect(mocks.chains).toHaveLength(1);
  });

  it('respects a correction made between reading and releasing a stale provider zero', async () => {
    mocks.results.push(
      { data: { id: 'stale', source: 'open_food_facts', calories: 0 } },
      { data: null, error: null },
      { data: { id: 'my-label', source: 'saved_meal', calories: 165 } },
    );
    expect(await persistExternalFood(food, 'user-a', 'open_food_facts')).toBe('my-label');
    expect(mocks.chains[1]).toContainEqual(['eq', 'calories', 0]);
    expect(mocks.chains[1]).toContainEqual(['eq', 'source', 'open_food_facts']);
    expect(mocks.chains.flat().some(call => call[0] === 'insert')).toBe(false);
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
