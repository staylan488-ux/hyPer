import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { changeFoodListing, FoodVersionChanged, saveFoodVersions } from '../supabase/functions/_shared/foodVersions';

const original = {
  user_id: 'owner', id: 'old', source: 'saved_meal', external_source: 'barcode' as string | null,
  external_id: '012345678905' as string | null, calories: 100, description: 'First recipe',
};
const replacement = { ...original, id: 'new', calories: 180, description: 'New recipe' };
type Row = typeof original;

// Use the real query builder to check the fields that reach the server, even
// when a different editor changes a row between the read and the write.
function kitchen() {
  const rows: Row[] = [{ ...original }];
  let writes = 0;
  let interrupt = 0;
  let refuseInsert = false;
  const lost = () => {
    if (++writes === interrupt) throw new Error('Connection lost');
  };
  const client = createClient('https://food-versions.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, options) => {
      const query = new URL(String(input)).searchParams;
      const update = JSON.parse(String(options?.body));
      expect(Object.keys(update).sort()).toEqual(['external_id', 'external_source', 'source']);
      const keys = ['id', 'user_id', 'source', 'external_source', 'external_id'] as const;
      const found = rows.find(row => keys.every(key =>
        query.get(key) === (row[key] == null ? 'is.null' : 'eq.' + row[key])));
      if (found) Object.assign(found, update);
      return Response.json(found ? [{ id: found.id }] : []);
    } },
  });
  const store: Parameters<typeof saveFoodVersions<Row>>[0] = {
    async read(id) {
      if (interrupt && writes === interrupt) throw new Error('Connection lost');
      return structuredClone(rows.find(row => row.id === id) ?? null);
    },
    async insert(row) {
      if (refuseInsert) throw Object.assign(new Error('Invalid recipe'), { code: '23514' });
      if (rows.some(food => food.id === row.id)) throw Object.assign(new Error('Duplicate'), { code: '23505' });
      rows.push({ ...row });
      lost();
    },
    async changeListing(expected, listing) {
      const ok = await changeFoodListing(client.from('foods').update(listing), expected);
      if (ok) lost();
      return ok;
    },
  };
  return {
    rows, store, offlineAfter(n: number) { interrupt = n; }, refuse() { refuseInsert = true; },
    save() { return saveFoodVersions(store, { ...rows[0] }, replacement); },
  };
}

describe('saved versions under interruption', () => {
  it.each([1, 2, 3])('resumes after losing reply %i without replacing either diary correction', async n => {
    const meal = kitchen();
    meal.offlineAfter(n);
    await expect(meal.save()).rejects.toThrow('Connection lost');
    Object.assign(meal.rows[0], { calories: 115, description: 'Corrected first recipe' });
    if (meal.rows[1]) meal.rows[1].calories = 210;
    meal.offlineAfter(0);
    await meal.save();
    await meal.save();
    expect(meal.rows).toEqual([
      { ...original, calories: 115, description: 'Corrected first recipe', source: 'manual_entry', external_source: null, external_id: null },
      { ...replacement, calories: n === 1 ? 180 : 210 },
    ]);
  });

  it('returns the same meal to two simultaneous copies of one request', async () => {
    const meal = kitchen();
    const results = await Promise.all([meal.save(), meal.save()]);
    expect(results.map(result => result.food)).toEqual([replacement, replacement]);
    expect(results.filter(result => !result.replay)).toHaveLength(1);
    expect(meal.rows.filter(row => row.source === 'saved_meal')).toEqual([replacement]);
  });

  it('rejects an overlapping different edit before it can publish a competing version', async () => {
    const meal = kitchen();
    const competing = { ...replacement, id: 'other', calories: 900 };
    const results = await Promise.allSettled([meal.save(), saveFoodVersions(meal.store, original, competing)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(meal.rows.filter(row => row.source === 'saved_meal')).toHaveLength(1);
    expect(meal.rows).toHaveLength(2);
  });

  it('keeps the listing and barcode if validation refuses the new meal', async () => {
    const meal = kitchen();
    meal.refuse();
    await expect(meal.save()).rejects.toThrow('Invalid recipe');
    expect(meal.rows).toEqual([original]);
  });

  it('cannot claim another user’s meal or move a reassigned barcode', async () => {
    const meal = kitchen();
    meal.rows[0].external_id = 'another';
    await expect(saveFoodVersions(meal.store, original, replacement)).rejects.toThrow(FoodVersionChanged);
    await expect(saveFoodVersions(meal.store, original, { ...replacement, user_id: 'other' })).rejects.toThrow(FoodVersionChanged);
    expect(meal.rows).toEqual([{ ...original, external_id: 'another' }]);
  });
});
