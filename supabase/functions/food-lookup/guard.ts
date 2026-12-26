// Per-account lookup limits, the shared Open Food Facts limit and the barcode
// answer cache for food-lookup. Kept free of Deno and network imports so tests
// can run it (index.ts wires in the database).
import { usdaCalories } from './usda.ts';

export interface LookupStore {
  /** Counts one lookup for the account; false once its minute or day limit is spent. */
  claimLookup(userId: string): Promise<boolean>;
  /** Counts one Open Food Facts call for everyone; false once this minute's share is spent. */
  claimOpenFoodFacts(): Promise<boolean>;
  /** A cached answer that has not expired, or null. */
  cacheGet(key: string): Promise<unknown | null>;
  /** Optional batch lookup for multiple cache keys in one query. */
  cacheGetMany?(keys: readonly string[]): Promise<Map<string, unknown>>;
  cachePut(key: string, payload: unknown, ttlSeconds: number): Promise<void>;
}

/** A product's answer barely changes in a day; an unknown barcode may be added sooner. */
export const CACHE_SECONDS = { found: 24 * 60 * 60, missing: 60 * 60 } as const;

export const LOOKUP_LIMITED = {
  code: 'lookup_limited',
  error: 'Too many food lookups for now. Wait a minute, or enter the food yourself.',
} as const;
export const PROVIDER_BUSY = {
  code: 'provider_busy',
  error: 'This food database is busy. Try again in a minute.',
} as const;

export type ProviderAnswer =
  /** A product, or the provider's clear "no such product": both cacheable. */
  | { kind: 'found' | 'missing'; payload: unknown }
  /** Anything else is answered once and never cached. */
  | { kind: 'error'; status: number; payload: unknown };

export interface CacheAnswerOptions {
  /** Pre-fetched batch cache result (avoids a follow-up cacheGet roundtrip). */
  prefetched?: { hit: true; value: unknown } | { hit: false };
  /** Offloads cachePut so the HTTP response does not block on cache writes. */
  waitUntil?: (work: Promise<unknown>) => void;
}

/** Schedules non-critical background work on EdgeRuntime.waitUntil when available. */
export function scheduleWaitUntil(
  work: Promise<unknown>,
  waitUntil?: (work: Promise<unknown>) => void,
): boolean {
  if (typeof waitUntil === 'function') {
    waitUntil(work);
    return true;
  }
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (promise: Promise<unknown>) => void } }).EdgeRuntime;
  if (typeof runtime !== 'undefined' && typeof runtime.waitUntil === 'function') {
    runtime.waitUntil(work);
    return true;
  }
  return false;
}

/**
 * The answer for one barcode from one provider: from the cache when it holds
 * one, otherwise fetched (after `beforeFetch`, which may refuse) and cached.
 * A cache that cannot be read or written is skipped, never fatal.
 */
export async function cachedBarcodeAnswer(
  store: LookupStore,
  key: string,
  fetchAnswer: () => Promise<ProviderAnswer>,
  beforeFetch: () => Promise<boolean> = async () => true,
  options?: CacheAnswerOptions,
): Promise<{ status: number; payload: unknown; cached: boolean }> {
  const hit = options?.prefetched !== undefined
    ? (options.prefetched.hit ? options.prefetched.value : null)
    : await store.cacheGet(key).catch(() => null);
  if (hit !== null && hit !== undefined) return { status: 200, payload: hit, cached: true };
  if (!await beforeFetch()) return { status: 429, payload: { ...PROVIDER_BUSY }, cached: false };
  const answer = await fetchAnswer();
  if (answer.kind === 'error') return { status: answer.status, payload: answer.payload, cached: false };
  const write = store.cachePut(key, answer.payload, CACHE_SECONDS[answer.kind]).catch(() => {});
  if (!scheduleWaitUntil(write, options?.waitUntil)) await write;
  return { status: 200, payload: answer.payload, cached: false };
}

/* ── Composite barcode resolution helpers (pure, zero Deno/network globals) ── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNonNegative(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function validGtinDigits(digits: string): boolean {
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  const check = Number(digits.at(-1));
  let sum = 0;
  for (let index = digits.length - 2, position = 0; index >= 0; index -= 1, position += 1) {
    sum += Number(digits[index]) * (position % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === check;
}

function expandUpce(digits: string): string | null {
  if (digits.length !== 8 || !['0', '1'].includes(digits[0])) return null;
  const payload = digits.slice(1, 7);
  const compression = payload[5];
  let expandedBody: string;
  if (['0', '1', '2'].includes(compression)) {
    expandedBody = `${digits[0]}${payload.slice(0, 2)}${compression}0000${payload.slice(2, 5)}`;
  } else if (compression === '3') {
    expandedBody = `${digits[0]}${payload.slice(0, 3)}00000${payload.slice(3, 5)}`;
  } else if (compression === '4') {
    expandedBody = `${digits[0]}${payload.slice(0, 4)}00000${payload[4]}`;
  } else {
    expandedBody = `${digits[0]}${payload.slice(0, 5)}0000${compression}`;
  }
  const expanded = `${expandedBody}${digits[7]}`;
  return validGtinDigits(expanded) ? expanded : null;
}

function equivalentBarcodeCandidates(raw: string): Set<string> {
  const digits = raw.replace(/\D/g, '');
  const candidates = new Set<string>();
  if (validGtinDigits(digits)) candidates.add(digits);
  const expanded = expandUpce(digits);
  if (expanded) candidates.add(expanded);
  for (const candidate of [...candidates]) {
    if (candidate.length === 12) {
      candidates.add(`0${candidate}`);
      candidates.add(`00${candidate}`);
    } else if (candidate.length === 13 && candidate.startsWith('0')) {
      candidates.add(candidate.slice(1));
      candidates.add(`0${candidate}`);
    } else if (candidate.length === 14) {
      if (candidate.startsWith('00')) candidates.add(candidate.slice(2));
      if (candidate.startsWith('0')) candidates.add(candidate.slice(1));
    }
  }
  return candidates;
}

/** The app needs both a matching GTIN and a usable energy value. */
export function usdaHasExactBarcodeMatch(
  payload: unknown,
  rawBarcode: string,
  normalizedBarcode = rawBarcode,
): boolean {
  if (!isRecord(payload) || !Array.isArray(payload.foods) || payload.foods.length === 0) return false;
  const target = new Set<string>([
    ...equivalentBarcodeCandidates(rawBarcode),
    ...equivalentBarcodeCandidates(normalizedBarcode),
  ]);
  if (target.size === 0) return false;
  return payload.foods.some((food) => {
    if (!isRecord(food) || typeof food.gtinUpc !== 'string' || !food.gtinUpc) return false;
    for (const candidate of equivalentBarcodeCandidates(food.gtinUpc)) {
      if (target.has(candidate)) return usdaCalories(food.foodNutrients) !== null;
    }
    return false;
  });
}

/** Matches src/lib/fatSecret.ts mapFatSecretFood usability requirements. */
export function hasUsableFatSecretFood(food: unknown): food is Record<string, unknown> {
  if (!isRecord(food)) return false;
  const foodId = String(food.food_id ?? '').trim();
  const foodName = typeof food.food_name === 'string' ? food.food_name.trim() : '';
  if (!foodId || !foodName) return false;
  const rawServing = isRecord(food.servings) ? food.servings.serving : null;
  const servings = Array.isArray(rawServing) ? rawServing : rawServing ? [rawServing] : [];
  return servings.some((serving) => {
    if (!isRecord(serving)) return false;
    const servingId = String(serving.serving_id ?? '').trim();
    if (!servingId) return false;
    return [serving.calories, serving.carbohydrate, serving.protein, serving.fat]
      .every((value) => finiteNonNegative(value) !== null);
  });
}

function openFoodFactsHasProduct(payload: unknown): boolean {
  return isRecord(payload) && payload.status === 1 && isRecord(payload.product);
}

export type CompositeBarcodeResponse =
  | { resolved: true; provider: 'fatsecret'; configured: true; food: Record<string, unknown> }
  | { resolved: true; provider: 'usda'; payload: unknown }
  | { resolved: true; provider: 'open_food_facts'; payload: unknown }
  | { resolved: true; provider: null };

export interface CompositeBarcodeDeps {
  store: LookupStore;
  rawBarcode: string;
  normalizedBarcode: string;
  gtin13: string | null;
  /** True only when FATSECRET_ENABLED === '1' AND body.keeps === 'device'. */
  fatSecretEnabled: boolean;
  usdaEnabled: boolean;
  fetchFatSecretId: () => Promise<ProviderAnswer>;
  /** Always fetched live from FatSecret; food details are never cached server-side. */
  fetchFatSecretFood: (foodId: string) => Promise<Record<string, unknown> | null>;
  fetchUsda: () => Promise<ProviderAnswer>;
  fetchOpenFoodFacts: () => Promise<ProviderAnswer>;
  waitUntil?: (work: Promise<unknown>) => void;
}

/**
 * Resolves a barcode across providers in fixed priority (FatSecret -> USDA ->
 * Open Food Facts) with a single batch cache lookup. Queries FatSecret (if
 * enabled) and USDA concurrently, and ONLY queries Open Food Facts when both
 * higher-priority sources miss — protecting the shared OFF rate limit.
 *
 * FatSecret's `keeps: 'device'` non-caching rule is strictly preserved: only
 * the barcode-to-food-ID mapping (`fatsecret-id:<gtin>`) is ever cached; food
 * details are always fetched live and never written to the cache.
 */
export async function resolveCompositeBarcode(deps: CompositeBarcodeDeps): Promise<CompositeBarcodeResponse> {
  const fatSecretKey = deps.fatSecretEnabled && deps.gtin13 ? `fatsecret-id:${deps.gtin13}` : null;
  const usdaKey = deps.usdaEnabled ? `usda:${deps.normalizedBarcode}` : null;
  const offKey = `open_food_facts:${deps.normalizedBarcode}`;

  const cacheKeys = [fatSecretKey, usdaKey, offKey].filter((key): key is string => key !== null);
  let batchCache: Map<string, unknown> | null | undefined;
  if (typeof deps.store.cacheGetMany === 'function') {
    batchCache = await deps.store.cacheGetMany(cacheKeys).catch(() => null);
  }

  const prefetchedFor = (key: string): CacheAnswerOptions['prefetched'] => {
    if (batchCache === undefined) return undefined;
    if (batchCache === null) return { hit: false };
    return batchCache.has(key) ? { hit: true, value: batchCache.get(key) } : { hit: false };
  };

  const runFatSecret = async (): Promise<Record<string, unknown> | null> => {
    if (!fatSecretKey) return null;
    const idAnswer = await cachedBarcodeAnswer(
      deps.store,
      fatSecretKey,
      deps.fetchFatSecretId,
      undefined,
      { prefetched: prefetchedFor(fatSecretKey), waitUntil: deps.waitUntil },
    );
    if (idAnswer.status !== 200) return null;
    const foodId = String((idAnswer.payload as { food_id?: unknown } | null)?.food_id ?? '');
    if (!/^\d{1,20}$/.test(foodId)) return null;
    const food = await deps.fetchFatSecretFood(foodId).catch(() => null);
    return hasUsableFatSecretFood(food) ? food : null;
  };

  const runUsda = async (): Promise<unknown | null> => {
    if (!usdaKey) return null;
    const usdaAnswer = await cachedBarcodeAnswer(
      deps.store,
      usdaKey,
      deps.fetchUsda,
      undefined,
      { prefetched: prefetchedFor(usdaKey), waitUntil: deps.waitUntil },
    );
    if (usdaAnswer.status !== 200) return null;
    return usdaHasExactBarcodeMatch(usdaAnswer.payload, deps.rawBarcode, deps.normalizedBarcode)
      ? usdaAnswer.payload
      : null;
  };

  const fatSecretPending = fatSecretKey ? runFatSecret().catch(() => null) : Promise.resolve(null);
  const usdaPending = usdaKey ? runUsda().catch(() => null) : Promise.resolve(null);

  const fatSecretFood = await fatSecretPending;
  if (fatSecretFood) {
    // Allow an in-flight USDA lookup/cache write to settle cleanly without blocking.
    scheduleWaitUntil(usdaPending, deps.waitUntil);
    return { resolved: true, provider: 'fatsecret', configured: true, food: fatSecretFood };
  }

  const usdaPayload = await usdaPending;
  if (usdaPayload) {
    return { resolved: true, provider: 'usda', payload: usdaPayload };
  }

  // Only query Open Food Facts when both higher-priority providers missed.
  const offAnswer = await cachedBarcodeAnswer(
    deps.store,
    offKey,
    deps.fetchOpenFoodFacts,
    () => deps.store.claimOpenFoodFacts().catch(() => false),
    { prefetched: prefetchedFor(offKey), waitUntil: deps.waitUntil },
  );
  if (offAnswer.status === 200 && openFoodFactsHasProduct(offAnswer.payload)) {
    return { resolved: true, provider: 'open_food_facts', payload: offAnswer.payload };
  }

  return { resolved: true, provider: null };
}
