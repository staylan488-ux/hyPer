// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentType, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';

import * as keptSearches from '@/lib/keptSearches';
import type { Food } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { memoryStorage } from './memoryStorage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Snap a meal refuses while a lookup runs (log-food.tsx's sheetSnap). Opening a
// USDA result reads its portion first, so Search claims the sheet until the
// review opens (a read claim: closing loses nothing, so the leave guard stays
// out of it); a press meanwhile can't hide the review behind the camera.

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Search keeps results on the phone and portions for the session, so each case looks up a food of its own.
let serial = 0;
let milk: Food;

type Press = { accessibilityLabel?: string; onPress?: () => void };
const pressables: Press[] = [];
let detail = deferred<Food>();
/** USDA's answer for the words sent; milk for any words unless a case says otherwise. */
let usda: (query: string) => Promise<Food[]> = async () => [milk];
/** The app's own food list's answer; nothing unless a case says otherwise, so USDA is asked. */
let listed: (query: string) => Food[] = () => [];
/** FatSecret's brand answer; no answer at all (a failed lookup) unless a case says otherwise. */
let brandSearch: (query: string) => Promise<Food[] | null> = async () => { throw new Error('no answer'); };
let retry: (() => void) | undefined;
let showMore: (() => void) | undefined;
const release = vi.fn();
const beginRead = vi.fn(() => release);
const beginBusy = vi.fn(() => release);
const chooseFood = vi.fn();
const composeMeal = vi.fn();
const logger: Record<string, unknown> = {
  purpose: 'log', editing: null, selectedKey: '2026-11-03', beginBusy, beginRead, beginSave: () => noop, chooseFood, composeMeal, addIngredients: noop, groups: [],
  when: { date: new Date('2026-11-03T10:00:00'), time: '10:00', groupId: null }, savedMeals: [] as Food[],
  getDestination: () => ({ when: logger.when, groups: logger.groups }),
  resolveQuickAddDestination: () => ({ when: logger.when, groups: logger.groups }),
};

const quickAddStore = loadNativeModule<Record<string, unknown> & { beginLoggerSession: () => number }>('fuel/quickAddStore.ts', { zustand });
const contextStub = {
  useLoggerActions: () => logger,
  useLoggerState: () => logger,
  useLoggerDestination: () => logger,
  useLoggerSavedMeals: () => logger.savedMeals,
};
const useQuickAddModule = loadNativeModule<Record<string, unknown>>('fuel/useQuickAdd.ts', {
  '@/lib/foodPersistence': { ensureFoodRow: vi.fn() },
  '@/lib/mealComposition': { createMealIngredient: noop },
  '@/lib/pendingEntryId': { createPendingEntryId: noop },
  '@/lib/saveMealFoods': {},
  '@/lib/saveNutritionEntry': { chosenFoodLogSource: noop },
  '~/lib/accessibility': silentAccessibility,
  '~/lib/foodLogger': { saveFoodEntry: vi.fn() },
  '~/lib/fuel': { useFuelStore: { getState: () => ({ refreshAfterWrite: noop, deleteEntry: async () => true }) } },
  '~/lib/haptics': { haptics: { tap: noop, select: noop, success: noop, error: noop } },
  './context': contextStub,
  './quickAddStore': quickAddStore,
}, { compile: true });

/** Who is signed in on this phone. */
let user: { id: string } | null = { id: 'user-a' };
const loadLists = () => loadNativeModule<{ SearchTab: ComponentType<{ query: string }> }>('fuel/FoodLists.tsx', {
  'expo-symbols': { SymbolView: Empty },
  'react-native': {
    // drawn as a marker, so a case can see the spinner in place of results
    ActivityIndicator: () => createElement('progress'),
    Alert: { alert: vi.fn() },
    Linking: { openURL: vi.fn() },
    Pressable: (props: PropsWithChildren<Press>) => {
      pressables.push(props);
      return Wrap(props);
    },
    // the field is the sheet's (Search foods); SearchTab shows its results
    TextInput: Empty,
    View: Wrap,
  },
  'react-native-reanimated': { default: { View: Wrap }, LayoutAnimationConfig: Wrap },
  '@/lib/foodUnits': { foodMacroLine: () => '', formatMeasurementAmount: String },
  '@/lib/genericFoods': { prepareGenericFoods: () => {}, searchGenericFoods: (query: string) => listed(query) },
  '@/lib/keptSearches': keptSearches,
  '@/lib/mealComposition': { decodeMealComposition: () => null },
  '@/lib/nutritionLedger': { servingLabel: () => '' },
  '@/lib/savedMeals': {
    filterSavedMeals: (meals: Food[], filter: string) => meals.filter((meal) => meal.name.toLowerCase().includes(filter.trim().toLowerCase())),
    retireSavedMeal: vi.fn(),
  },
  '@/lib/sessionUser': { getSessionUserId: async () => 'user-a' },
  '@/lib/usdaClient': {
    // the reason a failed search carries, as the real client reads it
    foodLookupFailure: (error: { reason?: string }) => error.reason ?? 'offline',
    searchFatSecretFoodsSecure: (query: string) => brandSearch(query),
    searchUsdaFoodsSecureStrict: (query: string) => usda(query),
    withUsdaPortion: () => detail.promise,
  },
  '@/stores/authStore': { useAuthStore: { getState: () => ({ user }) } },
  '~/components/BlancText': { BlancText: ({ children }: PropsWithChildren) => createElement('span', null, children) },
  // Retry, kept so a case can press it
  '~/components/Capsule': { Capsule: (props: { title: string; onPress: () => void }) => {
    if (props.title === 'Retry') retry = props.onPress;
    if (props.title === 'Show more') showMore = props.onPress;
    return null;
  } },
  '~/components/HoldMenu': { HoldMenu: Wrap, hasHoldMenu: true, menuAccessibility: () => null, showActionSheet: noop },
  '~/components/Label': { Label: Wrap },
  '~/components/Row': { Hairline: Empty },
  '~/components/SwipeRow': { closeOpenSwipeRow: () => false, SwipeRow: Wrap, useSwipeActions: () => null },
  '~/lib/accessibility': silentAccessibility,
  '~/lib/format': { formatWhole: (value: number) => String(Math.round(value)) },
  '~/lib/haptics': { haptics: { tap: noop, select: noop, success: noop, error: noop } },
  '~/lib/motion': { blockExit: {}, rowEnter: {}, rowExit: {}, rowLayout: {} },
  '~/theme/blanc': { type: { field: {} }, useBlanc: () => ({}) },
  './context': contextStub,
  './quickAddStore': quickAddStore,
  './useQuickAdd': useQuickAddModule,
}, { compile: true });
const { SearchTab } = loadLists();

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  quickAddStore.beginLoggerSession();
  serial += 1;
  milk = {
    id: `usda-${serial}`, user_id: null, name: `Milk ${serial}`, calories: 120, protein: 8, carbs: 12, fat: 5,
    serving_size: 240, serving_unit: 'ml', source: 'usda', fdc_id: `${1000 + serial}`,
  };
  pressables.length = 0;
  detail = deferred();
  usda = async () => [milk];
  listed = () => [];
  brandSearch = async () => { throw new Error('no answer'); };
  user = { id: 'user-a' };
  retry = undefined;
  showMore = undefined;
  release.mockClear();
  chooseFood.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

/** Searches for milk (typed into Log food's Search foods field) and taps its result, whose portion read then waits on `detail`. */
async function openResult() {
  await act(async () => { root.render(createElement(SearchTab, { query: '' })); });
  await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.startsWith(`${milk.name}, `));
  expect(row).toBeDefined();
  await act(async () => { row!.onPress!(); });
}

describe('Search: a result being opened claims the sheet', () => {
  it('holds the claim until the review opens', async () => {
    await openResult();
    expect(beginRead).toHaveBeenCalledOnce();
    // a read, not a lookup the leave guard holds the sheet for
    expect(beginBusy).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(chooseFood).not.toHaveBeenCalled();
    const portioned = { ...milk, serving_label: '1 cup' };
    await act(async () => { detail.resolve(portioned); });
    expect(chooseFood).toHaveBeenCalledWith(portioned);
    expect(release).toHaveBeenCalledOnce();
  });

  it('lets go when the portion read fails, opening the food as listed', async () => {
    await openResult();
    await act(async () => { detail.reject(new Error('offline')); });
    expect(chooseFood).toHaveBeenCalledWith(milk);
    expect(release).toHaveBeenCalledOnce();
  });

  it('lets go when Search closes mid-read', async () => {
    await openResult();
    await act(async () => root.unmount());
    expect(release).toHaveBeenCalledOnce();
    root = createRoot(document.createElement('div'));
    await act(async () => { detail.resolve(milk); });
    expect(chooseFood).not.toHaveBeenCalled();
  });

  it('ignores a late portion after typing a different search', async () => {
    await openResult();
    await act(async () => { root.render(createElement(SearchTab, { query: 'something else' })); });
    expect(release).toHaveBeenCalledOnce();
    await act(async () => { detail.resolve(milk); });
    expect(chooseFood).not.toHaveBeenCalled();
  });
});

describe('Search: one field for saved meals and USDA', () => {
  // Search keeps results on the phone, so each case types its own milk.
  const shakeFor = (name: string): Food => ({
    id: 'saved-shake', user_id: 'user-a', name: `${name} shake, mine`, calories: 410, protein: 40, carbs: 30, fat: 12,
    serving_size: 1, serving_unit: 'serving', source: 'custom', fdc_id: null,
  });
  afterEach(() => { logger.savedMeals = []; });

  it('keeps the saved meal chosen while a USDA result was opening, even when that lookup fails', async () => {
    const shake = shakeFor(milk.name);
    logger.savedMeals = [shake];
    await openResult();
    const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.startsWith(`${shake.name}, `));
    await act(async () => { row!.onPress!(); });
    await act(async () => { detail.reject(new Error('offline')); });
    expect(chooseFood.mock.calls).toEqual([[shake]]);
  });

  it('lists matching saved meals first, under Saved, then USDA under Foods', async () => {
    const shake = shakeFor(milk.name);
    logger.savedMeals = [shake];
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    const text = host.textContent ?? '';
    expect(text.indexOf('Saved')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(shake.name)).toBeGreaterThan(text.indexOf('Saved'));
    expect(text.indexOf('Foods')).toBeGreaterThan(text.indexOf(shake.name));
    expect(text.lastIndexOf(milk.name)).toBeGreaterThan(text.indexOf('Foods'));
    // a saved meal opens as the Saved list opens it
    const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.startsWith(`${shake.name}, `));
    await act(async () => { row!.onPress!(); });
    expect(chooseFood).toHaveBeenCalledWith(shake);
  });

  it('names no groups while only one kind matches', async () => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain(milk.name);
    expect(host.textContent).not.toContain('Saved');
    expect(host.textContent).not.toContain('Foods');
  });
});

describe("Search: the app's own food list answers first", () => {
  /** Foods as the list hands them over: named for the words typed, each with its serving. */
  const listFor = (count: number) => (query: string): Food[] =>
    Array.from({ length: count }, (_, index) => ({
      id: `list-${serial}-${index}`, user_id: null, name: `${query} food ${index + 1}`, calories: 100, protein: 5, carbs: 10, fat: 2,
      serving_size: 126, serving_unit: 'g', serving_label: '1 banana', source: 'usda', fdc_id: `${9000 + serial * 100 + index}`,
    }));

  it('shows its foods at once, without asking USDA', async () => {
    const asked = vi.fn(async () => [milk]);
    usda = asked;
    listed = listFor(3);
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: 'banana' })); });
    // no pause after typing, and no spinner
    expect(host.textContent).toContain('banana food 1');
    expect(host.textContent).toContain('banana food 3');
    expect(host.querySelector('progress')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(milk.name);
  });

  it('opens a listed food as it stands, with no portion to read first', async () => {
    listed = listFor(2);
    await act(async () => { root.render(createElement(SearchTab, { query: 'banana' })); });
    const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.startsWith('banana food 2, '));
    expect(row).toBeDefined();
    await act(async () => { row!.onPress!(); });
    expect(chooseFood).toHaveBeenCalledOnce();
    expect(chooseFood.mock.calls[0][0]).toMatchObject({ name: 'banana food 2', serving_label: '1 banana' });
    // nothing was read, so the sheet was never claimed
    expect(beginRead).not.toHaveBeenCalled();
  });

  it('lists the first eight, and the rest once Show more is pressed', async () => {
    listed = listFor(12);
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: 'banana' })); });
    expect(host.textContent).toContain('banana food 8');
    expect(host.textContent).not.toContain('banana food 9');
    expect(showMore).toBeDefined();
    await act(async () => { showMore!(); });
    expect(host.textContent).toContain('banana food 12');
    // new words start from the first eight again
    await act(async () => { root.render(createElement(SearchTab, { query: 'bananas' })); });
    expect(host.textContent).toContain('bananas food 8');
    expect(host.textContent).not.toContain('bananas food 9');
  });

  it('offers no Show more for a short list', async () => {
    listed = listFor(8);
    await act(async () => { root.render(createElement(SearchTab, { query: 'banana' })); });
    expect(showMore).toBeUndefined();
  });

  it('asks USDA only for words the list has nothing for', async () => {
    const asked = vi.fn(async () => [milk]);
    usda = asked;
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    expect(host.querySelector('progress')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).toHaveBeenCalledWith(milk.name);
    expect(host.textContent).toContain(milk.name);
  });
});

describe('Search: brands from FatSecret under the plain food', () => {
  const listFor = (count: number) => (query: string): Food[] =>
    Array.from({ length: count }, (_, index) => ({
      id: `plain-${serial}-${index}`, user_id: null, name: `${query} plain ${index + 1}`, calories: 100, protein: 5, carbs: 10, fat: 2,
      serving_size: 100, serving_unit: 'g', source: 'usda', fdc_id: `${7000 + serial * 100 + index}`,
    }));
  const brandsFor = (count: number) => async (query: string): Promise<Food[]> =>
    Array.from({ length: count }, (_, index) => ({
      id: `fatsecret:${serial}${index}:1`, user_id: null, name: `${query} brand ${index + 1}`, calories: 120, protein: 16, carbs: 6, fat: 3,
      serving_size: 150, serving_unit: 'g', serving_label: '1 container', source: 'fatsecret', fdc_id: null,
      external_source: 'fatsecret', external_id: `${serial}${index}:1`,
    }));
  const CREDIT = 'Powered by fatsecret Platform API';
  const mount = async (query: string) => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query })); });
    return host;
  };

  it('lists brands under the plain food once typing stops, each list named, with FatSecret credited', async () => {
    listed = listFor(2);
    const asked = vi.fn(brandsFor(2));
    brandSearch = asked;
    const host = await mount(`yogurt ${serial}`);
    // the plain food is there at once; brands wait for typing to stop
    expect(host.textContent).toContain('plain 2');
    expect(host.textContent).not.toContain('brand 1');
    expect(asked).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).toHaveBeenCalledWith(`yogurt ${serial}`);
    const text = host.textContent ?? '';
    expect(text).toContain('Foods');
    expect(text).toContain('Brands');
    expect(text.indexOf('plain 2')).toBeLessThan(text.indexOf('Brands'));
    expect(text.indexOf('Brands')).toBeLessThan(text.indexOf('brand 1'));
    expect(text.indexOf('brand 2')).toBeLessThan(text.indexOf(CREDIT));
  });

  it('opens a brand result as it stands, with nothing to read first', async () => {
    brandSearch = brandsFor(1);
    usda = async () => [];
    await mount(`chobani ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.includes('brand 1, '));
    expect(row).toBeDefined();
    await act(async () => { row!.onPress!(); });
    expect(chooseFood.mock.calls[0][0]).toMatchObject({ source: 'fatsecret', external_id: `${serial}0:1`, serving_label: '1 container' });
    expect(beginRead).not.toHaveBeenCalled();
  });

  it('shows brands alone, unnamed, when there is no plain food for the words', async () => {
    brandSearch = brandsFor(2);
    usda = async () => [];
    const host = await mount(`chobani ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain('brand 2');
    expect(host.textContent).toContain(CREDIT);
    expect(host.textContent).not.toContain('Brands');
    expect(host.textContent).not.toContain('No USDA matches.');
    expect(host.textContent).not.toContain('No matches.');
  });

  it('lists the first six brands, and the rest once Show more is pressed', async () => {
    listed = listFor(3);
    brandSearch = brandsFor(9);
    const host = await mount(`yogurt ${serial}`);
    expect(showMore).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain('brand 6');
    expect(host.textContent).not.toContain('brand 7');
    expect(showMore).toBeDefined();
    await act(async () => { showMore!(); });
    expect(host.textContent).toContain('brand 9');
  });

  it('says nothing when FatSecret does not answer: the plain food stands alone', async () => {
    listed = listFor(2);
    const host = await mount(`yogurt ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain('plain 2');
    expect(host.textContent).not.toContain('Brands');
    expect(host.textContent).not.toContain(CREDIT);
    expect(host.textContent).not.toContain('failed');
  });

  it('does not send one or two letters to FatSecret', async () => {
    const asked = vi.fn(brandsFor(1));
    brandSearch = asked;
    listed = listFor(1);
    await mount('yo');
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).not.toHaveBeenCalled();
  });

  it('says there are no matches only once both searches have answered with nothing', async () => {
    const brands = deferred<Food[]>();
    brandSearch = () => brands.promise;
    usda = async () => [];
    const host = await mount(`zzzq ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    // USDA has nothing, FatSecret has not answered: still looking
    expect(host.textContent).not.toContain('No');
    expect(host.querySelector('progress')).not.toBeNull();
    await act(async () => { brands.resolve([]); });
    expect(host.textContent).toContain('No matches.');
    expect(host.querySelector('progress')).toBeNull();
  });

  // Last: FatSecret saying it is off holds for ten minutes, across sheets.
  it('asks once when FatSecret is switched off, then searches as it did without it', async () => {
    const asked = vi.fn(async () => null);
    brandSearch = asked;
    usda = async () => [];
    const host = await mount(`zzzq ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('No USDA matches.');
    await act(async () => { root.render(createElement(SearchTab, { query: `zzzqq ${serial}` })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('No USDA matches.');
    // a sheet opened later does not ask either
    await mount(`zzzqqq ${serial}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(asked).toHaveBeenCalledOnce();
  });
});

describe('Search: results belong to the words in the field', () => {
  it('shows no result, or its +, from the last words while new words are looked up', async () => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain(milk.name);
    // New words: their lookup waits; milk's rows must not stay to be tapped or added.
    const oats: Food = { ...milk, id: `oats-${serial}`, name: `Oats ${serial}`, fdc_id: `${5000 + serial}` };
    const answer = deferred<Food[]>();
    usda = () => answer.promise;
    pressables.length = 0;
    await act(async () => { root.render(createElement(SearchTab, { query: oats.name })); });
    expect(host.textContent).not.toContain(milk.name);
    expect(pressables.filter((props) => props.accessibilityLabel?.includes(milk.name))).toEqual([]);
    expect(host.querySelector('progress')).not.toBeNull();
    // still so once the pause after typing has passed and the lookup runs
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).not.toContain(milk.name);
    expect(host.querySelector('progress')).not.toBeNull();
    await act(async () => { answer.resolve([oats]); });
    expect(host.textContent).toContain(oats.name);
    expect(host.querySelector('progress')).toBeNull();
    expect(pressables.some((props) => props.accessibilityLabel === `Add ${oats.name}`)).toBe(true);
  });

  it('drops an answer that lands for words no longer in the field', async () => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    const late = deferred<Food[]>();
    usda = () => late.promise;
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    // The words change before milk's answer lands.
    const other = `Rice ${serial}`;
    usda = () => new Promise(() => {});
    await act(async () => { root.render(createElement(SearchTab, { query: other })); });
    await act(async () => { late.resolve([milk]); });
    expect(host.textContent).not.toContain(milk.name);
    expect(host.querySelector('progress')).not.toBeNull();
  });

  it('shows the spinner, not the failure, while Retry tries again', async () => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    usda = async () => { throw new Error('offline'); };
    await act(async () => { root.render(createElement(SearchTab, { query: milk.name })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain('The search failed.');
    expect(host.querySelector('progress')).toBeNull();
    expect(retry).toBeDefined();
    usda = async () => [milk];
    await act(async () => { retry!(); });
    expect(host.textContent).not.toContain('The search failed.');
    expect(host.querySelector('progress')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(host.textContent).toContain(milk.name);
  });

  it('blames the connection only when the search got no answer', async () => {
    const host = document.createElement('div');
    root.unmount();
    root = createRoot(host);
    const search = async (reason?: string) => {
      usda = async () => { throw Object.assign(new Error('failed'), { reason }); };
      await act(async () => { root.render(createElement(SearchTab, { query: `${milk.name} ${reason}` })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      return host.textContent ?? '';
    };
    expect(await search('offline')).toContain('Check your connection.');
    // hyPer answered and the lookup behind it failed: the connection is fine
    const unavailable = await search('unavailable');
    expect(unavailable).toContain('The food database didn’t answer.');
    expect(unavailable).not.toContain('connection');
    const limited = await search('limited');
    expect(limited).toContain('Too many searches for now.');
    expect(limited).not.toContain('connection');
    expect(retry).toBeDefined();
  });
});

describe('Search: words answered before show their foods from the phone', () => {
  const brand = (query: string): Food => ({
    id: `fatsecret:${serial}:1`, user_id: null, name: `${query} brand`, calories: 190, protein: 21, carbs: 21, fat: 9,
    serving_size: 60, serving_unit: 'g', serving_label: '1 bar', source: 'fatsecret', fdc_id: null,
    external_source: 'fatsecret', external_id: `${serial}:1`,
  });
  const askBrands = vi.fn(async (query: string): Promise<Food[] | null> => [brand(query)]);
  const askUsda = vi.fn(async (): Promise<Food[]> => [milk]);
  let words: string;
  let phone: Storage;
  beforeEach(() => {
    phone = memoryStorage();
    vi.stubGlobal('localStorage', phone);
    askBrands.mockReset().mockImplementation(async (query) => [brand(query)]);
    askUsda.mockReset().mockImplementation(async () => [milk]);
    brandSearch = askBrands;
    usda = askUsda;
    words = `quest ${serial}`;
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  /** Opens the app afresh (nothing in memory) and types the words; `settle` lets typing stop and answers land. */
  const search = async (query: string, settle = true) => {
    const Fresh = loadLists().SearchTab;
    const host = document.createElement('div');
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => { root.render(createElement(Fresh, { query })); });
    if (settle) await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    return host;
  };

  it('shows the whole list at once after a restart, with no pause, spinner or request, and nothing moving after', async () => {
    const first = (await search(words)).innerHTML;
    expect(first).toContain('brand');
    const host = await search(words, false);
    expect(host.innerHTML).toBe(first);
    expect(host.querySelector('progress')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(host.innerHTML).toBe(first);
    expect(askBrands).toHaveBeenCalledOnce();
    expect(askUsda).toHaveBeenCalledOnce();
  });

  it('opens a kept brand with the same serving and numbers', async () => {
    await search(words);
    await search(words, false);
    const row = [...pressables].reverse().find((props) => props.accessibilityLabel?.startsWith(`${words} brand, `));
    await act(async () => { row!.onPress!(); });
    expect(chooseFood).toHaveBeenCalledWith(brand(words));
  });

  it('waits for typing to stop before asking for other words', async () => {
    await search(words);
    await search(`${words} bar`, false);
    expect(askBrands).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(askBrands).toHaveBeenLastCalledWith(`${words} bar`);
  });

  it('asks again for another account, and never shows it the first one’s searches', async () => {
    await search(words);
    user = { id: 'user-b' };
    const host = await search(words, false);
    expect(host.textContent).not.toContain('brand');
    await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    expect(askBrands).toHaveBeenCalledTimes(2);
  });

  it('keeps an answer for the account that asked, also when another signed in meanwhile', async () => {
    const answer = deferred<Food[] | null>();
    askBrands.mockImplementationOnce(() => answer.promise);
    await search(words);
    user = { id: 'user-b' };
    await act(async () => { answer.resolve([brand(words)]); });
    expect(keptSearches.readKeptSearch('user-b', 'fatsecret', words)).toBeNull();
    expect(keptSearches.readKeptSearch('user-a', 'fatsecret', words)).toEqual([brand(words)]);
  });

  it.each([
    ['empty', async () => []],
    ['failed', async () => { throw new Error('no answer'); }],
  ])('never keeps an %s answer: the next search asks again', async (_, answer: () => Promise<Food[]>) => {
    askBrands.mockImplementationOnce(answer);
    askUsda.mockImplementationOnce(answer);
    expect((await search(words)).textContent).not.toContain('brand');
    expect((await search(words)).textContent).toContain('brand');
    expect(askBrands).toHaveBeenCalledTimes(2);
    expect(askUsda).toHaveBeenCalledTimes(2);
  });

  it('shows no kept brands once FatSecret has said it is off, also when it said so for words since changed', async () => {
    await search(words);
    const Fresh = loadLists().SearchTab;
    const host = document.createElement('div');
    await act(async () => root.unmount());
    root = createRoot(host);
    const type = async (query: string) => {
      await act(async () => { root.render(createElement(Fresh, { query })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
    };
    const answer = deferred<Food[] | null>();
    askBrands.mockImplementationOnce(() => answer.promise);
    await type(`${words} b`);
    await act(async () => { root.render(createElement(Fresh, { query: 'q' })); });
    await act(async () => { answer.resolve(null); });
    await type(words);
    expect(host.textContent).toContain(milk.name);
    expect(host.textContent).not.toContain('brand');
    expect(askBrands).toHaveBeenCalledTimes(2);
  });

  it('reads nothing from the phone when the app starts, only once words are typed', async () => {
    const read = vi.spyOn(phone, 'getItem');
    await search('');
    await search('q');
    expect(read).not.toHaveBeenCalled();
    await search(words, false);
    expect(read).toHaveBeenCalled();
  });

  it('still finds foods when the phone’s storage is full', async () => {
    vi.spyOn(phone, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect((await search(words)).textContent).toContain('brand');
    expect((await search(words)).textContent).toContain('brand');
    expect(askBrands).toHaveBeenCalledTimes(2);
  });
});
