import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createMockClient } from '@/preview/mockSupabase';
import { PREVIEW_USER_ID, previewTables } from '@/preview/previewData';
import { FoodVersionChanged, saveFoodVersions } from '../supabase/functions/_shared/foodVersions';

const original = {
  user_id: PREVIEW_USER_ID, id: 'old', source: 'saved_meal', external_source: 'barcode',
  external_id: '012345678905', calories: 100, description: 'First recipe',
};
const replacement = { ...original, id: 'new', calories: 180, description: 'New recipe' };

describe('saved versions under interruption', () => {
  it('submits a single conditional operation and can recognize a completed save on retry', async () => {
    const calls: unknown[] = [];
    const client = createClient('https://food-versions.invalid', 'test', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, options) => {
        calls.push([new URL(String(input)).pathname, JSON.parse(String(options?.body))]);
        if (calls.length === 1) throw new Error('Reply lost after commit');
        return Response.json({ status: 'replayed', food: { ...replacement, calories: 210 } });
      } },
    });
    await expect(saveFoodVersions(client, original, replacement)).rejects.toBeDefined();
    await expect(saveFoodVersions(client, original, replacement)).resolves.toEqual({
      replay: true, food: { ...replacement, calories: 210 },
    });
    expect(calls).toEqual(Array(2).fill(['/rest/v1/rpc/replace_saved_food', {
      p_previous: original, p_replacement: replacement, p_restore: false,
    }]));
  });

  it.each([null, { status: 'changed' }, { status: 'saved', food: original },
    { status: 'saved', food: { ...replacement, user_id: 'other' } }])('rejects unconfirmed or stale replies', async data => {
    const rpc = vi.fn(async () => ({ data, error: null }));
    await expect(saveFoodVersions({ rpc }, original, replacement)).rejects.toThrow(FoodVersionChanged);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('does not make a request for another account or when reusing the old identity', async () => {
    const rpc = vi.fn();
    await expect(saveFoodVersions({ rpc }, original, { ...replacement, user_id: 'other' })).rejects.toThrow(FoodVersionChanged);
    await expect(saveFoodVersions({ rpc }, original, original)).rejects.toThrow(FoodVersionChanged);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps preview consistent for simultaneous saves, an old diary correction and Undo', async () => {
    const client = createMockClient();
    const rows = previewTables.foods;
    const start = rows.length;
    rows.push({ ...original });
    try {
      const responses = await Promise.all([1, 2].map(() => saveFoodVersions(client, original, replacement)));
      expect(responses.map(result => result.replay)).toEqual([false, true]);
      await expect(saveFoodVersions(client, original, { ...replacement, id: 'other' })).rejects.toThrow(FoodVersionChanged);
      expect(rows.slice(start)).toMatchObject([
        { source: 'manual_entry', calories: 100, external_id: null }, { source: 'saved_meal', calories: 180, external_id: original.external_id },
      ]);
      rows[start].calories = 145;
      rows[start + 1].calories = 220;
      await saveFoodVersions(client, replacement, original, true);
      expect(rows.slice(start)).toMatchObject([
        { source: 'saved_meal', calories: 145, external_id: original.external_id }, { source: 'manual_entry', calories: 220, external_id: null },
      ]);
    } finally {
      rows.splice(start);
    }
  });
});
