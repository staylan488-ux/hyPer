import { createContext, createElement, useContext, type ReactNode } from 'react';

import type { MealIngredient } from '@/lib/mealComposition';
import type { BarcodeProvider } from '@/lib/saveNutritionEntry';
import type { Food, NutritionGroup } from '@/types';
import type { When } from '~/lib/foodLogger';
import type { FoodLog } from '~/lib/fuel';

import type { AddedQuickAdd, PendingQuickAdd, QuickAddDestination, QuickAddState } from './quickAddStore';

export type { AddedQuickAdd, PendingQuickAdd, QuickAddDestination, QuickAddState };

/** Where a chosen food came from, for its review line and log source. */
export type ChosenMeta = { source: 'barcode'; barcode: string; provider: BarcodeProvider } | null;

/**
 * Stable Log food actions: never change reference across quick-adds,
 * destination edits, or saved-meal reloads.
 */
export type LoggerActionsValue = {
  selectedKey: string;
  setWhen: (when: When, options?: { keepAutoGroup?: boolean }) => void;
  /** Imperative snapshot of current `{ when, groups }` for save handlers so hidden tabs never subscribe to them. */
  getDestination: () => QuickAddDestination;
  /**
   * Resolves the current quick-add destination, waiting for the day's meal
   * groups if they are still loading and the meal was not manually chosen.
   */
  resolveQuickAddDestination?: () => QuickAddDestination | Promise<QuickAddDestination>;
  reloadSavedMeals: () => Promise<void>;
  /** Opens the review for a food from a list, a search or a scan (at `servings`, else one serving). */
  chooseFood: (food: Food, meta?: ChosenMeta, servings?: number) => void;
  /** Adds ingredients to the meal being built (ingredients purpose only). */
  addIngredients: (ingredients: MealIngredient[]) => void;
  /** A saved composed meal: opens its review to log (log purpose), at `servings` of it, else the whole meal. */
  composeMeal: (food: Food, editSaved?: boolean, servings?: number) => void;
  /** Manual, with this name typed in (Search's way on when nothing matches); Manual's own typing is kept. */
  enterManually?: (name: string) => void;
  /** Closes the sheet after a confirmed save. */
  complete: () => void;
  /** Claims the sheet for a lookup; the returned cleanup releases only that claim, once. Closing asks first meanwhile. */
  beginBusy: () => () => void;
  /** Claims the sheet for a read that opens a food (Search's portion read): Snap a meal is refused meanwhile, and closing doesn't ask. */
  beginRead: () => () => void;
  /** Holds the sheet open while a save runs; the returned cleanup releases only that claim, once. */
  beginSave: () => () => void;
};

/** Lightweight structural session state (purpose and active edit target). */
export type LoggerStateValue = {
  /** Logging entries, or adding ingredients to a meal being built. */
  purpose: 'log' | 'ingredients';
  editing: FoodLog | null;
  inPlace?: boolean;
  /** Selected ingredients belong to the draft, separate from logged entries. */
  selection?: { byFood: ReadonlyMap<string, MealIngredient>; remove: (id: string) => void };
  selectedKey: string;
};

/** Destination state (selected date/time/meal and the page day's meal groups). */
export type LoggerDestinationValue = {
  selectedKey: string;
  /** The page day's meal groups. */
  groups: NutritionGroup[];
  when: When;
};

export type LoggerContextValue = LoggerActionsValue & LoggerStateValue & LoggerDestinationValue & {
  savedMeals: Food[] | null;
};

export const LoggerActionsContext = createContext<LoggerActionsValue | null>(null);
export const LoggerStateContext = createContext<LoggerStateValue | null>(null);
export const LoggerDestinationContext = createContext<LoggerDestinationValue | null>(null);
export const LoggerSavedMealsContext = createContext<Food[] | null | undefined>(undefined);

/** Provides split logger contexts so tabs only subscribe to the slices they actually render. */
export function LoggerProvider({
  actions,
  state,
  destination,
  savedMeals,
  children,
}: {
  actions: LoggerActionsValue;
  state: LoggerStateValue;
  destination: LoggerDestinationValue;
  savedMeals: Food[] | null;
  children: ReactNode;
}) {
  return createElement(
    LoggerActionsContext.Provider,
    { value: actions },
    createElement(
      LoggerStateContext.Provider,
      { value: state },
      createElement(
        LoggerDestinationContext.Provider,
        { value: destination },
        createElement(LoggerSavedMealsContext.Provider, { value: savedMeals }, children),
      ),
    ),
  );
}

export function useLoggerActions(): LoggerActionsValue {
  const value = useContext(LoggerActionsContext);
  if (!value) throw new Error('useLoggerActions outside the Log food sheet');
  return value;
}

export function useLoggerState(): LoggerStateValue {
  const value = useContext(LoggerStateContext);
  if (!value) throw new Error('useLoggerState outside the Log food sheet');
  return value;
}

export function useLoggerDestination(): LoggerDestinationValue {
  const value = useContext(LoggerDestinationContext);
  if (!value) throw new Error('useLoggerDestination outside the Log food sheet');
  return value;
}

export function useLoggerSavedMeals(): Food[] | null {
  const value = useContext(LoggerSavedMealsContext);
  if (value === undefined) throw new Error('useLoggerSavedMeals outside the Log food sheet');
  return value;
}

export function useLogger(): LoggerContextValue {
  const actions = useLoggerActions();
  const state = useLoggerState();
  const destination = useLoggerDestination();
  const savedMeals = useLoggerSavedMeals();
  return { ...actions, ...state, ...destination, savedMeals };
}

/**
 * A food to review as Log food opens (`review=1`): Fuel's close-the-gap picks
 * hand it over here, since a food does not fit in a route's params. Taken once.
 */
let reviewHandoff: { food: Food; servings: number } | null = null;
export function offerReview(food: Food, servings: number): void {
  reviewHandoff = { food, servings };
}
export function takeReview(): { food: Food; servings: number } | null {
  const taken = reviewHandoff;
  reviewHandoff = null;
  return taken;
}
