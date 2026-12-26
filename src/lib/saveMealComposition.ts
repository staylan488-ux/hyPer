import { buildLoggedAt } from '@/lib/foodLoggerUtils';
import { encodeMealComposition, mealDraftTotals, parseMealDraft, wholeMealIngredients, type MealDraft } from '@/lib/mealComposition';
import { persistNutritionEntry } from '@/lib/saveNutritionEntry';
import { supabase } from '@/lib/supabase';

export interface SaveComposedMealOptions {
  editEntryId?: string;
  editSavedMealId?: string;
  mealType?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null;
  /** Keeps the meal as a saved meal without logging it (with editSavedMealId, in that meal's place). */
  saveOnly?: boolean;
}

/** Throws when the options ask for two edits at once, which no save can do. */
export function assertComposedMealOptions(options: SaveComposedMealOptions): void {
  if (options.editEntryId && (options.editSavedMealId || options.saveOnly)) {
    throw new Error('Choose either a logged meal or a saved meal to edit.');
  }
}

/**
 * Creates a fresh recipe snapshot so edits never rewrite previously logged
 * meals. The snapshot is the whole meal; a part of it eaten ("0.5") is the
 * log's servings, as a food's amount is.
 */
export async function saveComposedMeal(
  draft: MealDraft,
  userId: string,
  options: SaveComposedMealOptions = {},
): Promise<void> {
  const valid = parseMealDraft(draft);
  if (!valid || !valid.name.trim() || !valid.ingredients.length) {
    throw new Error('Add a meal name and valid ingredients before saving.');
  }
  assertComposedMealOptions(options);
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!userId || !user || user.id !== userId) {
    throw new Error('Your account changed. Reopen this meal before saving.');
  }

  const foodId = valid.entryId;
  const amount = valid.amount ?? 1;
  const whole = wholeMealIngredients(valid);
  const totals = mealDraftTotals({ ingredients: whole, savedTotals: valid.savedTotals });
  if (!totals) throw new Error('A brand food’s nutrition is missing. Try again or replace that ingredient.');
  if (options.editSavedMealId === foodId) {
    throw new Error('Use a new meal identity when editing a saved meal.');
  }
  const { error: foodError } = await supabase.from('foods').upsert({
    id: foodId,
    user_id: userId,
    name: valid.name.trim(),
    ...totals,
    serving_size: 1,
    serving_unit: 'meal',
    source: valid.saveAsReusableMeal || options.editSavedMealId || options.saveOnly ? 'saved_meal' : 'manual_entry',
    description: encodeMealComposition(whole),
  }, { onConflict: 'id' });
  if (foodError) throw foodError;

  if (options.editSavedMealId) {
    // Prior snapshots stay available to their historical logs, outside Saved meals.
    const { error } = await supabase.from('foods')
      .update({ source: 'manual_entry' })
      .eq('id', options.editSavedMealId)
      .eq('user_id', userId);
    if (error) throw error;
    return;
  }
  if (options.saveOnly) return;

  const [year, month, day] = valid.date.split('-').map(Number);
  await persistNutritionEntry({
    food_id: foodId,
    servings: amount,
    meal_type: options.mealType ?? null,
    group_id: valid.groupId,
    source: 'meal_builder',
    date: valid.date,
    logged_at: buildLoggedAt(new Date(year, month - 1, day), valid.time),
  }, options.editEntryId, valid.entryId, userId);
}
