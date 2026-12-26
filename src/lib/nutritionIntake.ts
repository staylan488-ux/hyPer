// Daily calorie totals for the adaptive expenditure estimator. A day appears
// only when at least one of its entries has a countable calorie value.

import type { DailyIntake } from './adaptiveExpenditure';
import { fetchNutritionLogsWithFoods, type NutritionLogDateRange } from '@/lib/nutritionLogQueries';
import { logMacro } from './nutritionMacros';

type IntakeLog = { date: string; servings: number | string; food_id: string };

/** Read the foods once across the whole span for both trends and adaptive targets. */
export async function fetchNutritionForTotals<Food extends { id: string }>(
  userId: string,
  range: NutritionLogDateRange,
  foodColumns: string,
) {
  const result = await fetchNutritionLogsWithFoods<IntakeLog, Food>(
    userId, range, 'date, servings, food_id', foodColumns,
  );
  if (result.error) throw new Error(result.error.message);
  // Wait for missing details instead of acting on a short total.
  if (result.incomplete) throw new Error('Some logged foods could not be read');
  return result.data ?? [];
}

export async function getDailyIntake(userId: string, sinceIsoDate: string): Promise<DailyIntake[]> {
  const rows = await fetchNutritionForTotals<{ id: string; calories: number | string }>(
    userId, { from: sinceIsoDate }, 'id, calories',
  );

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
