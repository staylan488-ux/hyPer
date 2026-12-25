import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(name: string, options: { body: Record<string, string> }) => Promise<{ data: unknown; error: unknown }>>(),
  findSavedFoodByBarcode: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({ supabase: { functions: { invoke: mocks.invoke } } }));
vi.mock('@/lib/savedBarcodeFoods', () => ({ findSavedFoodByBarcode: mocks.findSavedFoodByBarcode }));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => 'user-a' }));

import { lookupBarcode } from '@/lib/barcodeLookup';

const BARCODE = '0041570054161';

describe('composite barcode lookup client (resolve-barcode)', () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.findSavedFoodByBarcode.mockReset();
    mocks.findSavedFoodByBarcode.mockResolvedValue(null);
  });

  it('resolves FatSecret, USDA, Open Food Facts, and misses in a single food-lookup call', async () => {
    mocks.invoke.mockResolvedValueOnce({
      data: {
        resolved: true,
        provider: 'fatsecret',
        configured: true,
        food: {
          food_id: '4411',
          food_name: 'Greek Yogurt',
          brand_name: 'Chobani',
          servings: {
            serving: [{ serving_id: '5522', serving_description: '1 cup', metric_serving_amount: '150', metric_serving_unit: 'g', is_default: '1', calories: '120', carbohydrate: '6', protein: '16', fat: '3' }],
          },
        },
      },
      error: null,
    });
    const fs = await lookupBarcode(BARCODE);
    expect(fs).toMatchObject({ status: 'found', provider: 'fatsecret', food: { external_id: '4411:5522', calories: 120 } });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith('food-lookup', {
      body: { action: 'resolve-barcode', barcode: BARCODE, keeps: 'device' },
    });

    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValueOnce({
      data: {
        resolved: true,
        provider: 'usda',
        payload: {
          foods: [{
            fdcId: 2,
            description: 'Exact bar',
            gtinUpc: BARCODE,
            servingSize: 30,
            servingSizeUnit: 'g',
            householdServingFullText: '1 bar',
            foodNutrients: [
              { nutrientId: 1008, unitName: 'kcal', value: 400 },
              { nutrientId: 1003, unitName: 'g', value: 20 },
              { nutrientId: 1005, unitName: 'g', value: 50 },
              { nutrientId: 1004, unitName: 'g', value: 10 },
            ],
          }],
        },
      },
      error: null,
    });
    const usda = await lookupBarcode(BARCODE);
    expect(usda).toMatchObject({ status: 'found', provider: 'usda', food: { name: 'Exact bar', fdc_id: '2', calories: 120, serving_label: '1 bar' } });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValueOnce({
      data: {
        resolved: true,
        provider: 'open_food_facts',
        payload: {
          code: BARCODE,
          status: 1,
          product: {
            product_name: 'Protein bar',
            brands: 'Example Foods',
            serving_size: '1 bar (55 g)',
            serving_quantity: 55,
            nutriments: { 'energy-kcal_serving': 210, proteins_serving: 20, carbohydrates_serving: 23, fat_serving: 6 },
          },
        },
      },
      error: null,
    });
    const off = await lookupBarcode(BARCODE);
    expect(off).toMatchObject({ status: 'found', provider: 'open_food_facts', food: { name: 'Protein bar · Example Foods', calories: 210 } });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);

    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValueOnce({ data: { resolved: true, provider: null }, error: null });
    expect(await lookupBarcode(BARCODE)).toEqual({ status: 'miss' });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('falls back cleanly to legacy 3-action fan-out against older deployments or preview mocks', async () => {
    mocks.invoke.mockImplementation(async (_name, { body }) => {
      if (body.action === 'resolve-barcode') {
        return {
          data: null,
          error: {
            name: 'FunctionsHttpError',
            message: 'Bad Request',
            context: new Response(JSON.stringify({ error: 'Unknown action' }), { status: 400 }),
          },
        };
      }
      if (body.action === 'fatsecret-barcode') return { data: { configured: false }, error: null };
      if (body.action === 'barcode') return { data: { foods: [] }, error: null };
      if (body.action === 'open-food-facts-barcode') {
        return {
          data: {
            code: BARCODE,
            status: 1,
            product: { product_name: 'Legacy OFF bar', nutriments: { 'energy-kcal_100g': 350, proteins_100g: 10, carbohydrates_100g: 40, fat_100g: 12 } },
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const result = await lookupBarcode(BARCODE);
    expect(result).toMatchObject({ status: 'found', provider: 'open_food_facts', food: { name: 'Legacy OFF bar' } });
    expect(mocks.invoke.mock.calls.map((c) => c[1].body.action)).toEqual([
      'resolve-barcode',
      'fatsecret-barcode',
      'barcode',
      'open-food-facts-barcode',
    ]);
  });

  it('does not spam fallback calls on 429 rate-limit, 5xx, offline, or invalid barcode errors', async () => {
    for (const [error, answer] of [
      [{ name: 'FunctionsFetchError', message: 'offline', context: new TypeError('Network failed') }, { status: 'failed', reason: 'offline' }],
      [{ name: 'FunctionsHttpError', message: 'limited', context: { status: 429 } }, { status: 'failed', reason: 'limited' }],
      [{ name: 'FunctionsHttpError', message: 'down', context: { status: 503 } }, { status: 'failed', reason: 'unavailable' }],
      [{ name: 'FunctionsHttpError', message: 'invalid', context: new Response(JSON.stringify({ error: 'Invalid barcode' }), { status: 400 }) }, { status: 'miss' }],
    ] as const) {
      mocks.invoke.mockReset();
      mocks.invoke.mockResolvedValueOnce({ data: null, error });
      expect(await lookupBarcode(BARCODE)).toEqual(answer);
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
    }
  });
});
