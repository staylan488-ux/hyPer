// The nutrition_logs -> foods join shared by Today, Fuel, Progress and the
// adaptive expenditure estimator.
//
// supabase/schema.sql declares nutrition_logs.food_id REFERENCES foods(id), so
// PostgREST could embed foods in one request. That snapshot was never checked
// against production and no migration creates the constraint, so the join
// stays two reads until the relationship is confirmed there. Food ids go in
// chunks so a month of many distinct (imported) foods cannot overflow the URL.
//
// Callers keep their own error policy: a failure in either request comes back
// as `error`, the same way a single embedded request would fail.
//
// A FatSecret food's row holds only its IDs (src/lib/deviceFoods.ts). Every
// read here fills such rows in from the phone, and asks FatSecret again for
// the ones the phone does not hold, so no caller sees a stub it could have
// been spared.

import type { PostgrestError } from '@supabase/supabase-js';
import { resolveDeviceFoods } from './deviceFoodRefill';
import { supabase } from './supabase';

export const FOOD_ID_CHUNK_SIZE = 200;
const LOG_PAGE_SIZE = 1_000;

export interface NutritionLogDateRange {
  from: string;
  /** Inclusive. Omitted means no upper bound. */
  to?: string;
}

export type NutritionLogWithFood<Log, Food> = Log & { food: Food | null };

export interface NutritionLogsWithFoodsResult<Log, Food> {
  data: NutritionLogWithFood<Log, Food>[] | null;
  error: PostgrestError | null;
  /**
   * True when a device-only food's details could not be read this time (see
   * deviceFoodRefill): those foods count as nothing, so a sum over `data` is
   * short. Screens show what there is; a figure that is saved or acted on
   * should wait for a complete read.
   */
  incomplete?: boolean;
}

/** What tells a device-only food from any other, read with every food. */
const DEVICE_FOOD_COLUMNS = ['name', 'source', 'external_source', 'external_id'];
type DeviceFoodColumns = { name?: string | null; source?: string | null; external_source?: string | null; external_id?: string | null };

/** `columns` plus the ones a device-only food is recognised by. */
export function withDeviceFoodColumns(columns: string): string {
  const asked = columns.split(',').map((column) => column.trim());
  if (asked.includes('*')) return columns;
  const added = DEVICE_FOOD_COLUMNS.filter((column) => !asked.includes(column));
  return added.length > 0 ? `${columns}, ${added.join(', ')}` : columns;
}

function chunk<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

/** Food rows by id, in chunks so many distinct ids cannot overflow the URL. */
function requestFoods(ids: string[], foodColumns: string) {
  return chunk(ids, FOOD_ID_CHUNK_SIZE).map((part) => supabase.from('foods').select(foodColumns).in('id', part));
}

/**
 * Read whole days before looking up their foods. On a full page the last
 * day may be cut short: leave it out and start the next page there. This
 * keeps the small totals reads free of per-entry ids and avoids row offsets
 * that shift when an earlier entry is added or removed.
 */
async function readLogs<Log>(userId: string, range: NutritionLogDateRange, columns: string) {
  const fields = columns.split(',').map((field) => field.trim());
  const withDate = fields.includes('*') || fields.includes('date') ? columns : `${columns}, date`;
  const withId = fields.includes('*') || fields.includes('id') ? withDate : `${withDate}, id`;
  const logs: Log[] = [];
  let from = range.from;
  let byId = false;
  let afterId: string | null = null;
  for (;;) {
    let query = supabase.from('nutrition_logs').select(byId ? withId : withDate)
      .eq('user_id', userId).gte('date', from);
    if (range.to !== undefined) query = query.lte('date', range.to);
    if (afterId !== null) query = query.gt('id', afterId);
    const { data, error } = await query.order(byId ? 'id' : 'date').limit(LOG_PAGE_SIZE);
    if (error) return { data: null, error };
    const page = (data ?? []) as unknown as (Log & { date: string; id?: string })[];
    if (page.length < LOG_PAGE_SIZE) return { data: logs.concat(page), error: null };

    const last = page[page.length - 1];
    if (byId) {
      if (!last.id || last.id === afterId) throw new Error('Could not read the rest of the food diary');
      logs.push(...page);
      afterId = last.id;
      continue;
    }
    const boundary = page.findIndex((row) => row.date === last.date);
    logs.push(...page.slice(0, boundary));
    from = last.date;
    // One day can fill a page by itself (a large import). Read the rest
    // by unique entry id, including that entire day, so we still advance.
    if (boundary === 0) byId = true;
  }
}

/**
 * A user's logs in a date range, each with its food (or `food: null` when the
 * food row is missing). `logColumns` must include food_id and `foodColumns`
 * must include id; a food also comes with the columns a device-only food is
 * recognised by, whether asked for or not.
 *
 * `expectedFoodIds` (say, the foods of the answer being reloaded) are read
 * alongside the logs instead of after them. Foods the logs do not use are
 * ignored, and any food the logs use that the early read did not return is
 * read once the logs arrive, so the result is the same as without the hint.
 */
export async function fetchNutritionLogsWithFoods<
  Log extends { food_id: string },
  Food extends { id: string },
>(
  userId: string,
  range: NutritionLogDateRange,
  logColumns: string,
  foodColumns: string,
  expectedFoodIds?: Iterable<string>,
): Promise<NutritionLogsWithFoodsResult<Log, Food>> {
  foodColumns = withDeviceFoodColumns(foodColumns);
  // A failed early chunk only means its ids are read again below.
  const expected = expectedFoodIds ? [...new Set(expectedFoodIds)].filter(Boolean) : [];
  const early = Promise.all(
    requestFoods(expected, foodColumns).map((request) => request.then((result) => result, () => null)),
  );

  const { data: rows, error: logsError } = await readLogs<Log>(userId, range, logColumns);
  if (logsError) return { data: null, error: logsError };
  if (rows.length === 0) return { data: [], error: null };

  const foods = new Map<string, Food>();
  const keep = (data: unknown) => {
    for (const food of (data ?? []) as Food[]) foods.set(food.id, food);
  };
  for (const result of await early) if (result && !result.error) keep(result.data);

  const foodIds = [...new Set(rows.map((row) => row.food_id).filter(Boolean))].filter((id) => !foods.has(id));
  const foodResults = await Promise.all(requestFoods(foodIds, foodColumns));
  const failed = foodResults.find((result) => result.error);
  if (failed?.error) return { data: null, error: failed.error };
  for (const result of foodResults) keep(result.data);

  // The columns added above are on every row, whatever the caller's type says.
  const resolved = await resolveDeviceFoods([...foods.values()] as (Food & DeviceFoodColumns)[]);
  for (const food of resolved.foods) foods.set(food.id, food);

  return {
    data: rows.map((row) => ({ ...row, food: foods.get(row.food_id) ?? null })),
    error: null,
    ...(resolved.incomplete ? { incomplete: true } : {}),
  };
}
