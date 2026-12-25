// A confirmed diary entry as the next read will bring it, so Fuel can show it
// without waiting for that read.
import { deviceFoodKey, withDeviceFood } from '@/lib/deviceFoods';
import type { NutritionEntryPayload } from '@/lib/saveNutritionEntry';
import type { Food, NutritionLog } from '@/types';

/** A figure as its column keeps it, rounded as servingsToLog rounds servings. */
const kept = (value: number, scale: 10 | 100) => Math.round(value * scale + 1e-7) / scale;

/**
 * The entry a save wrote under `id`, with its food as the food's row now
 * reads: the phone's own details for a device-only food, else the figures to
 * the decimals the server keeps (search results carry more).
 */
export function savedEntry(userId: string, id: string, payload: NutritionEntryPayload, food: Food): NutritionLog & { food: Food } {
  const row: Food = { ...food, id: payload.food_id, user_id: food.id === payload.food_id ? food.user_id : userId };
  return {
    ...payload,
    source: payload.source as NutritionLog['source'],
    id,
    user_id: userId,
    food: deviceFoodKey(row) ? withDeviceFood(row) : {
      ...row,
      calories: kept(row.calories, 10),
      protein: kept(row.protein, 10),
      carbs: kept(row.carbs, 10),
      fat: kept(row.fat, 10),
      serving_size: kept(row.serving_size, 100),
      serving_label: undefined,
    },
  };
}
