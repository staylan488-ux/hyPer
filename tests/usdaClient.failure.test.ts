import { beforeEach, describe, expect, it, vi } from 'vitest';

import { groundPhotoItems } from '@/lib/photoReview';

const supabaseMock = vi.hoisted(() => ({ functions: { invoke: vi.fn() } }));
vi.mock('@/lib/supabase', () => ({ supabase: supabaseMock }));

import {
  FoodLookupError,
  foodLookupFailure,
  searchFatSecretFoodsSecure,
  searchUsdaFoodsSecure,
} from '@/lib/usdaClient';

// What supabase-js hands back for each way a function call can fail.
const noAnswer = { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('Network request failed') };
const answered = (status: number) => ({ name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status } });

async function failure(error: unknown) {
  supabaseMock.functions.invoke.mockResolvedValue({ data: null, error });
  const thrown = await searchUsdaFoodsSecure('kiwi').catch((error: unknown) => error);
  expect(thrown).toBeInstanceOf(FoodLookupError);
  const reason = foodLookupFailure(thrown);
  expect(thrown).toHaveProperty('reason', reason);
  return reason;
}

describe('why a food search failed', () => {
  beforeEach(() => {
    supabaseMock.functions.invoke.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('blames the connection only when the request got no answer', async () => {
    expect(await failure(noAnswer)).toBe('offline');
  });

  it('says the food database failed when hyPer answered with an error', async () => {
    // 502 is the function's answer when USDA itself fails: the phone's connection is fine.
    expect(await failure(answered(502))).toBe('unavailable');
    expect(await failure(answered(503))).toBe('unavailable');
    expect(await failure({ name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function' })).toBe('unavailable');
  });

  it('says so when the account has searched too often', async () => {
    expect(await failure(answered(429))).toBe('limited');
  });

  it('treats an error from anywhere else as no answer', () => {
    expect(foodLookupFailure(new Error('offline'))).toBe('offline');
  });

  it('still answers the photo flow with no foods rather than throwing', async () => {
    supabaseMock.functions.invoke.mockResolvedValue({ data: null, error: answered(502) });
    const [item] = await groundPhotoItems([{
      name: 'Kiwi', search_query: 'kiwi', estimated_grams: 70, calories: 42,
      protein_g: 1, carbs_g: 10, fat_g: 0, confidence: 0.9, notes: '',
    }]);
    expect(item).toMatchObject({ name: 'Kiwi', modelCalories: 42, groundingCandidates: [] });
  });

  it('reads typed JSON directly from food-lookup without JSON.stringify or JSON.parse round-trips', async () => {
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const parseSpy = vi.spyOn(JSON, 'parse');
    supabaseMock.functions.invoke.mockResolvedValueOnce({
      data: {
        foods: [
          {
            fdcId: 12345,
            description: 'Kiwi, green, raw',
            foodNutrients: [
              { nutrientId: 1008, unitName: 'KCAL', value: 61 },
              { nutrientId: 1003, unitName: 'G', value: 1.1 },
              { nutrientId: 1005, unitName: 'G', value: 14.7 },
              { nutrientId: 1004, unitName: 'G', value: 0.5 },
            ],
          },
        ],
      },
      error: null,
    });
    const foods = await searchUsdaFoodsSecure('kiwi');
    expect(foods).toHaveLength(1);
    expect(foods[0]).toMatchObject({ name: 'Kiwi, green, raw', calories: 61 });

    supabaseMock.functions.invoke.mockResolvedValueOnce({ data: { configured: false }, error: null });
    await expect(searchFatSecretFoodsSecure('yogurt')).resolves.toBeNull();

    expect(stringifySpy).not.toHaveBeenCalled();
    expect(parseSpy).not.toHaveBeenCalled();
    stringifySpy.mockRestore();
    parseSpy.mockRestore();
  });
});
