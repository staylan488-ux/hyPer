// Shared retry-safe quick-add and take-out state machine used by both Log food
// lists (Recent, Saved, Search) and Fuel's Close the gap sheet.
import { useCallback } from 'react';

import { ensureFoodRow } from '@/lib/foodPersistence';
import { createMealIngredient, type MealIngredient } from '@/lib/mealComposition';
import { createPendingEntryId } from '@/lib/pendingEntryId';
import { saveMealFoods, type MealEntry } from '@/lib/saveMealFoods';
import { chosenFoodLogSource } from '@/lib/saveNutritionEntry';
import type { Food } from '@/types';
import { announce } from '~/lib/accessibility';
import { saveFoodEntry, showSavedEntries, type When } from '~/lib/foodLogger';
import { useFuelStore, type FoodLog } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';

import { useLoggerActions, useLoggerDestination, useLoggerState } from './context';
import {
  getSessionQuickAddHandles,
  quickAddDestinationPrefix,
  quickAddKey,
  type AddedQuickAdd,
  type PendingQuickAdd,
  type QuickAddDestination,
  type QuickAddState,
} from './quickAddStore';

/**
 * Saves a quick add: the food's row, then the entry. False when either fails.
 * The try lives out here because the React Compiler can't compile a hook that
 * throws inside one.
 */
export async function saveQuickAdd(food: Food, entry: Omit<Parameters<typeof saveFoodEntry>[0], 'foodId'>): Promise<boolean> {
  try {
    // Exactly what the row shows (one serving of its basis, or the amount it
    // names), never a portion it did not show.
    const foodId = await ensureFoodRow(food);
    if (!foodId) return false;
    await saveFoodEntry({ ...entry, foodId, food });
    return true;
  } catch {
    return false;
  }
}

export type QuickAddStorage = {
  getPending: (key: string) => PendingQuickAdd | undefined;
  setPending: (key: string, attempt: PendingQuickAdd) => void;
  deletePending: (key: string) => void;
  getAdded: (key: string) => AddedQuickAdd | undefined;
  setAdded: (key: string, entry: AddedQuickAdd) => void;
  deleteAdded: (key: string) => void;
  setState: (key: string, state: QuickAddState | null) => void;
  startResolving?: (foodKey: string) => boolean;
  stopResolving?: (foodKey: string) => void;
  beginSave?: () => () => void;
  saveFood?: typeof saveQuickAdd;
};

export type QuickAddResolve =
  | {
      /** Destination determines the storage key (Log food lists: day + meal + food). */
      mode: 'byDestination';
      resolve: () => QuickAddDestination | Promise<QuickAddDestination>;
      keyFor: (when: When, foodKey: string) => string;
    }
  | {
      /** Food key is already scoped to the destination (Close the gap: one day per session). */
      mode: 'byKey';
      resolveInitial: () => Promise<QuickAddDestination>;
    };

function tryAddIngredient(addIngredients: (ingredients: MealIngredient[]) => void, food: Food, servings: number): void {
  try {
    addIngredients([createMealIngredient(food, servings)]);
  } catch (cause) {
    // No FormNote on this path: the sheet's error line is all a sighted person gets.
    announce(cause instanceof Error ? cause.message : 'Could not add ingredient.');
    throw cause;
  }
}

function failed(state: 'error' | 'unsent', storage: QuickAddStorage, key: string, food: Food, release: (() => void) | null): void {
  haptics.error();
  storage.setState(key, state);
  release?.();
  announce(state === 'unsent' ? `${food.name} not logged` : `Couldn't confirm ${food.name}`);
}

/**
 * Executes a single retry-safe quick add: deduplicates concurrent taps, reuses
 * the original retry id and destination after an unconfirmed write, and updates
 * state/haptics/VoiceOver/Fuel refresh identically across all quick-add surfaces.
 */
export async function executeQuickAdd({
  foodKey,
  food,
  servings = 1,
  source,
  storage,
  resolve,
}: {
  foodKey: string;
  food: Food;
  servings?: number;
  source?: string;
  storage: QuickAddStorage;
  resolve: QuickAddResolve;
}): Promise<boolean> {
  let key: string;
  let attempt: PendingQuickAdd;
  let releaseResolve: (() => void) | null = null;

  if (resolve.mode === 'byDestination') {
    let target: QuickAddDestination;
    const destination = resolve.resolve();
    if ('then' in destination) {
      if (storage.startResolving && !storage.startResolving(foodKey)) return false;
      releaseResolve = storage.beginSave?.() ?? null;
      const resolved = await destination.catch(() => null);
      storage.stopResolving?.(foodKey);
      if (!resolved) {
        releaseResolve?.();
        return false;
      }
      target = resolved;
    } else {
      target = destination;
    }
    key = resolve.keyFor(target.when, foodKey);
    const kept = storage.getPending(key);
    // One write at a time for a food and meal, read now rather than as drawn,
    // so a second tap before the redraw can't start another; a confirmed one
    // (its removal running or not) is not logged again.
    if (kept?.inFlight) {
      releaseResolve?.();
      return false;
    }
    if (storage.getAdded(key)) {
      releaseResolve?.();
      return true;
    }
    if (target.unread) {
      failed('unsent', storage, key, food, releaseResolve);
      return false;
    }
    // A retry after an unconfirmed save writes that same entry: its id (the
    // write upserts on it, so it can't log twice), its time and its meal.
    attempt = kept ?? { pending: createPendingEntryId(), when: target.when, groups: target.groups, inFlight: false };
    attempt.inFlight = true;
    storage.setPending(key, attempt);
    storage.setState(key, 'saving');
  } else {
    key = foodKey;
    const kept = storage.getPending(key);
    if (kept?.inFlight) return false;
    if (storage.getAdded(key)) return true;
    storage.setState(key, 'saving');
    if (kept) {
      attempt = kept;
      attempt.inFlight = true;
    } else {
      // Held before the meals are read, so a second tap meanwhile waits for this one.
      attempt = { pending: createPendingEntryId(), when: { date: new Date(), time: '00:00', groupId: null }, groups: [], inFlight: true };
      storage.setPending(key, attempt);
      const initial = await resolve.resolveInitial();
      if (initial.unread) {
        storage.deletePending(key);
        failed('unsent', storage, key, food, null);
        return false;
      }
      attempt.when = initial.when;
      attempt.groups = initial.groups;
    }
  }

  // The id this save writes under (the same one a retry reuses), kept for taking it back.
  const entryId = attempt.pending.take();
  const release = releaseResolve ?? storage.beginSave?.() ?? null;
  const saveFood = storage.saveFood ?? saveQuickAdd;
  const saved = await saveFood(food, {
    servings,
    source: source ?? chosenFoodLogSource(food),
    when: attempt.when,
    groups: attempt.groups,
    pending: attempt.pending,
  });
  attempt.inFlight = false;
  if (!saved) {
    failed('error', storage, key, food, release);
    return false;
  }
  storage.deletePending(key);
  storage.setAdded(key, { id: entryId, name: food.name, removing: false });
  haptics.success();
  storage.setState(key, 'done');
  release?.();
  // The row says so too, but VoiceOver stays on the + it pressed.
  announce(`${food.name} added`);
  // Fuel, Today and the widgets show it at once, whether or not the sheet stays open.
  void useFuelStore.getState().refreshAfterWrite();
  return true;
}

/**
 * Watches Fuel for foods being logged together. Close the gap can be left
 * mid-save, and a read can show them before the save is answered: from then on
 * the person may change or delete one, which a second try would undo. They are
 * saved all or none, so all of them seen means the save is in.
 */
function watchForEntries(entries: readonly MealEntry[]) {
  const unseen = new Map(entries.map((entry) => [entry.id, entry]));
  const look = ({ logs }: { logs: FoodLog[] }) => {
    if (unseen.size === 0) return;
    for (const log of logs) {
      const entry = unseen.get(log.id);
      if (entry && log.food_id === entry.food_id
        && Number(log.servings) === entry.servings
        && log.date === entry.date
        && (log.group_id ?? null) === entry.group_id
        && log.logged_at != null && Date.parse(log.logged_at) === Date.parse(entry.logged_at)) unseen.delete(log.id);
    }
  };
  look(useFuelStore.getState());
  return { seen: () => unseen.size === 0, stop: useFuelStore.subscribe(look) };
}

/** A food to log with others at once, by its quick-add key. */
export type QuickAddPick = { key: string; food: Food; servings: number; source: string };

/**
 * Quick adds several foods in one save (Close the gap's one button): they are
 * ticked together, or all keep their retry. True once every one is in; the
 * caller speaks for a success, since it closes the sheet.
 */
export async function executeQuickAddAll({
  picks,
  storage,
  resolveInitial,
}: {
  picks: readonly QuickAddPick[];
  storage: QuickAddStorage;
  resolveInitial: () => Promise<QuickAddDestination>;
}): Promise<boolean> {
  let confirmed = true;
  let attempts: { pick: QuickAddPick; attempt: PendingQuickAdd }[] = [];
  const unconfirmed: string[] = [];
  const unsent: string[] = [];
  const first: PendingQuickAdd[] = [];
  for (const pick of picks) {
    if (storage.getAdded(pick.key)) continue;
    let attempt = storage.getPending(pick.key);
    if (attempt?.inFlight) {
      confirmed = false;
      continue;
    }
    if (!attempt) {
      attempt = { pending: createPendingEntryId(), when: { date: new Date(), time: '00:00', groupId: null }, groups: [], inFlight: true };
      first.push(attempt);
    }
    attempt.inFlight = true;
    storage.setPending(pick.key, attempt);
    storage.setState(pick.key, 'saving');
    attempts.push({ pick, attempt });
  }
  if (first.length > 0) {
    const { when, groups, unread } = await resolveInitial();
    for (const attempt of first) Object.assign(attempt, { when, groups });
    if (unread) {
      for (const { pick, attempt } of attempts) {
        if (!first.includes(attempt)) continue;
        storage.deletePending(pick.key);
        storage.setState(pick.key, 'unsent');
        unsent.push(pick.food.name);
      }
      attempts = attempts.filter(({ attempt }) => !first.includes(attempt));
    }
  }

  // A retry keeps the time and meal it was first sent with, so only foods first sent together save together.
  const saves = new Map<When, typeof attempts>();
  for (const entry of attempts) saves.set(entry.attempt.when, [...(saves.get(entry.attempt.when) ?? []), entry]);
  let logged = false;
  for (const [when, together] of saves) {
    const saved = await saveMealFoods({
      foods: together.map(({ pick, attempt }) => ({ id: attempt.pending.take(), food: pick.food, servings: pick.servings, source: pick.source })),
      when,
      groups: together[0].attempt.groups,
      onSaved: showSavedEntries,
      watch: watchForEntries,
    });
    for (const { pick, attempt } of together) {
      attempt.inFlight = false;
      if (saved) {
        logged = true;
        storage.deletePending(pick.key);
        storage.setAdded(pick.key, { id: attempt.pending.take(), name: pick.food.name, removing: false });
        storage.setState(pick.key, 'done');
      } else {
        unconfirmed.push(pick.food.name);
        storage.setState(pick.key, 'error');
      }
    }
  }
  const named = (foods: string[]) => (foods.length === 1 ? foods[0] : `${foods.length} foods`);
  if (unconfirmed.length > 0) announce(`Couldn't confirm ${named(unconfirmed)}`);
  else if (unsent.length > 0) announce(`${named(unsent)} not logged`);
  if (logged) void useFuelStore.getState().refreshAfterWrite();
  return confirmed && unconfirmed.length + unsent.length === 0;
}

/** Takes back what a quick add logged (a mis-tapped +), and the + comes back. */
export async function executeQuickTakeOut({
  key,
  storage,
}: {
  key: string;
  storage: Pick<QuickAddStorage, 'getAdded' | 'deleteAdded' | 'setState' | 'beginSave'>;
}): Promise<boolean> {
  const logged = storage.getAdded(key);
  if (!logged || logged.removing) return false;
  logged.removing = true;
  const release = storage.beginSave?.() ?? null;
  storage.setState(key, 'saving');
  const removed = await useFuelStore.getState().deleteEntry(logged.id).catch(() => false);
  logged.removing = false;
  release?.();
  if (!removed) {
    haptics.error();
    storage.setState(key, 'done');
    announce(`Couldn't take out ${logged.name}`);
    return false;
  }
  storage.deleteAdded(key);
  haptics.success();
  storage.setState(key, null);
  announce(`${logged.name} taken out`);
  void useFuelStore.getState().refreshAfterWrite();
  return true;
}

/**
 * Shared quick-add retry/state-machine hook for callers that own their own
 * scoped persistence (e.g. Close the gap's per-day session store).
 */
export function useQuickAddMachine({
  getStorage,
  resolveInitial,
  onBeforeAdd,
}: {
  getStorage: () => QuickAddStorage;
  resolveInitial: () => Promise<QuickAddDestination>;
  onBeforeAdd?: () => void;
}) {
  const add = useCallback(
    async (foodKey: string, food: Food, options: { servings?: number; source?: string } = {}): Promise<boolean> => {
      onBeforeAdd?.();
      return executeQuickAdd({
        foodKey,
        food,
        servings: options.servings,
        source: options.source,
        storage: getStorage(),
        resolve: { mode: 'byKey', resolveInitial },
      });
    },
    [getStorage, resolveInitial, onBeforeAdd],
  );

  const addAll = useCallback(
    async (picks: readonly QuickAddPick[]): Promise<boolean> => {
      onBeforeAdd?.();
      return executeQuickAddAll({ picks, storage: getStorage(), resolveInitial });
    },
    [getStorage, resolveInitial, onBeforeAdd],
  );

  const takeOut = useCallback(
    async (foodKey: string): Promise<boolean> =>
      executeQuickTakeOut({
        key: foodKey,
        storage: getStorage(),
      }),
    [getStorage],
  );

  return { add, addAll, takeOut };
}

/**
 * One-tap logging from Log food's lists: one serving now (or the amount given),
 * into the sheet's meal. Does not subscribe the parent list to `quickAddStore`
 * — each row subscribes to its own key via `useQuickAddRowState`.
 */
export function useQuickAdd() {
  const { addIngredients, beginSave, getDestination, resolveQuickAddDestination } = useLoggerActions();
  const { purpose, editing } = useLoggerState();
  const { when } = useLoggerDestination();
  const destinationPrefix = quickAddDestinationPrefix(when);

  const add = useCallback(
    async (foodKey: string, food: Food, options: { servings?: number; source?: string } = {}): Promise<boolean> => {
      const servings = options.servings ?? 1;
      if (purpose === 'ingredients') {
        tryAddIngredient(addIngredients, food, servings);
        return true;
      }
      const handles = getSessionQuickAddHandles();
      const resolve = resolveQuickAddDestination ?? getDestination;
      return executeQuickAdd({
        foodKey,
        food,
        servings,
        source: options.source,
        storage: { ...handles, beginSave },
        resolve: { mode: 'byDestination', resolve, keyFor: quickAddKey },
      });
    },
    [purpose, addIngredients, beginSave, getDestination, resolveQuickAddDestination],
  );

  const takeOut = useCallback(
    async (foodKey: string): Promise<boolean> => {
      const handles = getSessionQuickAddHandles();
      const { when: currentWhen } = getDestination();
      return executeQuickTakeOut({
        key: quickAddKey(currentWhen, foodKey),
        storage: { ...handles, beginSave },
      });
    },
    [beginSave, getDestination],
  );

  return { add, takeOut, destinationPrefix, enabled: !editing, purpose };
}
