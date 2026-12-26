import { buildLoggedAt } from '@/lib/foodLoggerUtils';
import { encodeMealComposition, mealDraftTotals, parseMealDraft, wholeMealIngredients, type MealDraft } from '@/lib/mealComposition';
import { MissingFoodEntryError, persistNutritionEntry } from '@/lib/saveNutritionEntry';
import { RESOLVABLE_EXTERNAL_SOURCES } from '@/lib/savedBarcodeCore';
import { SAVED_MEAL_SOURCES } from '@/lib/savedMeals';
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
  const food = {
    id: foodId,
    user_id: userId,
    name: valid.name.trim(),
    ...totals,
    serving_size: 1,
    serving_unit: 'meal',
    source: valid.saveAsReusableMeal || options.editSavedMealId || options.saveOnly ? 'saved_meal' : 'manual_entry',
    description: encodeMealComposition(whole),
  };

  if (options.editSavedMealId) {
    // Read both ids so a retry after a lost confirmation recognizes its own
    // replacement. Never reclaim a barcode from a later version of the meal.
    const { data, error: readError } = await supabase.from('foods')
      .select('id,user_id,name,calories,protein,carbs,fat,serving_size,serving_unit,source,description,external_source,external_id')
      .eq('user_id', userId)
      .in('id', [options.editSavedMealId, foodId]);
    if (readError) throw readError;
    const versions = data ?? [];
    const old = versions.find((row) => row.id === options.editSavedMealId);
    if (!old || !SAVED_MEAL_SOURCES.some((source) => source === old.source)) {
      if (versions.some((row) => row.id === foodId && row.source === 'saved_meal')) return;
      throw new MissingFoodEntryError('This saved meal is no longer available. Your changes haven’t been saved.');
    }
    const empty = { external_source: null, external_id: null };
    const barcode = old.external_id && old.external_source && RESOLVABLE_EXTERNAL_SOURCES.includes(old.external_source)
      ? { external_source: old.external_source, external_id: old.external_id } : null;
    // Release a unique barcode before assigning it, in the same write. Old
    // logs keep their original nutrition. Both rows have the same columns.
    const { error } = await supabase.from('foods').upsert([
      { ...old, source: 'manual_entry', ...(barcode ? empty : {}) },
      { ...food, ...(barcode ?? empty) },
    ], { onConflict: 'id' });
    if (error) throw error;
    return;
  }
  const { error: foodError } = await supabase.from('foods').upsert(food, { onConflict: 'id' });
  if (foodError) throw foodError;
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
