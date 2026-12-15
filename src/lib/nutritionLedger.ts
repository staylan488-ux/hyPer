// How the day's food entries read.
import { portionUnit, roundestAmount } from '@/lib/foodUnits';
import { getLogTimestamp } from '@/lib/nutritionLogUtils';

export function sourceLabel(source?: string): string {
  if (source === 'meal_builder') return 'Meal';
  if (!source || source === 'manual') return 'Manual';
  if (source === 'usda') return 'USDA';
  if (source === 'cronometer_csv') return 'Cronometer';
  if (source === 'photo_openai') return 'OpenAI photo';
  if (source === 'photo_anthropic') return 'Claude photo';
  if (source === 'gemini_label') return 'Gemini · label reviewed';
  if (source === 'gemini_estimate' || source === 'gemini_trial') return 'Gemini estimate';
  if (source === 'barcode_fatsecret') return 'FatSecret';
  if (source === 'barcode_open_food_facts') return 'Open Food Facts';
  if (source === 'barcode') return 'Barcode';
  return 'Manual';
}

type ServingLike = { servings: number; food?: { serving_size?: number | null; serving_unit?: string | null } | null };

/** "150 g" for measured foods, "0.5 meals" for part of a built meal, "1.5 servings" otherwise. */
export function servingLabel(log: ServingLike): string {
  const unit = log.food?.serving_unit?.trim();
  const servingSize = Number(log.food?.serving_size) || 1;
  // A built meal counts as servings do: "1 meal", "0.5 meals".
  if (unit?.toLowerCase() === 'meal' && servingSize === 1) return `${log.servings} meal${Number(log.servings) !== 1 ? 's' : ''}`;
  if (unit && unit.toLowerCase() !== 'serving') {
    const amount = roundestAmount(servingSize * log.servings, log.servings, (value) => value / servingSize);
    return `${amount} ${portionUnit(unit, amount)}`;
  }
  return `${log.servings} serving${log.servings !== 1 ? 's' : ''}`;
}

type LedgerSortable = { sort_order?: number | null; logged_at: string | null; created_at?: string | null; date: string };

/** Within a group: its sort order, then time. */
export function sortLedgerEntries<T extends LedgerSortable>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || getLogTimestamp(a) - getLogTimestamp(b));
}
