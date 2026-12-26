// hyPer MCP tools: nutrition summaries and profile, food search, saved-food and
// composed-meal creation and editing, food logging/editing/deleting, body-weight
// logging, reading workouts, activities and weekly set limits, and reading and
// changing programs (programs.ts).
// Pure TypeScript with strict input validation and zero Deno or network globals.

import {
  FATSECRET_ATTRIBUTION,
  FATSECRET_FOODS_PER_REQUEST,
  mapFatSecretFoodServing,
  parseFatSecretExternalId,
  type FatSecretFoodPayload,
  type HydratedFatSecretServing,
} from '../_shared/fatsecret.ts';
import { parseWorkoutNotes } from '../_shared/workoutNotes.ts';
import { ToolValidationError, asRecord, parseNonEmptyString, parseUuidArg } from './input.ts';
import { PROGRAM_CHANGES, changeProgram, formatProgram, newProgram } from './programs.ts';
import type {
  AgentActionRow,
  AgentActionToolName,
  AgentUndoPayload,
  AgentAccess,
  WeightReading,
  FatSecretFoodResolver,
  FoodPatch,
  FoodRow,
  MacroTargetRow,
  McpRepository,
  McpToolCallResult,
  McpToolDefinition,
  MealName,
  NamedMealLabel,
  NewFoodInsert,
  NewNutritionLogInsert,
  NutritionGroupRow,
  NutritionLogPatch,
  NutritionLogRow,
  NutritionProfileRow,
  ProgramDraft,
  WeightUnit,
} from './types.ts';

export const KG_PER_LB = 0.45359237;
export const DEVICE_ONLY_FOOD_NAME = 'Brand food';
export const MEAL_COMPOSITION_PREFIX = 'hyper:meal-composition:v1:';
export const DEFAULT_MACRO_TARGETS = {
  calories: 2000,
  protein: 150,
  carbs: 200,
  fat: 65,
} as const;

const MEAL_NAMES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
const NAMED_MEAL_ORDER: Record<NamedMealLabel, number> = {
  breakfast: 0,
  lunch: 1,
  dinner: 2,
};
const VALID_FOOD_SOURCES = [
  'custom',
  'usda',
  'fatsecret',
  'open_food_facts',
  'saved_meal',
  'manual_entry',
  'cronometer',
  'photo',
] as const;
const NON_EDITABLE_FOOD_SOURCES = new Set(['usda', 'fatsecret', 'open_food_facts']);
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/i;
const MAX_LOG_ITEMS = 25;
const MAX_INGREDIENTS = 50;
const MAX_DECODE_INGREDIENTS = 200;
// Matches public.foods foods_description_size CHECK for composed meals.
const MAX_COMPOSITION_LENGTH = 65_536;
// Matches src/lib/mealComposition.ts MAX_PAYLOAD_LENGTH so legacy rows still decode.
const MAX_DECODE_COMPOSITION_LENGTH = 1_000_000;
const MAX_TIMEZONE_LEN = 80;
const MAX_SERVINGS = 1000;
const MAX_CALORIES = 50_000;
const MAX_MACRO_GRAMS = 5_000;
const MAX_SERVING_SIZE = 100_000;
const MAX_FOOD_NAME_LEN = 300;
const MAX_SERVING_UNIT_LEN = 60;
const MAX_DESCRIPTION_LEN = 4000;
const MAX_SEARCH_QUERY_LEN = 120;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 20;
const RECENT_WEIGH_IN_LIMIT = 7;

export interface ToolContext {
  userId: string;
  clientId?: string | null;
  repo: McpRepository;
  access: AgentAccess;
  resolveFatSecretFoods?: FatSecretFoodResolver;
  now: () => Date;
  generateId: () => string;
  log?: (message: string, error?: unknown) => void;
}

const MAX_ACTION_SUMMARY_LEN = 300;

function trimSummary(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_ACTION_SUMMARY_LEN) return collapsed;
  return `${collapsed.slice(0, MAX_ACTION_SUMMARY_LEN - 1)}…`;
}

/**
 * Persists a best-effort audit row so the app can show Recent activity + 1-tap Undo.
 * Never fails the user's primary write if agent_actions has not been migrated yet.
 */
async function recordAgentAction(
  ctx: ToolContext,
  toolName: AgentActionToolName,
  summary: string,
  undoPayload: AgentUndoPayload,
): Promise<Pick<AgentActionRow, 'id'> | null> {
  if (typeof ctx.repo.insertAgentAction !== 'function') return null;
  try {
    return await ctx.repo.insertAgentAction({
      user_id: ctx.userId,
      client_id: ctx.clientId ?? null,
      tool_name: toolName,
      summary: trimSummary(summary),
      undo_payload: undoPayload,
    });
  } catch (error) {
    ctx.log?.(`mcp: failed to record agent_actions row for ${toolName}`, error);
    return null;
  }
}

/* ── Numeric, date & food helpers ──────────────────────────────────────── */

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function lbToKg(pounds: number): number {
  return roundTo(pounds * KG_PER_LB, 3);
}

export function kgToLb(kilograms: number): number {
  return roundTo(kilograms / KG_PER_LB, 2);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
  );
}

export function todayUtcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function isValidIanaTimezone(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_TIMEZONE_LEN) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function dateInTimezone(now: Date, timeZone: string): string {
  if (!isValidIanaTimezone(timeZone)) return todayUtcDate(now);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone.trim(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) return todayUtcDate(now);
  return `${year}-${month}-${day}`;
}

/** Use Fuel's named meal hours on the requested local day. Snacks default to noon. */
function localMealTime(date: string, meal: MealName, timeZone: string): string {
  const hour = meal === 'breakfast' ? '08' : meal === 'dinner' ? '18' : '12';
  const desired = Date.parse(`${date}T${hour}:00:00Z`);
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  // Correct the UTC guess by the difference on the local clock. Check again
  // because the first correction can cross a daylight-saving change.
  let instant = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const p = Object.fromEntries(clock.formatToParts(instant).map(({ type, value }) => [type, value]));
    const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    if (shown === desired) return new Date(instant).toISOString();
    instant += desired - shown;
  }
  throw new ToolValidationError('That meal time does not exist on this local date. Provide an explicit logged_at time.');
}

function parseTimezoneArg(value: unknown, field = 'timezone'): string {
  if (typeof value !== 'string') {
    throw new ToolValidationError(`${field} must be an IANA timezone string (e.g. "America/Los_Angeles").`);
  }
  const trimmed = value.trim();
  if (!isValidIanaTimezone(trimmed)) {
    throw new ToolValidationError(`${field} must be a valid IANA timezone (e.g. "America/Los_Angeles", "America/New_York", "UTC").`);
  }
  return trimmed;
}

async function resolveUserTimezone(ctx: ToolContext, explicitTz?: string, needsLocalTime = false): Promise<string> {
  let storedTz: string | null = null;
  if (typeof ctx.repo.getUserTimezone === 'function') {
    try {
      const found = await ctx.repo.getUserTimezone(ctx.userId);
      if (typeof found === 'string' && isValidIanaTimezone(found)) {
        storedTz = found.trim();
      }
    } catch (error) {
      ctx.log?.('mcp: failed to read profile timezone', error);
      if (!explicitTz && needsLocalTime) {
        throw new ToolValidationError('Could not read your time zone. Try again or specify a time zone before logging.');
      }
    }
  }

  if (explicitTz) {
    if (ctx.access.nutrition === 'edit' && explicitTz !== storedTz && typeof ctx.repo.updateUserTimezone === 'function') {
      try {
        await ctx.repo.updateUserTimezone(ctx.userId, explicitTz);
      } catch (error) {
        ctx.log?.('mcp: failed to persist profile timezone', error);
      }
    }
    return explicitTz;
  }

  return storedTz ?? 'UTC';
}

function parseDateArg(value: unknown, field: string, defaultDate: string): string {
  if (value === undefined) return defaultDate;
  if (typeof value !== 'string') {
    throw new ToolValidationError(`${field} must be a YYYY-MM-DD date string.`);
  }
  const trimmed = value.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new ToolValidationError(`${field} must be formatted as YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    throw new ToolValidationError(`${field} is not a valid calendar date.`);
  }
  return trimmed;
}

function parseIsoTimestampArgDetailed(
  value: unknown,
  field: string,
): { iso: string; offsetDate: string | null } {
  if (typeof value !== 'string') {
    throw new ToolValidationError(`${field} must be an ISO 8601 timestamp string (e.g. 2026-11-22T12:30:00Z).`);
  }
  const trimmed = value.trim();
  const match = ISO_TIMESTAMP_PATTERN.exec(trimmed);
  if (!match) {
    throw new ToolValidationError(`${field} must be a valid ISO 8601 timestamp with timezone offset or Z.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const tzPart = match[8];
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    throw new ToolValidationError(`${field} is not a valid ISO 8601 timestamp.`);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new ToolValidationError(`${field} is not a valid ISO 8601 timestamp.`);
  }
  const offsetDate = tzPart.toUpperCase() === 'Z' ? null : `${match[1]}-${match[2]}-${match[3]}`;
  return { iso: new Date(parsed).toISOString(), offsetDate };
}

function parseIsoTimestampArg(value: unknown, field: string): string {
  return parseIsoTimestampArgDetailed(value, field).iso;
}

function parseMealArg(value: unknown, field = 'meal'): MealName {
  if (typeof value !== 'string' || !(MEAL_NAMES as readonly string[]).includes(value)) {
    throw new ToolValidationError(`${field} must be one of: breakfast, lunch, dinner, snack.`);
  }
  return value as MealName;
}

function parsePositiveNumber(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ToolValidationError(`${field} must be a positive finite number.`);
  }
  if (value > max) {
    throw new ToolValidationError(`${field} must be at most ${max}.`);
  }
  return value;
}

function parseNonNegativeNumber(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ToolValidationError(`${field} must be a non-negative finite number.`);
  }
  if (value > max) {
    throw new ToolValidationError(`${field} must be at most ${max}.`);
  }
  return value;
}

function num(value: number | string | null | undefined, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeFoodName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Matches src/lib/deviceFoods.ts FATSECRET_ID: FatSecret food_id:serving_id pair. */
const FATSECRET_ID_PATTERN = /^\d{1,20}:\d{1,20}$/;

/**
 * Mirrors src/lib/deviceFoods.ts (isDeviceFoodStub): FatSecret rows stored on
 * the server carry only their numeric food:serving IDs, placeholder name
 * "Brand food", and zero macros because FatSecret's terms forbid storing their
 * nutrition values server-side.
 */
export function isDeviceOnlyFoodStub(
  food: Pick<FoodRow, 'name' | 'source' | 'external_source' | 'external_id'>,
): boolean {
  const provider = food.external_source ?? food.source;
  return (
    provider === 'fatsecret'
    && typeof food.external_id === 'string'
    && FATSECRET_ID_PATTERN.test(food.external_id)
    && food.name === DEVICE_ONLY_FOOD_NAME
  );
}

/* ── Composed meal encoding & decoding (matches src/lib/mealComposition.ts) ── */

interface EncodedMealFood {
  id: string;
  user_id: string | null;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: number;
  serving_unit: string;
  source: (typeof VALID_FOOD_SOURCES)[number];
  fdc_id: string | null;
  description?: string;
  external_source?: string;
  external_id?: string;
  serving_label?: string;
}

interface EncodedMealIngredient {
  id: string;
  food: EncodedMealFood;
  servings: number;
}

export interface McpMealIngredientOutput {
  food_id: string;
  name: string;
  servings: number;
  serving_size: number;
  serving_unit: string;
  calories_per_serving: number;
  protein_per_serving: number;
  carbs_per_serving: number;
  fat_per_serving: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  device_only_stub?: true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeFoodSource(source: string | null | undefined): (typeof VALID_FOOD_SOURCES)[number] {
  if (source && (VALID_FOOD_SOURCES as readonly string[]).includes(source)) {
    return source as (typeof VALID_FOOD_SOURCES)[number];
  }
  return 'manual_entry';
}

function parseRawMealComposition(description: string | null | undefined): EncodedMealIngredient[] | null {
  if (!description || !description.startsWith(MEAL_COMPOSITION_PREFIX) || description.length > MAX_DECODE_COMPOSITION_LENGTH) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(description.slice(MEAL_COMPOSITION_PREFIX.length));
    if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.ingredients)) return null;
    if (parsed.ingredients.length === 0 || parsed.ingredients.length > MAX_DECODE_INGREDIENTS) return null;

    const result: EncodedMealIngredient[] = [];
    const seenIds = new Set<string>();
    for (const rawItem of parsed.ingredients) {
      if (!isPlainRecord(rawItem)) return null;
      if (typeof rawItem.id !== 'string' || !rawItem.id || rawItem.id.length > 500 || seenIds.has(rawItem.id)) return null;
      if (typeof rawItem.servings !== 'number' || !Number.isFinite(rawItem.servings) || rawItem.servings <= 0) return null;
      if (!isPlainRecord(rawItem.food)) return null;
      const f = rawItem.food;
      if (
        typeof f.id !== 'string' || f.id.length > 500
        || typeof f.name !== 'string' || !f.name.trim() || f.name.length > 500
        || !(f.user_id === null || (typeof f.user_id === 'string' && f.user_id.length <= 500))
        || typeof f.calories !== 'number' || !Number.isFinite(f.calories) || f.calories < 0
        || typeof f.protein !== 'number' || !Number.isFinite(f.protein) || f.protein < 0
        || typeof f.carbs !== 'number' || !Number.isFinite(f.carbs) || f.carbs < 0
        || typeof f.fat !== 'number' || !Number.isFinite(f.fat) || f.fat < 0
        || typeof f.serving_size !== 'number' || !Number.isFinite(f.serving_size) || f.serving_size <= 0
        || typeof f.serving_unit !== 'string' || !f.serving_unit.trim() || f.serving_unit.length > 500
        || typeof f.source !== 'string' || !(VALID_FOOD_SOURCES as readonly string[]).includes(f.source)
        || !(f.fdc_id === null || (typeof f.fdc_id === 'string' && f.fdc_id.length <= 500))
      ) {
        return null;
      }
      for (const key of ['description', 'external_source', 'external_id', 'serving_label'] as const) {
        const value = f[key];
        const maxLen = key === 'description' ? 100_000 : 500;
        if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > maxLen)) {
          return null;
        }
      }
      if (
        !Number.isFinite(f.calories * rawItem.servings)
        || !Number.isFinite(f.protein * rawItem.servings)
        || !Number.isFinite(f.carbs * rawItem.servings)
        || !Number.isFinite(f.fat * rawItem.servings)
      ) {
        return null;
      }
      seenIds.add(rawItem.id);
      result.push({
        id: rawItem.id,
        servings: rawItem.servings,
        food: {
          id: f.id,
          user_id: f.user_id,
          name: f.name,
          calories: f.calories,
          protein: f.protein,
          carbs: f.carbs,
          fat: f.fat,
          serving_size: f.serving_size,
          serving_unit: f.serving_unit,
          source: f.source as (typeof VALID_FOOD_SOURCES)[number],
          fdc_id: f.fdc_id,
          ...(typeof f.description === 'string' ? { description: f.description } : {}),
          ...(typeof f.external_source === 'string' ? { external_source: f.external_source } : {}),
          ...(typeof f.external_id === 'string' ? { external_id: f.external_id } : {}),
          ...(typeof f.serving_label === 'string' ? { serving_label: f.serving_label } : {}),
        },
      });
    }
    const totals = result.reduce(
      (sum, item) => sum + (item.food.calories + item.food.protein + item.food.carbs + item.food.fat) * item.servings,
      0,
    );
    return Number.isFinite(totals) ? result : null;
  } catch {
    return null;
  }
}

export function decodeMealCompositionForMcp(
  description: string | null | undefined,
  resolvedServings?: ReadonlyMap<string, HydratedFatSecretServing>,
): McpMealIngredientOutput[] | null {
  const parsed = parseRawMealComposition(description);
  if (!parsed) return null;
  return parsed.map(({ food, servings }) => {
    const rawStub = isDeviceOnlyFoodStub(food);
    const parsedId = rawStub ? parseFatSecretExternalId(food.external_id) : null;
    const hydrated = parsedId ? resolvedServings?.get(`${parsedId.foodId}:${parsedId.servingId}`) ?? null : null;
    const unresolvedStub = rawStub && !hydrated;
    const roundedServings = roundTo(servings, 3);
    const name = hydrated ? hydrated.name : food.name;
    const servingSize = hydrated ? hydrated.serving_size : food.serving_size;
    const servingUnit = hydrated ? hydrated.serving_unit : food.serving_unit;
    const calSource = hydrated ? hydrated.calories : food.calories;
    const proSource = hydrated ? hydrated.protein : food.protein;
    const carbSource = hydrated ? hydrated.carbs : food.carbs;
    const fatSource = hydrated ? hydrated.fat : food.fat;
    const calPer = unresolvedStub ? 0 : roundTo(calSource, 1);
    const proPer = unresolvedStub ? 0 : roundTo(proSource, 1);
    const carbPer = unresolvedStub ? 0 : roundTo(carbSource, 1);
    const fatPer = unresolvedStub ? 0 : roundTo(fatSource, 1);
    return {
      food_id: food.id,
      name,
      servings: roundedServings,
      serving_size: roundTo(servingSize, 2),
      serving_unit: servingUnit.trim() || 'serving',
      calories_per_serving: calPer,
      protein_per_serving: proPer,
      carbs_per_serving: carbPer,
      fat_per_serving: fatPer,
      calories: unresolvedStub ? 0 : roundTo(calSource * servings, 1),
      protein: unresolvedStub ? 0 : roundTo(proSource * servings, 1),
      carbs: unresolvedStub ? 0 : roundTo(carbSource * servings, 1),
      fat: unresolvedStub ? 0 : roundTo(fatSource * servings, 1),
      ...(unresolvedStub ? { device_only_stub: true as const } : {}),
    };
  });
}

interface HydratedFoodsResult {
  byId: Map<string, FoodRow>;
  rawById: Map<string, FoodRow>;
  unresolvedStubIds: Set<string>;
  hydratedStubIds: Set<string>;
  resolvedServings: Map<string, HydratedFatSecretServing>;
  usedFatSecret: boolean;
}

/**
 * Resolves FatSecret device-only stubs live in memory for a single MCP
 * request. Nothing FatSecret returns is cached or persisted to Postgres.
 * Fails open to the original stub if FatSecret is disabled, times out, or
 * no longer carries the food/serving.
 */
async function hydrateFoodsForRead(
  rows: readonly FoodRow[],
  ctx: ToolContext,
): Promise<HydratedFoodsResult> {
  const byId = new Map<string, FoodRow>();
  const rawById = new Map<string, FoodRow>();
  const unresolvedStubIds = new Set<string>();
  const hydratedStubIds = new Set<string>();
  const resolvedServings = new Map<string, HydratedFatSecretServing>();

  const topLevelStubs: Array<{ row: FoodRow; foodId: string; servingId: string }> = [];
  const embeddedPairs: Array<{ foodId: string; servingId: string }> = [];
  const uniqueFatSecretFoodIds = new Set<string>();

  for (const row of rows) {
    byId.set(row.id, row);
    rawById.set(row.id, row);

    if (isDeviceOnlyFoodStub(row)) {
      unresolvedStubIds.add(row.id);
      const parsed = parseFatSecretExternalId(row.external_id);
      if (parsed) {
        topLevelStubs.push({ row, foodId: parsed.foodId, servingId: parsed.servingId });
        if (uniqueFatSecretFoodIds.size < FATSECRET_FOODS_PER_REQUEST) {
          uniqueFatSecretFoodIds.add(parsed.foodId);
        }
      }
      continue;
    }

    const ingredients = parseRawMealComposition(row.description);
    if (ingredients) {
      for (const part of ingredients) {
        if (!isDeviceOnlyFoodStub(part.food)) continue;
        const parsed = parseFatSecretExternalId(part.food.external_id);
        if (!parsed) continue;
        embeddedPairs.push(parsed);
        if (uniqueFatSecretFoodIds.size < FATSECRET_FOODS_PER_REQUEST) {
          uniqueFatSecretFoodIds.add(parsed.foodId);
        }
      }
    }
  }

  if (uniqueFatSecretFoodIds.size === 0 || !ctx.resolveFatSecretFoods) {
    return {
      byId,
      rawById,
      unresolvedStubIds,
      hydratedStubIds,
      resolvedServings,
      usedFatSecret: false,
    };
  }

  let payloads: Record<string, FatSecretFoodPayload> = {};
  try {
    payloads = await ctx.resolveFatSecretFoods([...uniqueFatSecretFoodIds]);
  } catch (error) {
    ctx.log?.('mcp: failed to hydrate FatSecret food stubs', error);
    return {
      byId,
      rawById,
      unresolvedStubIds,
      hydratedStubIds,
      resolvedServings,
      usedFatSecret: false,
    };
  }

  for (const stub of topLevelStubs) {
    const payload = payloads[stub.foodId];
    const mapped = mapFatSecretFoodServing(payload, stub.servingId);
    if (!mapped) continue;
    resolvedServings.set(`${stub.foodId}:${stub.servingId}`, mapped);
    byId.set(stub.row.id, {
      ...stub.row,
      name: mapped.name,
      calories: mapped.calories,
      protein: mapped.protein,
      carbs: mapped.carbs,
      fat: mapped.fat,
      serving_size: mapped.serving_size,
      serving_unit: mapped.serving_unit,
    });
    unresolvedStubIds.delete(stub.row.id);
    hydratedStubIds.add(stub.row.id);
  }

  for (const pair of embeddedPairs) {
    const key = `${pair.foodId}:${pair.servingId}`;
    if (resolvedServings.has(key)) continue;
    const mapped = mapFatSecretFoodServing(payloads[pair.foodId], pair.servingId);
    if (mapped) resolvedServings.set(key, mapped);
  }

  return {
    byId,
    rawById,
    unresolvedStubIds,
    hydratedStubIds,
    resolvedServings,
    usedFatSecret: hydratedStubIds.size > 0 || resolvedServings.size > 0,
  };
}

function encodeMealCompositionForMcp(ingredients: EncodedMealIngredient[]): string {
  const payload = MEAL_COMPOSITION_PREFIX + JSON.stringify({ version: 1, ingredients });
  if (payload.length > MAX_COMPOSITION_LENGTH) {
    throw new ToolValidationError('Meal contains too many ingredient details to save.');
  }
  return payload;
}

function formatFoodOutput(
  row: FoodRow,
  resolvedServings?: ReadonlyMap<string, HydratedFatSecretServing>,
) {
  const ingredients = decodeMealCompositionForMcp(row.description, resolvedServings);
  return {
    id: row.id,
    name: row.name,
    calories: roundTo(num(row.calories), 1),
    protein: roundTo(num(row.protein), 1),
    carbs: roundTo(num(row.carbs), 1),
    fat: roundTo(num(row.fat), 1),
    serving_size: roundTo(num(row.serving_size, 1), 2),
    serving_unit: row.serving_unit?.trim() || 'serving',
    source: row.source || 'custom',
    description: ingredients ? null : (row.description ?? null),
    ...(ingredients ? { is_composed_meal: true, ingredients } : {}),
  };
}

type ParsedIngredientInput =
  | { kind: 'existing'; foodId: string; servings: number }
  | {
      kind: 'inline';
      name: string;
      calories: number;
      protein: number;
      carbs: number;
      fat: number;
      servings: number;
      servingSize: number;
      servingUnit: string;
    };

const INGREDIENT_INLINE_FIELDS = [
  'name',
  'calories',
  'protein',
  'carbs',
  'fat',
  'serving_size',
  'serving_unit',
] as const;

function parseIngredientInputs(raw: unknown, prefix: string): ParsedIngredientInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ToolValidationError(`${prefix} must be a non-empty array of ingredients.`);
  }
  if (raw.length > MAX_INGREDIENTS) {
    throw new ToolValidationError(`${prefix} can contain at most ${MAX_INGREDIENTS} ingredients.`);
  }
  return raw.map((entry, index) => {
    const label = `${prefix}[${index}]`;
    const item = asRecord(entry, label);
    const hasFoodId = item.food_id !== undefined;
    const hasInline = INGREDIENT_INLINE_FIELDS.some((key) => item[key] !== undefined);
    if (hasFoodId && hasInline) {
      throw new ToolValidationError(`${label} cannot specify both food_id and inline ingredient fields.`);
    }
    const servings = item.servings === undefined
      ? 1
      : roundTo(parsePositiveNumber(item.servings, `${label}.servings`, MAX_SERVINGS), 3);
    if (servings <= 0) {
      throw new ToolValidationError(`${label}.servings must be greater than 0.`);
    }
    if (hasFoodId) {
      return { kind: 'existing', foodId: parseUuidArg(item.food_id, `${label}.food_id`), servings };
    }
    if (!hasInline) {
      throw new ToolValidationError(
        `${label} must provide either food_id or inline ingredient details (name, calories, protein, carbs, fat).`,
      );
    }
    const name = parseNonEmptyString(item.name, `${label}.name`, MAX_FOOD_NAME_LEN);
    const calories = roundTo(parseNonNegativeNumber(item.calories, `${label}.calories`, MAX_CALORIES), 1);
    const protein = roundTo(parseNonNegativeNumber(item.protein, `${label}.protein`, MAX_MACRO_GRAMS), 1);
    const carbs = roundTo(parseNonNegativeNumber(item.carbs, `${label}.carbs`, MAX_MACRO_GRAMS), 1);
    const fat = roundTo(parseNonNegativeNumber(item.fat, `${label}.fat`, MAX_MACRO_GRAMS), 1);
    const servingSize = item.serving_size === undefined
      ? 1
      : roundTo(parsePositiveNumber(item.serving_size, `${label}.serving_size`, MAX_SERVING_SIZE), 2);
    if (servingSize <= 0) {
      throw new ToolValidationError(`${label}.serving_size must be greater than 0.`);
    }
    const servingUnit = item.serving_unit === undefined
      ? 'serving'
      : parseNonEmptyString(item.serving_unit, `${label}.serving_unit`, MAX_SERVING_UNIT_LEN);
    return {
      kind: 'inline',
      name,
      calories,
      protein,
      carbs,
      fat,
      servings,
      servingSize,
      servingUnit,
    };
  });
}

async function resolveComposedMeal(
  parsedInputs: ParsedIngredientInput[],
  ctx: ToolContext,
  prefetchedFoods?: ReadonlyMap<string, FoodRow>,
): Promise<{
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  description: string;
}> {
  const missingIds: string[] = [];
  const seenMissing = new Set<string>();
  for (const item of parsedInputs) {
    if (item.kind !== 'existing') continue;
    if (prefetchedFoods?.has(item.foodId) || seenMissing.has(item.foodId)) continue;
    seenMissing.add(item.foodId);
    missingIds.push(item.foodId);
  }

  const fetchedById = new Map<string, FoodRow>(prefetchedFoods ?? []);
  if (missingIds.length > 0) {
    const fetched = await ctx.repo.getFoodsByIds(missingIds);
    for (const food of fetched) {
      fetchedById.set(food.id, food);
    }
  }

  const referencedFoods = new Map<string, FoodRow>();
  for (const item of parsedInputs) {
    if (item.kind !== 'existing' || referencedFoods.has(item.foodId)) continue;
    const found = fetchedById.get(item.foodId);
    if (!found) {
      throw new ToolValidationError(`Ingredient food not found or not accessible: ${item.foodId}`);
    }
    if (isDeviceOnlyFoodStub(found)) {
      throw new ToolValidationError(
        `Ingredient food ${item.foodId} is a device-only brand food whose details live only on the user's phone; pass inline macros instead.`,
      );
    }
    referencedFoods.set(item.foodId, found);
  }

  const encodedIngredients: EncodedMealIngredient[] = [];
  for (const item of parsedInputs) {
    if (item.kind === 'existing') {
      const food = referencedFoods.get(item.foodId) as FoodRow;
      const nested = parseRawMealComposition(food.description);
      if (nested) {
        // Mirror expandMealIngredients: flatten nested composed meals into scaled leaf ingredients.
        for (const part of nested) {
          encodedIngredients.push({
            id: ctx.generateId(),
            food: part.food,
            servings: Number((part.servings * item.servings).toFixed(6)),
          });
        }
      } else {
        encodedIngredients.push({
          id: ctx.generateId(),
          servings: item.servings,
          food: {
            id: food.id,
            user_id: food.user_id,
            name: food.name.trim(),
            calories: roundTo(num(food.calories), 1),
            protein: roundTo(num(food.protein), 1),
            carbs: roundTo(num(food.carbs), 1),
            fat: roundTo(num(food.fat), 1),
            serving_size: Math.max(0.01, roundTo(num(food.serving_size, 1), 2)),
            serving_unit: food.serving_unit?.trim() || 'serving',
            source: normalizeFoodSource(food.source),
            fdc_id: food.fdc_id ?? null,
            ...(food.external_source ? { external_source: food.external_source } : {}),
            ...(food.external_id ? { external_id: food.external_id } : {}),
          },
        });
      }
    } else {
      encodedIngredients.push({
        id: ctx.generateId(),
        servings: item.servings,
        food: {
          id: ctx.generateId(),
          user_id: ctx.userId,
          name: item.name,
          calories: item.calories,
          protein: item.protein,
          carbs: item.carbs,
          fat: item.fat,
          serving_size: item.servingSize,
          serving_unit: item.servingUnit,
          source: 'manual_entry',
          fdc_id: null,
        },
      });
    }
  }

  if (encodedIngredients.length > MAX_DECODE_INGREDIENTS) {
    throw new ToolValidationError(`Expanded meal cannot exceed ${MAX_DECODE_INGREDIENTS} ingredients.`);
  }

  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;
  for (const { food, servings } of encodedIngredients) {
    if (isDeviceOnlyFoodStub(food)) {
      throw new ToolValidationError(
        'A saved meal contains a device-only brand food. Log that meal directly or pass inline macros instead.',
      );
    }
    calories += food.calories * servings;
    protein += food.protein * servings;
    carbs += food.carbs * servings;
    fat += food.fat * servings;
  }

  return {
    calories: roundTo(calories, 1),
    protein: roundTo(protein, 1),
    carbs: roundTo(carbs, 1),
    fat: roundTo(fat, 1),
    description: encodeMealCompositionForMcp(encodedIngredients),
  };
}

function sortGroups(groups: readonly NutritionGroupRow[]): NutritionGroupRow[] {
  return [...groups].sort(
    (a, b) => a.sort_order - b.sort_order || (a.created_at ?? '').localeCompare(b.created_at ?? ''),
  );
}

export function groupTitle(group: NutritionGroupRow, allGroups: readonly NutritionGroupRow[]): string {
  if (group.label) {
    return group.label.charAt(0).toUpperCase() + group.label.slice(1);
  }
  const orderedSameKind = sortGroups(allGroups).filter((candidate) => candidate.kind === group.kind);
  const unnamedSameKind = orderedSameKind.filter((candidate) => !candidate.label);
  const ordinal = Math.max(1, orderedSameKind.findIndex((candidate) => candidate.id === group.id) + 1);
  const base = group.kind === 'snack' ? 'Snack' : 'Meal';
  return unnamedSameKind.length === 1 && ordinal === 1 ? base : `${base} ${ordinal}`;
}

export function legacyMealTypeForGroup(group: NutritionGroupRow | null): MealName | null {
  if (!group) return null;
  if (group.label) return group.label;
  return group.kind === 'snack' ? 'snack' : null;
}

export function normalizeGroupOrder(groups: readonly NutritionGroupRow[]): NutritionGroupRow[] {
  const ordered = sortGroups(groups);
  const namedMeals = ordered
    .filter((group): group is NutritionGroupRow & { label: NamedMealLabel } => group.label !== null)
    .sort((a, b) => NAMED_MEAL_ORDER[a.label] - NAMED_MEAL_ORDER[b.label]);
  let namedIndex = 0;

  return ordered.map((group, sortOrder) => ({
    ...(group.label ? namedMeals[namedIndex++] : group),
    sort_order: sortOrder,
  }));
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return code === '23505';
}

function isNamedMeal(meal: MealName): meal is NamedMealLabel {
  return meal === 'breakfast' || meal === 'lunch' || meal === 'dinner';
}

/**
 * Finds or creates the day's nutrition_groups row for a meal, preserving
 * Breakfast < Lunch < Dinner ordering and schema constraints (snack groups use
 * kind = 'snack' and label = null).
 */
async function resolveOrCreateGroup(
  repo: McpRepository,
  userId: string,
  date: string,
  meal: MealName,
): Promise<{ group: NutritionGroupRow; allGroups: NutritionGroupRow[] }> {
  const existingGroups = sortGroups(await repo.getNutritionGroupsForDate(userId, date));

  if (isNamedMeal(meal)) {
    const existing = existingGroups.find((group) => group.label === meal);
    if (existing) return { group: existing, allGroups: existingGroups };

    let created: NutritionGroupRow;
    try {
      created = await repo.insertNutritionGroup({
        user_id: userId,
        date,
        kind: 'meal',
        label: meal,
        sort_order: existingGroups.length,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const refreshed = sortGroups(await repo.getNutritionGroupsForDate(userId, date));
        const raced = refreshed.find((group) => group.label === meal);
        if (raced) return { group: raced, allGroups: refreshed };
      }
      throw error;
    }

    const combined = [...existingGroups, created];
    const normalized = normalizeGroupOrder(combined);
    const previousOrder = new Map(combined.map((group) => [group.id, group.sort_order]));
    const changed = normalized.filter((group) => previousOrder.get(group.id) !== group.sort_order);
    await Promise.all(
      changed.map((group) => repo.updateNutritionGroupSortOrder(userId, group.id, group.sort_order)),
    );
    const resolved = normalized.find((group) => group.id === created.id) ?? created;
    return { group: resolved, allGroups: normalized };
  }

  // Snack group: label MUST be null per schema CHECK constraint.
  const existingSnack = existingGroups.find((group) => group.kind === 'snack' && group.label === null);
  if (existingSnack) return { group: existingSnack, allGroups: existingGroups };

  const created = await repo.insertNutritionGroup({
    user_id: userId,
    date,
    kind: 'snack',
    label: null,
    sort_order: existingGroups.length,
  });
  return { group: created, allGroups: [...existingGroups, created] };
}

function logTimestampMs(log: Pick<NutritionLogRow, 'logged_at' | 'created_at' | 'date'>): number {
  if (log.logged_at) {
    const parsed = Date.parse(log.logged_at);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (log.created_at) {
    const parsed = Date.parse(log.created_at);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.parse(`${log.date}T12:00:00.000Z`);
}

function formatEntryOutput(
  log: NutritionLogRow,
  food: FoodRow | null,
  options?: { unresolvedStub?: boolean },
) {
  const servings = roundTo(num(log.servings, 0), 2);
  const stub = options?.unresolvedStub ?? (food ? isDeviceOnlyFoodStub(food) : false);
  const composed = food ? Boolean(parseRawMealComposition(food.description)) : false;
  const calories = food && !stub ? roundTo(num(food.calories) * servings, 1) : 0;
  const protein = food && !stub ? roundTo(num(food.protein) * servings, 1) : 0;
  const carbs = food && !stub ? roundTo(num(food.carbs) * servings, 1) : 0;
  const fat = food && !stub ? roundTo(num(food.fat) * servings, 1) : 0;

  return {
    id: log.id,
    date: log.date,
    food_id: log.food_id,
    food_name: food?.name ?? 'Unknown food',
    servings,
    serving_size: food ? num(food.serving_size, 1) : 1,
    serving_unit: food?.serving_unit?.trim() || 'serving',
    calories,
    protein,
    carbs,
    fat,
    meal_type: log.meal_type ?? null,
    group_id: log.group_id ?? null,
    logged_at: log.logged_at ?? null,
    ...(composed ? { is_composed_meal: true } : {}),
    ...(stub ? { device_only_stub: true } : {}),
  };
}

function formatMacroTargets(targetRow: MacroTargetRow | null) {
  return targetRow
    ? {
        calories: num(targetRow.calories, DEFAULT_MACRO_TARGETS.calories),
        protein: num(targetRow.protein, DEFAULT_MACRO_TARGETS.protein),
        carbs: num(targetRow.carbs, DEFAULT_MACRO_TARGETS.carbs),
        fat: num(targetRow.fat, DEFAULT_MACRO_TARGETS.fat),
        source: targetRow.source || 'manual',
        is_default: false,
      }
    : {
        ...DEFAULT_MACRO_TARGETS,
        source: 'default',
        is_default: true,
      };
}

async function resolveFoodsForLogs(
  logs: readonly NutritionLogRow[],
  ctx: ToolContext,
  knownFoods?: ReadonlyMap<string, FoodRow>,
): Promise<Map<string, FoodRow>> {
  const foodById = new Map<string, FoodRow>(knownFoods ?? []);
  const missingIds: string[] = [];
  const seenMissing = new Set<string>();
  for (const log of logs) {
    if (!log.food_id) continue;
    if (log.food !== undefined) {
      if (log.food && !foodById.has(log.food_id)) foodById.set(log.food_id, log.food);
      continue;
    }
    if (!foodById.has(log.food_id) && !seenMissing.has(log.food_id)) {
      seenMissing.add(log.food_id);
      missingIds.push(log.food_id);
    }
  }
  if (missingIds.length > 0) {
    const fetched = await ctx.repo.getFoodsByIds(missingIds);
    for (const food of fetched) {
      foodById.set(food.id, food);
    }
  }
  return foodById;
}

async function computeDayTotals(
  ctx: ToolContext,
  date: string,
  preloaded?: {
    logs?: readonly NutritionLogRow[];
    targetRow?: MacroTargetRow | null;
    knownFoods?: ReadonlyMap<string, FoodRow>;
  },
) {
  const [logs, targetRow] = await Promise.all([
    preloaded?.logs !== undefined ? Promise.resolve(preloaded.logs) : ctx.repo.getNutritionLogsForDate(ctx.userId, date),
    preloaded?.targetRow !== undefined ? Promise.resolve(preloaded.targetRow) : ctx.repo.getMacroTargets(ctx.userId),
  ]);
  const foodById = await resolveFoodsForLogs(logs, ctx, preloaded?.knownFoods);
  const hydration = await hydrateFoodsForRead([...foodById.values()], ctx);

  let rawCalories = 0;
  let rawProtein = 0;
  let rawCarbs = 0;
  let rawFat = 0;
  let incomplete = false;

  for (const log of logs) {
    const food = hydration.byId.get(log.food_id) ?? null;
    const servings = num(log.servings, 0);
    if (food && hydration.unresolvedStubIds.has(food.id)) {
      incomplete = true;
    } else if (food) {
      rawCalories += num(food.calories) * servings;
      rawProtein += num(food.protein) * servings;
      rawCarbs += num(food.carbs) * servings;
      rawFat += num(food.fat) * servings;
    }
  }

  const macroTargets = formatMacroTargets(targetRow);
  const totals = {
    calories: roundTo(rawCalories, 1),
    protein: roundTo(rawProtein, 1),
    carbs: roundTo(rawCarbs, 1),
    fat: roundTo(rawFat, 1),
  };
  const remaining = {
    calories: roundTo(macroTargets.calories - totals.calories, 1),
    protein: roundTo(macroTargets.protein - totals.protein, 1),
    carbs: roundTo(macroTargets.carbs - totals.carbs, 1),
    fat: roundTo(macroTargets.fat - totals.fat, 1),
  };

  return {
    day_totals: totals,
    macro_targets: macroTargets,
    day_remaining: remaining,
    ...(incomplete ? { day_incomplete: true as const } : {}),
    ...(hydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };
}

function dayTotalSummarySentence(dayState: Awaited<ReturnType<typeof computeDayTotals>>): string {
  const { day_totals: t, macro_targets: target, day_remaining: rem } = dayState;
  return `Day total: ${t.calories}/${target.calories} kcal (${t.protein}/${target.protein}g P, ${rem.calories} kcal remaining).`;
}

function formatWeighInOutput(row: WeightReading) {
  const kilograms = roundTo(num(row.kilograms), 3);
  return {
    id: row.id,
    measured_at: row.measured_at,
    kilograms,
    pounds: kgToLb(kilograms),
    source: row.source,
    source_name: row.source_name,
  };
}

function okResult(summary: string, data: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{ type: 'text', text: `${summary}\n\n${JSON.stringify(data, null, 2)}` }],
    structuredContent: data,
  };
}

function errorResult(message: string): McpToolCallResult {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

/* ── Tool definitions (MCP tools/list) ─────────────────────────────────── */

const INGREDIENT_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'One ingredient in a composed meal: either reference an existing food via food_id (+ optional servings), or provide inline ingredient details (name, calories, protein, carbs, fat, optional servings/serving_size/serving_unit).',
  properties: {
    food_id: {
      type: 'string',
      format: 'uuid',
      description: 'UUID of an existing food returned by search_foods. Omit inline fields when using food_id.',
    },
    servings: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: MAX_SERVINGS,
      description: 'Quantity in servings of this ingredient used in the whole meal (default 1).',
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: MAX_FOOD_NAME_LEN,
      description: 'Ingredient name for an inline ingredient.',
    },
    calories: {
      type: 'number',
      minimum: 0,
      maximum: MAX_CALORIES,
      description: 'Calories (kcal) per single serving of the inline ingredient.',
    },
    protein: {
      type: 'number',
      minimum: 0,
      maximum: MAX_MACRO_GRAMS,
      description: 'Protein (g) per single serving of the inline ingredient.',
    },
    carbs: {
      type: 'number',
      minimum: 0,
      maximum: MAX_MACRO_GRAMS,
      description: 'Carbs (g) per single serving of the inline ingredient.',
    },
    fat: {
      type: 'number',
      minimum: 0,
      maximum: MAX_MACRO_GRAMS,
      description: 'Fat (g) per single serving of the inline ingredient.',
    },
    serving_size: {
      type: 'number',
      exclusiveMinimum: 0,
      maximum: MAX_SERVING_SIZE,
      description: 'Serving size amount for the inline ingredient (default 1).',
    },
    serving_unit: {
      type: 'string',
      minLength: 1,
      maxLength: MAX_SERVING_UNIT_LEN,
      description: 'Serving unit for the inline ingredient, e.g. "large", "slice", "g" (default "serving").',
    },
  },
  additionalProperties: false,
};

const LOG_ITEM_PROPERTIES: Record<string, unknown> = {
  food_id: {
    type: 'string',
    format: 'uuid',
    description: 'UUID of an existing food returned by search_foods, create_food, or get_day_summary. Omit inline fields when using food_id.',
  },
  servings: {
    type: 'number',
    exclusiveMinimum: 0,
    maximum: MAX_SERVINGS,
    description: 'Number of servings logged (positive number, default 1).',
  },
  name: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_FOOD_NAME_LEN,
    description: 'Food name for an inline custom/estimated food or composed meal (required when food_id is omitted).',
  },
  calories: {
    type: 'number',
    minimum: 0,
    maximum: MAX_CALORIES,
    description: 'Calories (kcal) per single serving for a flat inline food (omit when passing ingredients).',
  },
  protein: {
    type: 'number',
    minimum: 0,
    maximum: MAX_MACRO_GRAMS,
    description: 'Protein in grams per single serving for a flat inline food (omit when passing ingredients).',
  },
  carbs: {
    type: 'number',
    minimum: 0,
    maximum: MAX_MACRO_GRAMS,
    description: 'Carbohydrates in grams per single serving for a flat inline food (omit when passing ingredients).',
  },
  fat: {
    type: 'number',
    minimum: 0,
    maximum: MAX_MACRO_GRAMS,
    description: 'Fat in grams per single serving for a flat inline food (omit when passing ingredients).',
  },
  serving_size: {
    type: 'number',
    exclusiveMinimum: 0,
    maximum: MAX_SERVING_SIZE,
    description: 'Serving size amount for an inline food (default 1).',
  },
  serving_unit: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_SERVING_UNIT_LEN,
    description: 'Serving unit for an inline food, e.g. "serving", "meal", "g", "oz" (default "meal" when ingredients are provided, else "serving").',
  },
  description: {
    type: 'string',
    maxLength: MAX_DESCRIPTION_LEN,
    description: 'Optional plain-text notes for a flat inline food (omit when passing ingredients).',
  },
  ingredients: {
    type: 'array',
    minItems: 1,
    maxItems: MAX_INGREDIENTS,
    items: INGREDIENT_ITEM_SCHEMA,
    description: 'Optional ingredient list to log as a composed meal with editable ingredients in hyPer. Macros are summed automatically; omit flat calories/protein/carbs/fat and description.',
  },
  save_as_meal: {
    type: 'boolean',
    description: 'When true on an inline food or composed meal, saves it to the user\'s Saved meals list as well as logging it (default false).',
  },
};

const LOG_ITEM_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: 'Either reference an existing food via food_id, provide flat inline details (name, calories, protein, carbs, fat), or provide a composed meal (name + ingredients).',
  properties: LOG_ITEM_PROPERTIES,
  additionalProperties: false,
};

const rangeFields = {
  start_date: { type: 'string', format: 'date', description: 'First calendar day (YYYY-MM-DD).' },
  end_date: { type: 'string', format: 'date', description: 'Last calendar day, inclusive (YYYY-MM-DD).' },
};
const offsetField = { type: 'integer', minimum: 0, description: 'Use next_offset from the preceding page.' };
const setsField = (what: string) => ({ type: 'integer', minimum: 1, maximum: 10, description: what });
const repsField = { type: 'integer', minimum: 1, maximum: 100 };
const positionField = { type: 'integer', minimum: 1, description: 'Place in the list, counted from 1. The end if left out.' };
const plannedFields = {
  exercise_id: { type: 'string', format: 'uuid', description: 'The movement, from search_exercises or get_programs.' },
  target_sets: setsField('3 for a new exercise if left out.'),
  target_sets_min: setsField('Only for a range of sets, such as 2 to 4.'),
  target_sets_max: setsField('Only for a range of sets.'),
  target_reps_min: { ...repsField, description: '8 for a new exercise if left out.' },
  target_reps_max: { ...repsField, description: '12 for a new exercise if left out.' },
  notes: { type: ['string', 'null'], maxLength: 2000, description: 'The note shown with the exercise. Null clears it.' },
};
const newExerciseFields = {
  ...plannedFields,
  superset_with_previous: {
    type: 'boolean', description: 'Pairs it with the exercise before it. A superset is two exercises with the same sets; leave the sets out.',
  },
};
const newExercisesField = {
  type: 'array', maxItems: 30, description: 'In order. Each movement once a day.',
  items: { type: 'object', required: ['exercise_id'], additionalProperties: false, properties: newExerciseFields },
};
const programNameField = { type: 'string', minLength: 1, maxLength: 120 };
const descriptionField = { type: ['string', 'null'], maxLength: 2000 };
const MUSCLE_GROUPS = [
  'chest', 'back', 'shoulders', 'side_delts', 'rear_delts', 'front_delts', 'biceps', 'triceps', 'quads', 'hamstrings',
  'glutes', 'calves', 'core', 'traps', 'adductors', 'lower_back',
];
const historyHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'get_day_summary',
    title: 'Get Day Nutrition & Weight Summary',
    description:
      'Returns the user\'s nutrition summary for a given date (defaults to today in the user\'s saved timezone, falling back to UTC): resolved timezone, daily macro targets, logged totals, remaining macros, nutrition profile preferences, meal groups, logged food entries with calculated macros, and, when permitted, the 7 most recent body-weight weigh-ins in both kg and lb.',
    inputSchema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Calendar date in YYYY-MM-DD format. Defaults to today in the user\'s timezone.',
        },
        timezone: {
          type: 'string',
          maxLength: MAX_TIMEZONE_LEN,
          description: 'Optional IANA timezone (e.g. "America/Los_Angeles"). Used to compute today\'s date when date is omitted, and saved only with food editing permission.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'search_foods',
    title: 'Search User Foods',
    description:
      'Searches the user\'s own saved meals, custom foods, and previously logged foods by name, or returns the most recently used foods when query is omitted. Composed meals return a clean structured `ingredients` array instead of raw JSON in `description`. Use this before log_food or update_food.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: MAX_SEARCH_QUERY_LEN,
          description: 'Optional case-insensitive food name search text. Omit to list recent foods.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_SEARCH_LIMIT,
          default: DEFAULT_SEARCH_LIMIT,
          description: 'Maximum number of foods to return (1-50, default 20).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'create_food',
    title: 'Create Saved Food or Composed Meal',
    description:
      'Saves a reusable food or ingredient-based composed meal to the user\'s Saved meals list without logging it to any day. Pass either flat macros (calories, protein, carbs, fat) or an `ingredients` array (macros are summed automatically and the meal opens with an editable ingredient list in hyPer).',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_FOOD_NAME_LEN,
          description: 'Display name of the saved food or meal.',
        },
        calories: {
          type: 'number',
          minimum: 0,
          maximum: MAX_CALORIES,
          description: 'Calories (kcal) per single serving for a flat food. Omit when passing ingredients.',
        },
        protein: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Protein (g) per single serving for a flat food. Omit when passing ingredients.',
        },
        carbs: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Carbohydrates (g) per single serving for a flat food. Omit when passing ingredients.',
        },
        fat: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Fat (g) per single serving for a flat food. Omit when passing ingredients.',
        },
        serving_size: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_SERVING_SIZE,
          description: 'Serving size amount (default 1).',
        },
        serving_unit: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_SERVING_UNIT_LEN,
          description: 'Serving unit, e.g. "serving", "meal", "g", "oz" (default "meal" when ingredients are provided, else "serving").',
        },
        description: {
          type: 'string',
          maxLength: MAX_DESCRIPTION_LEN,
          description: 'Optional plain-text notes for a flat food. Omit when passing ingredients.',
        },
        ingredients: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_INGREDIENTS,
          items: INGREDIENT_ITEM_SCHEMA,
          description: 'Ingredient list for a composed meal. Macros are calculated automatically from the ingredients.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'update_food',
    title: 'Update Saved Food or Composed Meal',
    description:
      'Edits a user-owned saved/custom food\'s name, macros, serving size/unit, notes, or composed-meal `ingredients`. By default (`update_past_logs: false`), creates a new saved-meal snapshot and retires the previous row so historical food logs keep their original macros. Pass `update_past_logs: true` to edit the food row in-place retroactively.',
    inputSchema: {
      type: 'object',
      required: ['food_id'],
      properties: {
        food_id: {
          type: 'string',
          format: 'uuid',
          description: 'UUID of the user-owned food returned by search_foods or create_food.',
        },
        name: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_FOOD_NAME_LEN,
          description: 'Updated food or meal name.',
        },
        calories: {
          type: 'number',
          minimum: 0,
          maximum: MAX_CALORIES,
          description: 'Updated calories (kcal) per serving. Omit when passing ingredients; overriding macros on a composed meal without passing ingredients converts it to a flat food.',
        },
        protein: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Updated protein (g) per serving. Omit when passing ingredients.',
        },
        carbs: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Updated carbs (g) per serving. Omit when passing ingredients.',
        },
        fat: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MACRO_GRAMS,
          description: 'Updated fat (g) per serving. Omit when passing ingredients.',
        },
        serving_size: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_SERVING_SIZE,
          description: 'Updated serving size amount.',
        },
        serving_unit: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_SERVING_UNIT_LEN,
          description: 'Updated serving unit.',
        },
        description: {
          type: ['string', 'null'],
          maxLength: MAX_DESCRIPTION_LEN,
          description: 'Updated plain-text notes (or null to clear) for a food without ingredients. Omit for composed meals.',
        },
        ingredients: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_INGREDIENTS,
          items: INGREDIENT_ITEM_SCHEMA,
          description: 'Updated full ingredient list for a composed meal. Macros are recalculated automatically.',
        },
        update_past_logs: {
          type: 'boolean',
          default: false,
          description: 'If false (default), saves a fresh snapshot so past logs keep their original macros. If true, updates the food row in-place so existing logs reflect the change.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'log_food',
    title: 'Log Food Entry',
    description:
      'Logs one or more food items to a meal on the specified date (defaults to today in the user\'s saved timezone, or the date of `logged_at` when an offset timestamp is given, and meal "snack"). Pass either an `items` array or top-level single-item fields. Each item can reference an existing `food_id`, provide flat inline macros, or build a composed meal with `ingredients`. Returns the logged entries plus updated `day_totals`, `macro_targets`, and `day_remaining` for that date.',
    inputSchema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Date to log the food under (YYYY-MM-DD). Defaults to today in the user\'s timezone (or the local date of logged_at if an offset timestamp is passed).',
        },
        timezone: {
          type: 'string',
          maxLength: MAX_TIMEZONE_LEN,
          description: 'Optional IANA timezone (e.g. "America/Los_Angeles"). Used for default date resolution and saved on the user\'s profile.',
        },
        meal: {
          type: 'string',
          enum: [...MEAL_NAMES],
          default: 'snack',
          description: 'Meal bucket for the logged items: breakfast, lunch, dinner, or snack (default "snack").',
        },
        logged_at: {
          type: 'string',
          format: 'date-time',
          description: 'Optional ISO 8601 timestamp with timezone. Defaults to now for today. On other dates uses local 8 AM for breakfast, 6 PM for dinner and noon for lunch or a snack.',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_LOG_ITEMS,
          items: LOG_ITEM_SCHEMA,
          description: 'One or more food items to log together. Omit top-level single-item fields when passing items.',
        },
        ...LOG_ITEM_PROPERTIES,
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'update_food_log',
    title: 'Update Food Log Entry',
    description:
      'Updates an existing food log entry owned by the user (servings, date, logged_at, and/or meal). Automatically moves the entry to the matching meal group when meal or date changes, and returns updated `day_totals`, `macro_targets`, and `day_remaining` for the entry\'s date.',
    inputSchema: {
      type: 'object',
      required: ['log_id'],
      properties: {
        log_id: {
          type: 'string',
          format: 'uuid',
          description: 'UUID of the nutrition_logs entry to update.',
        },
        servings: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_SERVINGS,
          description: 'Updated number of servings (positive finite number).',
        },
        date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Updated date in YYYY-MM-DD format.',
        },
        logged_at: {
          type: 'string',
          format: 'date-time',
          description: 'Updated ISO 8601 timestamp with timezone.',
        },
        meal: {
          type: 'string',
          enum: [...MEAL_NAMES],
          description: 'Updated meal bucket: breakfast, lunch, dinner, or snack.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'delete_food_log',
    title: 'Delete Food Log Entry',
    description:
      'Permanently deletes an existing food log entry by log_id and returns the removed entry along with updated `day_totals`, `macro_targets`, and `day_remaining` for that date.',
    inputSchema: {
      type: 'object',
      required: ['log_id'],
      properties: {
        log_id: {
          type: 'string',
          format: 'uuid',
          description: 'UUID of the nutrition_logs entry to delete.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'log_body_weight',
    title: 'Log Body Weight',
    description:
      'Records a body-weight measurement in lb or kg (stored accurately in kilograms) and returns the saved weigh-in in both kg and lb.',
    inputSchema: {
      type: 'object',
      required: ['weight', 'unit'],
      properties: {
        weight: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Body weight value as a positive number (must convert to between 0 and 500 kg).',
        },
        unit: {
          type: 'string',
          enum: ['lb', 'kg'],
          description: 'Unit of the provided weight: "lb" or "kg".',
        },
        measured_at: {
          type: 'string',
          format: 'date-time',
          description: 'Optional ISO 8601 timestamp with timezone when weighed. Defaults to now.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'get_nutrition_summary',
    title: 'Nutrition by day',
    description: 'Daily macro totals, coverage and averages for up to 92 inclusive calendar days. Missing days and incomplete days are excluded from averages. Targets are current.',
    inputSchema: { type: 'object', required: ['start_date', 'end_date'], properties: rangeFields, additionalProperties: false },
    annotations: historyHints,
  },
  {
    name: 'get_weight_history',
    title: 'Body weight history',
    description: 'Omit dates for the latest seven weigh-ins. With full history access, request both dates for up to 366 inclusive days. Follow next_offset until null.',
    inputSchema: {
      type: 'object',
      properties: { ...rangeFields, timezone: { type: 'string', description: 'IANA time zone. Defaults to the saved zone or UTC.' }, offset: offsetField },
      additionalProperties: false,
    },
    annotations: historyHints,
  },
  {
    name: 'get_workout_history',
    title: 'Completed lifting sets',
    description: 'Logged sets from completed strength workouts, including exercise, weight in pounds, reps and RPE. When shared, workouts lists each workout on the page once, with its notes and any heart rate, WHOOP strain (0 to 21) and energy; movement_notes are keyed by exercise_id. Up to 366 inclusive days. Pages can split a workout. Follow next_offset until null and group by workout_id.',
    inputSchema: {
      type: 'object', required: ['start_date', 'end_date'],
      properties: { ...rangeFields, offset: offsetField }, additionalProperties: false,
    },
    annotations: historyHints,
  },
  {
    name: 'update_workout_set',
    title: 'Correct a logged set',
    description: 'Correct one completed set at the user’s request. Use workout_id, set_id and version from get_workout_history. Supply only the fields to change. A null RPE clears effort. Leaves live workouts and programs untouched.',
    inputSchema: {
      type: 'object', required: ['workout_id', 'set_id', 'version'], additionalProperties: false,
      properties: {
        workout_id: { type: 'string', format: 'uuid' }, set_id: { type: 'string', format: 'uuid' },
        version: { type: 'string', pattern: '^[a-f0-9]{32}$' },
        weight_lb: { type: 'number', minimum: 0, maximum: 99999999.99, multipleOf: 0.01 },
        reps: { type: 'integer', minimum: 0, maximum: 2147483647, description: 'Use zero for a failed first rep.' },
        rpe: { type: ['number', 'null'], minimum: 1, maximum: 10, multipleOf: 0.1 },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_programs',
    title: 'Training programs',
    description: 'Every saved program by name, and one in full: its days in order, with each planned exercise, sets, rep range, notes and superset group. planned_id is an exercise’s place in the program, exercise_id the movement. Shows the active program unless program_id names another. In flexible mode no program is active. This is the plan, not what was done.',
    inputSchema: {
      type: 'object',
      properties: { program_id: { type: 'string', format: 'uuid', description: 'An id from programs. Omit for the active program.' } },
      additionalProperties: false,
    },
    annotations: historyHints,
  },
  {
    name: 'search_exercises',
    title: 'Find exercises for a program',
    description: 'Movements a program can use: hyPer’s library and the user’s own, by name, 50 a page. Follow next_offset until null. Only these can be planned; the user can add a missing one in hyPer.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 120, description: 'Words in the name, such as incline press. All of them have to match.' },
        muscle_group: { type: 'string', enum: MUSCLE_GROUPS },
        offset: offsetField,
      },
      additionalProperties: false,
    },
    annotations: historyHints,
  },
  {
    name: 'create_program',
    title: 'Create a program',
    description: 'Save a new training program at the user’s request. It is not made active: the user does that in hyPer. Find each movement with search_exercises first.',
    inputSchema: {
      type: 'object', required: ['name', 'days'], additionalProperties: false,
      properties: {
        name: programNameField,
        description: descriptionField,
        days: {
          type: 'array', minItems: 1, maxItems: 14, description: 'Training days in order. Rest days are not planned.',
          items: {
            type: 'object', required: ['name'], additionalProperties: false,
            properties: { name: { ...programNameField, description: 'Such as Upper.' }, exercises: newExercisesField },
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_program',
    title: 'Change a program',
    description: 'Change a saved program at the user’s request, and nothing they did not ask for. Read it with get_programs first and pass its version. changes run in order and are saved together or not at all: '
      + 'add_day (name, exercises, position), rename_day (day_id, name), move_day (day_id, position), remove_day (day_id), '
      + 'add_exercise (day_id, exercise_id, targets, notes, position, superset_with_previous), update_exercise (planned_id, then only what changes; exercise_id swaps the movement), '
      + 'move_exercise (planned_id, day_id for another day, position), remove_exercise (planned_id), pair_superset (planned_id, with_planned_id, which moves next to it and takes its sets), unpair_superset (planned_id). '
      + 'A superset moves together and shares its sets. Removing a day takes its name off past workouts done on it. Cannot delete a program or make one active. Returns the program with its new version, which the next change needs.',
    inputSchema: {
      type: 'object', required: ['program_id', 'version'], additionalProperties: false,
      properties: {
        program_id: { type: 'string', format: 'uuid' },
        version: { type: 'string', pattern: '^[a-f0-9]{32}$', description: 'From get_programs or the last change.' },
        name: programNameField,
        description: descriptionField,
        changes: {
          type: 'array', maxItems: 50,
          items: {
            type: 'object', required: ['action'], additionalProperties: false,
            properties: {
              action: { type: 'string', enum: Object.keys(PROGRAM_CHANGES) },
              day_id: { type: 'string', format: 'uuid' },
              planned_id: { type: 'string', format: 'uuid', description: 'The exercise’s planned_id in the program, not its exercise_id.' },
              with_planned_id: { type: 'string', format: 'uuid' },
              name: programNameField,
              position: positionField,
              ...newExerciseFields,
              exercises: newExercisesField,
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_activity_history',
    title: 'Runs and other activities',
    description: 'Runs, sports and other activities, newest first, whether logged by hand, recorded with GPS or imported from WHOOP: times, duration in seconds, distance in metres, heart rate, WHOOP strain (0 to 21), energy in kcal and notes. Lifting workouts are in get_workout_history. Up to 366 inclusive days. Follow next_offset until null.',
    inputSchema: {
      type: 'object', required: ['start_date', 'end_date'],
      properties: { ...rangeFields, offset: offsetField }, additionalProperties: false,
    },
    annotations: historyHints,
  },
  {
    name: 'get_weekly_set_limits',
    title: 'Weekly set limits by muscle',
    description: 'Weekly set limits saved for each muscle group: maintenance (MV), minimum effective (MEV), target range (MAV) and maximum recoverable (MRV). General starting points kept from an earlier version of hyPer. The app no longer shows or uses them, and some accounts have none.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: historyHints,
  },
  {
    name: 'get_nutrition_profile',
    title: 'Nutrition profile',
    description: 'What the calorie and protein targets are worked out from: goal, planned rate of weight change (percent of body weight a week, negative to lose), when the phase started, activity level, and the estimated daily energy expenditure with how sure it is. body holds sex, birth year, height in cm and body fat, and is null unless full weight history is also allowed. Current targets are in get_day_summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: historyHints,
  },
];

/* ── Tool implementations ──────────────────────────────────────────────── */

/** One allowlist for discovery and execution, including calls from clients with a cached tool list. */
export function toolAllowed(name: string, access: AgentAccess): boolean {
  switch (name) {
    case 'get_day_summary':
    case 'get_nutrition_summary':
    case 'get_nutrition_profile':
    case 'search_foods': return access.nutrition === 'read' || access.nutrition === 'edit';
    case 'create_food':
    case 'update_food':
    case 'log_food':
    case 'update_food_log':
    case 'delete_food_log': return access.nutrition === 'edit';
    case 'get_weight_history': return ['read', 'edit', 'recent', 'recent_log'].includes(access.weight);
    case 'log_body_weight': return access.weight === 'edit' || access.weight === 'recent_log';
    case 'get_programs':
    case 'get_activity_history':
    case 'get_weekly_set_limits':
    case 'get_workout_history': return access.workouts === 'read' || access.workouts === 'edit';
    case 'update_workout_set': return access.workouts === 'edit';
    case 'search_exercises':
    case 'create_program':
    case 'update_program': return access.programs === 'edit';
    default: return false;
  }
}

function dateRange(args: Record<string, unknown>, maximum = 366) {
  const start = parseDateArg(args.start_date, 'start_date', '');
  const end = parseDateArg(args.end_date, 'end_date', '');
  const days = 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
  if (!Number.isInteger(days) || days < 1 || days > maximum) {
    throw new ToolValidationError(`Provide start_date and end_date in order, spanning at most ${maximum} days inclusive.`);
  }
  return { start, end, days };
}

function pageOffset(offset: unknown = 0): number {
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 2147483547) {
    throw new ToolValidationError('offset must be a non-negative integer returned by the previous page.');
  }
  return offset;
}

async function runNutritionSummary(raw: unknown, ctx: ToolContext) {
  const { start, end, days } = dateRange(asRecord(raw), 92);
  const [daily, targets] = await Promise.all([
    ctx.repo.getNutritionDays(start, end),
    ctx.repo.getMacroTargets(ctx.userId),
  ]);
  const complete = daily.filter((day) => !day.incomplete);
  const macros = ['calories', 'protein', 'carbs', 'fat'] as const;
  const averages = complete.length ? Object.fromEntries(macros.map((key) => {
    const sum = complete.reduce((total, day) => total + num(day[key]), 0);
    return [key, roundTo(sum / complete.length, 1)];
  })) : null;
  return okResult(`${daily.length} days logged. Averages include ${complete.length} complete days.`, {
    start_date: start, end_date: end, days, logged_days: daily.length, missing_days: days - daily.length,
    incomplete_days: daily.length - complete.length, current_targets: formatMacroTargets(targets),
    averages, daily,
  });
}

async function runWeightHistory(raw: unknown, ctx: ToolContext) {
  const args = asRecord(raw);
  const offset = pageOffset(args.offset);
  const range = args.start_date === undefined && args.end_date === undefined ? null : dateRange(args);
  if (!range && offset !== 0) throw new ToolValidationError('Provide both dates to page through weight history.');
  if (range && ctx.access.weight !== 'read' && ctx.access.weight !== 'edit') {
    throw new ToolValidationError('Only recent weigh-ins are enabled. Full history requires access in hyPer.');
  }
  const timezone = args.timezone === undefined ? await resolveUserTimezone(ctx) : parseTimezoneArg(args.timezone);
  const rows = await ctx.repo.getWeightHistory(range?.start ?? null, range?.end ?? null, timezone, offset);
  const weighIns = rows.slice(0, range ? 100 : RECENT_WEIGH_IN_LIMIT).map((row) => ({
    ...formatWeighInOutput(row), date: dateInTimezone(new Date(row.measured_at), timezone),
  }));
  return okResult(`${weighIns.length} weigh-ins, newest first.`, {
    timezone, weigh_ins: weighIns, next_offset: range && rows.length > 100 ? offset + 100 : null,
  });
}

async function runWorkoutHistory(raw: unknown, ctx: ToolContext) {
  const args = asRecord(raw);
  const { start, end } = dateRange(args);
  const offset = pageOffset(args.offset);
  const rows = await ctx.repo.getWorkoutSets(start, end, offset);
  const sets = rows.slice(0, 100);
  const workoutIds = [...new Set(sets.map((set) => String(set.workout_id)))];
  const details = workoutIds.length ? await ctx.repo.getWorkoutDetails(workoutIds) : [];
  const workouts = details?.map(({ notes, ...workout }) => {
    const { movementNotes, legacyNote } = parseWorkoutNotes(notes);
    return { ...workout, note: legacyNote, movement_notes: movementNotes };
  });
  return okResult(`${sets.length} logged sets on this page. Lifting weights are in pounds.`, {
    start_date: start, end_date: end, sets, ...(workouts ? { workouts } : {}),
    next_offset: rows.length > 100 ? offset + 100 : null,
  });
}

/** The database answers null for a connection that may not read an area, never for one with nothing saved. */
function shared<T>(answer: T | null): T {
  if (answer === null) {
    throw new ToolValidationError('This assistant was connected before hyPer shared this. To allow it, the user can disconnect it in hyPer under You → Connections, then connect it again.');
  }
  return answer;
}

async function runPrograms(raw: unknown, ctx: ToolContext) {
  const { program_id } = asRecord(raw);
  const programId = program_id === undefined ? null : parseUuidArg(program_id, 'program_id');
  const { workout_mode, programs, program } = shared(await ctx.repo.getPrograms(programId));
  if (programId && !program) throw new ToolValidationError('No program has that id. Use one from programs.');
  const summary = program ? `${program.name}: ${program.days.length} days.`
    : workout_mode === 'flexible' ? 'Flexible mode: no program is active.' : 'No program is active.';
  return okResult(`${summary} ${programs.length} saved.`, {
    workout_mode, programs, program: program && formatProgram(program),
  });
}

async function runSearchExercises(raw: unknown, ctx: ToolContext) {
  const args = asRecord(raw);
  const query = args.query === undefined ? null : parseNonEmptyString(args.query, 'query', MAX_SEARCH_QUERY_LEN);
  if (args.muscle_group !== undefined && !MUSCLE_GROUPS.includes(args.muscle_group as string)) {
    throw new ToolValidationError(`muscle_group must be one of: ${MUSCLE_GROUPS.join(', ')}.`);
  }
  const offset = pageOffset(args.offset);
  const rows = shared(await ctx.repo.searchExercises(query, (args.muscle_group as string | undefined) ?? null, offset));
  return okResult(rows.length ? `${Math.min(rows.length, 50)} exercises on this page.` : 'No exercise matches. Try fewer words.', {
    exercises: rows.slice(0, 50), next_offset: rows.length > 50 ? offset + 50 : null,
  });
}

const PROGRAM_REFUSALS = {
  missing: 'No program has that id. Use one from get_programs.',
  stale: 'This program changed after it was read, perhaps in hyPer. Read it again with get_programs and start from what it says now.',
  full: 'The user already has 50 programs. They can delete one in hyPer first.',
  in_use: 'A workout that is not finished uses a day this would remove. Try again when it is done.',
};

async function saveProgram(ctx: ToolContext, base: { id: string; version: string } | null, draft: ProgramDraft) {
  const saved = await ctx.repo.saveProgram(base, draft);
  if (saved.error === 'exercise') {
    throw new ToolValidationError(`These cannot be planned: ${saved.exercise_ids.join(', ')}. Use an exercise_id from search_exercises.`);
  }
  if (saved.error) throw new ToolValidationError(PROGRAM_REFUSALS[saved.error]);
  return saved;
}

async function runCreateProgram(raw: unknown, ctx: ToolContext) {
  const { program } = await saveProgram(ctx, null, newProgram(asRecord(raw), ctx.generateId));
  return okResult(`${program.name} saved. It is not active yet: the user can make it active in hyPer, or undo it under You → Connections.`, {
    program: formatProgram(program),
  });
}

async function runUpdateProgram(raw: unknown, ctx: ToolContext) {
  const { program_id, version, ...args } = asRecord(raw);
  const programId = parseUuidArg(program_id, 'program_id');
  if (typeof version !== 'string' || !/^[a-f0-9]{32}$/.test(version)) {
    throw new ToolValidationError('Provide the program version from get_programs.');
  }
  if (!Object.keys(args).length) throw new ToolValidationError('Supply a name, a description or changes.');
  const { program } = shared(await ctx.repo.getPrograms(programId));
  if (!program) throw new ToolValidationError(PROGRAM_REFUSALS.missing);
  if (program.version !== version) throw new ToolValidationError(PROGRAM_REFUSALS.stale);
  const saved = await saveProgram(ctx, program, changeProgram(program, args, ctx.generateId));
  const lost = saved.workouts_without_day;
  return okResult(saved.changed
    ? `${saved.program.name} changed.${lost ? ` ${lost} past workouts no longer show the name of a removed day.` : ''} The user can undo this in hyPer under You → Connections.`
    : 'The program already matches.', { changed: saved.changed, program: formatProgram(saved.program) });
}

async function runActivityHistory(raw: unknown, ctx: ToolContext) {
  const args = asRecord(raw);
  const { start, end } = dateRange(args);
  const offset = pageOffset(args.offset);
  const rows = shared(await ctx.repo.getActivities(start, end, offset));
  return okResult(`${Math.min(rows.length, 100)} activities on this page, newest first.`, {
    start_date: start, end_date: end, activities: rows.slice(0, 100), next_offset: rows.length > 100 ? offset + 100 : null,
  });
}

async function runWeeklySetLimits(_raw: unknown, ctx: ToolContext) {
  const limits = shared(await ctx.repo.getSetLimits());
  return okResult(limits.length ? `Weekly set limits for ${limits.length} muscle groups.` : 'No weekly set limits are saved.', { limits });
}

async function runNutritionProfile(_raw: unknown, ctx: ToolContext) {
  const { profile } = shared(await ctx.repo.getFullNutritionProfile());
  return okResult(profile ? 'Nutrition profile.' : 'No nutrition profile is set up in hyPer.', { profile });
}

async function runUpdateWorkoutSet(raw: unknown, ctx: ToolContext) {
  const { workout_id, set_id, version, ...patch } = asRecord(raw);
  const workoutId = parseUuidArg(workout_id, 'workout_id');
  const setId = parseUuidArg(set_id, 'set_id');
  if (typeof version !== 'string' || !/^[a-f0-9]{32}$/.test(version)) {
    throw new ToolValidationError('Provide the set version from get_workout_history.');
  }
  if (!Object.keys(patch).length || Object.keys(patch).some((key) => !['weight_lb', 'reps', 'rpe'].includes(key))) {
    throw new ToolValidationError('Supply changes to weight_lb, reps or rpe only.');
  }
  if ('weight_lb' in patch) {
    const weight = parseNonNegativeNumber(patch.weight_lb, 'weight_lb', 99999999.99);
    if (roundTo(weight, 2) !== weight) throw new ToolValidationError('weight_lb allows two decimal places.');
  }
  if ('reps' in patch && !Number.isInteger(parseNonNegativeNumber(patch.reps, 'reps', 2147483647))) {
    throw new ToolValidationError('reps must be a non-negative integer.');
  }
  if ('rpe' in patch && patch.rpe !== null) {
    const rpe = parsePositiveNumber(patch.rpe, 'rpe', 10);
    if (rpe < 1 || roundTo(rpe, 1) !== rpe) throw new ToolValidationError('rpe must be 1 to 10 with at most one decimal place.');
  }
  const saved = await ctx.repo.editWorkoutSet(workoutId, setId, version, patch);
  if (!saved) throw new ToolValidationError('Set unavailable or changed. Read the workout again before making a correction.');
  return okResult(saved.changed ? 'Set corrected. You can undo this in hyPer.' : 'Set already matches.', {
    workout_id: workoutId, set_id: setId, ...saved,
  });
}

async function runGetDaySummary(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const explicitTz = args.timezone === undefined ? undefined : parseTimezoneArg(args.timezone, 'timezone');
  const explicitDate = args.date === undefined ? null : parseDateArg(args.date, 'date', '');

  const canReadWeights = toolAllowed('get_weight_history', ctx.access);
  let timezone: string;
  let date: string;
  let logs: NutritionLogRow[];
  let rawGroups: NutritionGroupRow[];
  let targetRow: MacroTargetRow | null;
  let profileRow: NutritionProfileRow | null;
  let recentWeights: WeightReading[] | null;

  if (explicitDate !== null) {
    date = explicitDate;
    timezone = await resolveUserTimezone(ctx, explicitTz);
    [logs, rawGroups, targetRow, profileRow, recentWeights] = await Promise.all([
      ctx.repo.getNutritionLogsForDate(ctx.userId, date),
      ctx.repo.getNutritionGroupsForDate(ctx.userId, date),
      ctx.repo.getMacroTargets(ctx.userId),
      ctx.repo.getNutritionProfile(ctx.userId),
      canReadWeights ? ctx.repo.getWeightHistory(null, null, timezone, 0) : null,
    ]);
  } else {
    // Overlap date-independent reads with timezone resolution so default-date calls save a roundtrip.
    const targetsPromise = ctx.repo.getMacroTargets(ctx.userId);
    const profilePromise = ctx.repo.getNutritionProfile(ctx.userId);
    void targetsPromise.catch(() => {});
    void profilePromise.catch(() => {});

    timezone = await resolveUserTimezone(ctx, explicitTz);
    date = dateInTimezone(ctx.now(), timezone);
    [logs, rawGroups, targetRow, profileRow, recentWeights] = await Promise.all([
      ctx.repo.getNutritionLogsForDate(ctx.userId, date),
      ctx.repo.getNutritionGroupsForDate(ctx.userId, date),
      targetsPromise,
      profilePromise,
      canReadWeights ? ctx.repo.getWeightHistory(null, null, timezone, 0) : null,
    ]);
  }

  const foodById = await resolveFoodsForLogs(logs, ctx);
  const hydration = await hydrateFoodsForRead([...foodById.values()], ctx);

  const sortedGroups = sortGroups(rawGroups);
  const groupOrderById = new Map(sortedGroups.map((group, index) => [group.id, index]));

  const sortedLogs = [...logs].sort((a, b) => {
    const groupA = a.group_id ? (groupOrderById.get(a.group_id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    const groupB = b.group_id ? (groupOrderById.get(b.group_id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    return groupA - groupB || (a.sort_order ?? 0) - (b.sort_order ?? 0) || logTimestampMs(a) - logTimestampMs(b);
  });

  let rawCalories = 0;
  let rawProtein = 0;
  let rawCarbs = 0;
  let rawFat = 0;
  let hasDeviceStub = false;

  const entries = sortedLogs.map((log) => {
    const food = hydration.byId.get(log.food_id) ?? null;
    const unresolvedStub = food ? hydration.unresolvedStubIds.has(food.id) : false;
    const servings = num(log.servings, 0);
    if (unresolvedStub) {
      hasDeviceStub = true;
    } else if (food) {
      rawCalories += num(food.calories) * servings;
      rawProtein += num(food.protein) * servings;
      rawCarbs += num(food.carbs) * servings;
      rawFat += num(food.fat) * servings;
    }
    return formatEntryOutput(log, food, { unresolvedStub });
  });

  const macroTargets = formatMacroTargets(targetRow);

  const totals = {
    calories: roundTo(rawCalories, 1),
    protein: roundTo(rawProtein, 1),
    carbs: roundTo(rawCarbs, 1),
    fat: roundTo(rawFat, 1),
  };

  const remaining = {
    calories: roundTo(macroTargets.calories - totals.calories, 1),
    protein: roundTo(macroTargets.protein - totals.protein, 1),
    carbs: roundTo(macroTargets.carbs - totals.carbs, 1),
    fat: roundTo(macroTargets.fat - totals.fat, 1),
  };

  const nutritionProfile = profileRow
    ? {
        unit_system: profileRow.unit_system,
        goal: profileRow.goal,
        adaptive_enabled: Boolean(profileRow.adaptive_enabled),
      }
    : null;

  const groups = sortedGroups.map((group) => ({
    id: group.id,
    kind: group.kind,
    label: group.label,
    title: groupTitle(group, sortedGroups),
    sort_order: group.sort_order,
  }));

  const recentWeighIns = recentWeights?.slice(0, RECENT_WEIGH_IN_LIMIT).map(formatWeighInOutput);

  const payload: Record<string, unknown> = {
    date,
    timezone,
    macro_targets: macroTargets,
    totals,
    remaining,
    nutrition_profile: nutritionProfile,
    groups,
    entries,
    ...(recentWeighIns ? { recent_weigh_ins: recentWeighIns } : {}),
    ...(hasDeviceStub ? { incomplete: true } : {}),
    ...(hydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };

  const summary =
    `Summary for ${date}: ${totals.calories}/${macroTargets.calories} kcal, `
    + `${totals.protein}/${macroTargets.protein}g P, ${totals.carbs}/${macroTargets.carbs}g C, `
    + `${totals.fat}/${macroTargets.fat}g F (${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`
    + (recentWeighIns ? `, ${recentWeighIns.length} recent weigh-in${recentWeighIns.length === 1 ? '' : 's'}).` : ').');

  return okResult(summary, payload);
}

function foodSignature(food: FoodRow): string {
  return [
    normalizeFoodName(food.name),
    roundTo(num(food.calories), 1),
    roundTo(num(food.protein), 1),
    roundTo(num(food.carbs), 1),
    roundTo(num(food.fat), 1),
    roundTo(num(food.serving_size, 1), 2),
    (food.serving_unit || 'serving').trim().toLowerCase(),
  ].join('|');
}

function foodSourcePriority(source: string | null | undefined): number {
  if (source === 'saved_meal' || source === 'custom') return 0;
  return 1;
}

async function runSearchFoods(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);

  let query: string | null = null;
  if (args.query !== undefined) {
    if (typeof args.query !== 'string') {
      throw new ToolValidationError('query must be a string.');
    }
    const trimmed = args.query.trim();
    if (trimmed.length > MAX_SEARCH_QUERY_LEN) {
      throw new ToolValidationError(`query must be at most ${MAX_SEARCH_QUERY_LEN} characters.`);
    }
    query = trimmed.length > 0 ? trimmed : null;
  }

  let limit = DEFAULT_SEARCH_LIMIT;
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_SEARCH_LIMIT) {
      throw new ToolValidationError(`limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}.`);
    }
    limit = args.limit;
  }

  // Over-fetch slightly so filtering device-only stubs and collapsing duplicate rows
  // still fills up to `limit` results.
  const fetchLimit = Math.min(limit * 3, 150);
  const rawRows = await ctx.repo.searchUserFoods(ctx.userId, query, fetchLimit);

  const visible = rawRows.filter((row) => !isDeviceOnlyFoodStub(row) && row.name.trim().length > 0);

  // Deduplicate identical name + macros + serving basis, preferring saved_meal/custom rows
  // and composed meals over flat duplicates.
  const bySignature = new Map<string, FoodRow>();
  for (const row of visible) {
    const key = foodSignature(row);
    const existing = bySignature.get(key);
    if (!existing) {
      bySignature.set(key, row);
    } else {
      const rowPrio = foodSourcePriority(row.source);
      const existingPrio = foodSourcePriority(existing.source);
      const rowComposed = Boolean(parseRawMealComposition(row.description));
      const existingComposed = Boolean(parseRawMealComposition(existing.description));
      if (rowPrio < existingPrio || (rowPrio === existingPrio && rowComposed && !existingComposed)) {
        bySignature.set(key, row);
      }
    }
  }

  const normalizedQuery = query ? normalizeFoodName(query) : null;
  const deduped = [...bySignature.values()];
  if (normalizedQuery) {
    deduped.sort((a, b) => {
      const aStarts = normalizeFoodName(a.name).startsWith(normalizedQuery) ? 0 : 1;
      const bStarts = normalizeFoodName(b.name).startsWith(normalizedQuery) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      const aPrio = foodSourcePriority(a.source);
      const bPrio = foodSourcePriority(b.source);
      if (aPrio !== bPrio) return aPrio - bPrio;
      return (b.created_at ?? '').localeCompare(a.created_at ?? '');
    });
  }

  const topRows = deduped.slice(0, limit);
  const hydration = await hydrateFoodsForRead(topRows, ctx);
  const foods = topRows.map((row) => formatFoodOutput(row, hydration.resolvedServings));

  const payload: Record<string, unknown> = {
    query,
    count: foods.length,
    foods,
    ...(hydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };

  const summary = query
    ? `Found ${foods.length} food${foods.length === 1 ? '' : 's'} matching "${query}".`
    : `Returned ${foods.length} recent food${foods.length === 1 ? '' : 's'}.`;

  return okResult(summary, payload);
}

function parseOptionalDescription(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ToolValidationError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_DESCRIPTION_LEN) {
    throw new ToolValidationError(`${field} must be at most ${MAX_DESCRIPTION_LEN} characters.`);
  }
  return trimmed.length > 0 ? trimmed : null;
}

const MACRO_FIELDS = ['calories', 'protein', 'carbs', 'fat'] as const;

async function runCreateFood(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const name = parseNonEmptyString(args.name, 'name', MAX_FOOD_NAME_LEN);
  const hasIngredients = args.ingredients !== undefined;
  const hasMacroField = MACRO_FIELDS.some((key) => args[key] !== undefined);

  if (hasIngredients && hasMacroField) {
    throw new ToolValidationError('Provide either ingredients or flat macro fields (calories, protein, carbs, fat), not both.');
  }
  if (hasIngredients && args.description !== undefined && args.description !== null) {
    throw new ToolValidationError('Omit description when passing ingredients (composition is stored automatically).');
  }
  if (!hasIngredients && !hasMacroField) {
    throw new ToolValidationError('Provide either flat macros (calories, protein, carbs, fat) or an ingredients array.');
  }

  const servingSize = args.serving_size === undefined
    ? 1
    : roundTo(parsePositiveNumber(args.serving_size, 'serving_size', MAX_SERVING_SIZE), 2);
  if (servingSize <= 0) {
    throw new ToolValidationError('serving_size must be greater than 0.');
  }
  const servingUnit = args.serving_unit === undefined
    ? (hasIngredients ? 'meal' : 'serving')
    : parseNonEmptyString(args.serving_unit, 'serving_unit', MAX_SERVING_UNIT_LEN);

  let calories: number;
  let protein: number;
  let carbs: number;
  let fat: number;
  let description: string | null;

  if (hasIngredients) {
    const parsedIngredients = parseIngredientInputs(args.ingredients, 'ingredients');
    const composed = await resolveComposedMeal(parsedIngredients, ctx);
    calories = composed.calories;
    protein = composed.protein;
    carbs = composed.carbs;
    fat = composed.fat;
    description = composed.description;
  } else {
    calories = roundTo(parseNonNegativeNumber(args.calories, 'calories', MAX_CALORIES), 1);
    protein = roundTo(parseNonNegativeNumber(args.protein, 'protein', MAX_MACRO_GRAMS), 1);
    carbs = roundTo(parseNonNegativeNumber(args.carbs, 'carbs', MAX_MACRO_GRAMS), 1);
    fat = roundTo(parseNonNegativeNumber(args.fat, 'fat', MAX_MACRO_GRAMS), 1);
    description = parseOptionalDescription(args.description, 'description');
  }

  const inserted = await ctx.repo.insertFood({
    user_id: ctx.userId,
    name,
    calories,
    protein,
    carbs,
    fat,
    serving_size: servingSize,
    serving_unit: servingUnit,
    source: 'saved_meal',
    ...(description !== null ? { description } : {}),
  });

  const formatted = formatFoodOutput(inserted);
  const action = await recordAgentAction(ctx, 'create_food', `Saved ${formatted.name}`, {
    kind: 'create_food',
    food_id: inserted.id,
    food_name: formatted.name,
    calories: formatted.calories,
  });

  const payload: Record<string, unknown> = {
    created: true,
    food: formatted,
    ...(action ? { action_id: action.id } : {}),
  };

  const ingredientNote = formatted.is_composed_meal && formatted.ingredients
    ? ` with ${formatted.ingredients.length} ingredient${formatted.ingredients.length === 1 ? '' : 's'}`
    : '';
  const summary =
    `Saved "${formatted.name}"${ingredientNote} `
    + `(${formatted.calories} kcal, ${formatted.protein}g P, ${formatted.carbs}g C, ${formatted.fat}g F per ${formatted.serving_size} ${formatted.serving_unit}).`;

  return okResult(summary, payload);
}

const UPDATE_FOOD_FIELDS = [
  'name',
  'calories',
  'protein',
  'carbs',
  'fat',
  'serving_size',
  'serving_unit',
  'description',
  'ingredients',
] as const;

async function runUpdateFood(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const foodId = parseUuidArg(args.food_id, 'food_id');

  const hasUpdate = UPDATE_FOOD_FIELDS.some((key) => args[key] !== undefined);
  if (!hasUpdate) {
    throw new ToolValidationError(
      'Provide at least one field to update: name, calories, protein, carbs, fat, serving_size, serving_unit, description, or ingredients.',
    );
  }

  const hasIngredients = args.ingredients !== undefined;
  const hasMacroField = MACRO_FIELDS.some((key) => args[key] !== undefined);
  if (hasIngredients && hasMacroField) {
    throw new ToolValidationError('Provide either ingredients or flat macro fields (calories, protein, carbs, fat), not both.');
  }
  if (hasIngredients && args.description !== undefined && args.description !== null) {
    throw new ToolValidationError('Omit description when passing ingredients (composition is stored automatically).');
  }

  let updatePastLogs = false;
  if (args.update_past_logs !== undefined) {
    if (typeof args.update_past_logs !== 'boolean') {
      throw new ToolValidationError('update_past_logs must be a boolean.');
    }
    updatePastLogs = args.update_past_logs;
  }

  const existing = await ctx.repo.getFoodById(foodId);
  if (!existing || existing.user_id !== ctx.userId) {
    throw new ToolValidationError('Food not found or not owned by user.');
  }
  if (isDeviceOnlyFoodStub(existing) || (existing.source && NON_EDITABLE_FOOD_SOURCES.has(existing.source))) {
    throw new ToolValidationError('Only user-created or saved foods can be edited.');
  }

  const nextName = args.name === undefined
    ? existing.name.trim()
    : parseNonEmptyString(args.name, 'name', MAX_FOOD_NAME_LEN);
  const nextServingSize = args.serving_size === undefined
    ? Math.max(0.01, roundTo(num(existing.serving_size, 1), 2))
    : roundTo(parsePositiveNumber(args.serving_size, 'serving_size', MAX_SERVING_SIZE), 2);
  if (nextServingSize <= 0) {
    throw new ToolValidationError('serving_size must be greater than 0.');
  }
  const nextServingUnit = args.serving_unit === undefined
    ? (existing.serving_unit?.trim() || 'serving')
    : parseNonEmptyString(args.serving_unit, 'serving_unit', MAX_SERVING_UNIT_LEN);

  let nextCalories = roundTo(num(existing.calories), 1);
  let nextProtein = roundTo(num(existing.protein), 1);
  let nextCarbs = roundTo(num(existing.carbs), 1);
  let nextFat = roundTo(num(existing.fat), 1);
  let nextDescription: string | null = existing.description ?? null;

  if (hasIngredients) {
    const parsedIngredients = parseIngredientInputs(args.ingredients, 'ingredients');
    const composed = await resolveComposedMeal(parsedIngredients, ctx);
    nextCalories = composed.calories;
    nextProtein = composed.protein;
    nextCarbs = composed.carbs;
    nextFat = composed.fat;
    nextDescription = composed.description;
  } else {
    if (args.calories !== undefined) nextCalories = roundTo(parseNonNegativeNumber(args.calories, 'calories', MAX_CALORIES), 1);
    if (args.protein !== undefined) nextProtein = roundTo(parseNonNegativeNumber(args.protein, 'protein', MAX_MACRO_GRAMS), 1);
    if (args.carbs !== undefined) nextCarbs = roundTo(parseNonNegativeNumber(args.carbs, 'carbs', MAX_MACRO_GRAMS), 1);
    if (args.fat !== undefined) nextFat = roundTo(parseNonNegativeNumber(args.fat, 'fat', MAX_MACRO_GRAMS), 1);

    const existingWasComposed = Boolean(parseRawMealComposition(existing.description));
    const totals = { calories: nextCalories, protein: nextProtein, carbs: nextCarbs, fat: nextFat };
    const changedMacros = MACRO_FIELDS.some((field) => totals[field] !== roundTo(num(existing[field]), 1));
    if (existingWasComposed && !changedMacros) {
      // Search returns description: null alongside the ingredients. Echoing
      // that value on a rename must not overwrite the recipe stored here.
      if (parseOptionalDescription(args.description, 'description') !== null) {
        throw new ToolValidationError('A meal with ingredients cannot store a separate note. Omit description to keep the ingredients.');
      }
    } else if (args.description !== undefined || existingWasComposed) {
      // A real override of the totals replaces the recipe with a plain food.
      nextDescription = parseOptionalDescription(args.description, 'description');
    }
  }

  const oldCalories = roundTo(num(existing.calories), 1);

  if (!updatePastLogs) {
    // Match hyPer's saved-meal snapshot model: insert fresh saved_meal row and retire old row
    // so historical nutrition_logs preserve their original macros.
    const replacement: NewFoodInsert = {
      user_id: ctx.userId,
      name: nextName,
      calories: nextCalories,
      protein: nextProtein,
      carbs: nextCarbs,
      fat: nextFat,
      serving_size: nextServingSize,
      serving_unit: nextServingUnit,
      source: 'saved_meal',
      description: nextDescription,
    };
    const oldSource = existing.source || 'saved_meal';
    const barcode = existing.external_id && (existing.external_source === 'barcode' || existing.external_source === 'open_food_facts')
      ? { external_source: existing.external_source, external_id: existing.external_id } : null;
    // Both versions commit together. Retire the old one first to release any
    // unique barcode, keeping the same columns on both rows for the batch.
    const noBarcode = { external_source: null, external_id: null };
    const { id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, description } = existing;
    const inserted = { ...replacement, id: ctx.generateId(), ...(barcode ?? noBarcode) };
    await ctx.repo.saveFoodVersions({
      id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, description: description ?? null,
      source: 'manual_entry', ...noBarcode,
    }, inserted);

    const formatted = formatFoodOutput(inserted);
    const action = await recordAgentAction(ctx, 'update_food', `Updated ${formatted.name}`, {
      kind: 'update_food',
      // Older apps skip unknown modes. Their ordinary snapshot Undo would
      // remove the barcode from the replacement without putting it back.
      ...(barcode ? { mode: 'barcode_snapshot' as const, barcode } : { mode: 'snapshot' as const }),
      food_name: formatted.name,
      new_food_id: inserted.id,
      old_food_id: existing.id,
      old_source: oldSource,
      old_calories: oldCalories,
      new_calories: formatted.calories,
    });

    const payload: Record<string, unknown> = {
      updated: true,
      update_past_logs: false,
      replaced_food_id: existing.id,
      food: formatted,
      ...(action ? { action_id: action.id } : {}),
    };

    const summary =
      `Updated "${formatted.name}" (${formatted.calories} kcal, ${formatted.protein}g P, ${formatted.carbs}g C, ${formatted.fat}g F; `
      + 'past logs kept their original values).';

    return okResult(summary, payload);
  }

  const patch: FoodPatch = {
    name: nextName,
    calories: nextCalories,
    protein: nextProtein,
    carbs: nextCarbs,
    fat: nextFat,
    serving_size: nextServingSize,
    serving_unit: nextServingUnit,
    description: nextDescription,
  };

  const beforeSnapshot = {
    name: existing.name,
    calories: oldCalories,
    protein: roundTo(num(existing.protein), 1),
    carbs: roundTo(num(existing.carbs), 1),
    fat: roundTo(num(existing.fat), 1),
    serving_size: Math.max(0.01, roundTo(num(existing.serving_size, 1), 2)),
    serving_unit: existing.serving_unit?.trim() || 'serving',
    description: existing.description ?? null,
  };

  const updated = await ctx.repo.updateFood(ctx.userId, existing.id, patch);
  if (!updated) {
    throw new ToolValidationError('Food not found or not owned by user.');
  }

  const formatted = formatFoodOutput(updated);
  const action = await recordAgentAction(ctx, 'update_food', `Updated ${formatted.name}`, {
    kind: 'update_food',
    mode: 'in_place',
    food_name: formatted.name,
    food_id: updated.id,
    old_calories: oldCalories,
    new_calories: formatted.calories,
    before: beforeSnapshot,
  });

  const payload: Record<string, unknown> = {
    updated: true,
    update_past_logs: true,
    food: formatted,
    ...(action ? { action_id: action.id } : {}),
  };

  const summary =
    `Updated "${formatted.name}" in-place (${formatted.calories} kcal, ${formatted.protein}g P, ${formatted.carbs}g C, ${formatted.fat}g F; `
    + 'existing logs updated too).';

  return okResult(summary, payload);
}

type ParsedLogItem =
  | { kind: 'existing'; foodId: string; servings: number }
  | {
      kind: 'inline';
      name: string;
      calories: number;
      protein: number;
      carbs: number;
      fat: number;
      servings: number;
      servingSize: number;
      servingUnit: string;
      description: string | null;
      saveAsMeal: boolean;
    }
  | {
      kind: 'composed';
      name: string;
      ingredients: ParsedIngredientInput[];
      servings: number;
      servingSize: number;
      servingUnit: string;
      saveAsMeal: boolean;
    };

const SINGLE_ITEM_FIELDS = [
  'food_id',
  'servings',
  'name',
  'calories',
  'protein',
  'carbs',
  'fat',
  'serving_size',
  'serving_unit',
  'description',
  'ingredients',
  'save_as_meal',
] as const;

const INLINE_ONLY_FIELDS = [
  'name',
  'calories',
  'protein',
  'carbs',
  'fat',
  'serving_size',
  'serving_unit',
  'description',
  'ingredients',
  'save_as_meal',
] as const;

function parseLogItem(raw: unknown, prefix: string): ParsedLogItem {
  const item = asRecord(raw, prefix);
  const hasFoodId = item.food_id !== undefined;
  const hasInlineField = INLINE_ONLY_FIELDS.some((key) => item[key] !== undefined);

  if (hasFoodId && hasInlineField) {
    throw new ToolValidationError(`${prefix} cannot specify both food_id and inline food fields.`);
  }

  if (hasFoodId) {
    const foodId = parseUuidArg(item.food_id, `${prefix}.food_id`);
    const servings = item.servings === undefined
      ? 1
      : roundTo(parsePositiveNumber(item.servings, `${prefix}.servings`, MAX_SERVINGS), 2);
    if (servings <= 0) {
      throw new ToolValidationError(`${prefix}.servings must be greater than 0.`);
    }
    return { kind: 'existing', foodId, servings };
  }

  if (!hasInlineField) {
    throw new ToolValidationError(
      `${prefix} must provide either food_id, inline food details (name, calories, protein, carbs, fat), or a composed meal (name + ingredients).`,
    );
  }

  const name = parseNonEmptyString(item.name, `${prefix}.name`, MAX_FOOD_NAME_LEN);
  const servings = item.servings === undefined
    ? 1
    : roundTo(parsePositiveNumber(item.servings, `${prefix}.servings`, MAX_SERVINGS), 2);
  if (servings <= 0) {
    throw new ToolValidationError(`${prefix}.servings must be greater than 0.`);
  }
  const servingSize = item.serving_size === undefined
    ? 1
    : roundTo(parsePositiveNumber(item.serving_size, `${prefix}.serving_size`, MAX_SERVING_SIZE), 2);
  if (servingSize <= 0) {
    throw new ToolValidationError(`${prefix}.serving_size must be greater than 0.`);
  }
  let saveAsMeal = false;
  if (item.save_as_meal !== undefined) {
    if (typeof item.save_as_meal !== 'boolean') {
      throw new ToolValidationError(`${prefix}.save_as_meal must be a boolean.`);
    }
    saveAsMeal = item.save_as_meal;
  }

  const hasIngredients = item.ingredients !== undefined;
  const hasMacroField = MACRO_FIELDS.some((key) => item[key] !== undefined);

  if (hasIngredients) {
    if (hasMacroField) {
      throw new ToolValidationError(`${prefix} cannot specify both ingredients and flat macro fields.`);
    }
    if (item.description !== undefined && item.description !== null) {
      throw new ToolValidationError(`${prefix} cannot specify description when passing ingredients.`);
    }
    const servingUnit = item.serving_unit === undefined
      ? 'meal'
      : parseNonEmptyString(item.serving_unit, `${prefix}.serving_unit`, MAX_SERVING_UNIT_LEN);
    return {
      kind: 'composed',
      name,
      ingredients: parseIngredientInputs(item.ingredients, `${prefix}.ingredients`),
      servings,
      servingSize,
      servingUnit,
      saveAsMeal,
    };
  }

  const calories = roundTo(parseNonNegativeNumber(item.calories, `${prefix}.calories`, MAX_CALORIES), 1);
  const protein = roundTo(parseNonNegativeNumber(item.protein, `${prefix}.protein`, MAX_MACRO_GRAMS), 1);
  const carbs = roundTo(parseNonNegativeNumber(item.carbs, `${prefix}.carbs`, MAX_MACRO_GRAMS), 1);
  const fat = roundTo(parseNonNegativeNumber(item.fat, `${prefix}.fat`, MAX_MACRO_GRAMS), 1);
  const servingUnit = item.serving_unit === undefined
    ? 'serving'
    : parseNonEmptyString(item.serving_unit, `${prefix}.serving_unit`, MAX_SERVING_UNIT_LEN);
  const description = parseOptionalDescription(item.description, `${prefix}.description`);

  return {
    kind: 'inline',
    name,
    calories,
    protein,
    carbs,
    fat,
    servings,
    servingSize,
    servingUnit,
    description,
    saveAsMeal,
  };
}

async function runLogFood(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const now = ctx.now();
  const explicitTz = args.timezone === undefined ? undefined : parseTimezoneArg(args.timezone, 'timezone');
  const parsedLoggedAt = args.logged_at === undefined
    ? null
    : parseIsoTimestampArgDetailed(args.logged_at, 'logged_at');
  // A clock time with its own local day is enough. Otherwise we need the
  // profile to choose the day or place a meal at the right local hour.
  const needsLocalTime = !parsedLoggedAt || (!parsedLoggedAt.offsetDate && args.date === undefined);
  const timezone = await resolveUserTimezone(ctx, explicitTz, needsLocalTime);
  const todayLocal = dateInTimezone(now, timezone);

  const defaultDate = parsedLoggedAt
    ? (parsedLoggedAt.offsetDate ?? dateInTimezone(new Date(parsedLoggedAt.iso), timezone))
    : todayLocal;

  const date = parseDateArg(args.date, 'date', defaultDate);
  const meal: MealName = args.meal === undefined ? 'snack' : parseMealArg(args.meal, 'meal');
  const loggedAt = parsedLoggedAt
    ? parsedLoggedAt.iso
    : (date === todayLocal ? now.toISOString() : localMealTime(date, meal, timezone));

  const hasItemsArray = args.items !== undefined;
  const hasSingleFields = SINGLE_ITEM_FIELDS.some((key) => args[key] !== undefined);

  if (hasItemsArray && hasSingleFields) {
    throw new ToolValidationError('Provide either an items array or top-level single-item fields, not both.');
  }

  let parsedItems: ParsedLogItem[];
  if (hasItemsArray) {
    if (!Array.isArray(args.items) || args.items.length === 0) {
      throw new ToolValidationError('items must be a non-empty array of food items.');
    }
    if (args.items.length > MAX_LOG_ITEMS) {
      throw new ToolValidationError(`At most ${MAX_LOG_ITEMS} items can be logged in one call.`);
    }
    parsedItems = args.items.map((item, index) => parseLogItem(item, `items[${index}]`));
  } else if (hasSingleFields) {
    const single: Record<string, unknown> = {};
    for (const key of SINGLE_ITEM_FIELDS) {
      if (args[key] !== undefined) single[key] = args[key];
    }
    parsedItems = [parseLogItem(single, 'item')];
  } else {
    throw new ToolValidationError('Provide items or single-item fields (food_id, inline macros, or name + ingredients).');
  }

  // Batch-read every referenced food_id across top-level items and composed
  // ingredients in a single query BEFORE inserting anything (fail-fast).
  const referencedIds: string[] = [];
  const seenRefIds = new Set<string>();
  const addRefId = (id: string) => {
    if (!seenRefIds.has(id)) {
      seenRefIds.add(id);
      referencedIds.push(id);
    }
  };
  for (const item of parsedItems) {
    if (item.kind === 'existing') addRefId(item.foodId);
    else if (item.kind === 'composed') {
      for (const ingredient of item.ingredients) {
        if (ingredient.kind === 'existing') addRefId(ingredient.foodId);
      }
    }
  }
  const prefetchedFoods = new Map<string, FoodRow>();
  if (referencedIds.length > 0) {
    const fetched = await ctx.repo.getFoodsByIds(referencedIds);
    for (const food of fetched) prefetchedFoods.set(food.id, food);
  }

  const rawExistingFoods: FoodRow[] = [];
  const rawExistingFoodIds = new Set<string>();
  const resolvedComposedByIndex = new Map<number, Awaited<ReturnType<typeof resolveComposedMeal>>>();
  for (let index = 0; index < parsedItems.length; index++) {
    const item = parsedItems[index];
    if (item.kind === 'existing') {
      if (rawExistingFoodIds.has(item.foodId)) continue;
      const food = prefetchedFoods.get(item.foodId);
      if (!food) {
        throw new ToolValidationError(`Food not found or not accessible: ${item.foodId}`);
      }
      rawExistingFoodIds.add(item.foodId);
      rawExistingFoods.push(food);
    } else if (item.kind === 'composed') {
      resolvedComposedByIndex.set(index, await resolveComposedMeal(item.ingredients, ctx, prefetchedFoods));
    }
  }

  const existingHydration = await hydrateFoodsForRead(rawExistingFoods, ctx);
  for (const rawFood of rawExistingFoods) {
    if (existingHydration.unresolvedStubIds.has(rawFood.id)) {
      throw new ToolValidationError(
        `Food ${rawFood.id} is a device-only brand food whose details are stored only on the user's phone; provide inline macros instead.`,
      );
    }
  }
  const existingFoodMap = existingHydration.byId;

  const pendingFoodInserts: Array<{ itemIndex: number; row: NewFoodInsert }> = [];
  for (let index = 0; index < parsedItems.length; index++) {
    const item = parsedItems[index];
    if (item.kind === 'composed') {
      const composed = resolvedComposedByIndex.get(index)!;
      pendingFoodInserts.push({
        itemIndex: index,
        row: {
          user_id: ctx.userId,
          name: item.name,
          calories: composed.calories,
          protein: composed.protein,
          carbs: composed.carbs,
          fat: composed.fat,
          serving_size: item.servingSize,
          serving_unit: item.servingUnit,
          source: item.saveAsMeal ? 'saved_meal' : 'manual_entry',
          description: composed.description,
        },
      });
    } else if (item.kind === 'inline') {
      pendingFoodInserts.push({
        itemIndex: index,
        row: {
          user_id: ctx.userId,
          name: item.name,
          calories: item.calories,
          protein: item.protein,
          carbs: item.carbs,
          fat: item.fat,
          serving_size: item.servingSize,
          serving_unit: item.servingUnit,
          source: item.saveAsMeal ? 'saved_meal' : 'manual_entry',
          ...(item.description ? { description: item.description } : {}),
        },
      });
    }
  }

  const insertPendingFoods = async (): Promise<FoodRow[]> => {
    if (pendingFoodInserts.length === 0) return [];
    const rows = pendingFoodInserts.map((entry) => entry.row);
    const inserted = typeof ctx.repo.insertFoods === 'function'
      ? await ctx.repo.insertFoods(rows)
      : await Promise.all(rows.map((row) => ctx.repo.insertFood(row)));
    if (inserted.length !== pendingFoodInserts.length) {
      throw new Error('Could not insert foods');
    }
    return inserted;
  };

  // Resolve/create the group, read today's logs + macro targets, and bulk-insert
  // any new inline/composed foods together in one parallel roundtrip.
  const [{ group, allGroups }, existingLogs, insertedFoods, targetRow] = await Promise.all([
    resolveOrCreateGroup(ctx.repo, ctx.userId, date, meal),
    ctx.repo.getNutritionLogsForDate(ctx.userId, date),
    insertPendingFoods(),
    ctx.repo.getMacroTargets(ctx.userId),
  ]);
  const baseSortOrder = existingLogs.filter((log) => log.group_id === group.id).length;
  const mealType = legacyMealTypeForGroup(group);

  const insertedFoodByItemIndex = new Map<number, FoodRow>();
  for (let i = 0; i < pendingFoodInserts.length; i++) {
    insertedFoodByItemIndex.set(pendingFoodInserts[i].itemIndex, insertedFoods[i]);
  }

  const resolvedFoods: Array<{ food: FoodRow; servings: number; createdFood: boolean; logSource: string }> =
    parsedItems.map((item, index) => {
      if (item.kind === 'existing') {
        const food = existingFoodMap.get(item.foodId) as FoodRow;
        return {
          food,
          servings: item.servings,
          createdFood: false,
          logSource: food.source === 'usda' ? 'usda' : 'manual',
        };
      }
      const inserted = insertedFoodByItemIndex.get(index) as FoodRow;
      return {
        food: inserted,
        servings: item.servings,
        createdFood: true,
        logSource: item.kind === 'composed' ? 'meal_builder' : 'manual',
      };
    });

  const logInserts: NewNutritionLogInsert[] = resolvedFoods.map(({ food, servings, logSource }, index) => ({
    user_id: ctx.userId,
    date,
    logged_at: loggedAt,
    food_id: food.id,
    servings,
    meal_type: mealType,
    group_id: group.id,
    sort_order: baseSortOrder + index,
    source: logSource,
  }));

  const insertedLogs = await ctx.repo.insertNutritionLogs(logInserts);

  let totalCalories = 0;
  let totalProtein = 0;
  let totalCarbs = 0;
  let totalFat = 0;

  const entries = insertedLogs.map((log, index) => {
    const resolved = resolvedFoods[index];
    const food = resolved?.food ?? existingFoodMap.get(log.food_id) ?? null;
    const servings = num(log.servings, 0);
    if (food) {
      totalCalories += num(food.calories) * servings;
      totalProtein += num(food.protein) * servings;
      totalCarbs += num(food.carbs) * servings;
      totalFat += num(food.fat) * servings;
    }
    return {
      ...formatEntryOutput(log, food, { unresolvedStub: false }),
      created_food: resolved?.createdFood ?? false,
    };
  });

  const loggedTotals = {
    calories: roundTo(totalCalories, 1),
    protein: roundTo(totalProtein, 1),
    carbs: roundTo(totalCarbs, 1),
    fat: roundTo(totalFat, 1),
  };

  // Never persist FatSecret food names or single-item macros into public.agent_actions.
  const persistedNameFor = (index: number): string => {
    const entry = entries[index];
    if (!entry) return 'Food';
    return existingHydration.hydratedStubIds.has(entry.food_id) ? DEVICE_ONLY_FOOD_NAME : entry.food_name;
  };
  const persistedFirstFoodName = persistedNameFor(0);
  const persistedActionSummary = entries.length === 1
    ? `Logged ${persistedFirstFoodName}`
    : entries.length === 2
      ? `Logged ${persistedNameFor(0)} and ${persistedNameFor(1)}`
      : `Logged ${entries.length} items`;
  const persistedTotalCalories = existingHydration.hydratedStubIds.size > 0
    ? roundTo(
        entries.reduce(
          (sum, entry) => sum + (existingHydration.hydratedStubIds.has(entry.food_id) ? 0 : entry.calories),
          0,
        ),
        1,
      )
    : loggedTotals.calories;

  const knownFoods = new Map<string, FoodRow>(existingFoodMap);
  for (const { food } of resolvedFoods) knownFoods.set(food.id, food);

  const [action, dayState] = await Promise.all([
    recordAgentAction(ctx, 'log_food', persistedActionSummary, {
      kind: 'log_food',
      date,
      meal,
      log_ids: insertedLogs.map((log) => log.id),
      total_calories: persistedTotalCalories,
      item_count: entries.length,
      first_food_name: persistedFirstFoodName,
    }),
    computeDayTotals(ctx, date, {
      logs: [...existingLogs, ...insertedLogs],
      targetRow,
      knownFoods,
    }),
  ]);

  const payload: Record<string, unknown> = {
    date,
    timezone,
    meal,
    group: {
      id: group.id,
      kind: group.kind,
      label: group.label,
      title: groupTitle(group, allGroups),
    },
    logged_totals: loggedTotals,
    ...dayState,
    entries,
    ...(action ? { action_id: action.id } : {}),
    ...(existingHydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };

  const summary =
    `Logged ${entries.length} item${entries.length === 1 ? '' : 's'} to ${groupTitle(group, allGroups)} on ${date} `
    + `(${loggedTotals.calories} kcal, ${loggedTotals.protein}g P, ${loggedTotals.carbs}g C, ${loggedTotals.fat}g F). `
    + dayTotalSummarySentence(dayState);

  return okResult(summary, payload);
}

async function runUpdateFoodLog(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const logId = parseUuidArg(args.log_id, 'log_id');

  const hasServings = args.servings !== undefined;
  const hasDate = args.date !== undefined;
  const hasLoggedAt = args.logged_at !== undefined;
  const hasMeal = args.meal !== undefined;

  if (!hasServings && !hasDate && !hasLoggedAt && !hasMeal) {
    throw new ToolValidationError('Provide at least one field to update: servings, date, logged_at, or meal.');
  }

  const nextServings = hasServings
    ? roundTo(parsePositiveNumber(args.servings, 'servings', MAX_SERVINGS), 2)
    : undefined;
  if (nextServings !== undefined && nextServings <= 0) {
    throw new ToolValidationError('servings must be greater than 0.');
  }
  const nextDateInput = hasDate ? parseDateArg(args.date, 'date', '') : undefined;
  const nextLoggedAt = hasLoggedAt ? parseIsoTimestampArg(args.logged_at, 'logged_at') : undefined;
  const nextMeal = hasMeal ? parseMealArg(args.meal, 'meal') : undefined;

  const existing = await ctx.repo.getNutritionLogById(ctx.userId, logId);
  if (!existing || existing.user_id !== ctx.userId) {
    throw new ToolValidationError('Food log entry not found.');
  }

  const patch: NutritionLogPatch = {};
  if (nextServings !== undefined) patch.servings = nextServings;
  if (nextLoggedAt !== undefined) patch.logged_at = nextLoggedAt;

  const targetDate = nextDateInput ?? existing.date;
  const dateChanged = targetDate !== existing.date;
  if (nextDateInput !== undefined) patch.date = targetDate;

  if (nextMeal !== undefined || dateChanged) {
    const resolvedMeal: MealName | null = nextMeal ?? existing.meal_type ?? null;
    if (resolvedMeal) {
      const [{ group }, targetDayLogs] = await Promise.all([
        resolveOrCreateGroup(ctx.repo, ctx.userId, targetDate, resolvedMeal),
        ctx.repo.getNutritionLogsForDate(ctx.userId, targetDate),
      ]);
      patch.group_id = group.id;
      patch.meal_type = legacyMealTypeForGroup(group);
      if (group.id !== existing.group_id) {
        patch.sort_order = targetDayLogs.filter((log) => log.id !== existing.id && log.group_id === group.id).length;
      }
    } else if (dateChanged) {
      patch.group_id = null;
      patch.meal_type = null;
    }
  }

  const beforeSnapshot = {
    id: existing.id,
    date: existing.date,
    logged_at: existing.logged_at ?? null,
    servings: roundTo(num(existing.servings, 0), 2),
    meal_type: existing.meal_type ?? null,
    group_id: existing.group_id ?? null,
    sort_order: existing.sort_order ?? 0,
  };

  const updated = await ctx.repo.updateNutritionLog(ctx.userId, logId, patch);
  if (!updated) {
    throw new ToolValidationError('Food log entry not found.');
  }

  const rawFood = updated.food !== undefined
    ? updated.food
    : (existing.food !== undefined ? existing.food : await ctx.repo.getFoodById(updated.food_id));
  const foodHydration = await hydrateFoodsForRead(rawFood ? [rawFood] : [], ctx);
  const food = rawFood ? (foodHydration.byId.get(rawFood.id) ?? rawFood) : null;
  const unresolvedStub = rawFood ? foodHydration.unresolvedStubIds.has(rawFood.id) : false;
  const entry = formatEntryOutput(updated, food, { unresolvedStub });
  // Never persist FatSecret food names into public.agent_actions.
  const persistedFoodName = rawFood && foodHydration.hydratedStubIds.has(rawFood.id)
    ? DEVICE_ONLY_FOOD_NAME
    : entry.food_name;

  const knownFoods = food ? new Map<string, FoodRow>([[food.id, food]]) : undefined;
  const [action, dayState] = await Promise.all([
    recordAgentAction(ctx, 'update_food_log', `Updated ${persistedFoodName}`, {
      kind: 'update_food_log',
      food_name: persistedFoodName,
      before: beforeSnapshot,
      after: {
        date: updated.date,
        logged_at: updated.logged_at ?? null,
        servings: roundTo(num(updated.servings, 0), 2),
        meal_type: updated.meal_type ?? null,
      },
    }),
    computeDayTotals(ctx, entry.date, { knownFoods }),
  ]);

  const payload: Record<string, unknown> = {
    updated: true,
    entry,
    ...dayState,
    ...(action ? { action_id: action.id } : {}),
    ...(foodHydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };

  const summary =
    `Updated "${entry.food_name}" (${entry.servings} serving${entry.servings === 1 ? '' : 's'}, `
    + `${entry.calories} kcal) on ${entry.date}. `
    + dayTotalSummarySentence(dayState);

  return okResult(summary, payload);
}

async function runDeleteFoodLog(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);
  const logId = parseUuidArg(args.log_id, 'log_id');

  const existing = await ctx.repo.getNutritionLogById(ctx.userId, logId);
  if (!existing || existing.user_id !== ctx.userId) {
    throw new ToolValidationError('Food log entry not found.');
  }

  const rawFood = existing.food !== undefined ? existing.food : await ctx.repo.getFoodById(existing.food_id);
  const foodHydration = await hydrateFoodsForRead(rawFood ? [rawFood] : [], ctx);
  const food = rawFood ? (foodHydration.byId.get(rawFood.id) ?? rawFood) : null;
  const unresolvedStub = rawFood ? foodHydration.unresolvedStubIds.has(rawFood.id) : false;
  const entry = formatEntryOutput(existing, food, { unresolvedStub });
  // Never persist FatSecret food names or single-item macros into public.agent_actions.
  const isHydratedStub = Boolean(rawFood && foodHydration.hydratedStubIds.has(rawFood.id));
  const persistedFoodName = isHydratedStub ? DEVICE_ONLY_FOOD_NAME : entry.food_name;
  const persistedCalories = isHydratedStub ? 0 : entry.calories;

  const deleted = await ctx.repo.deleteNutritionLog(ctx.userId, logId);
  if (!deleted) {
    throw new ToolValidationError('Food log entry not found.');
  }

  const [action, dayState] = await Promise.all([
    recordAgentAction(ctx, 'delete_food_log', `Removed ${persistedFoodName}`, {
      kind: 'delete_food_log',
      food_name: persistedFoodName,
      calories: persistedCalories,
      deleted_row: {
        id: existing.id,
        date: existing.date,
        logged_at: existing.logged_at ?? null,
        food_id: existing.food_id,
        servings: roundTo(num(existing.servings, 0), 2),
        meal_type: existing.meal_type ?? null,
        group_id: existing.group_id ?? null,
        sort_order: existing.sort_order ?? 0,
        source: existing.source || 'manual',
      },
    }),
    computeDayTotals(ctx, entry.date),
  ]);

  const payload: Record<string, unknown> = {
    deleted: true,
    entry,
    ...dayState,
    ...(action ? { action_id: action.id } : {}),
    ...(foodHydration.usedFatSecret ? { food_data_attribution: FATSECRET_ATTRIBUTION } : {}),
  };

  const summary = `Deleted "${entry.food_name}" (${entry.calories} kcal) from ${entry.date}. ${dayTotalSummarySentence(dayState)}`;
  return okResult(summary, payload);
}

async function runLogBodyWeight(rawArgs: unknown, ctx: ToolContext): Promise<McpToolCallResult> {
  const args = asRecord(rawArgs);

  if (typeof args.weight !== 'number' || !Number.isFinite(args.weight) || args.weight <= 0) {
    throw new ToolValidationError('weight must be a positive finite number.');
  }
  if (args.unit !== 'lb' && args.unit !== 'kg') {
    throw new ToolValidationError('unit must be "lb" or "kg".');
  }

  const weight = args.weight;
  const unit: WeightUnit = args.unit;
  const measuredAt = args.measured_at === undefined
    ? ctx.now().toISOString()
    : parseIsoTimestampArg(args.measured_at, 'measured_at');

  const kilograms = unit === 'lb' ? lbToKg(weight) : roundTo(weight, 3);
  if (!Number.isFinite(kilograms) || kilograms <= 0 || kilograms >= 500) {
    throw new ToolValidationError('weight must convert to greater than 0 kg and less than 500 kg.');
  }

  const id = ctx.generateId();
  const saved = await ctx.repo.insertBodyWeight({
    id,
    user_id: ctx.userId,
    source: 'manual',
    external_id: `agent:${id}`,
    measured_at: measuredAt,
    kilograms,
    source_bundle: 'agent',
    source_name: 'Agent',
  });

  const savedKg = roundTo(num(saved.kilograms), 3);
  const savedLb = kgToLb(savedKg);

  const action = await recordAgentAction(ctx, 'log_body_weight', 'Logged body weight', {
    kind: 'log_body_weight',
    weight_id: saved.id,
    kilograms: savedKg,
    measured_at: saved.measured_at,
  });

  const payload: Record<string, unknown> = {
    id: saved.id,
    measured_at: saved.measured_at,
    kilograms: savedKg,
    pounds: savedLb,
    source: saved.source,
    external_id: saved.external_id,
    source_bundle: saved.source_bundle,
    source_name: saved.source_name,
    ...(action ? { action_id: action.id } : {}),
  };

  const summary = `Logged body weight: ${savedLb} lb (${savedKg} kg) at ${saved.measured_at}.`;
  return okResult(summary, payload);
}

const TOOL_HANDLERS: Record<string, (rawArgs: unknown, ctx: ToolContext) => Promise<McpToolCallResult>> = {
  get_nutrition_summary: runNutritionSummary,
  get_weight_history: runWeightHistory,
  get_workout_history: runWorkoutHistory,
  get_programs: runPrograms,
  search_exercises: runSearchExercises,
  create_program: runCreateProgram,
  update_program: runUpdateProgram,
  get_activity_history: runActivityHistory,
  get_weekly_set_limits: runWeeklySetLimits,
  get_nutrition_profile: runNutritionProfile,
  update_workout_set: runUpdateWorkoutSet,
  get_day_summary: runGetDaySummary,
  search_foods: runSearchFoods,
  create_food: runCreateFood,
  update_food: runUpdateFood,
  log_food: runLogFood,
  update_food_log: runUpdateFoodLog,
  delete_food_log: runDeleteFoodLog,
  log_body_weight: runLogBodyWeight,
};

export function hasTool(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(TOOL_HANDLERS, name);
}

export async function executeTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolContext,
  log: (message: string, error?: unknown) => void,
): Promise<McpToolCallResult> {
  const handler = TOOL_HANDLERS[name];
  if (!handler) {
    return errorResult(`Unknown tool: ${name}`);
  }
  try {
    return await handler(rawArgs, ctx);
  } catch (error) {
    if (error instanceof ToolValidationError) {
      return errorResult(error.message);
    }
    log(`mcp: tool ${name} failed`, error);
    return errorResult(`Failed to run ${name}. Try again.`);
  }
}
