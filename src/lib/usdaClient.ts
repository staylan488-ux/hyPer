import { supabase } from '@/lib/supabase';
import type { Food } from '@/types';
import {
  applyPortion,
  fetchUsdaFoodDetail,
  selectPortionFromDetail,
  searchUsdaFoodByBarcode,
  searchUsdaFoods,
  type UsdaFoodDetail,
} from '@/lib/usdaSearch';
import { mapOpenFoodFactsProduct, type OpenFoodFactsResponse } from '@/lib/openFoodFacts';
import { deviceFoodIds, deviceFoodKey } from '@/lib/deviceFoods';
import {
  mapFatSecretBarcodeFood,
  mapFatSecretFood,
  mapFatSecretSearch,
  type FatSecretBarcodeResponse,
  type FatSecretFood,
  type FatSecretFoodsResponse,
  type FatSecretSearchResponse,
} from '@/lib/fatSecret';

/**
 * Why a food lookup got no answer, so a screen can say what is true: the
 * request never reached hyPer (`offline`), the account's lookups are spent for
 * the moment (`limited`), or the request arrived and the lookup behind it
 * failed (`unavailable`), which is no fault of the phone's connection.
 */
export type FoodLookupFailure = 'offline' | 'limited' | 'unavailable';

export class FoodLookupError extends Error {
  readonly reason: FoodLookupFailure;

  constructor(reason: FoodLookupFailure, detail: string) {
    super(`Food lookup failed: ${detail}`);
    this.name = 'FoodLookupError';
    this.reason = reason;
  }
}

/** The reason behind a failed lookup; anything that is not a FoodLookupError got no answer at all. */
export function foodLookupFailure(error: unknown): FoodLookupFailure {
  return error instanceof FoodLookupError ? error.reason : 'offline';
}

// supabase-js names the failure: FunctionsFetchError when the request got no
// answer, FunctionsHttpError (with the response as its context) when the
// function answered with an error status.
function failureReason(error: { name?: string; context?: unknown }): FoodLookupFailure {
  if (error.name === 'FunctionsFetchError') return 'offline';
  const status = (error.context as { status?: unknown } | null | undefined)?.status;
  return status === 429 ? 'limited' : 'unavailable';
}

async function invokeFoodLookup<T = unknown>(body: Record<string, string>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('food-lookup', { body });
  if (error) throw new FoodLookupError(failureReason(error), error.message);
  return data as T;
}

// Lightweight adapter for usdaSearch's fetch-shaped callback so we pass the
// already-parsed JSON straight through without Response/JSON.stringify/parse.
function jsonResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => {
      if (data === undefined) throw new SyntaxError('Empty food-lookup response');
      return data;
    },
  } as Response;
}

export function searchUsdaFoodsSecure(query: string): Promise<Food[]> {
  return searchUsdaFoods(query, 'server-side', async () => jsonResponse(await invokeFoodLookup({ action: 'search', query })));
}

// Throws on a failed lookup instead of returning [], for the manual search box.
export function searchUsdaFoodsSecureStrict(query: string): Promise<Food[]> {
  return searchUsdaFoods(
    query,
    'server-side',
    async () => jsonResponse(await invokeFoodLookup({ action: 'search', query })),
    { rethrow: true },
  );
}

export function searchUsdaFoodByBarcodeSecure(barcode: string): Promise<Food | null> {
  return searchUsdaFoodByBarcode(barcode, 'server-side', async () => jsonResponse(await invokeFoodLookup({ action: 'barcode', barcode })));
}

export function fetchUsdaFoodDetailSecure(fdcId: string): Promise<UsdaFoodDetail | null> {
  return fetchUsdaFoodDetail(fdcId, 'server-side', async () => jsonResponse(await invokeFoodLookup({ action: 'detail', fdcId })));
}

export async function searchOpenFoodFactsByBarcodeSecure(barcode: string): Promise<Food | null> {
  const payload = await invokeFoodLookup<OpenFoodFactsResponse>({ action: 'open-food-facts-barcode', barcode });
  return mapOpenFoodFactsProduct(payload, barcode);
}

// Every FatSecret request says the phone keeps the details (`keeps`):
// food-lookup answers FatSecret lookups only for builds that do, so an older
// build, which saved a FatSecret food's name and numbers on the server, is
// told the provider is off and falls through to the others.
const DEVICE_KEEPS = { keeps: 'device' } as const;

// Returns null when FatSecret is not configured, the barcode is unknown, or the
// payload lacks complete macros — so the caller falls through to the next
// provider. Never merges FatSecret fields with another source.
//
// An answer counts only when it says `configured: true`. A food-lookup from
// before this rule answers without it and cannot read a food again by ID
// (fetchFatSecretFoodsSecure), so a food saved from its answer as IDs alone
// could never be shown on another phone: such an answer is passed over.
export type CompositeBarcodeLookupResult =
  /** `failure` says why there was no answer; without it, null means no catalog has the product. */
  | { supported: true; found: { food: Food; provider: 'fatsecret' | 'usda' | 'open_food_facts' } | null; failure?: FoodLookupFailure }
  | { supported: false };

type CompositeBarcodePayload =
  | { resolved: true; provider: 'fatsecret'; configured?: boolean; food?: FatSecretFood }
  | { resolved: true; provider: 'usda'; payload?: unknown }
  | { resolved: true; provider: 'open_food_facts'; payload?: OpenFoodFactsResponse }
  | { resolved: true; provider: null };

/**
 * Single-roundtrip composite barcode lookup: asks food-lookup to resolve
 * FatSecret (when enabled, respecting `keeps: 'device'`), USDA, and Open Food
 * Facts in priority order. Returns `{ supported: false }` when talking to an
 * older food-lookup deployment or mock that does not recognize `resolve-barcode`
 * so the caller can fall back cleanly to the 3 legacy actions.
 */
export async function resolveBarcodeSecure(barcode: string): Promise<CompositeBarcodeLookupResult> {
  let response: { data: unknown; error: unknown };
  try {
    response = await supabase.functions.invoke('food-lookup', {
      body: { action: 'resolve-barcode', barcode, ...DEVICE_KEEPS },
    });
  } catch {
    return { supported: true, found: null, failure: 'offline' };
  }

  if (response.error) {
    const ctx = (response.error as { context?: unknown }).context as
      | { status?: unknown; clone?: () => { json?: () => Promise<unknown> }; json?: () => Promise<unknown> }
      | null
      | undefined;
    if (ctx?.status === 400) {
      let errPayload: { error?: unknown } | null = null;
      try {
        const reader = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        if (typeof reader.json === 'function') {
          errPayload = await reader.json() as { error?: unknown } | null;
        }
      } catch {
        // Unreadable 400 body — treat as an older server rejecting the action.
      }
      if (!errPayload || errPayload.error === 'Unknown action') return { supported: false };
      return { supported: true, found: null };
    }
    return { supported: true, found: null, failure: failureReason(response.error) };
  }

  const payload = response.data as CompositeBarcodePayload | null;
  if (!payload || payload.resolved !== true) return { supported: false };

  if (payload.provider === 'fatsecret') {
    if (payload.configured !== true || !payload.food) return { supported: true, found: null };
    const food = mapFatSecretBarcodeFood({ food: payload.food });
    return { supported: true, found: food ? { food, provider: 'fatsecret' } : null };
  }
  if (payload.provider === 'usda') {
    const food = await searchUsdaFoodByBarcode(barcode, 'server-side', async () => jsonResponse(payload.payload));
    if (food) return { supported: true, found: { food, provider: 'usda' } };
    // Older services stop on a matching barcode even without an energy value.
    try {
      const fallback = await searchOpenFoodFactsByBarcodeSecure(barcode);
      return { supported: true, found: fallback ? { food: fallback, provider: 'open_food_facts' } : null };
    } catch (error) {
      return { supported: true, found: null, failure: foodLookupFailure(error) };
    }
  }
  if (payload.provider === 'open_food_facts') {
    const food = mapOpenFoodFactsProduct(payload.payload, barcode);
    return { supported: true, found: food ? { food, provider: 'open_food_facts' } : null };
  }
  return { supported: true, found: null };
}

export async function searchFatSecretByBarcodeSecure(barcode: string): Promise<Food | null> {
  const payload = await invokeFoodLookup<(FatSecretBarcodeResponse & { configured?: boolean }) | null>({
    action: 'fatsecret-barcode',
    barcode,
    ...DEVICE_KEEPS,
  });
  if (!payload || typeof payload !== 'object' || payload.configured !== true || !payload.food) return null;
  return mapFatSecretBarcodeFood(payload);
}

/**
 * Packaged and restaurant food for a typed search, from FatSecret, or null
 * when FatSecret is switched off (the screen then shows no brand section at
 * all). Throws a FoodLookupError when the lookup fails.
 */
export async function searchFatSecretFoodsSecure(query: string): Promise<Food[] | null> {
  const payload = await invokeFoodLookup<FatSecretSearchResponse | null>({
    action: 'fatsecret-search',
    query,
    ...DEVICE_KEEPS,
  });
  if (!payload || typeof payload !== 'object' || payload.configured === false) return null;
  return mapFatSecretSearch(payload);
}

/** Device-only food keys one request may ask for; food-lookup takes no more. */
export const FATSECRET_FOODS_PER_REQUEST = 20;

export type FatSecretFoodsAnswer =
  /** FatSecret is switched off: nothing can be read for now. */
  | { configured: false }
  /** `foods` by key; `gone` are keys FatSecret no longer has. A key in neither failed this time. */
  | { configured: true; foods: Map<string, Food>; gone: string[] };

/**
 * FatSecret foods read again by the IDs hyPer keeps, for a phone that does
 * not hold their details (src/lib/deviceFoodRefill.ts). Keys are deviceFoods
 * keys ("fatsecret:<food id>:<serving id>"). Throws a FoodLookupError when
 * the lookup fails.
 */
export async function fetchFatSecretFoodsSecure(keys: readonly string[]): Promise<FatSecretFoodsAnswer> {
  const wanted = keys.flatMap((key) => {
    const ids = deviceFoodIds(key);
    return ids ? [{ key, ...ids }] : [];
  }).slice(0, FATSECRET_FOODS_PER_REQUEST);
  if (wanted.length === 0) return { configured: true, foods: new Map(), gone: [] };

  const payload = await invokeFoodLookup<FatSecretFoodsResponse | null>({
    action: 'fatsecret-foods',
    ids: [...new Set(wanted.map((item) => item.foodId))].join(','),
    ...DEVICE_KEEPS,
  });
  if (!payload || typeof payload !== 'object') throw new FoodLookupError('unavailable', 'unreadable FatSecret answer');
  if (payload.configured === false) return { configured: false };

  const returned = new Map((Array.isArray(payload.foods) ? payload.foods : []).map((food) => [String(food?.food_id ?? ''), food]));
  const missing = new Set((Array.isArray(payload.missing) ? payload.missing : []).map(String));
  const foods = new Map<string, Food>();
  const gone: string[] = [];
  for (const { key, foodId, servingId } of wanted) {
    const food = returned.get(foodId);
    if (!food) {
      if (missing.has(foodId)) gone.push(key);
      continue;
    }
    const mapped = mapFatSecretFood(food, servingId);
    // FatSecret has the food but no longer this serving of it.
    if (mapped && deviceFoodKey(mapped) === key) foods.set(key, mapped);
    else gone.push(key);
  }
  return { configured: true, foods, gone };
}

/** A USDA search result with its household portion, when the result has no serving label yet. */
export async function withUsdaPortion(food: Food): Promise<Food> {
  if (food.source !== 'usda' || !food.fdc_id || food.serving_label) return food;
  const portion = selectPortionFromDetail(await fetchUsdaFoodDetailSecure(food.fdc_id));
  return portion ? applyPortion(food, portion) : food;
}
