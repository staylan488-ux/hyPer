// Daily calorie totals for the adaptive expenditure estimator, plus the shared
// 28-day chunked pagination helper used by both adaptive intake and weekly
// nutrition trends so multi-week reads never hit PostgREST's 1,000-row cap.
//
// The logs -> foods join is the shared one in nutritionLogQueries, the same
// query Today, Fuel and Progress use. A day appears only when at least one of
// its entries has a countable calorie value.

import { addDays, parseISO } from 'date-fns';
import type { DailyIntake } from './adaptiveExpenditure';
import { localDateKey } from '@/lib/dates';
import {
  fetchNutritionLogsWithFoods,
  type NutritionLogWithFood,
  type NutritionLogsWithFoodsResult,
} from '@/lib/nutritionLogQueries';
import { logMacro } from './nutritionMacros';

/**
 * The longest stretch read in one request, in days: PostgREST caps a single
 * response at 1,000 rows, which a 28-day window of meal logging stays well under.
 */
export const NUTRITION_LOG_CHUNK_DAYS = 28;

/**
 * Reads a user's nutrition logs with foods in 28-day chunks run in parallel.
 * When `range.to` is omitted, chunks advance up through `now` and leave the
 * final chunk unbounded on the right so future-dated entries are still included.
 */
export async function fetchChunkedNutritionLogsWithFoods<
  Log extends { food_id: string },
  Food extends { id: string },
>(
  userId: string,
  range: { from: Date; to?: Date },
  logColumns: string,
  foodColumns: string,
  now: Date = new Date(),
): Promise<NutritionLogWithFood<Log, Food>[]> {
  const reads: Promise<NutritionLogsWithFoodsResult<Log, Food>>[] = [];
  const startDate = parseISO(localDateKey(range.from));
  const upperBoundKey = localDateKey(range.to ?? now);

  for (let from = startDate; ; from = addDays(from, NUTRITION_LOG_CHUNK_DAYS)) {
    const fromKey = localDateKey(from);
    const chunkEndKey = localDateKey(addDays(from, NUTRITION_LOG_CHUNK_DAYS - 1));
    if (chunkEndKey < upperBoundKey) {
      reads.push(
        fetchNutritionLogsWithFoods<Log, Food>(
          userId,
          { from: fromKey, to: chunkEndKey },
          logColumns,
          foodColumns,
        ),
      );
      continue;
    }
    reads.push(
      fetchNutritionLogsWithFoods<Log, Food>(
        userId,
        range.to ? { from: fromKey, to: upperBoundKey } : { from: fromKey },
        logColumns,
        foodColumns,
      ),
    );
    break;
  }

  const results = await Promise.all(reads);
  const failed = results.find((result) => result.error);
  if (failed?.error) throw new Error(failed.error.message);
  // A brand food whose details this phone could not read counts as nothing;
  // an estimate or average built on a short total would be wrong, so this read
  // fails like any other and the next one tries again.
  if (results.some((result) => result.incomplete)) throw new Error('Some logged foods could not be read');
  return results.flatMap((result) => result.data ?? []);
}

export async function getDailyIntake(userId: string, sinceIsoDate: string): Promise<DailyIntake[]> {
  const rows = await fetchChunkedNutritionLogsWithFoods<
    { date: string; servings: number | string; food_id: string },
    { id: string; calories: number | string }
  >(userId, { from: parseISO(sinceIsoDate) }, 'date, servings, food_id', 'id, calories');

  if (rows.length === 0) return [];

  const totals = new Map<string, number>();
  for (const row of rows) {
    const calories = logMacro(row, 'calories');
    if (calories === null) continue;
    totals.set(row.date, (totals.get(row.date) ?? 0) + calories);
  }

  return [...totals.entries()]
    .map(([date, calories]) => ({ date, calories }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
