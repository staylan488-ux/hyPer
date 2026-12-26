import { describe, expect, it, vi } from 'vitest';

import { createMockClient } from '@/preview/mockSupabase';

describe('preview Supabase Edge Functions', () => {
  it('returns deterministic USDA matches for photo review', async () => {
    const client = createMockClient();

    const { data, error } = await client.functions.invoke('food-lookup', {
      body: { action: 'search', query: 'white rice cooked' },
    });

    expect(error).toBeNull();
    expect(data).toMatchObject({
      foods: [{ description: 'White Rice, cooked' }],
    });
  });

  it('constructs preview fixtures lazily on first use instead of at module import time', async () => {
    vi.resetModules();
    const dataMod = await import('@/preview/previewData');
    const mockMod = await import('@/preview/mockSupabase');

    expect(Object.keys(dataMod.previewTables)).toEqual([]);

    mockMod.createMockClient();
    expect(dataMod.previewTables.splits.length).toBeGreaterThan(0);
    expect(() => structuredClone(dataMod.previewTables)).not.toThrow();
    const { exercises, split } = dataMod.getPreviewData();
    expect(exercises.find((e) => e.id === 'ex_bench')?.name).toBe('Barbell Bench Press');
    expect(split.days.length).toBe(4);
  });
});
