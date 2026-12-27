import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceFoodStub } from '@/lib/deviceFoods';
import { createMealIngredient, decodeMealComposition, encodeMealComposition, savedMealParts, type MealDraft } from '@/lib/mealComposition';
import { assertComposedMealOptions, saveComposedMeal } from '@/lib/saveMealComposition';
import { MissingFoodEntryError } from '@/lib/saveNutritionEntry';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), upsert: vi.fn(), update: vi.fn(), eq: vi.fn(), select: vi.fn(), in: vi.fn(), rpc: vi.fn(),
  persistNutritionEntry: vi.fn(),
}));
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getUser: mocks.getUser }, from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/saveNutritionEntry', async (original) => ({
  ...await original<typeof import('@/lib/saveNutritionEntry')>(), persistNutritionEntry: mocks.persistNutritionEntry,
}));

const draft: MealDraft = {
  name: ' Protein shake ', time: '13:15', groupId: 'lunch-group', method: 'barcode',
  date: '2026-09-06', entryId: '22222222-2222-4222-8222-222222222222', saveAsReusableMeal: false, locked: true,
  ingredients: [createMealIngredient({
    id: 'milk', user_id: null, name: 'Milk', calories: 120, protein: 8, carbs: 12, fat: 5,
    serving_size: 240, serving_unit: 'ml', source: 'open_food_facts', fdc_id: null,
  }, 1.5, '00000000-0000-4000-8000-000000000003')],
};

beforeEach(() => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'user-a' } }, error: null });
  mocks.from.mockReturnValue(mocks);
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.update.mockReturnValue(mocks);
  mocks.select.mockReturnValue(mocks);
  mocks.eq.mockReturnValue(mocks);
  mocks.in.mockImplementation((_column: string, [id]: string[]) => ({
    data: [{ ...previousFood, id }], error: null,
  }));
  mocks.rpc.mockImplementation((_name, { p_replacement }) => ({ data: { status: 'saved', food: p_replacement }, error: null }));
  mocks.persistNutritionEntry.mockResolvedValue(undefined);
});

const previousFood = {
  id: 'old', user_id: 'user-a', name: 'Protein shake', source: 'saved_meal',
  serving_size: 1, serving_unit: 'serving', description: null, external_source: null, external_id: null,
  calories: 120, protein: 8, carbs: 12, fat: 5,
};

describe('composed meal persistence', () => {
  it.each(['barcode', 'open_food_facts'])('moves the %s code to the recipe without changing past logs, even if the reply was lost', async (source) => {
    const code = { external_source: source, external_id: '012345678905' };
    const old = { ...previousFood, ...code };
    mocks.in.mockResolvedValueOnce({ data: [old], error: null });
    mocks.rpc.mockResolvedValueOnce({ error: new Error('lost reply') });
    const save = () => saveComposedMeal(draft, 'user-a', { saveOnly: true, editSavedMealId: old.id });
    await expect(save()).rejects.toThrow('lost reply');
    const saved = mocks.rpc.mock.calls[0][1].p_replacement;
    expect(saved).toMatchObject({ id: draft.entryId, source: 'saved_meal', calories: 180, serving_unit: 'meal' });
    expect(decodeMealComposition(saved.description)?.ingredients).toEqual(draft.ingredients);
    expect(mocks.rpc).toHaveBeenCalledWith('replace_saved_food', { p_previous: old, p_replacement: saved, p_restore: false });
    mocks.in.mockResolvedValueOnce({ data: [
      { ...old, source: 'manual_entry', calories: 165 }, { ...saved, ...code, calories: 220 },
    ], error: null });
    await save();
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('keeps all four saved totals and logs half without losing the time or brand identity', async () => {
    const brand = createMealIngredient({ id: 'brand', user_id: null, ...deviceFoodStub('812:37') }, 1, 'brand-part');
    const totals = { calories: 280, protein: 20, carbs: 30, fat: 9 };
    const saved = {
      ...draft.ingredients[0].food, ...totals, id: 'saved', source: 'saved_meal' as const,
      description: encodeMealComposition([...draft.ingredients, brand]),
    };
    const half = { ...draft, ...savedMealParts(saved, 0.5), amount: 0.5 };
    await saveComposedMeal(half, 'user-a');
    const [food] = mocks.upsert.mock.calls[0];
    expect(food).toMatchObject(totals);
    expect(decodeMealComposition(food.description)?.ingredients).toEqual([...draft.ingredients, brand]);
    expect(mocks.persistNutritionEntry.mock.calls[0][0]).toMatchObject({
      servings: 0.5, logged_at: new Date(2026, 8, 6, 13, 15).toISOString(),
    });
    half.ingredients[0].servings = 1;
    await expect(saveComposedMeal(half, 'user-a')).rejects.toThrow(/brand food/i);
    expect(mocks.upsert).toHaveBeenCalledOnce();
  });

  it('never writes or retires a recipe when a brand ingredient is still missing and totals are unknown', async () => {
    const part = createMealIngredient({ id: 'brand', user_id: null, ...deviceFoodStub('812:37') }, 1, 'brand-part');
    const incomplete = { ...draft, ingredients: [...draft.ingredients, part] };
    await expect(saveComposedMeal(incomplete, 'user-a', { editSavedMealId: 'saved' })).rejects.toThrow(/brand food/i);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('saves a complete recipe snapshot before logging it with selected time and destination', async () => {
    await saveComposedMeal(draft, 'user-a', { mealType: 'lunch' });

    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('foods');
    const [food, config] = mocks.upsert.mock.calls[0];
    expect(food).toEqual({
      id: draft.entryId, user_id: 'user-a', name: 'Protein shake',
      calories: 180, protein: 12, carbs: 18, fat: 7.5,
      serving_size: 1, serving_unit: 'meal', source: 'manual_entry', description: expect.any(String),
    });
    expect(config).toEqual({ onConflict: 'id' });
    expect(decodeMealComposition(food.description)?.ingredients).toEqual(draft.ingredients);
    expect(mocks.persistNutritionEntry).toHaveBeenCalledExactlyOnceWith({
      food_id: draft.entryId, servings: 1, meal_type: 'lunch', group_id: 'lunch-group',
      source: 'meal_builder', date: '2026-09-06', logged_at: new Date(2026, 8, 6, 13, 15).toISOString(),
    }, undefined, draft.entryId, 'user-a');
    expect(mocks.upsert.mock.invocationCallOrder[0]).toBeLessThan(mocks.persistNutritionEntry.mock.invocationCallOrder[0]);
  });

  it('logs part of a meal as servings of the whole meal, as a food’s amount is', async () => {
    // Half of the meal: the draft holds what is eaten (0.75 servings of milk).
    const half = { ...draft, amount: 0.5, ingredients: draft.ingredients.map((item) => ({ ...item, servings: 0.75 })) };
    await saveComposedMeal(half, 'user-a', { mealType: 'lunch' });
    const [food] = mocks.upsert.mock.calls[0];
    expect(food).toMatchObject({ calories: 180, protein: 12, carbs: 18, fat: 7.5, serving_size: 1, serving_unit: 'meal' });
    expect(decodeMealComposition(food.description)?.ingredients).toEqual(draft.ingredients);
    expect(mocks.persistNutritionEntry.mock.calls[0][0]).toMatchObject({ food_id: draft.entryId, servings: 0.5 });
  });

  it('saves reusable meals only when opted in', async () => {
    await saveComposedMeal({ ...draft, saveAsReusableMeal: true }, 'user-a');
    expect(mocks.upsert.mock.calls[0][0].source).toBe('saved_meal');
  });

  it('retries uncertain log saves using the exact same food and log identities', async () => {
    mocks.persistNutritionEntry.mockRejectedValueOnce(new Error('Connection lost'));
    await expect(saveComposedMeal(draft, 'user-a')).rejects.toThrow('Connection lost');
    await saveComposedMeal(draft, 'user-a');
    expect(mocks.upsert.mock.calls[0]).toEqual(mocks.upsert.mock.calls[1]);
    expect(mocks.persistNutritionEntry.mock.calls[0]).toEqual(mocks.persistNutritionEntry.mock.calls[1]);
    expect(mocks.persistNutritionEntry.mock.calls[1][2]).toBe(draft.entryId);
  });

  it('edits the target log through a fresh food snapshot without changing the original recipe', async () => {
    const original = JSON.stringify(draft);
    await saveComposedMeal(draft, 'user-a', { editEntryId: 'existing-log' });
    expect(mocks.persistNutritionEntry.mock.calls[0].slice(1)).toEqual(['existing-log', draft.entryId, 'user-a']);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(JSON.stringify(draft)).toBe(original);
  });

  it.each([false, true])('keeps past logs on the original when replacing a meal (save only: %s)', async (saveOnly) => {
    await saveComposedMeal(draft, 'user-a', { saveOnly, editSavedMealId: previousFood.id });
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({
      p_previous: previousFood, p_replacement: { id: draft.entryId, source: 'saved_meal', calories: 180 },
    });
    expect(mocks.eq).toHaveBeenCalledWith('user_id', 'user-a');
    expect(mocks.in).toHaveBeenCalledWith('id', [previousFood.id, draft.entryId]);
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('saves a meal for later without logging it', async () => {
    await saveComposedMeal(draft, 'user-a', { saveOnly: true });
    expect(mocks.upsert.mock.calls[0][0]).toMatchObject({ id: draft.entryId, name: 'Protein shake', source: 'saved_meal', serving_unit: 'meal' });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('never replaces a saved meal removed elsewhere or one whose barcode could not be read', async () => {
    mocks.in.mockResolvedValueOnce({ data: [], error: null });
    const save = () => saveComposedMeal(draft, 'user-a', { editSavedMealId: 'gone' });
    await expect(save()).rejects.toBeInstanceOf(MissingFoodEntryError);
    mocks.in.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(save()).rejects.toThrow('offline');
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('fails a template demotion and lets a retry reuse the new template identity', async () => {
    const error = { message: 'Unable to demote template' };
    mocks.rpc.mockResolvedValueOnce({ error });
    await expect(saveComposedMeal(draft, 'user-a', { editSavedMealId: previousFood.id })).rejects.toBe(error);
    await saveComposedMeal(draft, 'user-a', { editSavedMealId: previousFood.id });
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('keeps the draft open after a simultaneous correction and never falls back to writing old values', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { status: 'changed' }, error: null });
    await expect(saveComposedMeal(draft, 'user-a', { editSavedMealId: previousFood.id })).rejects.toThrow(/changed/i);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('does not drop description or write a log when the food save fails', async () => {
    const error = { message: 'column foods.description does not exist' };
    mocks.upsert.mockResolvedValue({ error });
    await expect(saveComposedMeal(draft, 'user-a')).rejects.toBe(error);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([null, { id: 'user-b' }])('rejects a missing or different authenticated user before writes', async (user) => {
    mocks.getUser.mockResolvedValue({ data: { user }, error: null });
    await expect(saveComposedMeal(draft, 'user-a')).rejects.toThrow('account changed');
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.persistNutritionEntry).not.toHaveBeenCalled();
  });

  it('propagates authentication errors before writes', async () => {
    const error = new Error('Auth unavailable');
    mocks.getUser.mockResolvedValue({ data: { user: null }, error });
    await expect(saveComposedMeal(draft, 'user-a')).rejects.toBe(error);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('rejects incomplete meals, impossible dates and conflicting edit targets before writes', async () => {
    await expect(saveComposedMeal({ ...draft, name: ' ' }, 'user-a')).rejects.toThrow();
    await expect(saveComposedMeal({ ...draft, ingredients: [] }, 'user-a')).rejects.toThrow();
    await expect(saveComposedMeal({ ...draft, date: '2026-02-30' }, 'user-a')).rejects.toThrow();
    await expect(saveComposedMeal(draft, 'user-a', { editEntryId: 'log', editSavedMealId: 'food' })).rejects.toThrow();
    await expect(saveComposedMeal(draft, 'user-a', { editEntryId: 'log', saveOnly: true })).rejects.toThrow();
    await expect(saveComposedMeal(draft, 'user-a', { editSavedMealId: draft.entryId })).rejects.toThrow();
    expect(mocks.from).not.toHaveBeenCalled();
  });

  // The meal builder checks this before it locks the meal for saving: a
  // locked meal that can never save could not be changed or discarded.
  it('names conflicting edit targets up front, before anything locks', () => {
    expect(() => assertComposedMealOptions({ editEntryId: 'log', editSavedMealId: 'food' })).toThrow('Choose either');
    expect(() => assertComposedMealOptions({ editEntryId: 'log', saveOnly: true })).toThrow('Choose either');
    expect(() => assertComposedMealOptions({ editEntryId: 'log', mealType: 'lunch' })).not.toThrow();
    expect(() => assertComposedMealOptions({ editSavedMealId: 'food' })).not.toThrow();
    expect(() => assertComposedMealOptions({ saveOnly: true, editSavedMealId: 'food' })).not.toThrow();
  });
});
