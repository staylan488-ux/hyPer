import { describe, expect, it, vi } from 'vitest';
import {
  CACHE_SECONDS,
  cachedBarcodeAnswer,
  resolveCompositeBarcode,
  usdaHasExactBarcodeMatch,
  type LookupStore,
} from '../supabase/functions/food-lookup/guard';

function memoryStore(): LookupStore & {
  cache: Map<string, { payload: unknown; ttl: number }>;
  cacheGetMany: ReturnType<typeof vi.fn<(keys: readonly string[]) => Promise<Map<string, unknown>>>>;
} {
  const cache = new Map<string, { payload: unknown; ttl: number }>();
  const cacheGetMany = vi.fn(async (keys: readonly string[]) => {
    const out = new Map<string, unknown>();
    for (const key of keys) {
      const hit = cache.get(key);
      if (hit !== undefined) out.set(key, hit.payload);
    }
    return out;
  });
  return {
    cache,
    claimLookup: vi.fn(async () => true),
    claimOpenFoodFacts: vi.fn(async () => true),
    cacheGet: vi.fn(async key => cache.get(key)?.payload ?? null),
    cacheGetMany,
    cachePut: vi.fn(async (key, payload, ttl) => { cache.set(key, { payload, ttl }); }),
  };
}

describe('barcode answers', () => {
  it('fetches a product once and answers later lookups from the cache', async () => {
    const store = memoryStore();
    const fetchAnswer = vi.fn(async () => ({ kind: 'found' as const, payload: { product: 'oats' } }));
    expect(await cachedBarcodeAnswer(store, 'off:123', fetchAnswer)).toEqual({ status: 200, payload: { product: 'oats' }, cached: false });
    expect(await cachedBarcodeAnswer(store, 'off:123', fetchAnswer)).toEqual({ status: 200, payload: { product: 'oats' }, cached: true });
    expect(fetchAnswer).toHaveBeenCalledOnce();
    expect(store.cache.get('off:123')?.ttl).toBe(CACHE_SECONDS.found);
  });

  it('keeps an unknown barcode for a shorter time, and never caches an error', async () => {
    const store = memoryStore();
    await cachedBarcodeAnswer(store, 'off:404', async () => ({ kind: 'missing', payload: { status: 0 } }));
    expect(store.cache.get('off:404')?.ttl).toBe(CACHE_SECONDS.missing);
    const failed = await cachedBarcodeAnswer(store, 'off:500', async () => ({ kind: 'error', status: 502, payload: { error: 'down' } }));
    expect(failed).toEqual({ status: 502, payload: { error: 'down' }, cached: false });
    expect(store.cache.has('off:500')).toBe(false);
  });

  it('refuses before calling the provider when its shared limit is spent, but still serves the cache', async () => {
    const store = memoryStore();
    store.cache.set('off:123', { payload: { product: 'oats' }, ttl: 1 });
    const fetchAnswer = vi.fn(async () => ({ kind: 'found' as const, payload: {} }));
    const busy = async () => false;
    expect(await cachedBarcodeAnswer(store, 'off:123', fetchAnswer, busy)).toMatchObject({ status: 200, cached: true });
    expect(await cachedBarcodeAnswer(store, 'off:999', fetchAnswer, busy)).toMatchObject({ status: 429, payload: { code: 'provider_busy' } });
    expect(fetchAnswer).not.toHaveBeenCalled();
  });

  it('carries on without the cache when it cannot be read or written', async () => {
    const store = memoryStore();
    store.cacheGet = vi.fn(async () => { throw new Error('db down'); });
    store.cachePut = vi.fn(async () => { throw new Error('db down'); });
    expect(await cachedBarcodeAnswer(store, 'off:1', async () => ({ kind: 'found', payload: { ok: true } }))).toMatchObject({ status: 200, payload: { ok: true } });
  });

  it('offloads cachePut onto EdgeRuntime.waitUntil without blocking the response', async () => {
    const store = memoryStore();
    let finishPut!: () => void;
    let wrote = false;
    store.cachePut = vi.fn(() => new Promise<void>((resolve) => {
      finishPut = () => { wrote = true; resolve(); };
    }));
    const bg: Promise<unknown>[] = [];
    vi.stubGlobal('EdgeRuntime', { waitUntil: (work: Promise<unknown>) => { bg.push(work); } });
    try {
      const answer = await cachedBarcodeAnswer(store, 'usda:012345678905', async () => ({ kind: 'found', payload: { foods: [] } }));
      expect(answer).toEqual({ status: 200, payload: { foods: [] }, cached: false });
      expect(wrote).toBe(false);
      expect(bg).toHaveLength(1);
      finishPut();
      await Promise.all(bg);
      expect(wrote).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('composite barcode resolution (resolve-barcode)', () => {
  const BARCODE = '0041570054161';
  const FS_FOOD = {
    food_id: '4411',
    food_name: 'Greek Yogurt',
    brand_name: 'Chobani',
    servings: {
      serving: [{ serving_id: '5522', calories: '120', carbohydrate: '6', protein: '16', fat: '3' }],
    },
  };
  const USDA_HIT = { foods: [{ fdcId: 2, description: 'Exact product', gtinUpc: BARCODE, foodNutrients: [{ nutrientId: 1008, unitName: 'kcal', value: 300 }] }] };
  const OFF_HIT = { code: BARCODE, status: 1, product: { product_name: 'OFF Bar', nutriments: { 'energy-kcal_100g': 400 } } };

  it('runs one batch cache lookup, prefers FatSecret, skips Open Food Facts, and never caches FatSecret food details', async () => {
    const store = memoryStore();
    const fetchFatSecretId = vi.fn(async () => ({ kind: 'found' as const, payload: { food_id: '4411' } }));
    const fetchFatSecretFood = vi.fn(async () => FS_FOOD);
    const fetchUsda = vi.fn(async () => ({ kind: 'found' as const, payload: USDA_HIT }));
    const fetchOpenFoodFacts = vi.fn(async () => ({ kind: 'found' as const, payload: OFF_HIT }));

    const first = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: true,
      usdaEnabled: true,
      fetchFatSecretId,
      fetchFatSecretFood,
      fetchUsda,
      fetchOpenFoodFacts,
    });
    expect(first).toEqual({ resolved: true, provider: 'fatsecret', configured: true, food: FS_FOOD });
    expect(store.cacheGetMany).toHaveBeenCalledTimes(1);
    expect(store.cacheGetMany).toHaveBeenCalledWith([`fatsecret-id:${BARCODE}`, `usda:${BARCODE}`, `open_food_facts:${BARCODE}`]);
    expect(store.cacheGet).not.toHaveBeenCalled();
    expect(store.claimOpenFoodFacts).not.toHaveBeenCalled();
    expect(fetchOpenFoodFacts).not.toHaveBeenCalled();
    // Only the food ID is cached — never FatSecret's food name/macros.
    expect(store.cache.get(`fatsecret-id:${BARCODE}`)?.payload).toEqual({ food_id: '4411' });
    expect(JSON.stringify([...store.cache.entries()])).not.toContain('Greek Yogurt');

    // Second scan reads fatsecret-id from cache, still reads food live from FatSecret.
    const second = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: true,
      usdaEnabled: true,
      fetchFatSecretId,
      fetchFatSecretFood,
      fetchUsda,
      fetchOpenFoodFacts,
    });
    expect(second).toEqual({ resolved: true, provider: 'fatsecret', configured: true, food: FS_FOOD });
    expect(fetchFatSecretId).toHaveBeenCalledTimes(1);
    expect(fetchFatSecretFood).toHaveBeenCalledTimes(2);
  });

  it('skips FatSecret when disabled and skips Open Food Facts when USDA has an exact GTIN match', async () => {
    const store = memoryStore();
    const fetchFatSecretId = vi.fn(async () => ({ kind: 'found' as const, payload: { food_id: '4411' } }));
    const fetchFatSecretFood = vi.fn(async () => FS_FOOD);
    const fetchUsda = vi.fn(async () => ({ kind: 'found' as const, payload: USDA_HIT }));
    const fetchOpenFoodFacts = vi.fn(async () => ({ kind: 'found' as const, payload: OFF_HIT }));

    const result = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: false,
      usdaEnabled: true,
      fetchFatSecretId,
      fetchFatSecretFood,
      fetchUsda,
      fetchOpenFoodFacts,
    });
    expect(result).toEqual({ resolved: true, provider: 'usda', payload: USDA_HIT });
    expect(store.cacheGetMany).toHaveBeenCalledWith([`usda:${BARCODE}`, `open_food_facts:${BARCODE}`]);
    expect(fetchFatSecretId).not.toHaveBeenCalled();
    expect(fetchFatSecretFood).not.toHaveBeenCalled();
    expect(store.claimOpenFoodFacts).not.toHaveBeenCalled();
    expect(fetchOpenFoodFacts).not.toHaveBeenCalled();
  });

  it('keeps looking up a barcode when the batch cache cannot be read', async () => {
    const store = memoryStore();
    store.cacheGetMany.mockRejectedValueOnce(new Error('offline'));
    const result = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: false,
      usdaEnabled: true,
      fetchFatSecretId: vi.fn(),
      fetchFatSecretFood: vi.fn(),
      fetchUsda: async () => ({ kind: 'found', payload: USDA_HIT }),
      fetchOpenFoodFacts: vi.fn(),
    });
    expect(result).toEqual({ resolved: true, provider: 'usda', payload: USDA_HIT });
  });

  it('tries Open Food Facts when USDA matches a barcode but has no energy for the food', async () => {
    const store = memoryStore();
    const result = await resolveCompositeBarcode({
      store, rawBarcode: BARCODE, normalizedBarcode: BARCODE, gtin13: BARCODE,
      fatSecretEnabled: false, usdaEnabled: true,
      fetchFatSecretId: vi.fn(), fetchFatSecretFood: vi.fn(),
      fetchUsda: async () => ({ kind: 'found', payload: { foods: [{ gtinUpc: BARCODE, foodNutrients: [] }] } }),
      fetchOpenFoodFacts: async () => ({ kind: 'found', payload: OFF_HIT }),
    });
    expect(result).toEqual({ resolved: true, provider: 'open_food_facts', payload: OFF_HIT });
  });

  it('queries Open Food Facts only when FatSecret and USDA miss (including non-matching USDA GTINs)', async () => {
    const store = memoryStore();
    const wrongUsda = { foods: [{ fdcId: 1, description: 'Wrong product', gtinUpc: '4006381333931' }] };
    expect(usdaHasExactBarcodeMatch(wrongUsda, BARCODE)).toBe(false);
    expect(usdaHasExactBarcodeMatch(USDA_HIT, BARCODE)).toBe(true);
    // UPC-E expands to match equivalent UPC-A.
    expect(usdaHasExactBarcodeMatch({ foods: [{ ...USDA_HIT.foods[0], gtinUpc: '042100005264' }] }, '04252614', '042100005264')).toBe(true);

    const fetchOpenFoodFacts = vi.fn(async () => ({ kind: 'found' as const, payload: OFF_HIT }));
    const result = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: true,
      usdaEnabled: true,
      fetchFatSecretId: async () => ({ kind: 'missing', payload: { food_id: null } }),
      fetchFatSecretFood: async () => null,
      fetchUsda: async () => ({ kind: 'missing', payload: wrongUsda }),
      fetchOpenFoodFacts,
    });
    expect(result).toEqual({ resolved: true, provider: 'open_food_facts', payload: OFF_HIT });
    expect(store.claimOpenFoodFacts).toHaveBeenCalledTimes(1);
    expect(fetchOpenFoodFacts).toHaveBeenCalledTimes(1);
  });

  it('serves cached Open Food Facts without claiming OFF quota, and returns provider null on miss', async () => {
    const store = memoryStore();
    store.cache.set(`open_food_facts:${BARCODE}`, { payload: OFF_HIT, ttl: CACHE_SECONDS.found });
    const fetchOpenFoodFacts = vi.fn(async () => ({ kind: 'found' as const, payload: OFF_HIT }));

    const hit = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: false,
      usdaEnabled: true,
      fetchFatSecretId: async () => ({ kind: 'missing', payload: { food_id: null } }),
      fetchFatSecretFood: async () => null,
      fetchUsda: async () => ({ kind: 'missing', payload: { foods: [] } }),
      fetchOpenFoodFacts,
    });
    expect(hit).toEqual({ resolved: true, provider: 'open_food_facts', payload: OFF_HIT });
    expect(store.claimOpenFoodFacts).not.toHaveBeenCalled();
    expect(fetchOpenFoodFacts).not.toHaveBeenCalled();

    store.cache.set(`open_food_facts:${BARCODE}`, { payload: { status: 0 }, ttl: CACHE_SECONDS.missing });
    const miss = await resolveCompositeBarcode({
      store,
      rawBarcode: BARCODE,
      normalizedBarcode: BARCODE,
      gtin13: BARCODE,
      fatSecretEnabled: false,
      usdaEnabled: true,
      fetchFatSecretId: async () => ({ kind: 'missing', payload: { food_id: null } }),
      fetchFatSecretFood: async () => null,
      fetchUsda: async () => ({ kind: 'missing', payload: { foods: [] } }),
      fetchOpenFoodFacts,
    });
    expect(miss).toEqual({ resolved: true, provider: null });
  });
});
