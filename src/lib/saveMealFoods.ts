// Several foods logged together (an AI estimate, a photo plate, Close the
// gap's picks): their food rows in one request, then their diary entries in
// one, so five foods wait as long as one. Food rows go first, because the
// database refuses an entry whose food it does not have.
import { ensureFoodRow } from '@/lib/foodPersistence';
import { savedEntry } from '@/lib/savedEntry';
import { buildEntryPayload, persistNutritionEntry } from '@/lib/saveNutritionEntry';
import { runSaveWithRetry } from '@/lib/saveWorkoutSet';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import type { Food, NutritionGroup } from '@/types';

export type MealFood = {
  /**
   * The id its diary entry is written under, and its food row when the food is
   * new. The caller keeps it until the save is confirmed, so a retry rewrites
   * the same rows instead of logging the food twice.
   */
  id: string;
  food: Food;
  servings: number;
  source: string;
};

/** A food with no row yet, by the ids ensureFoodRow reads as temporary. */
const isNewFood = ({ food }: MealFood) =>
  (food.source === 'custom' || food.source === 'saved_meal' || food.source === 'manual_entry') && (!food.id || food.id.startsWith('photo-'));

async function saveNewFoods(userId: string, foods: readonly MealFood[]): Promise<void> {
  if (foods.length === 0) return;
  const rows = foods.map(({ id, food }) => ({
    id,
    user_id: userId,
    name: food.name,
    calories: food.calories,
    protein: food.protein,
    carbs: food.carbs,
    fat: food.fat,
    source: food.source,
    serving_size: food.serving_size || 1,
    serving_unit: food.serving_unit || 'serving',
    description: food.description || null,
  }));
  const { error } = await runSaveWithRetry((signal) => supabase.from('foods').upsert(rows, { onConflict: 'id' }).abortSignal(signal));
  if (error) throw error;
}

/** Each food's row id, in order. A food that already has a row, or belongs to a provider, keeps to ensureFoodRow. */
async function ensureFoodRows(userId: string, foods: readonly MealFood[]): Promise<string[]> {
  // The same food twice in one meal is looked up, or made, once.
  const known = new Map<string, Promise<string | null>>();
  for (const item of foods) if (!isNewFood(item) && !known.has(item.food.id)) known.set(item.food.id, ensureFoodRow(item.food));
  const [ids] = await Promise.all([
    Promise.all(foods.map((item) => (isNewFood(item) ? item.id : known.get(item.food.id)))),
    saveNewFoods(userId, foods.filter(isNewFood)),
  ]);
  return ids.map((id) => {
    if (!id) throw new Error('Could not save a food.');
    return id;
  });
}

/**
 * Logs the foods to one time and meal, all of them or none. False when that
 * was not confirmed; the same foods can then be sent again, edited or not.
 */
export async function saveMealFoods({ foods, when, groups, editingId, unconfirmed = [], onSaved }: {
  foods: readonly MealFood[];
  when: { date: Date; time: string; groupId: string | null };
  groups: readonly NutritionGroup[];
  /** The entry being edited, which the one food replaces. */
  editingId?: string;
  /** Entry ids of earlier tries that were not confirmed: one no longer among the foods is taken out of the diary. */
  unconfirmed?: Iterable<string>;
  /** Told the entries once they are confirmed, to show before the diary is read again; not if the account changed. */
  onSaved?: (entries: ReturnType<typeof savedEntry>[], edited: boolean) => void;
}): Promise<boolean> {
  try {
    if (editingId && foods.length !== 1) throw new Error('An entry is replaced by one food.');
    const userId = await getSessionUserId();
    if (!userId) throw new Error('No user found');
    const foodIds = await ensureFoodRows(userId, foods);
    if (await getSessionUserId() !== userId) throw new Error('The account changed during the save.');

    const kept = new Set(foods.map(({ id }) => id));
    const removed = [...unconfirmed].filter((id) => !kept.has(id));
    if (removed.length > 0) {
      const { error } = await runSaveWithRetry((signal) => supabase.from('nutrition_logs').delete().eq('user_id', userId).in('id', removed).abortSignal(signal));
      if (error) throw error;
    }

    let entries: ReturnType<typeof buildEntryPayload>[] = [];
    const write = async (group: NutritionGroup | null) => {
      entries = foods.map(({ servings, source }, index) =>
        buildEntryPayload({ foodId: foodIds[index], servings, source, entryDate: when.date, time: when.time, group }));
      if (editingId) {
        await persistNutritionEntry(entries[0], editingId);
        return;
      }
      const rows = entries.map((entry, index) => ({ id: foods[index].id, user_id: userId, ...entry }));
      const { error } = await runSaveWithRetry((signal) => supabase.from('nutrition_logs').upsert(rows, { onConflict: 'id' }).abortSignal(signal));
      if (error) throw error;
    };
    const group = groups.find((candidate) => candidate.id === when.groupId) ?? null;
    try {
      await write(group);
    } catch (failure) {
      // The meal was deleted on another device: the entries go Unassigned, as one food's does (saveFoodEntry).
      if (!group || (failure as { code?: string } | null)?.code !== '23503') throw failure;
      await write(null);
    }
    if (onSaved && await getSessionUserId() === userId) {
      onSaved(entries.map((entry, index) => savedEntry(userId, editingId ?? foods[index].id, entry, foods[index].food)), Boolean(editingId));
    }
    return true;
  } catch (failure) {
    console.error('Error saving foods together:', failure);
    return false;
  }
}

/** What a review says after a save that was not confirmed. */
export function mealFoodsUnconfirmed(foods: readonly MealFood[]): string {
  return foods.length === 1
    ? `Couldn’t confirm ${foods[0].food.name} was logged. It’s still here, and trying again won’t log it twice.`
    : `Couldn’t confirm these ${foods.length} foods were logged. They’re all still here, and trying again won’t log any twice.`;
}
