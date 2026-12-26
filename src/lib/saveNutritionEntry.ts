import { format } from 'date-fns';
import { captureAccountScope } from '@/lib/accountScope';
import { buildLoggedAt } from '@/lib/foodLoggerUtils';
import { servingsToLog } from '@/lib/foodUnits';
import { legacyMealTypeForGroup } from '@/lib/nutritionGroups';
import { runSaveWithRetry, SET_SAVE_TIMEOUT_MS } from '@/lib/saveWorkoutSet';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { REQUEST_TIMEOUT_MS } from '@/lib/timedFetch';
import type { Food, NutritionGroup } from '@/types';

export type NutritionEntryPayload = {
  food_id: string;
  servings: number;
  meal_type: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null;
  group_id: string | null;
  source: string;
  date: string;
  logged_at: string;
};

const SAVE_TIMED_OUT = 'Could not save this entry.';

/** A confirmed missing edit target. Retrying cannot bring it back. */
export class MissingFoodEntryError extends Error {
  constructor(message = 'This entry is no longer in your diary. Your changes haven’t been saved.') {
    super(message);
  }
}

async function validatedUserId(): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser();
  return user?.id ?? null;
}

/**
 * Writes a new entry under its phone-made id, trying once more after a dropped
 * connection. Both tries write the same row, so a lost answer can't log it twice.
 */
async function upsertWithRetry(
  row: NutritionEntryPayload & { id: string; user_id: string },
  isAccountCurrent: () => boolean,
  alreadySaved?: () => boolean,
): Promise<{ error: unknown }> {
  const startedAt = Date.now();
  let tries = 0;
  let lastTry: AbortSignal | undefined;
  try {
    return await runSaveWithRetry<{ error: unknown; status: number }>((signal) => {
      lastTry = signal;
      tries += 1;
      if (!isAccountCurrent()) throw new Error('Your account changed. Reopen this entry before saving.');
      if (tries > 1) {
        if (alreadySaved?.()) return Promise.resolve({ error: null, status: 201 });
        // The wait for a token refresh comes on top of both tries: skip one
        // that could end later than a single request's own deadline.
        if (Date.now() - startedAt > REQUEST_TIMEOUT_MS - SET_SAVE_TIMEOUT_MS) throw new Error(SAVE_TIMED_OUT);
      }
      return supabase.from('nutrition_logs').upsert(row, { onConflict: 'id' }).abortSignal(signal);
    }, alreadySaved);
  } catch (failure) {
    // The helper's own timeout names a set, and the meal builder shows the message.
    throw lastTry?.aborted ? new Error(SAVE_TIMED_OUT) : failure;
  }
}

/**
 * Save the complete entry, or fail without silently discarding its fields.
 * Only a new entry with a phone-made id (`retryEntryId`) is tried again by
 * itself: an insert without one would double, and a late second edit could
 * undo a newer one. `alreadySaved` says the entry was seen in the log since,
 * so that second try is not needed.
 */
export async function persistNutritionEntry(
  payload: NutritionEntryPayload,
  entryId?: string,
  retryEntryId?: string,
  expectedUserId?: string,
  alreadySaved?: () => boolean,
): Promise<void> {
  const isAccountCurrent = captureAccountScope();
  // A plain save only needs the id, from the stored session (RLS checks the
  // owner); the meal builder's account-changed check asks Supabase Auth.
  const userId = expectedUserId === undefined ? await getSessionUserId() : await validatedUserId();
  if (!userId) throw new Error('No user found');
  if (expectedUserId !== undefined && userId !== expectedUserId) {
    throw new Error('Your account changed. Reopen this meal before saving.');
  }

  if (entryId) {
    const { data, error } = await supabase.from('nutrition_logs')
      .update(payload)
      .eq('id', entryId)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new MissingFoodEntryError();
    return;
  }

  const { error } = retryEntryId
    ? await upsertWithRetry({ id: retryEntryId, user_id: userId, ...payload }, isAccountCurrent, alreadySaved)
    : await supabase.from('nutrition_logs').insert({ user_id: userId, ...payload });
  if (error) throw error;
}

/**
 * The row a food entry saves: the local day chosen for it, that day plus the
 * chosen time as an instant, and the group with its mirrored legacy meal name
 * (null for custom groups or Unassigned). Never falls back to an entry's old
 * meal_type: that made the tag impossible to clear.
 */
export function buildEntryPayload(input: {
  foodId: string;
  servings: number;
  source: string;
  entryDate: Date;
  time: string;
  group: NutritionGroup | null;
}): NutritionEntryPayload {
  return {
    food_id: input.foodId,
    servings: servingsToLog(input.servings),
    meal_type: legacyMealTypeForGroup(input.group),
    group_id: input.group?.id ?? null,
    source: input.source,
    date: format(input.entryDate, 'yyyy-MM-dd'),
    logged_at: buildLoggedAt(input.entryDate, input.time),
  };
}

export type BarcodeProvider = 'usda' | 'open_food_facts' | 'saved' | 'fatsecret';

/** The log source for a food chosen from a list, a search or a barcode scan. */
export function chosenFoodLogSource(food: Pick<Food, 'source'>, barcodeProvider?: BarcodeProvider | null): string {
  if (barcodeProvider === 'open_food_facts') return 'barcode_open_food_facts';
  if (barcodeProvider === 'saved') return 'barcode_saved';
  if (barcodeProvider === 'fatsecret') return 'barcode_fatsecret';
  if (barcodeProvider === 'usda') return 'barcode';
  return food.source === 'usda' ? 'usda' : 'manual';
}
