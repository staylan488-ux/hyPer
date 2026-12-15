// Authenticated USDA FoodData Central proxy. The USDA key remains in Edge
// Function secrets and is never shipped in the browser bundle.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { approvalRefusal } from '../_shared/approval.ts';
import { jsonResponse, optionsResponse, requireRequestUser } from '../_shared/http.ts';
import {
  LOOKUP_LIMITED,
  cachedBarcodeAnswer,
  resolveCompositeBarcode,
  scheduleWaitUntil,
  usdaHasExactBarcodeMatch,
  type LookupStore,
  type ProviderAnswer,
} from './guard.ts';
import {
  extraLookupClaims,
  fatSecretBarcodeId,
  fatSecretError,
  fatSecretFoodAnswer,
  fatSecretFoodParams,
  fatSecretFoods,
  fatSecretSearchFoods,
  fatSecretSearchParams,
  parseFoodIds,
} from './fatsecret.ts';
import { usdaSearchRequest } from './usda.ts';

// `keeps: 'device'` is how a build says it keeps a FatSecret food's name and
// numbers on the phone and only its IDs on the server (src/lib/deviceFoods.ts).
type KeepsOnDevice = { keeps?: string };
type FoodLookupRequest =
  | { action: 'search'; query?: string }
  | { action: 'barcode'; barcode?: string }
  | { action: 'open-food-facts-barcode'; barcode?: string }
  | ({ action: 'resolve-barcode'; barcode?: string } & KeepsOnDevice)
  | ({ action: 'fatsecret-barcode'; barcode?: string } & KeepsOnDevice)
  | ({ action: 'fatsecret-search'; query?: string } & KeepsOnDevice)
  | ({ action: 'fatsecret-foods'; ids?: string } & KeepsOnDevice)
  | { action: 'detail'; fdcId?: string };

// A slow provider must degrade to the next one rather than stalling the scan.
const PROVIDER_TIMEOUT_MS = 5_000;

// FatSecret OAuth2 client-credentials token, cached per function instance. The
// client id/secret stay in Edge Function secrets and are never shipped to the
// app. NOTE: FatSecret only issues tokens to the addresses listed for the key
// in its developer console, and Edge Function egress addresses are dynamic:
// the key must allow them (Premier keys take address ranges), or the token
// request has to go through a host with a fixed address.
let fatSecretToken: { value: string; expiresAt: number } | null = null;

async function fatSecretAccessToken(): Promise<string | null> {
  const clientId = Deno.env.get('FATSECRET_CLIENT_ID') ?? '';
  const clientSecret = Deno.env.get('FATSECRET_CLIENT_SECRET') ?? '';
  if (!clientId || !clientSecret) return null;

  const now = Date.now();
  if (fatSecretToken && fatSecretToken.expiresAt > now + 60_000) return fatSecretToken.value;

  // With no scope named, FatSecret grants every scope the key has (brand
  // search needs "premier", the scanner "barcode").
  const scope = Deno.env.get('FATSECRET_SCOPE')?.trim();
  const response = await fetch('https://oauth.fatsecret.com/connect/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    },
    body: new URLSearchParams({ grant_type: 'client_credentials', ...(scope ? { scope } : {}) }),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!response.ok) {
    console.error('FatSecret token request failed:', response.status);
    return null;
  }
  const json = await response.json().catch(() => null) as { access_token?: string; expires_in?: number } | null;
  if (!json?.access_token) return null;
  fatSecretToken = { value: json.access_token, expiresAt: now + (Number(json.expires_in) || 86_400) * 1_000 };
  return fatSecretToken.value;
}

// FatSecret's barcode lookup expects a 13-digit GTIN; left-pad shorter codes.
function toGtin13(value: string): string | null {
  const digits = digitsOnly(value);
  if (digits.length < 8 || digits.length > 13) return null;
  return digits.padStart(13, '0');
}

async function fatSecretCall(token: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL('https://platform.fatsecret.com/rest/server.api');
  url.searchParams.set('format', 'json');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`FatSecret ${params.method} failed: ${response.status}`);
  return response.json();
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

function validGtin(value: string): boolean {
  const digits = digitsOnly(value);
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  const check = Number(digits.at(-1));
  let sum = 0;
  for (let index = digits.length - 2, position = 0; index >= 0; index -= 1, position += 1) {
    sum += Number(digits[index]) * (position % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === check;
}

function expandUpceToUpca(value: string): string | null {
  const digits = digitsOnly(value);
  if (digits.length !== 8 || !['0', '1'].includes(digits[0])) return null;

  const payload = digits.slice(1, 7);
  const compressionDigit = payload[5];
  let expandedBody: string;
  if (['0', '1', '2'].includes(compressionDigit)) {
    expandedBody = `${digits[0]}${payload.slice(0, 2)}${compressionDigit}0000${payload.slice(2, 5)}`;
  } else if (compressionDigit === '3') {
    expandedBody = `${digits[0]}${payload.slice(0, 3)}00000${payload.slice(3, 5)}`;
  } else if (compressionDigit === '4') {
    expandedBody = `${digits[0]}${payload.slice(0, 4)}00000${payload[4]}`;
  } else {
    expandedBody = `${digits[0]}${payload.slice(0, 5)}0000${compressionDigit}`;
  }

  const expanded = `${expandedBody}${digits[7]}`;
  return validGtin(expanded) ? expanded : null;
}

function normalizeFoodBarcode(value: string): string | null {
  const digits = digitsOnly(value);
  if (validGtin(digits)) return digits;
  return expandUpceToUpca(digits);
}

function fetchOpenFoodFactsBarcode(barcode: string): () => Promise<ProviderAnswer> {
  return async (): Promise<ProviderAnswer> => {
    const url = new URL(`https://world.openfoodfacts.org/api/v2/product/${barcode}.json`);
    url.searchParams.set('fields', 'code,status,product_name,generic_name,brands,serving_size,serving_quantity,serving_quantity_unit,nutrition_data_per,nutriments');
    try {
      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'hyPer/0.1 (https://github.com/staylan488-ux/hyPer)',
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      const payload = await response.json().catch(() => ({ error: 'Invalid Open Food Facts response' }));
      if (!response.ok) {
        // OFF v2 returns 404 with {status:0} for an unknown product — a clean
        // "not found", not an error. Pass it through so the client maps it to
        // null and reaches the create-a-product miss path.
        if (response.status === 404) return { kind: 'missing', payload: { status: 0 } };
        console.error('Open Food Facts lookup failed:', response.status);
        return { kind: 'error', status: 502, payload: { error: 'Open Food Facts lookup failed', status: response.status } };
      }
      return { kind: 'found', payload };
    } catch (error) {
      console.error('Open Food Facts lookup failed:', error instanceof Error ? error.message : error);
      return { kind: 'error', status: 502, payload: { error: 'Open Food Facts lookup failed' } };
    }
  };
}

function fetchUsdaBarcode(barcode: string, apiKey: string, rawBarcode = barcode): () => Promise<ProviderAnswer> {
  return async (): Promise<ProviderAnswer> => {
    const url = new URL('https://api.nal.usda.gov/fdc/v1/foods/search');
    url.searchParams.set('query', barcode);
    url.searchParams.set('pageSize', '50');
    url.searchParams.set('dataType', 'Branded');
    url.searchParams.set('api_key', apiKey);
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
      const payload = await response.json().catch(() => ({ error: 'Invalid USDA response' }));
      if (!response.ok) {
        console.error('USDA lookup failed:', response.status);
        return { kind: 'error', status: 502, payload: { error: 'USDA lookup failed', status: response.status } };
      }
      return {
        kind: usdaHasExactBarcodeMatch(payload, rawBarcode, barcode) ? 'found' : 'missing',
        payload,
      };
    } catch (error) {
      console.error('USDA lookup failed:', error instanceof Error ? error.message : error);
      return { kind: 'error', status: 502, payload: { error: 'USDA lookup failed' } };
    }
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return optionsResponse();
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  // Require a real signed-in user, not merely the public anon key (which is a
  // valid project JWT). Without this, anyone who extracts the shipped anon key
  // could drain the server-side USDA/FatSecret quotas. Matches the sibling
  // functions' auth gate.
  const userId = await requireRequestUser(req, (authHeader) =>
    createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    ),
  );
  if (!userId) return jsonResponse({ error: 'Unauthorized' }, 401);
  // Only approved accounts may spend the USDA/FatSecret/Open Food Facts quotas.
  const service = serviceClient();
  const refusal = await approvalRefusal(service, userId, 'Food search is temporarily unavailable.');
  if (refusal) return jsonResponse(refusal.body, refusal.status);

  const body = await req.json().catch(() => ({})) as FoodLookupRequest;

  // FATSECRET_ENABLED gates the provider so it can be switched off without
  // a redeploy if the key or quota lapses. Check BEFORE claiming user lookup
  // quota so disabled FatSecret never burns an account's lookup allowance.
  // A build that does not say it keeps FatSecret's details on the phone would
  // save them on the server, which FatSecret's terms forbid, so it is told the
  // provider is off too.
  const isFatSecretAction = body.action === 'fatsecret-barcode' || body.action === 'fatsecret-search' || body.action === 'fatsecret-foods';
  if (isFatSecretAction && (Deno.env.get('FATSECRET_ENABLED') !== '1' || body.keeps !== 'device')) {
    return jsonResponse({ configured: false });
  }

  // Each account's lookups per minute and per day (app_config). Fails closed.
  const store = lookupStore(service);
  let allowed = false;
  try { allowed = await store.claimLookup(userId); }
  catch { return jsonResponse({ error: 'Food search is temporarily unavailable.' }, 503); }
  if (!allowed) return jsonResponse(LOOKUP_LIMITED, 429);

  if (body.action === 'resolve-barcode') {
    const rawBarcode = body.barcode ?? '';
    const barcode = normalizeFoodBarcode(rawBarcode);
    if (!barcode) return jsonResponse({ error: 'Invalid barcode' }, 400);

    const gtin = toGtin13(barcode);
    const fatSecretEnabled = Deno.env.get('FATSECRET_ENABLED') === '1' && body.keeps === 'device';
    const usdaApiKey = Deno.env.get('USDA_API_KEY') ?? '';
    // Lazy FatSecret token fetch shared between find_id_for_barcode and food.get
    // within this request (avoided completely when FatSecret is off or a cached miss).
    let pendingToken: Promise<string | null> | null = null;
    const getFatSecretToken = () => {
      if (!pendingToken) pendingToken = fatSecretAccessToken().catch(() => null);
      return pendingToken;
    };

    const resolved = await resolveCompositeBarcode({
      store,
      rawBarcode,
      normalizedBarcode: barcode,
      gtin13: gtin,
      fatSecretEnabled,
      usdaEnabled: Boolean(usdaApiKey),
      fetchFatSecretId: async (): Promise<ProviderAnswer> => {
        const token = await getFatSecretToken();
        if (!token || !gtin) return { kind: 'error', status: 503, payload: { configured: false } };
        try {
          const found = fatSecretBarcodeId(await fatSecretCall(token, { method: 'food.find_id_for_barcode', barcode: gtin }));
          if (found.kind === 'error') {
            console.error('FatSecret find_id_for_barcode error:', found.code);
            return { kind: 'error', status: 502, payload: { error: 'FatSecret error' } };
          }
          return found.kind === 'found' ? { kind: 'found', payload: { food_id: found.foodId } } : { kind: 'missing', payload: { food_id: null } };
        } catch (error) {
          console.error('FatSecret barcode lookup failed:', error instanceof Error ? error.message : error);
          return { kind: 'error', status: 502, payload: { error: 'FatSecret lookup failed' } };
        }
      },
      fetchFatSecretFood: async (foodId) => {
        const token = await getFatSecretToken();
        if (!token) return null;
        const food = await fatSecretCall(token, fatSecretFoodParams(foodId)).then(fatSecretFoodAnswer, () => null);
        if (food?.kind === 'found') return food.food;
        if (food?.kind !== 'missing') {
          console.error('FatSecret food.get failed for a barcode:', food?.code ?? 'no answer');
        }
        return null;
      },
      fetchUsda: fetchUsdaBarcode(barcode, usdaApiKey, rawBarcode),
      fetchOpenFoodFacts: fetchOpenFoodFactsBarcode(barcode),
    });
    return jsonResponse(resolved);
  }

  if (body.action === 'open-food-facts-barcode') {
    const barcode = normalizeFoodBarcode(body.barcode ?? '');
    if (!barcode) return jsonResponse({ error: 'Invalid barcode' }, 400);

    // Every account's calls leave from the same functions, and Open Food Facts
    // allows 15 a minute per address: share a smaller allowance, and answer
    // from the cache when another person scanned the product recently.
    const answer = await cachedBarcodeAnswer(store, `open_food_facts:${barcode}`, fetchOpenFoodFactsBarcode(barcode), () => store.claimOpenFoodFacts().catch(() => false));
    return jsonResponse(answer.payload, answer.status);
  }

  if (isFatSecretAction) {
    const gtin = body.action === 'fatsecret-barcode' ? toGtin13(body.barcode ?? '') : null;
    if (body.action === 'fatsecret-barcode' && !gtin) return jsonResponse({ error: 'Invalid barcode' }, 400);
    const query = body.action === 'fatsecret-search' ? body.query?.trim() ?? '' : '';
    if (body.action === 'fatsecret-search' && (query.length < 2 || query.length > 120)) return jsonResponse({ error: 'Invalid search query' }, 400);
    const ids = body.action === 'fatsecret-foods' ? parseFoodIds(body.ids) : null;
    if (body.action === 'fatsecret-foods' && !ids) return jsonResponse({ error: 'Invalid food IDs' }, 400);

    // Not configured (no credentials, or a scope the key lacks): tell the
    // client to skip this provider rather than surface an error.
    const token = await fatSecretAccessToken().catch(() => null);
    if (!token) return jsonResponse({ configured: false });
    const getFood = (foodId: string) => fatSecretCall(token, fatSecretFoodParams(foodId));

    // Nothing FatSecret says about a food is cached or stored here: its terms
    // allow that for 24 hours at most, and the phone keeps what it needs.
    if (body.action === 'fatsecret-search') {
      try {
        const payload = await fatSecretCall(token, fatSecretSearchParams(query));
        const error = fatSecretError(payload);
        if (error) {
          console.error('FatSecret foods.search error:', error.code, error.message);
          return jsonResponse({ error: 'FatSecret search failed' }, 502);
        }
        return jsonResponse({ configured: true, foods: fatSecretSearchFoods(payload) });
      } catch (error) {
        console.error('FatSecret search failed:', error instanceof Error ? error.message : error);
        return jsonResponse({ error: 'FatSecret search failed' }, 502);
      }
    }

    if (body.action === 'fatsecret-foods') {
      // Each food is a FatSecret call of its own, so a long list counts as
      // several lookups against the account's limit.
      for (let extra = extraLookupClaims(ids?.length ?? 0); extra > 0; extra -= 1) {
        if (!await store.claimLookup(userId).catch(() => false)) return jsonResponse(LOOKUP_LIMITED, 429);
      }
      return jsonResponse({ configured: true, ...await fatSecretFoods(ids ?? [], getFood) });
    }

    // A barcode's food ID is an ID, which may be kept: cache that (and "no
    // such product"), and read the food itself from FatSecret every time.
    const answer = await cachedBarcodeAnswer(store, `fatsecret-id:${gtin}`, async (): Promise<ProviderAnswer> => {
      try {
        const found = fatSecretBarcodeId(await fatSecretCall(token, { method: 'food.find_id_for_barcode', barcode: gtin ?? '' }));
        // Surface FatSecret API-level errors (returned with HTTP 200) instead
        // of masking them as "not found".
        if (found.kind === 'error') {
          console.error('FatSecret find_id_for_barcode error:', found.code);
          return { kind: 'error', status: 502, payload: { error: 'FatSecret error' } };
        }
        return found.kind === 'found' ? { kind: 'found', payload: { food_id: found.foodId } } : { kind: 'missing', payload: { food_id: null } };
      } catch (error) {
        console.error('FatSecret barcode lookup failed:', error instanceof Error ? error.message : error);
        return { kind: 'error', status: 502, payload: { error: 'FatSecret lookup failed' } };
      }
    });
    if (answer.status !== 200) return jsonResponse(answer.payload, answer.status);
    const foodId = String((answer.payload as { food_id?: unknown } | null)?.food_id ?? '');
    if (!/^\d{1,20}$/.test(foodId)) return jsonResponse({ configured: true, food: null });
    // The app maps this food with mapFatSecretBarcodeFood.
    const food = await getFood(foodId).then(fatSecretFoodAnswer, () => null);
    // `configured: true` tells the app this function can also read the food
    // again by ID, which a food kept as IDs depends on.
    if (food?.kind === 'found') return jsonResponse({ configured: true, food: food.food });
    if (food?.kind === 'missing') return jsonResponse({ configured: true, food: null });
    console.error('FatSecret food.get failed for a barcode:', food?.code ?? 'no answer');
    return jsonResponse({ error: 'FatSecret lookup failed' }, 502);
  }

  const apiKey = Deno.env.get('USDA_API_KEY') ?? '';
  if (!apiKey) return jsonResponse({ error: 'food-lookup is not configured' }, 500);

  if (body.action === 'barcode') {
    const rawBarcode = body.barcode ?? '';
    const barcode = normalizeFoodBarcode(rawBarcode);
    if (!barcode) return jsonResponse({ error: 'Invalid barcode' }, 400);
    const answer = await cachedBarcodeAnswer(store, `usda:${barcode}`, fetchUsdaBarcode(barcode, apiKey, rawBarcode));
    return jsonResponse(answer.payload, answer.status);
  }

  let url: URL;
  let init: RequestInit = { headers: { Accept: 'application/json' } };
  if (body.action === 'search') {
    const query = body.query?.trim() ?? '';
    if (query.length < 2 || query.length > 120) return jsonResponse({ error: 'Invalid search query' }, 400);
    // A POST, not the GET the other lookups use: see usdaSearchRequest.
    ({ url, init } = usdaSearchRequest(query));
  } else if (body.action === 'detail') {
    const fdcId = digitsOnly(body.fdcId ?? '');
    if (!fdcId) return jsonResponse({ error: 'Invalid FDC ID' }, 400);
    url = new URL(`https://api.nal.usda.gov/fdc/v1/food/${fdcId}`);
  } else {
    return jsonResponse({ error: 'Unknown action' }, 400);
  }

  url.searchParams.set('api_key', apiKey);
  const fetchUsda = async (): Promise<ProviderAnswer> => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
    const payload = await response.json().catch(() => ({ error: 'Invalid USDA response' }));
    if (!response.ok) {
      console.error('USDA lookup failed:', response.status);
      return { kind: 'error', status: 502, payload: { error: 'USDA lookup failed', status: response.status } };
    }
    return { kind: 'found', payload };
  };
  try {
    const result = await fetchUsda();
    return jsonResponse(result.payload, result.kind === 'error' ? result.status : 200);
  } catch (error) {
    console.error('USDA lookup failed:', error instanceof Error ? error.message : error);
    return jsonResponse({ error: 'USDA lookup failed' }, 502);
  }
});

function serviceClient() {
  return createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
}

/** The database side of the limits and the cache (service role only). */
function lookupStore(service: ReturnType<typeof serviceClient>): LookupStore {
  return {
    async claimLookup(userId) {
      const { data, error } = await service.rpc('claim_food_lookup', { p_user_id: userId });
      if (error || typeof data !== 'boolean') throw new Error('Lookup limit unavailable');
      return data;
    },
    async claimOpenFoodFacts() {
      const { data, error } = await service.rpc('claim_open_food_facts_call');
      if (error || typeof data !== 'boolean') throw new Error('Lookup limit unavailable');
      return data;
    },
    async cacheGet(key) {
      const { data, error } = await service.from('food_lookup_cache').select('payload')
        .eq('cache_key', key).gt('expires_at', new Date().toISOString()).maybeSingle();
      if (error) throw new Error('Cache unavailable');
      return (data as { payload?: unknown } | null)?.payload ?? null;
    },
    async cacheGetMany(keys) {
      const unique = [...new Set(keys.filter(Boolean))];
      const result = new Map<string, unknown>();
      if (unique.length === 0) return result;
      const { data, error } = await service.from('food_lookup_cache').select('cache_key, payload')
        .in('cache_key', unique).gt('expires_at', new Date().toISOString());
      if (error) throw new Error('Cache unavailable');
      for (const row of (data ?? []) as Array<{ cache_key?: unknown; payload?: unknown }>) {
        if (typeof row.cache_key === 'string' && row.payload !== null && row.payload !== undefined) {
          result.set(row.cache_key, row.payload);
        }
      }
      return result;
    },
    async cachePut(key, payload, ttlSeconds) {
      const { error } = await service.from('food_lookup_cache').upsert({
        cache_key: key, payload, expires_at: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      });
      if (error) throw new Error('Cache not saved');
      // Clear out old answers now and then; nothing reads them after they expire.
      if (Math.random() < 0.01) {
        const prune = Promise.resolve(
          service.from('food_lookup_cache').delete().lt('expires_at', new Date().toISOString()),
        ).catch(() => {});
        if (!scheduleWaitUntil(prune)) await prune;
      }
    },
  };
}
