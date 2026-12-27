import { mealKeychain } from '@/lib/mealKeychain';
import { withTimeout } from '@/lib/withTimeout';
import { supabase } from '@/lib/supabase';
import { refillDeviceFoodsFor } from '@/lib/deviceFoodRefill';
import { normalizeFoodName, numbersNearlyEqual } from '@/lib/foodLoggerUtils';
import type { OneServingFoodValues } from '@/lib/foodPersistence';
import { FoodVersionChanged, foodRequestId, saveFoodVersions } from '../../supabase/functions/_shared/foodVersions';
import type { Food } from '@/types';

// Saved meals are foods rows with one of these sources. Deleting or replacing
// one moves it to manual_entry, so past logs that point at it keep their food.
export const SAVED_MEAL_SOURCES = ['saved_meal', 'custom'] as const;

// Rows fetched before de-duplication; the food logger and Settings share it so
// both screens list the same meals.
export const SAVED_MEAL_FETCH_LIMIT = 150;

/**
 * One entry per meal name (case and spacing ignored). Rows come newest first,
 * so the newest row with a name wins; rows without a name are skipped.
 */
export function dedupeSavedMealsByName<Row extends { name?: string | null }, T>(
  rows: readonly Row[] | null | undefined,
  mapRow: (row: Row) => T,
): T[] {
  const byName = new Map<string, T>();
  for (const row of rows || []) {
    const key = normalizeFoodName(row.name || '');
    if (!key || byName.has(key)) continue;
    byName.set(key, mapRow(row));
  }
  return Array.from(byName.values());
}

/**
 * Takes a meal off the saved list by turning it into a plain manual entry.
 * Never hard-deletes: past logs still reference the row. Its barcode goes
 * too, so a scan no longer logs a meal that was deleted or replaced.
 */
export async function retireSavedMeal(userId: string, mealId: string): Promise<{ error: unknown }> {
  const { error } = await supabase
    .from('foods')
    .update({ source: 'manual_entry', external_source: null, external_id: null })
    .eq('id', mealId)
    .eq('user_id', userId)
    .in('source', [...SAVED_MEAL_SOURCES]);
  return { error };
}

type SavedMealRow = Pick<Food, 'id' | 'user_id' | 'name' | 'calories' | 'protein' | 'carbs' | 'fat' | 'fdc_id' | 'description'> & {
  serving_size: number | null;
  serving_unit: string | null;
};

const SAVED_MEAL_COLUMNS = 'id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, source, fdc_id, description';

/** The user's saved meals as foods, one per name, newest first. */
export async function loadSavedMeals(userId: string): Promise<{ meals: Food[]; error: unknown }> {
  const { data, error } = await supabase
    .from('foods')
    .select(SAVED_MEAL_COLUMNS)
    .eq('user_id', userId)
    .in('source', [...SAVED_MEAL_SOURCES])
    .order('created_at', { ascending: false })
    .limit(SAVED_MEAL_FETCH_LIMIT);
  if (error) return { meals: [], error };
  // A built meal's brand ingredients this phone does not hold are read again
  // in the background, so opening the meal shows what is in it.
  refillDeviceFoodsFor(data ?? []);
  const meals = dedupeSavedMealsByName(data, (meal: SavedMealRow): Food => ({
    id: meal.id,
    user_id: meal.user_id,
    name: meal.name,
    calories: Number(meal.calories) || 0,
    protein: Number(meal.protein) || 0,
    carbs: Number(meal.carbs) || 0,
    fat: Number(meal.fat) || 0,
    serving_size: Number(meal.serving_size) || 1,
    serving_unit: meal.serving_unit || 'serving',
    source: 'custom',
    fdc_id: meal.fdc_id,
    description: meal.description,
  }));
  return { meals, error: null };
}

/** Same name (case and spacing ignored) and the same macros within 0.05. */
export function foodValuesMatch(a: OneServingFoodValues, b: OneServingFoodValues): boolean {
  return normalizeFoodName(a.name) === normalizeFoodName(b.name)
    && numbersNearlyEqual(a.calories, b.calories)
    && numbersNearlyEqual(a.protein, b.protein)
    && numbersNearlyEqual(a.carbs, b.carbs)
    && numbersNearlyEqual(a.fat, b.fat);
}

/** Saved meals for a typed name: starts-with matches first, then contains, at most six. */
export function savedMealSuggestions<T extends { name: string }>(meals: readonly T[], typed: string): T[] {
  const query = normalizeFoodName(typed);
  if (query.length < 2) return [];
  const startsWith = meals.filter((meal) => normalizeFoodName(meal.name).startsWith(query));
  const contains = meals.filter((meal) => {
    const name = normalizeFoodName(meal.name);
    return !name.startsWith(query) && name.includes(query);
  });
  return [...startsWith, ...contains].slice(0, 6);
}

/** Saved meals whose name contains the filter text. */
export function filterSavedMeals<T extends { name: string }>(meals: readonly T[], filter: string): T[] {
  const query = normalizeFoodName(filter);
  if (!query) return [...meals];
  return meals.filter((meal) => normalizeFoodName(meal.name).includes(query));
}

type PendingMeal = { previous: string; next: string; attempt: string };
type LegacyBarcode = { external_source: string; external_id: string };

// Older versions kept only the barcode after releasing it. New attempts keep
// the two ids until confirmation so they never need to guess which food won.
const previewAttempts = new Map<string, string>();
const bounded = <T>(call: Promise<T>) => withTimeout(call, 3000, 'Could not check the saved meal. Try again.');

// Compare a recovered save with the old request at the precision the diary
// stores. The random attempt id keeps separate edits of identical food distinct.
function manualMealId(attempt: string, food: OneServingFoodValues) {
  return foodRequestId(JSON.stringify([
    'hyPer/manual-meal/v1', attempt, food.name.trim(),
    ...[food.calories, food.protein, food.carbs, food.fat].map(value => Math.round(Number(value) * 10 + 1e-7)),
  ]));
}

export async function replaceSavedMeal(
  userId: string,
  oldMealId: string,
  values: OneServingFoodValues,
): Promise<{ id: string | null; message?: string }> {
  const key = `hyper:meal-edit:${userId}:${oldMealId}`;
  const legacyKey = `hyper:saved-meal-barcode:${userId}:${oldMealId}`;
  const failed = { id: null };
  const changed = { id: null, message: new FoodVersionChanged().message };
  const confirmed = async (id: string) => {
    try {
      if (mealKeychain) await bounded(mealKeychain.removeSecureValue({ key }));
      else previewAttempts.delete(key);
      globalThis.localStorage?.removeItem(legacyKey);
    } catch { /* The id will still match on a retry. */ }
    return { id };
  };
  try {
    const attemptRecord = mealKeychain
      ? (await bounded(mealKeychain.getSecureValue({ key }))).value
      : previewAttempts.get(key);
    const raw = attemptRecord ?? globalThis.localStorage?.getItem(legacyKey);
    const recovery: PendingMeal | LegacyBarcode | null = raw ? JSON.parse(raw) : null;
    const pending = recovery && 'next' in recovery ? recovery : null;
    const ids = pending ? [pending.previous, pending.next] : [oldMealId];
    const { data, error } = await supabase.from('foods')
      .select('id,user_id,name,calories,protein,carbs,fat,serving_size,serving_unit,description,source,external_source,external_id')
      .eq('user_id', userId).in('id', ids);
    if (error) return failed;
    let row = data?.find(food => food.id === ids[0]);
    const saved = pending && data?.find(food => food.id === pending.next);
    if (pending && saved) {
      if (saved.source !== 'saved_meal') return changed;
      if (await manualMealId(pending.attempt, values) === saved.id) return confirmed(saved.id);
      // A deliberately changed retry can replace our own earlier save. Stop
      // if another device has corrected it or turned it into a recipe.
      if (saved.description || await manualMealId(pending.attempt, saved) !== saved.id) return changed;
      row = saved;
    }
    if (!row || !SAVED_MEAL_SOURCES.some(source => source === row?.source)) return changed;

    if (recovery && 'external_id' in recovery && !row.external_id && !row.external_source) {
      // Finish a release made by an older app. The unique barcode constraint
      // refuses this if another product now owns it. Never detach that product.
      const { external_source, external_id } = recovery;
      if (!external_id || !['barcode', 'open_food_facts'].includes(external_source)) return failed;
      const { data: restored, error: restoreError } = await supabase.from('foods')
        .update({ external_source, external_id }).eq('user_id', userId).eq('id', row.id).eq('source', row.source)
        .is('external_source', null).is('external_id', null).select('id').maybeSingle();
      if (restoreError?.code === '23505') return changed;
      if (restoreError || !restored) return failed;
      row = { ...row, external_source, external_id };
    }

    const attempt = pending && !saved ? pending.attempt : crypto.randomUUID();
    const id = await manualMealId(attempt, values);
    const record = JSON.stringify({ previous: row.id, next: id, attempt } satisfies PendingMeal);
    if (mealKeychain) await bounded(mealKeychain.setSecureValue({ key, value: record }));
    else previewAttempts.set(key, record);
    const result = await saveFoodVersions(supabase, row, {
      id, user_id: userId, ...values, source: 'saved_meal',
      serving_size: Number(row.serving_size) || 1, serving_unit: row.serving_unit || 'serving',
    });
    return confirmed(result.food.id);
  } catch (error) {
    // On a lost reply, preserve both ids across tab changes and app restarts.
    return error instanceof FoodVersionChanged ? changed : failed;
  }
}
