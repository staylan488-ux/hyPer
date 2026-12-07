// Pure FatSecret food.get.v6 parsing, serving mapping, and live per-request
// resolution helpers shared by Edge Functions (such as mcp).
//
// FatSecret's API terms (docs/fatsecret.md): raw nutritional data must not be
// stored on hyPer's servers for more than 24 hours. Nothing returned by
// FatSecret here is cached or written to Postgres — only the OAuth2 bearer
// token is reused per isolate, and food details live solely for the single
// in-flight response. Kept free of Deno globals so Vitest can test it directly.

export const FATSECRET_TOKEN_URL = 'https://oauth.fatsecret.com/connect/token';
export const FATSECRET_API_URL = 'https://platform.fatsecret.com/rest/server.api';
export const FATSECRET_FOODS_PER_REQUEST = 20;
export const FATSECRET_FOODS_AT_ONCE = 5;
export const FATSECRET_ATTRIBUTION = 'Powered by fatsecret Platform API';

const NO_SUCH_ID = 106;
const FATSECRET_EXTERNAL_ID_PATTERN = /^(\d{1,20}):(\d{1,20})$/;
const DEFAULT_TIMEOUT_MS = 5_000;

export interface FatSecretServing {
  serving_id?: string | number;
  serving_description?: string;
  metric_serving_amount?: string | number;
  metric_serving_unit?: string;
  measurement_description?: string;
  is_default?: string | number;
  calories?: string | number;
  carbohydrate?: string | number;
  protein?: string | number;
  fat?: string | number;
}

export interface FatSecretFoodPayload {
  food_id?: string | number;
  food_name?: string;
  brand_name?: string;
  food_type?: string;
  servings?: {
    serving?: FatSecretServing | FatSecretServing[];
  };
}

export interface HydratedFatSecretServing {
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: number;
  serving_unit: string;
}

export type FatSecretFoodAnswer =
  | { kind: 'found'; food: FatSecretFoodPayload }
  | { kind: 'missing' }
  | { kind: 'error'; code: number };

const FOOD_FIELDS = ['food_id', 'food_name', 'brand_name', 'food_type'] as const;
const SERVING_FIELDS = [
  'serving_id', 'serving_description', 'metric_serving_amount', 'metric_serving_unit',
  'measurement_description', 'is_default', 'calories', 'carbohydrate', 'protein', 'fat',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

function pickPrimitiveFields(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' || typeof value === 'number') result[key] = value;
  }
  return result;
}

function finiteNonNegative(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function roundMacro(value: number): number {
  return Math.round(value * 10) / 10;
}

function servingList(food: FatSecretFoodPayload): FatSecretServing[] {
  const value = food.servings?.serving;
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function hasCompleteMacros(serving: FatSecretServing): boolean {
  return [serving.calories, serving.carbohydrate, serving.protein, serving.fat]
    .every((value) => finiteNonNegative(value) !== null);
}

function selectDefaultServing(food: FatSecretFoodPayload): FatSecretServing | null {
  const valid = servingList(food).filter(hasCompleteMacros);
  if (valid.length === 0) return null;

  const defaultServing = valid.find((serving) => String(serving.is_default ?? '') === '1');
  if (defaultServing) return defaultServing;

  return valid.find((serving) => (
    serving.measurement_description?.trim().toLowerCase() === 'serving'
    || !/^100\s*g(?:rams?)?$/i.test(serving.serving_description?.trim() || '')
  )) || valid[0];
}

function servingBasis(serving: FatSecretServing): { size: number; unit: string } {
  const amount = finiteNonNegative(serving.metric_serving_amount);
  const rawUnit = serving.metric_serving_unit?.trim().toLowerCase();
  const unit = rawUnit && ['g', 'ml', 'oz'].includes(rawUnit) ? rawUnit : null;
  const size = amount !== null && amount > 0 && unit ? amount : 1;
  return { size, unit: unit || 'serving' };
}

/** Parses "<foodId>:<servingId>" stored on FatSecret food stubs, or null. */
export function parseFatSecretExternalId(
  externalId: string | null | undefined,
): { foodId: string; servingId: string } | null {
  if (typeof externalId !== 'string') return null;
  const match = FATSECRET_EXTERNAL_ID_PATTERN.exec(externalId.trim());
  if (!match) return null;
  return { foodId: match[1], servingId: match[2] };
}

/** Parameters for FatSecret's `food.get.v6` lookup by numeric food ID. */
export function fatSecretFoodParams(foodId: string): Record<string, string> {
  return { method: 'food.get.v6', food_id: foodId, flag_default_serving: 'true' };
}

/** Cuts a raw FatSecret food payload down to the fields hyPer reads. */
export function trimFatSecretFood(food: unknown): FatSecretFoodPayload | null {
  if (!isRecord(food) || (typeof food.food_id !== 'string' && typeof food.food_id !== 'number')) return null;
  const servings = isRecord(food.servings) ? asList(food.servings.serving) : [];
  return {
    ...pickPrimitiveFields(food, FOOD_FIELDS),
    servings: {
      serving: servings.filter(isRecord).map((serving) => pickPrimitiveFields(serving, SERVING_FIELDS) as FatSecretServing),
    },
  } as FatSecretFoodPayload;
}

/** Extracts a FatSecret API-level error embedded in an HTTP 200 payload. */
export function fatSecretError(payload: unknown): { code: number; message: string } | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return { code: Number(payload.error.code) || 0, message: String(payload.error.message ?? '') };
}

/** Interprets one `food.get.v6` response payload. */
export function fatSecretFoodAnswer(payload: unknown): FatSecretFoodAnswer {
  const error = fatSecretError(payload);
  if (error) return error.code === NO_SUCH_ID ? { kind: 'missing' } : { kind: 'error', code: error.code };
  const food = trimFatSecretFood(isRecord(payload) ? payload.food : null);
  return food ? { kind: 'found', food } : { kind: 'error', code: 0 };
}

/**
 * Maps a FatSecret food payload and serving ID to hyPer's exact name, serving
 * basis, and rounded macros — mirroring `mapFatSecretFood` in src/lib/fatSecret.ts.
 */
export function mapFatSecretFoodServing(
  food: FatSecretFoodPayload | null | undefined,
  servingId?: string,
): HydratedFatSecretServing | null {
  const foodId = String(food?.food_id ?? '').trim();
  const foodName = food?.food_name?.trim();
  if (!food || !foodId || !foodName) return null;

  const serving = servingId === undefined
    ? selectDefaultServing(food)
    : servingList(food)
      .filter(hasCompleteMacros)
      .find((candidate) => String(candidate.serving_id ?? '').trim() === servingId) ?? null;
  if (!serving) return null;

  const calories = finiteNonNegative(serving.calories);
  const protein = finiteNonNegative(serving.protein);
  const carbs = finiteNonNegative(serving.carbohydrate);
  const fat = finiteNonNegative(serving.fat);
  if (calories === null || protein === null || carbs === null || fat === null) return null;

  const brand = food.brand_name?.trim();
  const name = brand && !foodName.toLowerCase().includes(brand.toLowerCase())
    ? `${foodName} · ${brand}`
    : foodName;
  const basis = servingBasis(serving);

  return {
    name,
    calories: roundMacro(calories),
    protein: roundMacro(protein),
    carbs: roundMacro(carbs),
    fat: roundMacro(fat),
    serving_size: basis.size,
    serving_unit: basis.unit,
  };
}

export interface FatSecretClientConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  scope?: string;
}

export function fatSecretConfigFrom(get: (name: string) => string | undefined): FatSecretClientConfig {
  return {
    enabled: get('FATSECRET_ENABLED')?.trim() === '1',
    clientId: get('FATSECRET_CLIENT_ID')?.trim() ?? '',
    clientSecret: get('FATSECRET_CLIENT_SECRET')?.trim() ?? '',
    scope: get('FATSECRET_SCOPE')?.trim() || undefined,
  };
}

/**
 * Creates a live FatSecret `food.get.v6` batch resolver for per-request
 * hydration. Caches ONLY the OAuth2 bearer token in memory; food payloads are
 * never cached or stored.
 */
export function createFatSecretFoodResolver(options: {
  getConfig: () => FatSecretClientConfig;
  send?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  log?: (message: string, error?: unknown) => void;
}): (foodIds: readonly string[]) => Promise<Record<string, FatSecretFoodPayload>> {
  const send = options.send ?? fetch;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const log = options.log ?? (() => {});

  let cachedToken: { value: string; expiresAt: number } | null = null;
  let tokenInFlight: Promise<string | null> | null = null;

  async function requestAccessToken(config: FatSecretClientConfig, forceRefresh = false): Promise<string | null> {
    if (!config.enabled || !config.clientId || !config.clientSecret) return null;

    const currentMs = now();
    if (!forceRefresh && cachedToken && cachedToken.expiresAt > currentMs + 60_000) {
      return cachedToken.value;
    }
    if (!forceRefresh && tokenInFlight) return tokenInFlight;

    const task = (async (): Promise<string | null> => {
      try {
        const response = await send(FATSECRET_TOKEN_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`,
          },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            ...(config.scope ? { scope: config.scope } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          log(`fatsecret: token request failed (${response.status})`);
          return null;
        }
        const json = await response.json().catch(() => null) as { access_token?: string; expires_in?: number } | null;
        if (!json?.access_token) return null;
        const expiresInSec = Number(json.expires_in) || 86_400;
        cachedToken = { value: json.access_token, expiresAt: now() + expiresInSec * 1_000 };
        return cachedToken.value;
      } catch (error) {
        log('fatsecret: token request error', error);
        return null;
      } finally {
        tokenInFlight = null;
      }
    })();

    tokenInFlight = task;
    return task;
  }

  async function callFoodGet(token: string, foodId: string): Promise<{ status: number; payload: unknown }> {
    const url = new URL(FATSECRET_API_URL);
    url.searchParams.set('format', 'json');
    for (const [key, value] of Object.entries(fatSecretFoodParams(foodId))) {
      url.searchParams.set(key, value);
    }
    const response = await send(url.toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { status: response.status, payload: null };
    const payload = await response.json().catch(() => null);
    return { status: response.status, payload };
  }

  return async (rawIds: readonly string[]): Promise<Record<string, FatSecretFoodPayload>> => {
    const config = options.getConfig();
    if (!config.enabled || !config.clientId || !config.clientSecret) return {};

    const uniqueIds = [...new Set(rawIds.map((id) => id.trim()).filter((id) => /^\d{1,20}$/.test(id)))]
      .slice(0, FATSECRET_FOODS_PER_REQUEST);
    if (uniqueIds.length === 0) return {};

    const token = await requestAccessToken(config);
    if (!token) return {};

    const resolved: Record<string, FatSecretFoodPayload> = {};
    const queue = [...uniqueIds];
    let retriedAuth = false;

    const worker = async () => {
      for (let foodId = queue.shift(); foodId !== undefined; foodId = queue.shift()) {
        try {
          let result = await callFoodGet(cachedToken?.value ?? token, foodId);
          if (result.status === 401 && !retriedAuth) {
            retriedAuth = true;
            cachedToken = null;
            const refreshed = await requestAccessToken(config, true);
            if (refreshed) result = await callFoodGet(refreshed, foodId);
          }
          if (result.status !== 200 || !result.payload) continue;
          const answer = fatSecretFoodAnswer(result.payload);
          if (answer.kind === 'found') {
            resolved[foodId] = answer.food;
          }
        } catch (error) {
          log(`fatsecret: food.get.v6 failed for ${foodId}`, error);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(FATSECRET_FOODS_AT_ONCE, queue.length) }, worker));
    return resolved;
  };
}
