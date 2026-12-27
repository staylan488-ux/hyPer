// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, Children, createContext, createElement, Fragment, isValidElement, useCallback, useContext, useEffect, useState, type ComponentType, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot, type Root } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from './helpers/deferred';
import * as zustand from 'zustand';

import * as analysisProgress from '@/lib/analysisProgress';
import * as barcodes from '@/lib/barcodes';
import * as decimalText from '@/lib/decimalText';
import * as foodTrial from '@/lib/foodTrial';
import * as keptEstimates from '@/lib/keptEstimates';
import * as foodTrialReview from '@/lib/foodTrialReview';
import * as foodUnits from '@/lib/foodUnits';
import * as loggerUtils from '@/lib/foodLoggerUtils';
import * as meals from '../native/src/lib/meals';
import * as composition from '@/lib/mealComposition';
import * as deviceFoods from '@/lib/deviceFoods';
import * as pendingEntry from '@/lib/pendingEntryId';
import * as recentFoods from '@/lib/recentFoods';
import { usualAmountInput } from '@/lib/recentFoods';
import * as nutritionLedger from '@/lib/nutritionLedger';
import * as nutritionMacros from '@/lib/nutritionMacros';
import * as mealFoods from '@/lib/saveMealFoods';
import * as saveNutrition from '@/lib/saveNutritionEntry';
import * as photoReview from '@/lib/photoReview';
import * as requestGate from '@/lib/requestGate';
import { assertComposedMealOptions } from '@/lib/saveMealComposition';
import { filterSavedMeals, foodValuesMatch, savedMealSuggestions } from '@/lib/savedMeals';
import * as savedEntries from '@/lib/savedEntry';
import * as timeout from '@/lib/withTimeout';
import * as groupRules from '@/lib/nutritionGroups';
import type { Food, NutritionGroup } from '@/types';
import type { FoodLog } from '../native/src/lib/fuel';
import type * as LaunchActions from '../native/src/lib/launchActions';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { nativeFuelStore } from './helpers/nativeFuelStore';

// The real press store, on this React (native/'s zustand would bring its own copy).
const launchActions = loadNativeModule<typeof LaunchActions>('lib/launchActions.ts', { zustand });

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
/** The words a pressable shows, to find it the way a person would. */
const textOf = (node: ReactNode): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : isValidElement<PropsWithChildren>(node) ? textOf(node.props.children) : '';
const Empty = () => null;
const noop = () => {};
const milk: Food = {
  id: 'milk', user_id: null, name: 'Milk', calories: 120, protein: 8, carbs: 12, fat: 5,
  serving_size: 240, serving_unit: 'ml', source: 'custom', fdc_id: null,
};
const recipe: Food = {
  ...milk, id: 'recipe', name: 'Protein shake', serving_size: 1, serving_unit: 'meal', source: 'saved_meal',
  description: composition.encodeMealComposition([composition.createMealIngredient(milk, 1, 'milk-part')]),
};
const savedMilk: Food = { ...milk, id: 'saved-milk', user_id: 'user-a', source: 'saved_meal' };
const brandShake: Food = {
  ...recipe, calories: 220, protein: 10, carbs: 22, fat: 10,
  description: composition.encodeMealComposition([
    composition.createMealIngredient(milk, 1, 'milk-part'),
    composition.createMealIngredient({ id: 'brand', user_id: null, ...deviceFoods.deviceFoodStub('812:37') }, 1, 'brand-part'),
  ]),
};
const loggedMilk = { id: 'log-milk', date: '2026-11-03', food_id: milk.id, food: milk, servings: 1, logged_at: '2026-11-03T17:00:00Z', group_id: null as string | null, source: 'barcode' as const };
const photoResult = { items: [], provider: 'openai', model: 'test', summary: 'Fresh plate' };
const photoItem: photoReview.PhotoReviewItem = {
  id: 'photo-milk', name: 'Milk', amountGrams: 240, modelAmountGrams: 240,
  modelCalories: 120, modelProtein: 8, modelCarbs: 12, modelFat: 5, confidence: 0.8, notes: '',
  groundedFood: null, groundingCandidates: [],
};

type Button = { title: string; disabled?: boolean; onPress: () => void };
type Field = { label: string; value?: string; unit?: string; invalid?: boolean; onChangeText: (text: string) => void; onFocus?: () => void; onBlur?: () => void; onSubmitEditing?: () => void };
type Press = {
  children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityValue?: { text?: string };
  disabled?: boolean;
  accessibilityActions?: Array<{ name: string; label: string }>;
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
};
type SwipeAction = { label: string; destructive?: boolean; onPress: () => void };
type SectionProps = PropsWithChildren<{ title: string; action?: { title: string; onPress: () => void } }>;
type AlertButton = { text: string; onPress?: () => void };
type Input = {
  ref?: { current: { focus: () => void } | null };
  accessibilityLabel?: string;
  value?: string;
  editable?: boolean;
  onChangeText?: (text: string) => void;
  onFocus?: () => void;
  onSubmitEditing?: () => void;
};
type PickerRowProps = { label: string; value: Date; disabled?: boolean; onChange: (date: Date) => void };
type Context = { beginBusy: () => () => void; beginRead: () => () => void; beginSave: () => () => void; addIngredients: (parts: composition.MealIngredient[]) => void; composeMeal: (food: Food, editSaved?: boolean, servings?: number) => void; chooseFood: (food: Food) => void; editing: unknown; savedMeals: Food[] | null; selectedKey: string; when: { date: Date; time: string; groupId: string | null }; setWhen: (next: { date: Date; time: string; groupId: string | null }, options?: { keepAutoGroup?: boolean }) => void };
type ReviewProps = {
  draft: composition.MealDraft;
  savedTarget?: Food;
  editingEntryId?: string;
  update: (patch: Partial<composition.MealDraft>) => void;
};
type ManualDraft = { fields: Record<'name' | 'calories' | 'protein' | 'carbs' | 'fat', string>; selectedSavedMealId: string | null };
type ManualProps = { draft: ManualDraft; setDraft: (update: (draft: ManualDraft) => ManualDraft) => void; showDescribe: boolean };
type PhotoDraft = { photos: Record<string, unknown>; items: photoReview.PhotoReviewItem[]; summary: string };
type PhotoProps = { draft: PhotoDraft; setDraft: (update: (draft: PhotoDraft) => PhotoDraft) => void; cameraRequest?: number };
type AiDraft = { hint: string; photos: unknown[]; result: unknown; items: Array<foodTrial.TrialFoodItem & { key: string }> };
type AiProps = { cameraRequest?: number; addPhotoRequest?: number; focusRequest?: number; draft: AiDraft; setDraft: (update: (draft: AiDraft) => AiDraft) => void };
type Choices = { options: { options: string[] }; callback: (index: number) => Promise<void> | void };
type Asset = { uri: string; width: number; height: number; type: string };
type PickerResult = { canceled: boolean; assets: Asset[] };
/** Camera access as expo-camera reports it. */
type Access = { granted: boolean; status: 'granted' | 'denied' | 'undetermined'; canAskAgain: boolean };
type Picture = { uri: string; width: number; height: number };
type Viewfinder = { ref?: { current: unknown }; active?: boolean; flash?: string; onCameraReady?: () => void; onMountError?: () => void };
type NativeModule = Record<string, unknown>;

const active: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-03T10:00:00'));
  launchActions.useLaunchStore.setState({ press: null, held: true, cameraAsks: 0, openingAt: 0 });
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
});
afterEach(async () => {
  for (const close of active.splice(0)) await close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Real sheet, Manual, Scan, Photo and meal-review components; only view/device/data boundaries are mocked. */
function loggerHarness({ adaptive = false, editing = false, entry = loggedMilk, worker = false, savedMeal = false, params = {}, device = true, clockGroup = null, realReview = false, realAi = false, realLists = false, realClock = false, realWhen = false, compile = false, omitPhotoTab = false, fuelActions, readRecent, keptRecent = null, readDayGroups, dayGroups = [], fuelDay = '2026-11-03', sameDay = true, large = false, height = 874, rowActions = false }: {
  adaptive?: boolean;
  editing?: boolean;
  entry?: typeof loggedMilk;
  worker?: boolean;
  savedMeal?: boolean;
  params?: Record<string, string | undefined>;
  /** False is the simulator: no camera. */
  device?: boolean;
  /** The meal the clock picks for a new entry today. */
  clockGroup?: string | null;
  /** The real FoodReview instead of a stand-in. */
  realReview?: boolean;
  /** The real AI tab instead of a stand-in. */
  realAi?: boolean;
  /** The real Recent, Saved and Search lists, saving through the real food logger. */
  realLists?: boolean;
  /** Runs the real Recent cache against this data-read boundary. */
  readRecent?: typeof recentFoods.loadRecentLogs;
  /** What the phone kept of Recent from the launch before. */
  keptRecent?: recentFoods.RecentLog[] | null;
  /** Runs a custom loadDayGroups promise (e.g. deferred) for the sheet's day. */
  readDayGroups?: (key: string) => Promise<NutritionGroup[] | null>;
  realClock?: boolean;
  /** The real WhenBlock instead of an empty stand-in. */
  realWhen?: boolean;
  /** Compiles log-food.tsx (and real fuel tabs) through React Compiler with panicThreshold: 'all_errors'. */
  compile?: boolean;
  /** Omits ~/fuel/PhotoTab from module imports to prove default Gemini mode never requires it. */
  omitPhotoTab?: boolean;
  fuelActions?: { refresh: () => Promise<void>; refreshAfterWrite: () => Promise<void>; invalidateTotals: () => void; showSaved: (entry: FoodLog, edited?: boolean) => void; deleteEntry?: (id: string) => Promise<boolean> };
  /** The day's meals as Fuel's store holds them. */
  dayGroups?: NutritionGroup[];
  /** The day Fuel shows, where its addGroup makes a meal. */
  fuelDay?: string;
  /** False: When's date has left the sheet's day, so its meals don't apply. */
  sameDay?: boolean;
  /** The accessibility text sizes. */
  large?: boolean;
  height?: number;
  /** Rows offer their swipe and hold actions to VoiceOver: SwipeRow hands its actions to the row inside, and the real HoldMenu names the menu's. */
  rowActions?: boolean;
} = {}) {
  const captured: {
    buttons: Record<string, Button>;
    fields: Record<string, Field>;
    inputs: Record<string, Input>;
    pickers: Record<string, PickerRowProps>;
    pressables: Record<string, Press>;
    /** A finger landing on Recent's list. */
    touchList?: () => void;
    sections: Record<string, SectionProps>;
    /** Switches drawn, by label. */
    toggles: Record<string, { label: string; value: boolean }>;
    /** The tab on screen, across the segmented lists and the entry methods; a change goes to whichever holds the name. */
    picker?: { selection: string; onSelectionChange: (tab: string) => void; disabled?: boolean };
    /** Recent | Saved | Search, as drawn. */
    segments?: { selection: string; onSelectionChange: (tab: string) => void; disabled?: boolean; tags: string[] };
    /** Scan, Manual and Describe/Photo, as drawn. */
    methods?: { selected: string | null; gemini: boolean; photoWaiting: boolean; disabled: boolean; onSelect: (method: string) => void };
    saved?: { onEditSavedMeal: (food: Food) => void };
    review?: ReviewProps;
    foodReview?: { food: Food; onChangeFood?: () => void };
    manual?: ManualProps;
    photo?: PhotoProps;
    ai?: AiProps;
    context?: Context;
    scanCurrent?: () => boolean;
    guard?: { on: boolean; message: { title: string }; busy?: boolean };
    focus?: () => void;
    choices?: Choices;
    /** The camera screen's live preview, while it shows one. */
    viewfinder?: Viewfinder;
    /** Search's results, for the words in the field. */
    search?: { query: string };
    /** The sheet's scroll view as last drawn: its children and which of them stay pinned. */
    scroll?: PropsWithChildren<{ stickyHeaderIndices?: number[]; bottomOffset?: number }>;
  } = { buttons: {}, fields: {}, inputs: {}, pickers: {}, pressables: {}, sections: {}, toggles: {} };
  Object.defineProperty(captured, 'picker', {
    get: () => {
      const { segments, methods } = captured;
      if (!segments) return undefined;
      return {
        selection: methods?.selected ?? segments.selection,
        // Both hold still together while a save runs.
        disabled: Boolean(segments.disabled) && (!methods || methods.disabled),
        onSelectionChange: (name: string) => {
          if (segments.tags.includes(name)) segments.onSelectionChange(name);
          // A disabled method button takes no press.
          else if (!methods!.disabled) methods!.onSelect(name);
        },
      };
    },
  });
  const quickAddStore = loadNativeModule<Record<string, unknown>>('fuel/quickAddStore.ts', { zustand });
  const contextModule = loadNativeModule<{
    useLoggerActions: () => Omit<Context, 'editing' | 'when' | 'selectedKey' | 'savedMeals'>;
    useLoggerState: () => Pick<Context, 'editing'>;
    useLoggerDestination: () => Pick<Context, 'when' | 'selectedKey'>;
    useLoggerSavedMeals: () => Context['savedMeals'];
    offerReview: (food: Food, servings: number) => void;
    takeReview: () => { food: Food; servings: number } | null;
  }>('fuel/context.ts', {});
  const useLogger = (): Context => ({
    ...contextModule.useLoggerActions(),
    ...contextModule.useLoggerState(),
    ...contextModule.useLoggerDestination(),
    savedMeals: contextModule.useLoggerSavedMeals(),
  });
  const Probe = () => {
    const context = useLogger();
    useEffect(() => { captured.context = context; }, [context]);
    return null;
  };
  const lookup = {
    ...deferred<{ status: 'stale' | 'miss' } | { status: 'failed'; reason: 'offline' | 'unavailable' | 'limited' }>(),
    asked: [] as string[],
  };
  const analysis = deferred<typeof photoResult>();
  const analyze = vi.fn(() => analysis.promise);
  const token = vi.fn(async () => 'test');
  const ground = vi.fn(async () => [photoItem]);
  const alert = vi.fn();
  const tap = vi.fn();
  const success = vi.fn();
  const error = vi.fn();
  const saveMeal = vi.fn(async () => {});
  const refill = vi.fn(async (foods: Food[]) => ({ foods, incomplete: true }));
  const resolveDestination = vi.fn(async (groupId: string | null) => ({ groupId, mealType: groupId ? 'lunch' as const : null }));
  const saveFood = vi.fn<(input: { pending: pendingEntry.PendingEntryId }) => Promise<void>>(async () => {});
  const saveTogether = vi.fn<typeof mealFoods.saveMealFoods>(async () => true);
  const entries = new Map<string, unknown>();
  const persistEntry = vi.fn(async (payload: unknown, _editingId?: string, retryId?: string) => {
    if (!retryId) throw new Error('Quick-add must use a retry ID');
    entries.set(retryId, payload);
  });
  const ensureFood = vi.fn(async () => 'food-row');
  const retire = vi.fn(async (): Promise<{ error: unknown }> => ({ error: null }));
  const resolveFood = vi.fn(async () => ({ foodId: savedMilk.id }));
  let savedFoods = [recipe, savedMilk];
  const mealsState: { meals: Food[] | null } = { meals: [recipe] };
  const useYouMealsStore = {
    getState: () => mealsState,
    setState: (update: (state: typeof mealsState) => Partial<typeof mealsState>) => Object.assign(mealsState, update(mealsState)),
  };
  const loadSaved = vi.fn(async (): Promise<{ meals: Food[]; error?: unknown }> => ({ meals: savedFoods }));
  const loadYou = vi.fn(async () => { mealsState.meals = savedFoods; });
  type Replaced = { id: string | null; message?: string };
  const replaceSimple = vi.fn(async (_userId: string, id: string, values: Pick<Food, 'name' | 'calories' | 'protein' | 'carbs' | 'fat'>): Promise<Replaced> => {
    const replacement = { ...savedMilk, ...values, id: `replacement-${id}` };
    savedFoods = [...savedFoods.filter((food) => food.id !== id), replacement];
    return { id: replacement.id };
  });
  const back = vi.fn();
  const push = vi.fn();
  // The sheet's own navigation: its opening transition, sent by appear().
  const listeners: Record<string, (event: { data: { closing: boolean } }) => void> = {};
  const navigation = { addListener: (type: string, callback: (event: { data: { closing: boolean } }) => void) => { listeners[type] = callback; return noop; } };
  const appear = (closing = false) => act(async () => { listeners.transitionEnd?.({ data: { closing } }); });
  const refusePress = vi.fn();
  const announce = vi.fn();
  const when = vi.fn((): { date: Date; time: string; groupId: string | null } => ({ date: new Date('2026-11-03T10:00:00'), time: '10:00', groupId: null }));
  // The camera screen (app/food-camera.tsx): pushed over the sheet as its own root, gone again on back.
  const shutter = vi.fn(async (): Promise<Picture> => ({ uri: 'cam', width: 10, height: 10 }));
  const readAccess = vi.fn(async (): Promise<Access> => ({ granted: true, status: 'granted', canAskAgain: true }));
  const permission = vi.fn(async (): Promise<Access> => ({ granted: true, status: 'granted', canAskAgain: true }));
  const library = vi.fn(async (): Promise<PickerResult> => ({ canceled: false, assets: [{ uri: 'lib', width: 12, height: 9, type: 'image' }] }));
  const imagePicker = { launchImageLibraryAsync: library };
  let cameraRoot: Root | null = null;
  let cameraHost: HTMLDivElement | null = null;
  const closeCameraRoot = () => {
    cameraRoot?.unmount();
    cameraRoot = null;
    captured.viewfinder = undefined;
  };
  const openCamera = vi.fn<(route: string) => void>(() => {
    cameraHost = document.createElement('div');
    cameraRoot = createRoot(cameraHost);
    cameraRoot.render(createElement(FoodCamera));
  });
  const cameraBack = vi.fn(closeCameraRoot);
  const openSettings = vi.fn();
  const dismissKeyboard = vi.fn();
  const prepareGenericFoods = vi.fn();
  const barcodeAvailable = vi.fn(async () => ({ available: false }));
  const scanBarcode = vi.fn<() => Promise<{ rawValue: string; format?: string }>>(async () => ({ rawValue: '0123456789012', format: 'ean13' }));
  // Fuel's addGroup: a new unlabelled meal or snack on the day Fuel shows, or a failure.
  const addGroup = vi.fn(async (kind: 'meal' | 'snack'): Promise<NutritionGroup | null> => {
    const group: NutritionGroup = { id: `new-${kind}`, user_id: 'user-a', date: fuel.selected, kind, label: null, sort_order: fuel.groups.length };
    fuel.groups = [...fuel.groups, group];
    return group;
  });
  const fuel = { selected: fuelDay, loadedMonth: fuelDay.slice(0, 7), logs: [entry], groups: dayGroups, refresh: noop, refreshAfterWrite: noop, invalidateTotals: noop, showSaved: noop, deleteEntry: vi.fn<(id: string) => Promise<boolean>>(async () => true), addGroup, ...fuelActions };
  const useFuelStore = Object.assign((select: (state: typeof fuel) => unknown) => select(fuel), { getState: () => fuel, subscribe: () => noop });
  const captureInput = (props: Input) => { if (props.accessibilityLabel) captured.inputs[props.accessibilityLabel] = props; return null; };
  const imports: Record<string, unknown> = {
    'date-fns': dates,
    '@expo/ui/swift-ui': {
      Host: Wrap,
      Picker: (props: Omit<NonNullable<typeof captured.segments>, 'tags'> & PropsWithChildren<{ modifiers?: unknown[] }>) => {
        const tags = Children.toArray(props.children).flatMap((child) =>
          isValidElement<{ modifiers?: Array<{ tag?: string }> }>(child) ? (child.props.modifiers ?? []).map((modifier) => modifier?.tag).filter((tag): tag is string => Boolean(tag)) : [],
        );
        const drawn = { ...props, tags, disabled: props.modifiers?.some((modifier) => (modifier as { disabled?: boolean } | undefined)?.disabled === true) };
        captured.segments = drawn;
        // forgotten once off screen (Search hides them)
        useEffect(() => () => { if (captured.segments === drawn) captured.segments = undefined; });
        return createElement('i', { 'data-part': 'segments' }, props.children);
      },
      Text: Wrap,
    },
    '@expo/ui/swift-ui/modifiers': { accessibilityLabel: noop, pickerStyle: noop, tag: (tag: string) => ({ tag }), disabled: (disabled = true) => ({ disabled }) },
    'expo-router': {
      router: { back, push },
      useLocalSearchParams: () => ({ ...(editing ? { entry: loggedMilk.id } : savedMeal ? { savedMeal: recipe.id } : {}), ...params }),
      useNavigation: () => navigation,
      useFocusEffect: (callback: () => void) => {
        captured.focus = callback;
        useEffect(() => { callback(); }, [callback]);
      },
    },
    'expo-symbols': { SymbolView: Empty },
    'expo-image': { Image: Empty },
    'expo-image-manipulator': {},
    'expo-image-picker': imagePicker,
    'expo-device': { isDevice: device },
    'react-native': {
      useWindowDimensions: () => ({ height }),
      ActionSheetIOS: { showActionSheetWithOptions: (options: Choices['options'], callback: Choices['callback']) => { captured.choices = { options, callback }; } },
      Alert: { alert },
      View: ({ onTouchStart, children }: PropsWithChildren<{ onTouchStart?: () => void }>) => {
        if (onTouchStart) captured.touchList = onTouchStart;
        return createElement(Fragment, null, children);
      },
      // Kept while shown, by its name for VoiceOver and by the words on it.
      Pressable: (props: Press) => {
        const children = typeof props.children === 'function' ? props.children({ pressed: false }) : props.children;
        const names = [...new Set([props.accessibilityLabel, textOf(children)])].filter((name): name is string => Boolean(name));
        useEffect(() => {
          for (const name of names) captured.pressables[name] = props;
          return () => {
            for (const name of names) if (captured.pressables[name] === props) delete captured.pressables[name];
          };
        });
        return Wrap({ children });
      },
      ScrollView: Wrap,
      Text: Wrap,
      TextInput: captureInput,
      Keyboard: { dismiss: dismissKeyboard, addListener: () => ({ remove: noop }) },
      ActivityIndicator: Empty,
      Linking: { openSettings },
      Image: {},
    },
    'react-native-keyboard-controller': {
      KeyboardStickyView: Empty,
      KeyboardAwareScrollView: (props: NonNullable<typeof captured.scroll>) => {
        captured.scroll = props;
        return createElement(
          Fragment,
          null,
          Children.toArray(props.children).map((child, index) => createElement('div', { key: index, 'data-scroll-child': String(index) }, child)),
        );
      },
    },
    'react-native-reanimated': { default: { View: Wrap }, LayoutAnimationConfig: Wrap },
    '@/lib/foodLoggerUtils': { ...loggerUtils, toLocalTimeInput: () => '10:00' },
    '@/lib/decimalText': decimalText,
    '@/lib/mealComposition': composition,
    '@/lib/deviceFoods': deviceFoods,
    '@/lib/deviceFoodRefill': { resolveDeviceFoods: refill },
    '@/lib/foodTrial': { getFoodAnalysisMode: () => worker ? 'worker' : 'gemini' },
    '@/lib/nutritionGroups': { legacyMealTypeForGroup: groupRules.legacyMealTypeForGroup, nutritionGroupLabel: groupRules.nutritionGroupLabel, nutritionGroupTitle: groupRules.nutritionGroupTitle, NO_MEAL: groupRules.NO_MEAL },
    '@/lib/savedFoodsCache': { readSavedFoodsCache: () => savedFoods, writeSavedFoodsCache: noop },
    '@/lib/savedMealFromLog': { mealFromLoggedFoods: noop, savedMealNamed: () => undefined },
    '@/lib/savedMeals': { loadSavedMeals: loadSaved, filterSavedMeals, foodValuesMatch, savedMealSuggestions, replaceSavedMeal: replaceSimple, retireSavedMeal: retire },
    '@/lib/sessionUser': { getSessionUserId: async () => 'user-a' },
    '@/stores/authStore': { useAuthStore: Object.assign((select: (state: { user: { id: string } }) => unknown) => select({ user: { id: 'user-a' } }), { getState: () => ({ user: { id: 'user-a' } }) }) },
    '@/lib/foodDescription': {},
    '@/lib/foodPersistence': { ensureFoodRow: ensureFood },
    '@/lib/manualFood': { resolveManualFood: resolveFood },
    '@/lib/saveNutritionEntry': saveNutrition,
    '@/lib/savedBarcodeFoods': {},
    '@/lib/foodUnits': foodUnits,
    '@/lib/genericFoods': { prepareGenericFoods, searchGenericFoods: () => [] },
    '@/lib/pendingEntryId': pendingEntry,
    '@/lib/saveMealFoods': { ...mealFoods, saveMealFoods: saveTogether },
    '@/lib/requestGate': requestGate,
    '@/lib/barcodes': barcodes,
    '@/lib/withTimeout': timeout,
    '@/lib/barcodeLookup': { lookupBarcode: (barcode: string, current: () => boolean) => { captured.scanCurrent = current; lookup.asked.push(barcode); return lookup.promise; } },
    '@/lib/photoAnalysis': { getPhotoWorkerSettings: () => ({ provider: 'openai' }), analyzeFoodPhoto: analyze },
    '@/lib/photoReview': { ...photoReview, groundPhotoItems: ground },
    '@/lib/mealDestination': { resolveMealDestination: resolveDestination },
    '@/lib/saveMealComposition': { assertComposedMealOptions, saveComposedMeal: saveMeal },
    '@/lib/savedEntry': savedEntries,
    '../../modules/hyper-barcode': { HyperBarcode: { getAvailability: barcodeAvailable, scanBarcode } },
    '~/components/BlancText': { BlancText: Wrap, blancTextStyle: () => ({}), textSizing: () => ({}) },
    '~/components/Capsule': { Capsule: (props: Button) => { captured.buttons[props.title] = props; return createElement('i', { 'data-part': 'capsule', 'data-title': props.title }); } },
    '~/components/GlassField': { GlassField: Empty, glassTouchHandlers: {} },
    '~/components/GlassButton': { GlassButton: (props: Button & { accessibilityLabel: string }) => { captured.buttons[props.accessibilityLabel] = props; return null; } },
    '~/components/SheetHeader': { SheetHeader: ({ title }: { title: string }) => createElement('header', null, title) },
    '~/components/Label': { Label: Wrap },
    '~/components/RollingText': { RollingText: Wrap },
    '@/lib/nutritionMacros': nutritionMacros,
    '~/components/Row': { Row: (props: Button) => { captured.buttons[props.title] = props; return adaptive ? createElement('i', { 'data-row': props.title }) : null; }, Hairline: Empty },
    '~/components/SwipeRow': { dismissOpenSwipeRow: noop, closeOpenSwipeRow: () => false, SwipeRow: Wrap, useSwipeActions: () => [] },
    '~/components/HoldMenu': { HoldMenu: Wrap, hasHoldMenu: true, menuAccessibility: () => ({ actions: [], run: () => false }) },
    '~/components/Form': { FieldArea: Wrap, NumericInput: captureInput, FieldRow: (props: Field) => { captured.fields[props.label] = props; return null; }, FormNote: Wrap, ToggleRow: (props: { label: string; value: boolean }) => { captured.toggles[props.label] = props; return null; }, NumberFieldRow: Empty, PickerRow: (props: PickerRowProps) => { captured.pickers[props.label] = props; return null; }, useDecimalText: (n: number) => ({ text: String(n), onChangeText: noop }) },
    '~/components/Section': { Section: (props: SectionProps) => { captured.sections[props.title] = props; return Wrap(props); } },
    '~/components/Stepper': { Stepper: Empty },
    '~/lib/format': { formatWhole: String },
    // VoiceOver and the text size are device services: silent, standard size (announcements recorded).
    '~/lib/accessibility': { announce, useAnnounce: noop, useLargeText: () => large, useScreenReader: () => false, useIncreaseContrast: () => false, speak: (text: string) => text, spokenUnit: (unit: string) => unit },
    '~/lib/adaptive': { adaptive },
    '~/lib/choices': { presentChoices: (options: Choices['options'], callback: Choices['callback']) => { captured.choices = { options, callback }; } },
    '~/components/DailyPage': { TextAction: Empty },
    '~/lib/foodLogger': { initialWhen: when, usesDayGroups: () => sameDay, timeAsDate: () => new Date(), workerAccessToken: token, saveFoodEntry: saveFood, SAVE_FAILED: 'Not logged. Try again.' },
    './fuel': { useFuelStore },
    './meals': meals,
    '~/lib/fuel': { groupsForDay: (key: string) => fuel.groups.filter((group) => group.date === key), loadDayGroups: readDayGroups ?? (async (key: string) => fuel.groups.filter((group) => group.date === key)), suggestedGroup: () => (clockGroup ? { id: clockGroup } : null), today: () => '2026-11-03', useTodayKey: () => '2026-11-03', usesLiveClockForDay: meals.usesLiveClockForDay, useFuelStore },
    '~/lib/haptics': { haptics: { tap, select: noop, success, error } },
    '~/lib/launchActions': launchActions,
    '~/lib/launchLink': { holdLogFoodLinks: () => noop },
    '~/lib/launch': { refusePress },
    '~/lib/leaveGuard': {
      useLeaveGuard: (on: boolean, message: { title: string }, options: { busy?: boolean } = {}) => {
        captured.guard = { on, message, busy: options.busy };
        return (run: () => void = back) => { run(); };
      },
    },
    '~/lib/you': { loadYouMeals: loadYou, useYouMealsStore },
    '~/lib/motion': {},
    '~/platform/previewFlag': { isPreviewActive: () => true },
    '~/fuel/context': contextModule,
    './context': contextModule,
    '~/fuel/quickAddStore': quickAddStore,
    './quickAddStore': quickAddStore,
    './WhenBlock': { WhenBlock: Empty },
    './FoodLists': { spokenMacros: () => '' },
    '~/fuel/FoodLists': {
      Empty: ({ text }: { text: string }) => text,
      // Search foods, kept by its placeholder as VoiceOver names it.
      SearchField: (props: { value: string; placeholder: string; editable?: boolean; onChange: (text: string) => void; onFocus?: () => void }) => {
        captured.inputs[props.placeholder] = { accessibilityLabel: props.placeholder, value: props.value, editable: props.editable, onChangeText: props.onChange, onFocus: props.onFocus };
        return createElement('i', { 'data-part': 'search' });
      },
      SearchTab: (props: { query: string }) => { captured.search = props; return createElement('i', { 'data-part': 'searchTab' }); },
      SavedTab: (props: NonNullable<typeof captured.saved>) => { captured.saved = props; return null; } },
    '~/fuel/FoodReview': { FoodReview: (props: { food: Food }) => { captured.foodReview = props; return null; } },
    '~/fuel/RecentTab': { RecentTab: adaptive ? () => createElement('i', { 'data-list': 'recent' }) : Empty },
    '~/fuel/EntryMethods': { EntryMethods: (props: NonNullable<typeof captured.methods>) => {
      captured.methods = props;
      useEffect(() => () => { if (captured.methods === props) captured.methods = undefined; });
      return createElement('i', { 'data-part': 'methods' });
    } },
    '~/fuel/AiTab': {
      emptyAi: () => ({ hint: '', answer: '', photos: [], result: null, items: [] }),
      aiHasDraft: (draft: { hint: string; photos: unknown[]; result: unknown }) => Boolean(draft.hint) || draft.photos.length > 0 || draft.result !== null,
      aiTakesPhoto: (draft: { photos: unknown[]; result: unknown }) => draft.result === null && draft.photos.length < 2,
      AiTab: (props: AiProps) => { captured.ai = props; return createElement(Probe); },
    },
    '~/theme/blanc': { useBlanc: () => ({}), themeFor: () => ({ c: {} }), space: { gutter: 20 }, type: {} },
  };
  if (rowActions) {
    // As SwipeRow does: the row inside (the element VoiceOver focuses) takes the swipe actions as its own.
    const SwipeActions = createContext<SwipeAction[] | null>(null);
    const swipeRow = {
      dismissOpenSwipeRow: noop,
      closeOpenSwipeRow: () => false,
      SwipeRow: ({ actions, children }: PropsWithChildren<{ actions: SwipeAction[] }>) => createElement(SwipeActions.Provider, { value: actions }, children),
      useSwipeActions: () => useContext(SwipeActions),
    };
    imports['~/components/SwipeRow'] = swipeRow;
    imports['~/components/HoldMenu'] = loadNativeModule('components/HoldMenu.tsx', {
      '~/lib/choices': imports['~/lib/choices'],
      'react-native': imports['react-native'],
      '../../modules/hyper-menu': { HyperMenuView: Wrap, hasHyperMenu: true },
      '~/lib/menu': loadNativeModule('lib/menu.ts', {}),
      '~/theme/blanc': { radius: {}, useBlanc: () => ({}) },
      './SwipeRow': swipeRow,
    });
  }
  const manualModule = loadNativeModule<NativeModule>('fuel/ManualTab.tsx', imports, { compile });
  imports['~/fuel/ManualTab'] = { ...manualModule, ManualTab: (props: ManualProps) => {
    captured.manual = props;
    captured.context = useLogger();
    return createElement(manualModule.ManualTab as ComponentType<ManualProps>, props);
  } };
  imports['./MealPlates'] = { MealPlates: Empty };
  imports['./PortionButton'] = loadNativeModule('fuel/PortionButton.tsx', imports, { compile });
  imports['~/fuel/MealBuilder'] = loadNativeModule('fuel/MealBuilder.tsx', imports, { compile });
  const reviewModule = loadNativeModule<NativeModule>('fuel/MealReview.tsx', imports, { compile });
  imports['~/fuel/MealReview'] = { MealReview: (props: ReviewProps) => {
    captured.review = props;
    return createElement(reviewModule.MealReview as ComponentType<ReviewProps>, props);
  } };
  // The real camera bridge, shared photoPicker, and camera screen; only the camera itself, its permission and the photo library are stood in for.
  const foodCamera = loadNativeModule<NativeModule>('fuel/foodCamera.ts', { 'expo-image-picker': imagePicker, 'expo-router': { router: { push: openCamera } } });
  imports['./foodCamera'] = foodCamera;
  const photoPickerModule = loadNativeModule<NativeModule>('fuel/photoPicker.ts', {
    '~/lib/choices': imports['~/lib/choices'],
    'expo-image-manipulator': {},
    'react-native': imports['react-native'],
    '@/lib/photoReview': imports['@/lib/photoReview'],
    './foodCamera': foodCamera,
  });
  imports['~/fuel/photoPicker'] = photoPickerModule;
  imports['./photoPicker'] = photoPickerModule;
  const FoodCamera = loadNativeModule<{ default: ComponentType }>('app/food-camera.tsx', {
    ...imports,
    'expo-camera': {
      CameraView: (props: Viewfinder) => {
        useEffect(() => {
          captured.viewfinder = props;
          if (props.ref) props.ref.current = { takePictureAsync: shutter };
        });
        return null;
      },
      useCameraPermissions: () => {
        const [access, setAccess] = useState<Access | null>(null);
        useEffect(() => { void readAccess().then(setAccess); }, []);
        const request = useCallback(async () => { const next = await permission(); setAccess(next); return next; }, []);
        const read = useCallback(async () => { const next = await readAccess(); setAccess(next); return next; }, []);
        return [access, request, read];
      },
    },
    'expo-router': { router: { back: cameraBack } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@/lib/appVisibility': { onAppVisible: () => noop },
    '~/fuel/foodCamera': foodCamera,
  }).default;
  if (!omitPhotoTab) {
    const photoModule = loadNativeModule<NativeModule>('fuel/PhotoTab.tsx', imports, { compile });
    imports['~/fuel/PhotoTab'] = { ...photoModule, PhotoTab: (props: PhotoProps) => {
      captured.photo = props;
      captured.context = useLogger();
      return createElement(photoModule.PhotoTab as ComponentType<PhotoProps>, props);
    } };
  }
  imports['~/fuel/ScanTab'] = loadNativeModule('fuel/ScanTab.tsx', imports, { compile });
  if (realReview) {
    const servingHelper = loadNativeModule<NativeModule>('fuel/ServingHelper.tsx', {
      ...imports,
      '@/lib/foodTrial': foodTrial,
      '@/lib/foodUnits': foodUnits,
      '~/lib/aiConsent': { askAiConsent: async () => true },
    });
    const foodReview = loadNativeModule<NativeModule>('fuel/FoodReview.tsx', {
      ...imports,
      '@/lib/foodUnits': foodUnits,
      '@/lib/recentFoods': { usualAmountInput },
      '@/lib/saveNutritionEntry': { ...saveNutrition, chosenFoodLogSource: () => 'search' },
      '@/lib/barcodeLookup': { barcodeProviderLabel: String },
      '~/components/FigureInput': {
        FigureInput: (props: { value: string; onChangeText: (text: string) => void; onBlur?: () => void; accessibilityLabel?: string }) => {
          const label = props.accessibilityLabel ?? 'Figure';
          captured.fields[label] = { ...props, label };
          return createElement('input', { 'aria-label': label, value: props.value, readOnly: true });
        },
      },
      './ServingHelper': servingHelper,
    }, { compile });
    imports['~/fuel/FoodReview'] = { FoodReview: (props: { food: Food }) => {
      captured.foodReview = props;
      return createElement(foodReview.FoodReview as ComponentType<{ food: Food }>, props);
    } };
  }
  if (realAi) {
    const aiModule = loadNativeModule<NativeModule>('fuel/AiTab.tsx', {
      ...imports,
      '@/lib/appVisibility': { isAppVisible: () => true, onAppVisible: () => noop },
      '@/lib/foodAnalysisActivitySync': {
        foodAnalysisMealLabel: () => 'Your meal',
        foodAnalysisRunningPayload: () => ({ phase: 'running', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisReadyPayload: () => ({ phase: 'ready', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisClarifyPayload: () => ({ phase: 'clarify', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisFailedPayload: () => ({ phase: 'failed', title: '', detail: '', startedAtEpochMs: 0 }),
      },
      '~/lib/foodAnalysisActivity': {
        syncFoodAnalysisActivity: noop,
        endFoodAnalysisActivity: noop,
        startFoodAnalysisBackgroundTask: () => ({ isExpired: () => false, wasBackgrounded: () => false, end: noop }),
        waitForAppForeground: async () => {},
      },
      '@/lib/foodTrial': { ...foodTrial, getFoodAnalysisMode: () => 'gemini' },
      '@/lib/foodTrialReview': foodTrialReview,
      '@/lib/foodTrialUsage': { usageResetLabel: () => 'at 5 PM' },
      '@/lib/keptEstimates': keptEstimates,
      '@/stores/authStore': { useAuthStore: { getState: () => ({ user: { id: 'user-a' } }) } },
      '~/lib/aiConsent': { askAiConsent: async () => true },
      '~/lib/appConfig': { useAiPaused: () => false },
      '@/lib/analysisProgress': analysisProgress,
      './AnalysisProgress': { AnalysisProgress: Empty },
      './photoPicker': photoPickerModule,
    }, { compile });
    imports['~/fuel/AiTab'] = { ...aiModule, AiTab: (props: AiProps) => {
      captured.ai = props;
      return createElement(aiModule.AiTab as ComponentType<AiProps>, props);
    } };
  }
  if (realLists) {
    const realFoodLogger = loadNativeModule<NativeModule>('lib/foodLogger.ts', {
      ...imports,
      '@/lib/saveNutritionEntry': { ...saveNutrition, persistNutritionEntry: persistEntry },
      '@/lib/supabase': {},
    });
    const listImports: Record<string, unknown> = {
      ...imports,
      '@/lib/foodUnits': foodUnits,
      '@/lib/genericFoods': { prepareGenericFoods, searchGenericFoods: () => [] },
      '@/lib/keptSearches': { readKeptSearch: () => null, keepSearch: noop },
      '@/lib/nutritionLedger': nutritionLedger,
      '@/lib/saveNutritionEntry': saveNutrition,
      '@/lib/usdaClient': {},
      '~/lib/foodLogger': { ...imports['~/lib/foodLogger'] as NativeModule, saveFoodEntry: realFoodLogger.saveFoodEntry },
    };
    const quickAddModule = loadNativeModule<NativeModule>('fuel/useQuickAdd.ts', listImports, { compile });
    listImports['./useQuickAdd'] = quickAddModule;
    const lists = loadNativeModule<NativeModule>('fuel/FoodLists.tsx', listImports, { compile });
    imports['~/fuel/FoodLists'] = lists;
    imports['~/fuel/RecentTab'] = loadNativeModule('fuel/RecentTab.tsx', {
      ...listImports,
      './FoodLists': lists,
      '@/lib/recentFoods': recentFoods,
      './recent': readRecent ? loadNativeModule('fuel/recent.ts', {
        '@/lib/recentFoods': { ...recentFoods, loadRecentLogs: readRecent },
        '@/stores/authStore': { useAuthStore: zustand.create(() => ({ user: { id: 'user-a' } })) },
        '~/lib/fuel': { useFuelStore: zustand.create(() => fuel) },
        '~/lib/launchCache': { noteRecentLogs: () => {}, readKeptRecentLogs: () => keptRecent },
      }) : {
        useRecentLogs: () => ({ logs: [{ ...loggedMilk, food_id: milk.id }], failed: false, version: 0, settle: noop, retry: noop }),
        useHiddenRecentFoods: () => ({ hidden: {}, hide: noop }),
      },
    }, { compile });
  }
  if (realClock) {
    imports['@/lib/foodLoggerUtils'] = loggerUtils;
    const realLogger = loadNativeModule<NativeModule>('lib/foodLogger.ts', {
      ...imports, '@/lib/foodLoggerUtils': loggerUtils, '@/lib/saveNutritionEntry': saveNutrition, '@/lib/supabase': {},
    });
    imports['~/lib/foodLogger'] = {
      ...imports['~/lib/foodLogger'] as NativeModule,
      initialWhen: realLogger.initialWhen,
      timeAsDate: realLogger.timeAsDate,
      usesDayGroups: realLogger.usesDayGroups,
    };
    const groups = (key: string): NutritionGroup[] => (['breakfast', 'lunch', 'dinner'] as const).map((label, sort_order) => ({
      id: `${key}:${label}`, user_id: 'user-a', date: key, kind: 'meal', label, sort_order,
    }));
    imports['~/lib/fuel'] = {
      ...imports['~/lib/fuel'] as NativeModule,
      today: () => dates.format(new Date(), 'yyyy-MM-dd'),
      useTodayKey: () => dates.format(new Date(), 'yyyy-MM-dd'),
      loadDayGroups: readDayGroups ?? (async (key: string) => groups(key)),
      suggestedGroup: (list: Array<{ label: string | null }>, at?: Date) => {
        const meal = meals.mealForTime(at ?? new Date());
        return meal ? list.find((group) => group.label === meal) ?? null : null;
      },
    };
  }
  if (realWhen) {
    const whenModule = loadNativeModule<NativeModule>('fuel/WhenBlock.tsx', {
      ...imports,
      '~/lib/accountData': { useCurrentDayKey: () => dates.format(new Date(), 'yyyy-MM-dd') },
    }, { compile });
    imports['./WhenBlock'] = whenModule;
    // Reload ManualTab, MealReview and FoodReview with the real WhenBlock and realClock foodLogger/fuel mocks.
    const manualReloaded = loadNativeModule<NativeModule>('fuel/ManualTab.tsx', imports, { compile });
    imports['~/fuel/ManualTab'] = { ...manualReloaded, ManualTab: (props: ManualProps) => {
      captured.manual = props;
      captured.context = useLogger();
      return createElement(manualReloaded.ManualTab as ComponentType<ManualProps>, props);
    } };
    const reviewReloaded = loadNativeModule<NativeModule>('fuel/MealReview.tsx', imports, { compile });
    imports['~/fuel/MealReview'] = { MealReview: (props: ReviewProps) => {
      captured.review = props;
      return createElement(reviewReloaded.MealReview as ComponentType<ReviewProps>, props);
    } };
    if (realReview) {
      const servingHelper = loadNativeModule<NativeModule>('fuel/ServingHelper.tsx', {
        ...imports,
        '@/lib/foodTrial': foodTrial,
        '@/lib/foodUnits': foodUnits,
        '~/lib/aiConsent': { askAiConsent: async () => true },
      });
      const foodReview = loadNativeModule<NativeModule>('fuel/FoodReview.tsx', {
        ...imports,
        '@/lib/foodUnits': foodUnits,
        '@/lib/recentFoods': { usualAmountInput },
        '@/lib/saveNutritionEntry': { ...saveNutrition, chosenFoodLogSource: () => 'search' },
        '@/lib/barcodeLookup': { barcodeProviderLabel: String },
        '~/components/FigureInput': {
          FigureInput: (props: { value: string; onChangeText: (text: string) => void; onBlur?: () => void; accessibilityLabel?: string }) => {
            const label = props.accessibilityLabel ?? 'Figure';
            captured.fields[label] = { ...props, label };
            return createElement('input', { 'aria-label': label, value: props.value, readOnly: true });
          },
        },
        './ServingHelper': servingHelper,
      }, { compile });
      imports['~/fuel/FoodReview'] = { FoodReview: (props: { food: Food }) => {
        captured.foodReview = props;
        return createElement(foodReview.FoodReview as ComponentType<{ food: Food }>, props);
      } };
    }
  }
  const Sheet = loadNativeModule<{ default: ComponentType }>('app/log-food.tsx', imports, { compile }).default;
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  const close = async () => { await act(async () => { closeCameraRoot(); root?.unmount(); root = undefined; }); };
  active.push(close);
  const render = async () => {
    captured.review = undefined;
    captured.manual = undefined;
    container = document.createElement('div');
    root = createRoot(container);
    await act(async () => { root!.render(createElement(Sheet)); });
  };
  /** The words on the sheet (lines and notes; Capsules and Rows are recorded instead). */
  const text = () => container?.textContent ?? '';
  const press = async (name: string) => {
    expect(captured.pressables[name]).toBeDefined();
    await act(async () => { captured.pressables[name].onPress!(); });
  };
  const tab = async (name: string) => {
    expect(captured.picker!.disabled).not.toBe(true);
    await act(async () => { captured.picker!.onSelectionChange(name); });
  };
  const click = async (name: string) => {
    expect(captured.buttons[name].disabled).not.toBe(true);
    await act(async () => { captured.buttons[name].onPress(); });
  };
  /** Edit entry's Change food, under the food's name (the header's ✕ closes). */
  const changeFood = async () => {
    const link = captured.pressables['Change food'];
    if (link) {
      await act(async () => { link.onPress?.(); });
      return;
    }
    expect(captured.foodReview?.onChangeFood).toBeDefined();
    await act(async () => { captured.foodReview!.onChangeFood!(); });
  };
  /** Focuses Search foods (and types into it), as a tap on the field does. */
  const search = async (words?: string) => {
    const field = captured.inputs['Search foods'];
    expect(field).toBeDefined();
    await act(async () => { field.onFocus!(); });
    if (words !== undefined) await act(async () => { captured.inputs['Search foods'].onChangeText!(words); });
  };
  const startPhoto = async () => {
    await tab('photo');
    await act(async () => { captured.photo!.setDraft((draft) => ({ ...draft, photos: { top: { uri: 'test', width: 10, height: 10 } } })); });
    await click('Analyze');
    expect(token).toHaveBeenCalledOnce();
  };
  const openSavedEditor = async () => {
    const route = push.mock.lastCall?.[0] as { pathname: string; params: { id: string } };
    expect(route.pathname).toBe('/saved-meal');
    const editorImports = { ...imports, 'expo-router': { router: { back }, useLocalSearchParams: () => route.params } };
    const Editor = loadNativeModule<{ default: ComponentType }>('app/saved-meal.tsx', editorImports).default;
    const editorHost = document.createElement('div');
    const editorRoot = createRoot(editorHost);
    const closeEditor = async () => { await act(async () => { editorRoot.unmount(); }); };
    active.push(closeEditor);
    await act(async () => { editorRoot.render(createElement(Editor)); });
    return editorHost;
  };
  // A lookup holds the sheet: closing then asks to stop the analysis (Build a meal shows on Recent and Saved only).
  const busy = () => captured.guard!.message.title === 'Stop the analysis?';
  const flush = () => act(async () => { for (let tick = 0; tick < 20; tick += 1) await Promise.resolve(); });
  /** The camera screen's words, while it is up. */
  const cameraText = () => (cameraRoot ? cameraHost?.textContent ?? '' : '');
  const cameraUp = () => cameraRoot !== null;
  /** On the camera screen: the shutter once the preview runs, then Use Photo. */
  const shoot = async () => {
    await act(async () => { captured.viewfinder!.onCameraReady!(); });
    await press('Take photo');
    await flush();
    await press('Use Photo');
    await flush();
  };
  // Snap a meal pressed while this sheet is on top (lib/launch.ts hands it over).
  const ask = (atMs?: number) => act(async () => { launchActions.askLoggerCamera(atMs); });
  return {
    captured, imports, contextModule, quickAddStore, container: () => container, render, close, text, tab, click, changeFood, press, search, startPhoto, openSavedEditor, busy, appear, ask, entries, persistEntry, lookup, analysis, analyze,
    token, ground, alert, tap, success, error, saveMeal, refill, resolveDestination, saveFood, saveTogether, ensureFood, resolveFood, replaceSimple, retire, loadSaved, mealsState, back, push,
    refusePress, announce, when, addGroup, dismissKeyboard, prepareGenericFoods, permission, readAccess, shutter, library, openCamera, cameraBack, cameraText, cameraUp, shoot, flush, openSettings, barcodeAvailable, scanBarcode,
  };
}

describe('editing measured food entries', () => {
  it('keeps the changed amount on screen and explains a deletion instead of confirming the edit', async () => {
    const h = loggerHarness({ editing: true, realReview: true });
    await h.render();
    h.saveFood.mockRejectedValueOnce(new saveNutrition.MissingFoodEntryError());
    await act(async () => { h.captured.fields.Amount.onChangeText('120'); });
    await h.click('Save changes');
    expect(h.text()).toContain('no longer in your diary');
    expect(h.captured.fields.Amount.value).toBe('120');
    expect(h.back).not.toHaveBeenCalled();
    expect(h.success).not.toHaveBeenCalled();
  });

  it('unlocks a recipe after learning that its diary entry is gone', async () => {
    const h = loggerHarness({ editing: true, entry: { ...loggedMilk, food_id: recipe.id, food: recipe, servings: 0.5 } });
    await h.render();
    h.saveMeal.mockRejectedValueOnce(new saveNutrition.MissingFoodEntryError());
    await act(async () => { h.captured.fields.Amount.onChangeText('1'); });
    await h.click('Save changes');
    expect(h.text()).toContain('no longer in your diary');
    expect(h.captured.review!.draft).toMatchObject({ locked: false, amount: 1 });
    expect(h.back).not.toHaveBeenCalled();
  });

  it.each([
    ['g', 100, 2, '200', '250', 2.5],
    ['ml', 240, 1, '240', '120', 0.5],
  ] as const)('opens in %s and saves the changed amount to the same entry', async (unit, size, servings, amount, nextAmount, nextServings) => {
    const food = { ...milk, serving_unit: unit, serving_size: size };
    const h = loggerHarness({ editing: true, realReview: true, entry: { ...loggedMilk, food, servings } });
    await h.render();
    expect(h.captured.foodReview?.food).toEqual(food);
    expect(h.captured.fields.Amount.value).toBe(amount);
    expect(h.captured.guard?.on).toBe(false);
    await act(async () => { h.captured.fields.Amount.onChangeText(nextAmount); });
    expect(h.captured.guard?.on).toBe(true);
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({
      foodId: milk.id, servings: nextServings, editingId: loggedMilk.id, source: 'barcode',
    }));
    expect(h.ensureFood).not.toHaveBeenCalled();
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('keeps a serving-based entry in Manual', async () => {
    const h = loggerHarness({ editing: true, entry: { ...loggedMilk, food: { ...milk, serving_size: 1, serving_unit: 'serving' } } });
    await h.render();
    expect(h.captured.foodReview).toBeUndefined();
    expect(h.captured.manual?.draft.fields.name).toBe(milk.name);
  });

  it.each([
    ['pieces', 6, 1, '1', '1.5', 1.5],
    ['scoop', 1, 2, '2', '1', 1],
  ] as const)('opens a %s-based entry in FoodReview so saving preserves its serving basis', async (unit, size, servings, amount, nextAmount, nextServings) => {
    const food = { ...milk, serving_unit: unit, serving_size: size };
    const h = loggerHarness({ editing: true, realReview: true, entry: { ...loggedMilk, food, servings } });
    await h.render();
    expect(h.captured.foodReview?.food).toEqual(food);
    expect(h.captured.fields.Amount.value).toBe(amount);
    await act(async () => { h.captured.fields.Amount.onChangeText(nextAmount); });
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({
      foodId: milk.id, servings: nextServings, editingId: loggedMilk.id, source: 'barcode',
    }));
    expect(h.ensureFood).not.toHaveBeenCalled();
  });

  it('keeps a changed amount when going back to edit the macros', async () => {
    const h = loggerHarness({ editing: true, realReview: true });
    await h.render();
    await act(async () => { h.captured.fields.Amount.onChangeText('120'); });
    await h.changeFood();
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({ servings: 0.5, editingId: loggedMilk.id }));
  });

  it('defers empty-amount validation until blur while keeping Log entry disabled', async () => {
    const h = loggerHarness({ realReview: true });
    await h.render();
    await act(async () => { h.captured.context!.chooseFood(milk); });
    await act(async () => {
      h.captured.fields.Amount.onFocus?.();
      h.captured.fields.Amount.onChangeText('');
    });
    expect(h.captured.buttons['Log entry'].disabled).toBe(true);
    expect(h.captured.fields.Amount.invalid).toBe(false);
    expect(h.text()).not.toContain('Enter a valid amount greater than zero.');

    await act(async () => { h.captured.fields.Amount.onBlur?.(); });
    expect(h.captured.fields.Amount.invalid).toBe(true);
    expect(h.text()).toContain('Enter a valid amount greater than zero.');
  });

  it('updates Amount and saves the matching servings when a calorie target is entered', async () => {
    const trailMix = { ...milk, name: 'Trail Mix', calories: 160, protein: 5, serving_size: 30, serving_unit: 'g' };
    const h = loggerHarness({ editing: true, realReview: true, entry: { ...loggedMilk, food: trailMix, servings: 1 } });
    await h.render();
    expect(h.captured.fields.Amount.value).toBe('30');
    const calorieKey = Object.keys(h.captured.pressables).find((label) => label.includes('This entry'));
    expect(calorieKey).toBeDefined();
    await act(async () => { h.captured.pressables[calorieKey!].onPress?.(); });
    await act(async () => { h.captured.fields['Target calories'].onChangeText('500'); });
    expect(h.captured.fields.Amount.value).toBe('94');
    await act(async () => { h.captured.fields['Target calories'].onBlur?.(); });
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({
      foodId: milk.id, servings: expect.closeTo(94 / 30, 5), editingId: loggedMilk.id,
    }));
  });

  it('never logs a partial calorie target after an invalid edit loses focus', async () => {
    const h = loggerHarness({ editing: true, realReview: true });
    await h.render();
    const target = Object.keys(h.captured.pressables).find((label) => label.includes('This entry'))!;
    await h.press(target);
    await act(async () => { h.captured.fields['Target calories'].onChangeText('0'); });
    expect(h.captured.buttons['Save changes'].disabled).toBe(true);
    expect(h.text()).toContain('Enter a valid calorie target greater than zero.');
    await act(async () => { h.captured.fields['Target calories'].onChangeText('20445'); });
    await act(async () => { h.captured.fields['Target calories'].onChangeText('204450'); });
    await act(async () => { h.captured.fields['Target calories'].onBlur?.(); });
    expect(h.captured.fields.Amount.value).toBe('240');
    expect(h.captured.buttons['Save changes'].disabled).toBe(true);
    await act(async () => { h.captured.fields['Target calories'].onChangeText('60'); });
    await act(async () => { h.captured.fields['Target calories'].onBlur?.(); });
    expect(h.captured.fields.Amount.value).toBe('120');
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({ servings: 0.5 }));
  });

  it('keeps typed amounts in ServingHelper, converts 100 g and 500 ml, and applies the adjusted serving size', async () => {
    const helperLabel = 'Or type an amount, like 250 g or 500 cal';
    const h = loggerHarness({ realReview: true });
    await h.render();
    await act(async () => { h.captured.context!.chooseFood(milk); });

    // Typing character-by-character must never erase what was typed.
    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('5'); });
    expect(h.captured.inputs[helperLabel].value).toBe('5');
    expect(h.captured.buttons['Log entry'].disabled).toBe(true);
    expect(h.captured.pressables.Convert).toBeDefined();

    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('500 ml'); });
    expect(h.captured.inputs[helperLabel].value).toBe('500 ml');
    await h.press('Convert');
    await h.flush();
    expect(h.captured.buttons['Use this amount']).toBeDefined();
    await h.click('Use this amount');

    expect(h.captured.fields.Amount.value).toBe('2.08');
    expect(h.captured.inputs[helperLabel].value).toBe('');
    expect(h.captured.buttons['Log entry'].disabled).toBe(false);

    // Also works when Amount is already in grams (e.g. a saved/recent item) and keeps the gram unit.
    const trailMix = { ...milk, id: 'trail-mix', name: 'Trail Mix', calories: 160, protein: 5, serving_size: 30, serving_unit: 'g' };
    const edited = loggerHarness({ editing: true, realReview: true, entry: { ...loggedMilk, food: trailMix, servings: 1 } });
    await edited.render();
    expect(edited.captured.fields.Amount.value).toBe('30');
    await act(async () => { edited.captured.inputs[helperLabel].onChangeText!('1'); });
    expect(edited.captured.inputs[helperLabel].value).toBe('1');
    await act(async () => { edited.captured.inputs[helperLabel].onChangeText!('100 g'); });
    expect(edited.captured.inputs[helperLabel].value).toBe('100 g');
    await edited.press('Convert');
    await edited.flush();
    await edited.click('Use this amount');
    expect(edited.captured.fields.Amount.value).toBe('100');
    expect(edited.captured.inputs[helperLabel].value).toBe('');
    expect(edited.captured.buttons['Save changes'].disabled).toBe(false);
  });

  it.each(['340ml', '340g'])('converts %s for a measured glass locally, then logs the confirmed dinner amount', async (text) => {
    const food: Food = { ...milk, id: 'juice', name: 'Orange juice (no pulp)', serving_size: 1, serving_unit: 'glass (8 fl oz)', calories: 110, protein: 2, carbs: 26, fat: 0 };
    const h = loggerHarness({ realReview: true });
    h.token.mockRejectedValue(new Error('Local conversions should not request a token'));
    await h.render();
    await act(async () => {
      h.captured.context!.setWhen({ date: new Date('2026-11-03T17:07:00'), time: '17:07', groupId: '2026-11-03:dinner' });
      h.captured.context!.chooseFood(food);
    });
    await act(async () => { h.captured.fields.Amount.onChangeText('1.25'); });
    const helper = 'Or type an amount, like 250 g or 500 cal';
    await act(async () => { h.captured.inputs[helper].onChangeText!(text); });
    await h.press('Convert');
    await h.flush();
    expect(h.token).not.toHaveBeenCalled();
    expect(h.captured.buttons['Log entry'].disabled).toBe(true);
    expect(h.text().includes('Assumes 1 ml weighs about 1 g')).toBe(text === '340g');
    await h.click('Use this amount');
    expect(h.captured.inputs[helper].value).toBe('');
    expect(h.captured.fields.Amount.value).toBe('1.44');
    expect(h.text()).toContain('158');
    expect(h.captured.buttons['Log entry'].disabled).toBe(false);
    await h.click('Log entry');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({
      servings: 1.44, when: expect.objectContaining({ time: '17:07', groupId: '2026-11-03:dinner' }),
    }));
  });

  it('uses the original ounces for the gram field and the saved serving count for calories', async () => {
    const food = { ...milk, name: 'Chicken breast', serving_size: 150, serving_unit: 'g', calories: 248, protein: 47 };
    const h = loggerHarness({ editing: true, realReview: true, entry: { ...loggedMilk, food, servings: 1.5 } });
    await h.render();
    const helper = h.captured.inputs['Or type an amount, like 250 g or 500 cal'];
    await act(async () => { helper.onChangeText!('6 oz'); });
    await h.press('Convert');
    await h.flush();
    expect(h.text()).toContain('280.24');
    await h.click('Use this amount');
    expect(h.captured.fields.Amount.value).toBe('170');
    expect(h.text()).toContain('280');
    await act(async () => { h.captured.fields.Amount.onChangeText('0.1'); });
    expect(h.captured.buttons['Save changes'].disabled).toBe(true);
    expect(h.text()).toContain('too small to log');
  });

  it('clears ServingHelper when focusing Amount or tapping Target calories, and closes Target calories when typing in ServingHelper', async () => {
    const helperLabel = 'Or type an amount, like 250 g or 500 cal';
    const trailMix = { ...milk, id: 'trail-mix', name: 'Trail Mix', calories: 160, protein: 5, serving_size: 30, serving_unit: 'g' };
    const h = loggerHarness({ realReview: true });
    await h.render();
    await act(async () => { h.captured.context!.chooseFood(trailMix); });

    // Focusing Amount clears ServingHelper and re-enables Log entry.
    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('100 g'); });
    expect(h.captured.inputs[helperLabel].value).toBe('100 g');
    expect(h.captured.buttons['Log entry'].disabled).toBe(true);
    await act(async () => { h.captured.fields.Amount.onFocus?.(); });
    expect(h.captured.inputs[helperLabel].value).toBe('');
    expect(h.captured.buttons['Log entry'].disabled).toBe(false);

    // Tapping This entry clears ServingHelper and opens Target calories.
    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('100 g'); });
    const calorieKey = Object.keys(h.captured.pressables).find((label) => label.includes('This entry'));
    await act(async () => { h.captured.pressables[calorieKey!].onPress?.(); });
    expect(h.captured.inputs[helperLabel].value).toBe('');
    expect(h.captured.fields['Target calories']).toBeDefined();

    // Typing into ServingHelper while Target calories is open closes Target calories and keeps the text.
    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('500 cal'); });
    expect(h.captured.inputs[helperLabel].value).toBe('500 cal');
    await h.press('Convert');
    await h.flush();
    await h.click('Use this amount');
    expect(h.captured.fields.Amount.value).toBe('3.13');
    expect(h.captured.buttons['Log entry'].disabled).toBe(false);
  });

  it('does not erase ServingHelper text when a parent passes a new onOpenChange callback on every render', async () => {
    const helperLabel = 'Or type an amount, like 250 g or 500 cal';
    const h = loggerHarness({ realReview: true });
    const { ServingHelper } = loadNativeModule<{ ServingHelper: ComponentType<{ food: Food; disabled: boolean; open: boolean; onApply: (servings: number) => void; onOpenChange: (open: boolean) => void }> }>(
      'fuel/ServingHelper.tsx',
      {
        ...h.imports,
        '@/lib/foodTrial': foodTrial,
        '@/lib/foodUnits': foodUnits,
        '~/lib/aiConsent': { askAiConsent: async () => true },
      },
    );
    const openChanges: boolean[] = [];
    function Wrapper({ show = true }: { show?: boolean }) {
      const [open, setOpen] = useState(false);
      return show
        ? createElement(ServingHelper, {
            food: milk,
            disabled: false,
            open,
            onApply: noop,
            // Deliberately inline (new identity every render) to guard against effect-cleanup regressions.
            onOpenChange: (next) => {
              openChanges.push(next);
              setOpen(next);
            },
          })
        : null;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    active.push(async () => { await act(async () => { root.unmount(); }); });
    await act(async () => { root.render(createElement(Wrapper, { show: true })); });
    await act(async () => { h.captured.inputs[helperLabel].onChangeText!('2'); });
    expect(h.captured.inputs[helperLabel].value).toBe('2');
    expect(openChanges).toEqual([true]);

    // Unmounting still notifies the parent with false.
    await act(async () => { root.render(createElement(Wrapper, { show: false })); });
    expect(openChanges).toEqual([true, false]);
  });

  it('offers Open Settings on Barcode scan when camera access is off', async () => {
    const h = loggerHarness();
    h.barcodeAvailable.mockResolvedValue({ available: true });
    h.scanBarcode.mockRejectedValueOnce(Object.assign(new Error('Camera stopped'), { code: 'SCAN_FAILED' }));
    await h.render();
    await h.tab('scan');
    await h.flush();
    await h.click('Scan barcode');
    await h.flush();
    expect(h.text()).toContain('allow it for hyPer in Settings');
    expect(h.captured.buttons['Open Settings']).toBeDefined();
    await h.click('Open Settings');
    expect(h.openSettings).toHaveBeenCalledOnce();
  });
});

describe('Edit entry: a way out and a way to another food', () => {
  it('opens with ✕ to close and Change food under the name, and ‹ only once another food is picked', async () => {
    const h = loggerHarness({ editing: true });
    await h.render();
    expect(h.captured.buttons.Close).toBeDefined();
    expect(h.captured.buttons.Back).toBeUndefined();
    expect(h.captured.foodReview?.onChangeFood).toBeDefined();
    await h.changeFood();
    expect(h.captured.buttons.Close).toBeDefined();
    await act(async () => { h.captured.context!.chooseFood(recipe); });
    expect(h.captured.buttons.Back).toBeDefined();
    expect(h.captured.foodReview?.onChangeFood).toBeUndefined();
  });
});

describe('native food logger transitions', () => {
  it.each(['', '0'])('keeps an unfinished ingredient amount "%s" editable when brand details arrive', async (input) => {
    const h = loggerHarness();
    const lookup = deferred<Food>();
    h.refill.mockImplementation(async (foods) => {
      const brand = await lookup.promise;
      return { foods: foods.map(food => food.id === 'brand' ? brand : food), incomplete: false };
    });
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(brandShake); });
    await act(async () => { h.captured.inputs['Amount of Brand food, serving'].onChangeText!(input); });
    expect(h.captured.buttons['Log meal'].disabled).toBe(true);
    await act(async () => { lookup.resolve({ ...milk, id: 'brand', name: 'Yogurt', calories: 100 }); });
    expect(h.captured.inputs['Amount of Yogurt, ml'].value).toBe(input);
    expect(h.captured.buttons['Log meal'].disabled).toBe(true);
    await act(async () => { h.captured.inputs['Amount of Yogurt, ml'].onChangeText!('120'); });
    expect(h.captured.buttons['Log meal'].disabled).toBeFalsy();
    await h.click('Log meal');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({
      ingredients: [expect.objectContaining({ servings: 1 }), expect.objectContaining({ servings: 0.5 })],
    }), 'user-a', expect.anything());
  });

  it('fills in the open review without undoing a newer portion or time', async () => {
    const h = loggerHarness();
    const lookup = deferred<Food>();
    h.refill.mockImplementation(async (foods) => {
      const brand = await lookup.promise;
      return { foods: foods.map(food => food.id === 'brand' ? brand : food), incomplete: false };
    });
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(brandShake); });
    await act(async () => { h.captured.inputs['Amount of Milk, ml'].onChangeText!('120'); });
    await act(async () => { h.captured.inputs['Amount of Brand food, serving'].onChangeText!('0.25'); });
    await act(async () => { h.captured.review!.update({ time: '19:25' }); });
    await act(async () => { lookup.resolve({ ...milk, id: 'brand', name: 'Yogurt', calories: 100 }); });
    expect(h.captured.review!.draft).toMatchObject({
      ingredients: [{ servings: 0.5 }, { servings: 0.25, food: { name: 'Yogurt' } }], time: '19:25',
    });
    expect(h.captured.inputs['Amount of Yogurt, ml'].value).toBe('60');
    expect(h.text()).toContain('85');
  });

  it('shows the saved whole-meal totals at the chosen amount when a brand food is missing', async () => {
    const h = loggerHarness();
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(brandShake, false, 0.5); });
    expect(h.text()).toContain('110');
    expect(h.text()).toContain('Brand foodNutrition unavailable');
    await h.click('Log meal');
    expect(h.saveMeal).toHaveBeenCalledOnce();
  });

  it('leaves an edited recipe open when a missing brand food would make the save too low', async () => {
    const h = loggerHarness();
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(brandShake, true); });
    await act(async () => { h.captured.inputs['Amount of Milk, ml'].onChangeText!('120'); });
    await h.click('Save changes');
    expect(h.saveMeal).not.toHaveBeenCalled();
    expect(h.captured.review!.draft.locked).toBe(false);
    expect(h.text()).toMatch(/brand food/i);
    const full = { ...milk, id: 'brand', name: 'Brand yogurt', calories: 100 };
    h.refill.mockImplementation(async (foods) => ({ foods: foods.map((food) => food.id === 'brand' ? full : food), incomplete: false }));
    await h.click('Save changes');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({
      ingredients: [expect.objectContaining({ servings: 0.5 }), expect.objectContaining({ food: full })],
    }), 'user-a', expect.objectContaining({ editSavedMealId: brandShake.id }));
  });

  it('offers Save as reusable meal for a new built meal, never for a saved meal opened to log', async () => {
    const h = loggerHarness();
    await h.render();
    await h.click('Build a meal');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1, 'milk-part')]); });
    await h.click('Review meal');
    expect(h.captured.toggles['Save as reusable meal']).toMatchObject({ value: false });
    await act(async () => { h.captured.review!.update({ name: 'Milk bowl' }); });
    // Discarded, so the saved meal doesn't open over this one.
    await h.close();
    composition.clearMealDraft('user-a', 'new');

    const saved = loggerHarness();
    await saved.render();
    await act(async () => { saved.captured.context!.composeMeal(recipe); });
    expect(saved.captured.review!.draft.name).toBe(recipe.name);
    expect(saved.captured.sections.When).toBeDefined();
    expect(saved.captured.toggles['Save as reusable meal']).toBeUndefined();
    await saved.click('Log meal');
    expect(saved.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ saveAsReusableMeal: false }), 'user-a', expect.anything());
  });

  // Closing a saved meal opened to log kept it as a meal being built, so Log
  // food opened on it every time and Discard (which read as deleting the
  // saved meal) was the only way out.
  it('opens a saved meal to log as a review: Log meal, ‹ back to the lists, no Discard, nothing kept for next time', async () => {
    const h = loggerHarness();
    await h.render();
    expect(h.captured.buttons.Back).toBeUndefined();
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    expect(h.text()).toContain('Log meal');
    expect(h.text()).not.toContain('Build a meal');
    expect(h.captured.pressables.Discard).toBeUndefined();
    expect(h.captured.buttons.Back).toBeDefined();
    expect(h.captured.segments).toBeUndefined();
    // Changing it for this log keeps nothing either, and closing asks nothing.
    await act(async () => { h.captured.review!.update({ name: 'Shake, less milk' }); });
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();
    expect(h.captured.guard?.on).toBe(false);
    // Closed (✕ or a swipe down) and opened again: Log food, on its lists.
    await h.close();
    await h.render();
    expect(h.captured.review).toBeUndefined();
    expect(h.text()).toContain('Log food');
    expect(h.captured.segments?.selection).toBe('recent');

    // ‹ goes back to the lists without a question.
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    await h.click('Back');
    expect(h.alert).not.toHaveBeenCalled();
    expect(h.text()).toContain('Log food');
    expect(h.captured.segments).toBeDefined();
    expect(h.back).not.toHaveBeenCalled();
  });

  it('asks before leaving a saved meal’s review only once an ingredient was added or removed, and says the saved meal stays', async () => {
    const h = loggerHarness();
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    await act(async () => { h.captured.sections.Ingredients.action!.onPress(); });
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1, 'more-milk')]); });
    expect(h.captured.guard).toMatchObject({ on: true, message: { title: 'Discard your changes?', message: 'Your saved meal stays as it is.' } });
    await h.click('Review meal');
    await h.click('Back');
    const [title, message, buttons] = h.alert.mock.lastCall as unknown as [string, string, AlertButton[]];
    expect([title, message]).toEqual(['Discard your changes?', 'Your saved meal stays as it is.']);
    expect(h.text()).toContain('Log meal');
    await act(async () => { buttons.find((button) => button.text === 'Discard')!.onPress!(); });
    expect(h.text()).toContain('Log food');
    expect(h.captured.guard?.on).toBe(false);
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();
  });

  it('drops a saved meal an earlier build kept from being opened to log, and keeps one whose save is still to retry', async () => {
    const kept: composition.MealDraft = {
      name: recipe.name, ingredients: [composition.createMealIngredient(milk, 1, 'milk-part')], date: '2026-11-03', time: '12:00',
      groupId: null, method: 'saved', entryId: '00000000-0000-4000-8000-000000000002', saveAsReusableMeal: false, locked: false,
    };
    composition.saveMealDraft('user-a', kept, 'new');
    const h = loggerHarness();
    await h.render();
    expect(h.captured.review).toBeUndefined();
    expect(h.text()).toContain('Log food');
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();
    await h.close();

    composition.saveMealDraft('user-a', { ...kept, locked: true }, 'new');
    const retry = loggerHarness();
    await retry.render();
    expect(retry.captured.review!.draft.locked).toBe(true);
    expect(retry.captured.buttons['Retry save']).toBeDefined();
    // Locked: ✕ only, as a meal mid-save has no way back to the lists.
    expect(retry.captured.buttons.Back).toBeUndefined();
    await retry.click('Retry save');
    expect(retry.saveMeal).toHaveBeenCalledOnce();
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();
  });

  it('keeps a saved meal’s log once its save is under way, so a failed save can be retried after closing', async () => {
    const h = loggerHarness();
    h.saveMeal.mockRejectedValueOnce(new Error('Connection lost.'));
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    await h.click('Log meal');
    expect(composition.loadMealDraft('user-a', 'new')).toMatchObject({ name: recipe.name, locked: true });
    await h.close();
    await h.render();
    expect(h.captured.review!.draft.locked).toBe(true);
  });

  it('gives a saved meal an Amount: half of it halves every ingredient, and Log meal logs the half', async () => {
    const h = loggerHarness();
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    expect(h.captured.fields.Amount).toMatchObject({ value: '1', unit: 'meal' });
    expect(h.captured.inputs['Amount of Milk, ml'].value).toBe('240');
    await act(async () => { h.captured.fields.Amount.onChangeText('0,5'); });
    expect(h.captured.fields.Amount).toMatchObject({ unit: 'meals', invalid: false });
    expect(h.captured.review!.draft).toMatchObject({ amount: 0.5, ingredients: [{ id: 'milk-part', servings: 0.5 }] });
    expect(h.captured.inputs['Amount of Milk, ml'].value).toBe('120');
    expect(h.text()).toContain('60');
    // Macros to one decimal: a quarter of the milk's 5 g of fat reads 1.3, not 1.25.
    await act(async () => { h.captured.fields.Amount.onChangeText('0.25'); });
    expect(h.text()).toContain('P 2 g · C 3 g · F 1.3 g');
    await act(async () => { h.captured.fields.Amount.onChangeText('0,5'); });
    // A log keeps two decimals: a third is not taken.
    await act(async () => { h.captured.fields.Amount.onChangeText('0,555'); });
    expect(h.captured.fields.Amount.value).toBe('0,5');
    // Not an amount: the meal stays at the last one and Log meal waits.
    await act(async () => { h.captured.fields.Amount.onChangeText(''); });
    expect(h.captured.fields.Amount.invalid).toBe(true);
    expect(h.captured.buttons['Log meal'].disabled).toBe(true);
    expect(h.captured.review!.draft.amount).toBe(0.5);
    await act(async () => { h.captured.fields.Amount.onChangeText('0'); });
    expect(h.captured.buttons['Log meal'].disabled).toBe(true);
    await act(async () => { h.captured.fields.Amount.onChangeText('0.5'); });
    // One ingredient changed on its own keeps its change.
    await act(async () => { h.captured.inputs['Amount of Milk, ml'].onChangeText!('100'); });
    await act(async () => { h.captured.fields.Amount.onChangeText('1'); });
    expect(h.captured.inputs['Amount of Milk, ml'].value).toBe('200');
    await act(async () => { h.captured.fields.Amount.onChangeText('0.5'); });
    await h.click('Log meal');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ amount: 0.5, method: 'saved' }), 'user-a', expect.anything());
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('offers no Amount for a meal being built or a saved meal being changed', async () => {
    const h = loggerHarness();
    await h.render();
    await h.click('Build a meal');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1, 'milk-part')]); });
    await h.click('Review meal');
    expect(h.captured.fields.Name).toMatchObject({ grows: true, autoCorrect: false });
    expect(h.captured.fields.Amount).toBeUndefined();

    const edit = loggerHarness({ savedMeal: true });
    await edit.render();
    expect(edit.captured.review!.savedTarget?.id).toBe(recipe.id);
    expect(edit.captured.fields.Amount).toBeUndefined();
  });

  it('opens a logged half of a meal at 0.5 with its halved ingredients, and saves a new amount to the same entry', async () => {
    const h = loggerHarness({ editing: true, entry: { ...loggedMilk, food_id: recipe.id, food: recipe, servings: 0.5 } });
    await h.render();
    expect(h.text()).toContain('Edit meal');
    expect(h.captured.fields.Amount.value).toBe('0.5');
    expect(h.captured.inputs['Amount of Milk, ml'].value).toBe('120');
    await act(async () => { h.captured.fields.Amount.onChangeText('1'); });
    expect(h.captured.inputs['Amount of Milk, ml'].value).toBe('240');
    await h.click('Save changes');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ amount: 1 }), 'user-a', expect.objectContaining({ editEntryId: loggedMilk.id }));
  });

  it('keeps Saved → Edit separate from the entry that originally opened the sheet', async () => {
    const h = loggerHarness({ editing: true });
    await h.render();
    await h.changeFood();
    await h.tab('saved');
    await act(async () => { h.captured.saved!.onEditSavedMeal(recipe); });
    expect(h.captured.review!.savedTarget?.id).toBe(recipe.id);
    expect(h.captured.review!.editingEntryId).toBeUndefined();
    expect(h.captured.context!.editing).toBeNull();
    await act(async () => { h.captured.review!.update({ name: 'Edited shake' }); });
    expect(composition.loadMealDraft('user-a', 'saved:recipe')?.name).toBe('Edited shake');
    expect(composition.loadMealDraft('user-a', 'edit:log-milk')).toBeNull();
    await h.close();
    await h.render();
    expect(h.captured.review).toBeUndefined();
    await h.changeFood();
    expect(h.captured.manual!.draft.fields.name).toBe('Milk');
    await h.tab('saved');
    await act(async () => { h.captured.saved!.onEditSavedMeal(recipe); });
    expect(h.captured.review!.draft.name).toBe('Edited shake');
    await h.click('Save changes');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ name: 'Edited shake' }), 'user-a', expect.objectContaining({ editSavedMealId: recipe.id, editEntryId: undefined }));
    expect(composition.loadMealDraft('user-a', 'saved:recipe')).toBeNull();
  });

  it('has the saved meals once the signal is back, when they could not load without one', async () => {
    const h = loggerHarness({});
    h.loadSaved.mockResolvedValueOnce({ meals: [], error: new Error('offline') });
    await h.render();
    const reads = h.loadSaved.mock.calls.length;
    h.loadSaved.mockResolvedValue({ meals: [recipe] });
    await signalReturns();
    expect(h.captured.context!.savedMeals).toEqual([recipe]);
    await signalReturns();
    expect(h.loadSaved).toHaveBeenCalledTimes(reads + 1);
  });

  it('edits a simple saved food separately and returns to the untouched entry draft', async () => {
    const h = loggerHarness({ editing: true });
    const oldRead = deferred<{ meals: Food[] }>();
    h.loadSaved.mockReturnValueOnce(oldRead.promise);
    await h.render();
    await h.changeFood();
    await act(async () => { h.captured.fields.Name.onChangeText('My milk entry'); });
    await h.tab('saved');
    expect(h.mealsState.meals?.some((food) => food.id === savedMilk.id)).toBe(false);
    await act(async () => { h.captured.saved!.onEditSavedMeal(savedMilk); });
    expect(h.push).toHaveBeenCalledWith({ pathname: '/saved-meal', params: { id: savedMilk.id } });
    expect(h.mealsState.meals?.find((food) => food.id === savedMilk.id)).toEqual(savedMilk);
    expect(h.captured.manual!.draft.fields.name).toBe('My milk entry');
    const editor = await h.openSavedEditor();
    expect(editor.textContent).toContain('Nutrition per 240 ml');
    await act(async () => { h.captured.fields.Name.onChangeText('  '); });
    expect(h.captured.buttons.Save.disabled).toBe(true);
    expect(editor.textContent).toContain('Give the meal a name.');
    await act(async () => { h.captured.fields.Name.onChangeText('Saved milk corrected'); });
    await h.click('Save');
    expect(h.replaceSimple).toHaveBeenCalledWith('user-a', savedMilk.id, expect.objectContaining({ name: 'Saved milk corrected' }));
    expect(h.saveFood).not.toHaveBeenCalled();
    expect(h.saveMeal).not.toHaveBeenCalled();
    expect(h.back).toHaveBeenCalledOnce();
    const reads = h.loadSaved.mock.calls.length;
    await act(async () => { h.captured.focus!(); });
    expect(h.loadSaved).toHaveBeenCalledTimes(reads + 1);
    expect(h.captured.context!.savedMeals?.some((food) => food.name === 'Saved milk corrected')).toBe(true);
    // The read from before editing must not replace the refreshed saved list.
    await act(async () => { oldRead.resolve({ meals: [recipe, savedMilk] }); });
    expect(h.captured.context!.savedMeals?.some((food) => food.name === 'Saved milk corrected')).toBe(true);
    await h.tab('manual');
    expect(h.captured.manual!.draft.fields.name).toBe('My milk entry');
    expect(h.captured.context!.editing).toEqual(loggedMilk);
  });

  it('keeps ordinary saved-food selection as a log-entry replacement, not a saved-food edit', async () => {
    const h = loggerHarness({ editing: true });
    await h.render();
    await act(async () => { h.captured.context!.chooseFood(savedMilk); });
    expect(h.captured.foodReview!.food).toEqual(savedMilk);
    expect(h.captured.context!.editing).toEqual(loggedMilk);
    expect(h.push).not.toHaveBeenCalled();
    expect(h.replaceSimple).not.toHaveBeenCalled();
  });

  it('opens on a close-the-gap pick from Fuel: its review at the usual amount, or a built meal’s builder', async () => {
    const h = loggerHarness({ params: { day: '2026-11-03', review: '1' } });
    h.contextModule.offerReview(milk, 2);
    await h.render();
    expect(h.captured.foodReview).toMatchObject({ food: milk, servings: 2 });
    expect(h.contextModule.takeReview()).toBeNull();
    // Opened from the Close the gap sheet: ✕ goes back to the sheet, Change food to the lists.
    expect(h.captured.buttons.Close).toBeDefined();
    expect(h.captured.buttons.Back).toBeUndefined();
    expect(h.captured.foodReview?.onChangeFood).toBeDefined();

    const built = loggerHarness({ params: { day: '2026-11-03', review: '1' } });
    built.contextModule.offerReview(recipe, 1);
    await built.render();
    expect(built.captured.review!.draft).toMatchObject({ name: recipe.name, method: 'saved' });
    // only reviewed: nothing is kept for the next Log food
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();

    // its usual amount, as a food's
    const half = loggerHarness({ params: { day: '2026-11-03', review: '1' } });
    half.contextModule.offerReview(recipe, 0.5);
    await half.render();
    expect(half.captured.review!.draft).toMatchObject({ amount: 0.5, ingredients: [{ servings: 0.5 }] });
  });

  it('still uses the logged-entry target when choosing a recipe to replace that entry', async () => {
    const h = loggerHarness({ editing: true });
    await h.render();
    await act(async () => { h.captured.context!.composeMeal(recipe); });
    expect(h.captured.review!.editingEntryId).toBe(loggedMilk.id);
    expect(h.captured.review!.savedTarget).toBeUndefined();
    expect(composition.loadMealDraft('user-a', 'edit:log-milk')?.name).toBe(recipe.name);
    expect(composition.loadMealDraft('user-a', 'new')).toBeNull();
    await h.click('Save changes');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.anything(), 'user-a', expect.objectContaining({ editEntryId: loggedMilk.id, editSavedMealId: undefined }));
    expect(composition.loadMealDraft('user-a', 'edit:log-milk')).toBeNull();
  });

  // The number pad's bar covered Look up barcode, so a tap on it did nothing.
  it('keeps Look up barcode above the number pad, and taps once for it', async () => {
    const h = loggerHarness();
    await h.render();
    expect(h.captured.scroll!.bottomOffset).toBe(24);
    await h.tab('scan');
    // The field rises with room for the 54 pt capsule 12 pt under it.
    expect(h.captured.scroll!.bottomOffset).toBe(90);

    await act(async () => { h.captured.fields['Barcode'].onChangeText('012345678905'); });
    h.tap.mockClear();
    await h.click('Look up barcode');
    // The capsule gives its own tap; the lookup adds none.
    expect(h.tap).not.toHaveBeenCalled();
    await act(async () => { h.lookup.resolve({ status: 'miss' }); });
    expect(h.error).toHaveBeenCalled();

    // The pad's Search key has no capsule, so the lookup taps for it.
    await act(async () => { h.captured.fields['Barcode'].onSubmitEditing?.(); });
    expect(h.tap).toHaveBeenCalledTimes(1);
    await h.tab('manual');
    // Reveal the next 52 pt row. With a centred text view, 12 pt keeps
    // the long name visible too on a standard-size phone.
    expect(h.captured.scroll!.bottomOffset).toBe(12 + 52);
  });

  it('says a lookup with no signal could not connect, and offers Retry instead of a new product', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('scan');
    await act(async () => { h.captured.fields['Barcode'].onChangeText('012345678905'); });
    await h.click('Look up barcode');
    await act(async () => { h.lookup.resolve({ status: 'failed', reason: 'offline' }); });
    expect(h.text()).toContain(barcodes.BARCODE_MESSAGES.offline);
    expect(h.text()).not.toContain('No catalog match');
    expect(h.captured.buttons['Create a saved product']).toBeUndefined();
    expect(h.error).toHaveBeenCalled();
    expect(h.busy()).toBe(false);

    // Retry asks for the same code again, with no second scan or typing.
    expect(h.lookup.asked).toEqual(['012345678905']);
    await h.click('Retry');
    expect(h.lookup.asked).toEqual(['012345678905', '012345678905']);
  });

  it('still offers a new product when the catalogs answered that they have none', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('scan');
    await act(async () => { h.captured.fields['Barcode'].onChangeText('012345678905'); });
    await h.click('Look up barcode');
    await act(async () => { h.lookup.resolve({ status: 'miss' }); });
    expect(h.text()).toContain('No catalog match for barcode 012345678905');
    expect(h.captured.buttons['Create a saved product']).toBeDefined();
    expect(h.captured.buttons['Retry']).toBeUndefined();
  });

  it('releases an abandoned scan before its response, allowing another input method', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('scan');
    await act(async () => { h.captured.fields['Barcode'].onChangeText('012345678905'); });
    await h.click('Look up barcode');
    expect(h.busy()).toBe(true);
    await h.tab('manual');
    expect(h.captured.scanCurrent!()).toBe(false);
    expect(h.busy()).toBe(false);
    expect(h.captured.guard!.on).toBe(false);
    expect(h.captured.manual!.showDescribe).toBe(false);
    await h.tab('describe');
    expect(h.alert).not.toHaveBeenCalled();
    expect(h.captured.picker!.selection).toBe('describe');
    let release!: () => void;
    await act(async () => { release = h.captured.context!.beginBusy(); });
    await act(async () => { h.lookup.resolve({ status: 'stale' }); });
    expect(h.busy()).toBe(true);
    await act(async () => { release(); });
    expect(h.busy()).toBe(false);
  });

  it('puts the builder above four suggestions, keeps the other foods accessible and toggles draft ingredients only', async () => {
    const logs = Array.from({ length: 20 }, (_, index) => {
      const food = { ...milk, id: 'f' + index, name: 'Milk ' + index };
      return { ...loggedMilk, food, food_id: food.id };
    });
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>().mockResolvedValue({ logs, error: null });
    const h = loggerHarness({ adaptive: true, realLists: true, readRecent });
    await h.render();
    const adds = () => Object.keys(h.captured.pressables).filter((label) => label.startsWith('Add Milk '));
    expect(adds()).toHaveLength(4);
    expect(h.text()).toMatch(/Build a meal.*Milk 0/);
    await h.press('Recent');
    await h.appear();
    expect(adds()).toHaveLength(20);
    await h.click('Back');
    await h.press('Build a meal');
    await h.press('Add Milk 0');
    await h.press('Add Milk 1');
    await h.press('Remove Milk 0 from meal');
    expect(h.text()).toContain('1 ingredient');
    await h.click('Review');
    expect(h.captured.review!.draft.ingredients.map((i) => i.food.name)).toEqual(['Milk 1']);
    expect(h.persistEntry).not.toHaveBeenCalled();
    await h.click('Log meal');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ name: 'Milk 1' }), 'user-a', expect.anything());
  });

  it('logs the selected saved recipe while keeping a paused meal available to resume', async () => {
    const h = loggerHarness({ adaptive: true, realReview: true });
    await h.render();
    await h.press('Build a meal');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 2)]); });
    await h.click('Back');
    const draft = composition.loadMealDraft('user-a', 'new');
    expect(draft?.ingredients[0].servings).toBe(2);
    await act(async () => { h.captured.context!.composeMeal(recipe, false, 0.5); });
    expect(h.text()).toContain(recipe.name);
    await h.click('Back');
    await h.press('Resume meal');
    expect(h.text()).toContain('1 ingredient');
    await h.click('Back');
    await act(async () => { h.captured.context!.composeMeal(recipe, false, 0.5); });
    await h.click('Log entry');
    expect(h.ensureFood).toHaveBeenCalledWith(recipe);
    expect(h.saveFood).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ foodId: 'food-row', servings: 0.5 }));
    expect(h.saveMeal).not.toHaveBeenCalled();
    expect(composition.loadMealDraft('user-a', 'new')).toEqual(draft);
  });

  it('updates a checked ingredient in place, without adding a second portion or logging a separate food', async () => {
    const h = loggerHarness({ adaptive: true, realReview: true });
    await h.render();
    await h.press('Build a meal');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1)]); });
    await act(async () => { h.captured.context!.chooseFood(milk); });
    expect(h.captured.inputs.Amount.value).toBe('240');
    await h.press('Increase Milk');
    expect(h.captured.inputs.Amount.value).toBe('245');
    await h.click('Update ingredient');
    await h.click('Review');
    const parts = h.captured.review!.draft.ingredients;
    expect(parts).toHaveLength(1);
    expect(parts[0].servings).toBeCloseTo(245 / 240);
    expect(h.persistEntry).not.toHaveBeenCalled();
    expect(h.saveFood).not.toHaveBeenCalled();
  });

  it('keeps photo and barcode beside search until typing, and starts the scanner once only on request', async () => {
    const h = loggerHarness({ adaptive: true, realLists: true });
    h.barcodeAvailable.mockResolvedValue({ available: true });
    h.scanBarcode.mockRejectedValueOnce(Object.assign(new Error('Camera stopped'), { code: 'SCAN_FAILED' }));
    await h.render();
    expect(h.captured.pressables['Photo of a meal']).toBeDefined();
    expect(h.scanBarcode).not.toHaveBeenCalled();
    await h.search('milk');
    expect(h.captured.pressables['Photo of a meal']).toBeUndefined();
    expect(h.captured.pressables['Scan barcode']).toBeUndefined();
    await h.click('Back');
    await h.press('Scan barcode');
    expect(h.scanBarcode).toHaveBeenCalledOnce();
    expect(h.barcodeAvailable).toHaveBeenCalledOnce();
    await h.click('Back');
    expect(h.captured.pressables['Scan barcode']).toBeDefined();
  });

  it('opens the photo capture directly from the search bar without running analysis', async () => {
    const h = loggerHarness({ adaptive: true, realLists: true, realAi: true });
    await h.render();
    await h.appear();
    await h.press('Photo of a meal');
    expect(h.openCamera).toHaveBeenCalledOnce();
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('offers each list one way to make something: Build a meal under Recent, New saved meal under Saved', async () => {
    const h = loggerHarness();
    // Rows stay recorded once drawn, so each check starts from none.
    const forget = () => { delete h.captured.buttons['Build a meal']; delete h.captured.buttons['New saved meal']; };
    await h.render();
    expect(h.captured.buttons['Build a meal']).toMatchObject({ detail: 'Combine several foods into one entry' });
    expect(h.captured.buttons['New saved meal']).toBeUndefined();
    forget();
    await h.search();
    expect(h.captured.buttons['Build a meal']).toBeUndefined();
    expect(h.captured.buttons['New saved meal']).toBeUndefined();
    await h.press('Cancel');
    for (const name of ['scan', 'manual', 'photo']) {
      forget();
      await h.tab(name);
      expect(h.captured.buttons['Build a meal']).toBeUndefined();
      expect(h.captured.buttons['New saved meal']).toBeUndefined();
    }
    forget();
    await h.tab('saved');
    // Saved's own: a saved meal, named so it doesn't read as Build a meal.
    expect(h.captured.buttons['Build a meal']).toBeUndefined();
    expect(h.captured.buttons['New saved meal']).toMatchObject({ detail: 'Macros you enter once, to log in a tap' });
    // It runs the new-saved-meal flow: Manual, kept as a saved meal.
    await h.click('New saved meal');
    expect(h.captured.picker!.selection).toBe('manual');
    expect(h.captured.manual!.draft).toMatchObject({ saveAsReusable: true });
  });

  it('offers no new saved meal while an entry is edited', async () => {
    const h = loggerHarness({ editing: true, entry: { ...loggedMilk, food: { ...milk, serving_size: 1, serving_unit: 'serving' } } });
    await h.render();
    await h.tab('saved');
    expect(h.captured.buttons['New saved meal']).toBeUndefined();
  });

  it('splits the lists (segmented) from the entry methods, and never shows a list as chosen over a method', async () => {
    const h = loggerHarness();
    await h.render();
    // Search is the field above them, not a segment.
    expect(h.captured.segments!.tags).toEqual(['recent', 'saved']);
    expect(h.captured.methods).toMatchObject({ selected: null, gemini: true, photoWaiting: false, disabled: false });
    for (const method of ['scan', 'manual', 'photo', 'describe']) {
      await act(async () => { h.captured.methods!.onSelect(method); });
      expect(h.captured.methods!.selected).toBe(method);
      // No segment carries this value, so none is drawn as chosen.
      expect(h.captured.segments!.selection).toBe('none');
      expect(h.captured.segments!.tags).not.toContain('none');
    }
    // A tap on a segment goes back to that list and clears the method.
    await act(async () => { h.captured.segments!.onSelectionChange('saved'); });
    expect(h.captured.segments!.selection).toBe('saved');
    expect(h.captured.methods!.selected).toBeNull();
  });

  it('opens the camera from Photo and the words from Describe, on one meal view, with nothing estimated on its own', async () => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    await act(async () => { h.captured.methods!.onSelect('photo'); });
    expect(h.captured.methods!.selected).toBe('photo');
    expect(h.captured.ai!.addPhotoRequest).toBe(1);
    expect(h.captured.ai!.focusRequest).toBe(0);
    // Snap a meal's own request (which estimates at once) is left alone
    expect(h.captured.ai!.cameraRequest).toBe(0);
    // Describe is the same view: the words, with the photo kept
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, photos: [{ uri: 'cam', width: 10, height: 10 }] })); });
    await act(async () => { h.captured.methods!.onSelect('describe'); });
    expect(h.captured.methods!.selected).toBe('describe');
    expect(h.captured.ai!.focusRequest).toBe(1);
    expect(h.captured.ai!.addPhotoRequest).toBe(1);
    expect(h.captured.ai!.draft.photos).toHaveLength(1);
    // Photo again adds a second photo; never once the view holds an estimate
    await act(async () => { h.captured.methods!.onSelect('photo'); });
    expect(h.captured.ai!.addPhotoRequest).toBe(2);
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, result: { items: [], summary: 'Eggs' } })); });
    await act(async () => { h.captured.methods!.onSelect('photo'); });
    expect(h.captured.ai!.addPhotoRequest).toBe(2);
    expect(h.captured.ai!.cameraRequest).toBe(0);
  });

  it('gives the photo worker Photo alone, which takes the first view without analyzing it', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.appear();
    expect(h.captured.methods!.gemini).toBe(false);
    await act(async () => { h.captured.methods!.onSelect('photo'); });
    await h.flush();
    expect(h.openCamera).toHaveBeenCalledOnce();
    await h.shoot();
    expect(h.captured.photo!.draft.photos).toEqual({ top: { uri: 'cam', width: 10, height: 10 } });
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('tells the entry methods when the worker’s photo estimate waits on another tab', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    expect(h.captured.methods).toMatchObject({ gemini: false, photoWaiting: false });
    await h.tab('photo');
    await act(async () => {
      h.captured.photo!.setDraft((draft) => ({ ...draft, items: [photoItem] }));
    });
    expect(h.captured.methods!.photoWaiting).toBe(false);
    await h.tab('recent');
    expect(h.captured.methods!.photoWaiting).toBe(true);
  });

  it('closes freely while a Search result’s portion read runs, and holds for an analysis', async () => {
    const h = loggerHarness();
    await h.render();
    let read!: () => void;
    await act(async () => { read = h.captured.context!.beginRead(); });
    // Nothing is lost by closing during a read: no question, and Build a meal stays open.
    expect(h.captured.guard!.on).toBe(false);
    expect(h.captured.buttons['Build a meal'].disabled).toBe(false);
    await act(async () => { read(); read(); });
    let busy!: () => void;
    await act(async () => { busy = h.captured.context!.beginBusy(); });
    // An analysis is not a save: the guard asks, but the sheet isn't held as busy.
    expect(h.captured.guard).toEqual({ on: true, message: { title: 'Stop the analysis?', message: 'The result is lost if you close now.' }, busy: false });
    await act(async () => { busy(); });
    expect(h.captured.guard!.on).toBe(false);
  });

  it('releases each busy owner once without clearing another owner', async () => {
    const h = loggerHarness();
    await h.render();
    let first!: () => void;
    let second!: () => void;
    await act(async () => { first = h.captured.context!.beginBusy(); second = h.captured.context!.beginBusy(); });
    await act(async () => { first(); first(); });
    expect(h.captured.buttons['Build a meal'].disabled).toBe(true);
    await act(async () => { second(); });
    expect(h.captured.buttons['Build a meal'].disabled).toBe(false);
  });

  it('does not insert an abandoned photo analysis into the next ingredient capture', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.click('Build a meal');
    await h.startPhoto();
    await h.tab('manual');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1)]); });
    await h.tab('photo');
    const successes = h.success.mock.calls.length;
    await act(async () => { h.analysis.resolve(photoResult); });
    expect(h.ground).not.toHaveBeenCalled();
    expect(h.captured.photo!.draft.items).toEqual([]);
    expect(h.captured.photo!.draft.photos).toEqual({});
    expect(h.success).toHaveBeenCalledTimes(successes);
    expect(h.captured.buttons['Review meal'].disabled).toBe(false);
  });

  it('drops a photo result that finishes matching foods after ingredient capture resets', async () => {
    const h = loggerHarness({ worker: true });
    const matching = deferred<photoReview.PhotoReviewItem[]>();
    h.ground.mockReturnValue(matching.promise);
    await h.render();
    await h.click('Build a meal');
    await h.startPhoto();
    await act(async () => { h.analysis.resolve(photoResult); });
    expect(h.ground).toHaveBeenCalledOnce();
    await h.tab('manual');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1)]); });
    await h.tab('photo');
    await act(async () => { matching.resolve([photoItem]); });
    expect(h.captured.photo!.draft.items).toEqual([]);
    expect(h.success).toHaveBeenCalledOnce(); // Adding the manual ingredient only.
  });

  it('keeps background photo analysis busy and returns its result after a normal tab switch', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.startPhoto();
    await h.tab('manual');
    expect(h.busy()).toBe(true);
    await act(async () => { h.analysis.resolve(photoResult); });
    expect(h.busy()).toBe(false);
    await h.tab('photo');
    expect(h.captured.photo!.draft.items).toEqual([photoItem]);
    expect(h.captured.photo!.draft.summary).toBe('Fresh plate');
    expect(h.success).toHaveBeenCalledOnce();
  });

  it('drops a photo analysis error after the sheet really closes', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.startPhoto();
    await h.close();
    await act(async () => { h.analysis.reject(new Error('old request failed')); });
    expect(h.error).not.toHaveBeenCalled();
  });

  it('does not start photo analysis if token acquisition finishes after the sheet closes', async () => {
    const h = loggerHarness({ worker: true });
    const access = deferred<string>();
    h.token.mockReturnValue(access.promise);
    await h.render();
    await h.startPhoto();
    expect(h.analyze).not.toHaveBeenCalled();
    await h.close();
    await act(async () => { access.resolve('test'); });
    expect(h.analyze).not.toHaveBeenCalled();
  });
});

describe('Log food: Search foods takes the sheet over', () => {
  it('ignores the final text event iOS sends after Cancel and accepts the next search', async () => {
    const h = loggerHarness();
    await h.render();
    await h.search('Rice');
    const field = h.captured.inputs['Search foods'];
    await h.press('Cancel');
    await act(async () => { field.onChangeText!('Rice'); });
    expect(h.captured.inputs['Search foods'].value).toBe('');
    expect(h.captured.segments?.selection).toBe('recent');
    expect(h.captured.pressables.Cancel).toBeUndefined();
    await h.search('Milk');
    expect(h.captured.search).toEqual({ query: 'Milk' });
  });

  it('hides the segments and entry methods for results under the field, and Cancel goes back to the list that showed', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('saved');
    expect(h.captured.pressables.Cancel).toBeUndefined();
    await h.search('oats');
    // results sit right under the field
    expect(h.captured.segments).toBeUndefined();
    expect(h.captured.methods).toBeUndefined();
    expect(h.captured.search).toEqual({ query: 'oats' });
    expect(h.captured.inputs['Search foods'].value).toBe('oats');
    await h.press('Cancel');
    expect(h.dismissKeyboard).toHaveBeenCalledOnce();
    expect(h.captured.inputs['Search foods'].value).toBe('');
    expect(h.captured.segments!.selection).toBe('saved');
    expect(h.captured.methods!.selected).toBeNull();
    expect(h.captured.pressables.Cancel).toBeUndefined();
  });

  it('goes back to an entry method with its work kept, and no segment claims it', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    await act(async () => { h.captured.manual!.setDraft((draft) => ({ ...draft, fields: { ...draft.fields, name: 'Toast' } })); });
    await h.search();
    expect(h.captured.methods).toBeUndefined();
    await h.press('Cancel');
    expect(h.captured.methods!.selected).toBe('manual');
    expect(h.captured.segments!.selection).toBe('none');
    expect(h.captured.manual!.draft.fields.name).toBe('Toast');
  });

  it('keeps the words through a food’s review', async () => {
    const h = loggerHarness();
    await h.render();
    await h.search('oats');
    await act(async () => { h.captured.context!.chooseFood(milk); });
    expect(h.captured.foodReview!.food).toEqual(milk);
    // a review is its own view: no field over it
    expect(h.captured.pressables.Cancel).toBeUndefined();
    h.captured.search = undefined;
    await h.click('Back');
    expect(h.captured.search).toEqual({ query: 'oats' });
    expect(h.captured.pressables.Cancel).toBeDefined();
  });

  it('holds still while a save runs', async () => {
    const h = loggerHarness();
    await h.render();
    let release!: () => void;
    await act(async () => { release = h.captured.context!.beginSave(); });
    expect(h.captured.inputs['Search foods'].editable).toBe(false);
    await h.search();
    expect(h.captured.pressables.Cancel).toBeUndefined();
    expect(h.captured.segments!.selection).toBe('recent');
    await act(async () => { release(); });
    expect(h.captured.inputs['Search foods'].editable).toBe(true);
    // A quick add from the results leaves the field live (the keyboard stays up); only Cancel waits.
    await h.search('oats');
    await act(async () => { release = h.captured.context!.beginSave(); });
    expect(h.captured.inputs['Search foods'].editable).toBe(true);
    expect(h.captured.pressables.Cancel.disabled).toBe(true);
    await act(async () => { release(); });
    expect(h.captured.pressables.Cancel.disabled).toBe(false);
  });

  it('empties the field and puts the keyboard away when Snap a meal takes the sheet', async () => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    await h.search('oats');
    await h.ask();
    expect(h.captured.methods!.selected).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(1);
    expect(h.captured.inputs['Search foods'].value).toBe('');
    expect(h.dismissKeyboard).toHaveBeenCalledOnce();
    expect(h.captured.pressables.Cancel).toBeUndefined();
  });
});

describe('Log food: where the food goes', () => {
  const lunch: NutritionGroup = { id: 'lunch', user_id: 'user-a', date: '2026-11-03', kind: 'meal', label: 'lunch', sort_order: 1 };
  const nov2 = { date: new Date('2026-11-02T00:00:00'), time: '00:00', groupId: null };

  it.each([
    ['today with no meal', {}, null, 'Adds to today'],
    ['another day with no meal', { params: { day: '2026-11-02' } }, nov2, 'Adds to Nov 2'],
    ['a past meal', { dayGroups: [{ ...lunch, date: '2026-11-02' }], params: { day: '2026-11-02', group: 'lunch' } }, { ...nov2, groupId: 'lunch' }, 'Adds to Lunch · Nov 2'],
    ['a meal', { dayGroups: [lunch], params: { group: 'lunch' } }, { date: new Date('2026-11-03T10:00:00'), time: '10:00', groupId: 'lunch' }, 'Adds to Lunch'],
  ] as const)('says it positively for %s, as a button that changes it', async (_case, options, when, line) => {
    const h = loggerHarness('dayGroups' in options ? { ...options, dayGroups: [...options.dayGroups] } : options);
    if (when) h.when.mockReturnValue(when);
    await h.render();
    expect(h.text()).toContain(line);
    expect(h.text()).not.toContain('no meal');
    expect(h.captured.pressables[`${line}. Change`]).toBeDefined();
  });

  it('names the meal an edited entry is in, or No meal', async () => {
    const h = loggerHarness({ editing: true, dayGroups: [lunch] });
    await h.render();
    expect(h.text()).toContain('No meal');
    await h.press('No meal. Change');
    await act(async () => { await h.captured.choices!.callback(1); });
    expect(h.text()).toContain('In Lunch');
  });

  it.each([
    [null, null, 'No meal', null],
    ['snack', null, 'In Snack', 'snack'],
    [null, 'lunch', 'In Lunch', 'lunch'],
  ] as const)('keeps the meal and time when editing an amount (id %s, label %s)', async (group_id, meal_type, title, expected) => {
    const dayGroups: NutritionGroup[] = [lunch, { ...lunch, id: 'snack', kind: 'snack', label: null, sort_order: 2 }];
    const entry = { ...loggedMilk, logged_at: '2026-11-03T03:40:00', group_id, meal_type };
    const h = loggerHarness({
      editing: true, entry, realClock: true, realReview: true, dayGroups, readDayGroups: async () => dayGroups,
    });
    await h.render();
    expect(h.text()).toContain(title);
    await act(async () => { h.captured.fields.Amount.onChangeText('300'); });
    await h.click('Save changes');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({
      editingId: entry.id, servings: 1.25, when: expect.objectContaining({ groupId: expected, time: '03:40' }),
    }));
  });

  it('names the day, not a meal, once When has left the sheet’s day', async () => {
    const h = loggerHarness({ sameDay: false });
    h.when.mockReturnValue(nov2);
    await h.render();
    expect(h.text()).toContain('Adds to Nov 2');
    expect(h.text()).not.toContain('Unassigned');
    expect(h.captured.pressables['Adds to Nov 2'].disabled).toBe(true);
    const edit = loggerHarness({ editing: true, sameDay: false });
    edit.when.mockReturnValue(nov2);
    await edit.render();
    expect(edit.text()).toContain('Moves to Nov 2');
  });

  it('offers No meal, the day’s meals, then New meal and New snack, and goes to the one made', async () => {
    const h = loggerHarness({ dayGroups: [lunch] });
    await h.render();
    await h.press('Adds to today. Change');
    expect(h.captured.choices!.options.options).toEqual(['No meal', 'Lunch', 'New meal', 'New snack', 'Cancel']);
    await act(async () => { await h.captured.choices!.callback(2); });
    await h.flush();
    expect(h.addGroup).toHaveBeenCalledWith('meal');
    expect(h.success).toHaveBeenCalledOnce();
    expect(h.captured.context!.when.groupId).toBe('new-meal');
    // named as Fuel's rules number it: the day's second meal after Lunch
    expect(h.text()).toContain('Adds to Meal 2');
    expect(h.announce).toHaveBeenCalledWith('Adds to Meal 2');
    // listed with the day's meals from then on; No meal takes it out again
    await h.press('Adds to Meal 2. Change');
    expect(h.captured.choices!.options.options).toEqual(['No meal', 'Lunch', 'Meal 2', 'New meal', 'New snack', 'Cancel']);
    await act(async () => { await h.captured.choices!.callback(0); });
    expect(h.captured.context!.when.groupId).toBeNull();
    expect(h.text()).toContain('Adds to today');
  });

  it('makes a snack the same way', async () => {
    const h = loggerHarness({ dayGroups: [lunch] });
    await h.render();
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(3); });
    await h.flush();
    expect(h.addGroup).toHaveBeenCalledWith('snack');
    expect(h.captured.context!.when.groupId).toBe('new-snack');
    // A lone snack is "Snack", as Fuel's list names it.
    expect(h.text()).toContain('Adds to Snack');
    expect(h.text()).not.toContain('Snack 1');
  });

  it('says so when the new meal was not made, and keeps the destination', async () => {
    const h = loggerHarness({ dayGroups: [lunch] });
    h.addGroup.mockResolvedValueOnce(null);
    await h.render();
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(2); });
    await h.flush();
    expect(h.error).toHaveBeenCalledOnce();
    expect(h.alert).toHaveBeenCalledWith('Not added', 'Check your connection and try again.');
    expect(h.captured.context!.when.groupId).toBeNull();
    expect(h.text()).toContain('Adds to today');
  });

  it('goes to the meal it made, even when the day’s meals arrive while it is made', async () => {
    const h = loggerHarness({ dayGroups: [lunch] });
    const made = deferred<NutritionGroup | null>();
    h.addGroup.mockImplementationOnce(() => made.promise);
    await h.render();
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(2); });
    // Breakfast is made for the day (the sheet's default meals) before the new meal's answer.
    const breakfast: NutritionGroup = { id: 'breakfast', user_id: 'user-a', date: '2026-11-03', kind: 'meal', label: 'breakfast', sort_order: 0 };
    const meal: NutritionGroup = { id: 'meal-2', user_id: 'user-a', date: '2026-11-03', kind: 'meal', label: null, sort_order: 2 };
    const fuel = (h.imports['./fuel'] as { useFuelStore: { getState: () => { groups: NutritionGroup[] } } }).useFuelStore.getState();
    fuel.groups = [breakfast, ...fuel.groups, meal];
    await act(async () => { made.resolve(meal); });
    await h.flush();
    expect(h.captured.context!.when.groupId).toBe('meal-2');
  });

  it('keeps a meal or day chosen while New meal runs', async () => {
    const meal2: NutritionGroup = { id: 'meal-2', user_id: 'user-a', date: '2026-11-03', kind: 'meal', label: null, sort_order: 2 };
    // Fuel's store holds the new meal once it is made, as its addGroup does.
    const land = (harness: ReturnType<typeof loggerHarness>, answer: ReturnType<typeof deferred<NutritionGroup | null>>) => act(async () => {
      const fuel = (harness.imports['./fuel'] as { useFuelStore: { getState: () => { groups: NutritionGroup[] } } }).useFuelStore.getState();
      fuel.groups = [...fuel.groups, meal2];
      answer.resolve(meal2);
    });
    const h = loggerHarness({ dayGroups: [lunch] });
    const made = deferred<NutritionGroup | null>();
    h.addGroup.mockImplementationOnce(() => made.promise);
    await h.render();
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(2); });
    // Lunch is chosen instead before the new meal's answer.
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(1); });
    await land(h, made);
    await h.flush();
    expect(h.captured.context!.when.groupId).toBe('lunch');

    // Moved to yesterday meanwhile: today's new meal never attaches to it.
    const moved = loggerHarness({ dayGroups: [lunch] });
    const late = deferred<NutritionGroup | null>();
    moved.addGroup.mockImplementationOnce(() => late.promise);
    await moved.render();
    await moved.press('Adds to today. Change');
    await act(async () => { await moved.captured.choices!.callback(2); });
    await act(async () => { moved.captured.context!.setWhen({ date: new Date('2026-11-02T10:00:00'), time: '10:00', groupId: null }); });
    await land(moved, late);
    await moved.flush();
    expect(moved.captured.context!.when.groupId).toBeNull();
  });

  it('says only where food goes, with no running total, on a line 44 points tall to touch', async () => {
    // Lunch already holds a 120 kcal entry in the month Fuel holds.
    const h = loggerHarness({ dayGroups: [lunch], params: { group: 'lunch' }, entry: { ...loggedMilk, id: 'log-lunch', group_id: 'lunch' } });
    h.when.mockReturnValue({ date: new Date('2026-11-03T10:00:00'), time: '10:00', groupId: 'lunch' });
    await h.render();
    expect(h.text()).toContain('Adds to Lunch');
    expect(h.text()).not.toMatch(/kcal|120/);
    const line = h.captured.pressables['Adds to Lunch. Change'] as Press & { hitSlop?: unknown; style: (state: { pressed: boolean }) => Record<string, unknown> };
    // A real 44-point frame around the 18-point line, not a slop past a tight one;
    // the negative margins give the room back, so nothing on screen moves.
    expect(line.hitSlop).toBeUndefined();
    expect(line.style({ pressed: false })).toMatchObject({ paddingVertical: 13, marginVertical: -13, paddingHorizontal: 16, marginHorizontal: -16 });
  });

  it('offers no new meal for a day Fuel is not showing, where Fuel would make it', async () => {
    const h = loggerHarness({ dayGroups: [lunch], fuelDay: '2026-11-02' });
    await h.render();
    await h.press('Adds to today. Change');
    expect(h.captured.choices!.options.options).toEqual(['No meal', 'Lunch', 'Cancel']);
  });
});

// Snap a meal (lib/launch.ts): a press opens Log food with start=camera, or
// asks an open sheet, which answers through sheetSnap.
describe('native food logger: Snap a meal', () => {
  it.each([
    ['2026-11-03T10:59:50', '2026-11-03T11:00:10', 'breakfast'],
    ['2026-11-03T23:59:50', '2026-11-04T00:00:10', 'dinner'],
  ])('keeps the press date, minute and meal after opening late from %s', async (pressed, opened, meal) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(opened));
      const h = loggerHarness({ realClock: true, params: { start: 'camera', atMs: String(new Date(pressed).getTime()) } });
      await h.render();
      expect(h.captured.context!.selectedKey).toBe(pressed.slice(0, 10));
      expect(h.captured.context!.when).toMatchObject({ time: pressed.slice(11, 16), groupId: `${pressed.slice(0, 10)}:${meal}` });
    } finally { vi.useRealTimers(); }
  });

  it.each(['join', 'restart'])('keeps a delayed midnight press in an already open sheet (%s)', async (path) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const atMs = new Date('2026-11-03T23:59:50').getTime();
      vi.setSystemTime(new Date(path === 'join' ? '2026-11-03T23:59:00' : '2026-11-04T00:00:01'));
      const h = loggerHarness({ realClock: true });
      await h.render();
      await h.appear();
      if (path === 'join') {
        await h.tab('photo');
        await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'Late snack' })); });
      }
      vi.setSystemTime(new Date('2026-11-04T00:00:10'));
      await h.ask(atMs);
      expect(h.captured.context!.selectedKey).toBe('2026-11-03');
      expect(h.captured.context!.when).toMatchObject({ time: '23:59', groupId: '2026-11-03:dinner' });
      if (path === 'join') expect(h.captured.ai!.draft.hint).toBe('Late snack');
      expect(h.refusePress).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  const settle = () => act(async () => { for (let tick = 0; tick < 20; tick += 1) await Promise.resolve(); });

  it('opens on AI and asks for the camera only once the sheet has slid up', async () => {
    const h = loggerHarness({ params: { start: 'camera' } });
    await h.render();
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    await h.appear(true);
    expect(h.captured.ai!.cameraRequest).toBe(0);
    await h.appear();
    expect(h.captured.ai!.cameraRequest).toBe(1);
    await h.appear();
    expect(h.captured.ai!.cameraRequest).toBe(1);
  });

  it('keeps a meal from last time under Resume pending meal and still opens the camera', async () => {
    composition.saveMealDraft('user-a', {
      name: 'Lunch', ingredients: [composition.createMealIngredient(milk, 1, 'kept-milk')], date: '2026-11-03', time: '12:00',
      groupId: null, method: 'barcode', entryId: '00000000-0000-4000-8000-000000000001', saveAsReusableMeal: false, locked: false,
    }, 'new');
    const h = loggerHarness({ params: { start: 'camera' } });
    await h.render();
    expect(h.captured.buttons['Resume pending meal']).toBeDefined();
    expect(h.captured.review).toBeUndefined();
    await h.appear();
    expect(h.captured.ai!.cameraRequest).toBe(1);
  });

  it('switches an open sheet for today to AI, resets When to now and asks for the camera', async () => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    expect(h.captured.picker!.selection).toBe('recent');
    expect(h.when).toHaveBeenCalledTimes(1);
    await h.ask();
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(1);
    expect(h.when).toHaveBeenCalledTimes(2);
    expect(h.when).toHaveBeenLastCalledWith(null, '2026-11-03', [], null, expect.any(Date));
    expect(h.refusePress).not.toHaveBeenCalled();
  });

  it('waits for the sheet to appear when asked during its slide', async () => {
    const h = loggerHarness();
    await h.render();
    await h.ask();
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    await h.appear();
    expect(h.captured.ai!.cameraRequest).toBe(1);
  });

  it.each<{ day?: string; group?: string }>([{ day: '2026-11-02' }, { group: 'g1' }])('starts over for now when a sheet holding nothing was opened with %o', async (params) => {
    const h = loggerHarness({ params });
    await h.render();
    await h.appear();
    expect(h.when).toHaveBeenLastCalledWith(null, params.day ?? '2026-11-03', [], params.group ?? null, null);
    const reads = h.loadSaved.mock.calls.length;
    await h.ask();
    // a fresh session (it reads Saved again as it mounts): today, no meal param, straight into the camera
    expect(h.loadSaved).toHaveBeenCalledTimes(reads + 1);
    expect(h.captured.context!.selectedKey).toBe('2026-11-03');
    expect(h.when).toHaveBeenCalledTimes(2);
    expect(h.when).toHaveBeenLastCalledWith(null, '2026-11-03', [], null, expect.any(Date));
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(1);
    expect(h.refusePress).not.toHaveBeenCalled();
  });

  it('refuses while typed Manual fields would be lost, and changes nothing', async () => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    await h.tab('manual');
    await act(async () => { h.captured.fields.Name.onChangeText('Toast'); });
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
    expect(h.captured.picker!.selection).toBe('manual');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    expect(h.captured.manual!.draft.fields.name).toBe('Toast');
  });

  it('refuses while an entry is edited or a food is under review', async () => {
    const edit = loggerHarness({ editing: true });
    await edit.render();
    await edit.appear();
    await edit.ask();
    expect(edit.refusePress).toHaveBeenCalledOnce();
    expect(edit.captured.foodReview?.food).toEqual(milk);
    await edit.close();

    const review = loggerHarness();
    await review.render();
    await review.appear();
    await act(async () => { review.captured.context!.chooseFood(milk); });
    await review.ask();
    expect(review.refusePress).toHaveBeenCalledOnce();
    expect(review.captured.foodReview!.food).toEqual(milk);
  });

  it('does nothing at all while the camera or library is already up', async () => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    const { pickFoodPhoto } = h.imports['~/fuel/photoPicker'] as { pickFoodPhoto: (source: 'camera' | 'library') => Promise<unknown> };
    let picking!: Promise<unknown>;
    await act(async () => { picking = pickFoodPhoto('camera'); });
    expect(h.cameraUp()).toBe(true);
    await h.ask();
    expect(h.refusePress).not.toHaveBeenCalled();
    expect(h.captured.picker!.selection).toBe('recent');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    await h.press('Close');
    await expect(picking).resolves.toBeNull();
  });

  it('takes the photo on the worker’s Photo tab and analyzes it without a tap', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    await h.render();
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.openCamera).not.toHaveBeenCalled();
    await h.appear();
    await settle();
    expect(h.openCamera).toHaveBeenCalledExactlyOnceWith('/food-camera');
    expect(h.analyze).not.toHaveBeenCalled();
    await h.shoot();
    expect(h.cameraUp()).toBe(false);
    expect(h.captured.photo!.draft.photos).toEqual({ top: { uri: 'cam', width: 10, height: 10 } });
    expect(h.analyze).toHaveBeenCalledOnce();
    expect(h.announce).toHaveBeenCalledWith('Analyzing meal');
    await act(async () => { h.analysis.resolve(photoResult); });
    await settle();
    expect(h.captured.photo!.draft.items).toEqual([photoItem]);
    expect(h.captured.buttons['Log 1 item']).toBeDefined();
  });

  it('adds the photo to a description typed on AI, logged now to the meal the clock picks', async () => {
    const h = loggerHarness({ clockGroup: 'g-lunch' });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'Two eggs on toast' })); });
    expect(h.captured.guard!.on).toBe(true);
    h.when.mockReturnValueOnce({ date: new Date('2026-11-03T12:34:00'), time: '12:34', groupId: 'g-lunch' });
    await h.ask();
    expect(h.refusePress).not.toHaveBeenCalled();
    expect(h.when).toHaveBeenLastCalledWith(null, '2026-11-03', [], 'g-lunch', expect.any(Date));
    expect(h.captured.context!.when).toMatchObject({ time: '12:34', groupId: 'g-lunch' });
    expect(h.captured.ai!.cameraRequest).toBe(1);
    expect(h.captured.ai!.draft.hint).toBe('Two eggs on toast');
  });

  type Harness = ReturnType<typeof loggerHarness>;
  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['an estimate waiting', async (h) => {
      await h.tab('photo');
      await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, result: { items: [], summary: 'Eggs' } })); });
    }],
    ['the Scan tab open', (h) => h.tab('scan')],
    ['a lookup running', (h) => act(async () => { h.captured.context!.beginBusy(); })],
    ['a Search result’s portion read running', (h) => act(async () => { h.captured.context!.beginRead(); })],
    // a save holds the tabs still (Manual would unmount mid-save), so a press can't switch them
    ['a save running', (h) => act(async () => { h.captured.context!.beginSave(); })],
    ['a meal being built', (h) => h.click('Build a meal')],
  ])('refuses with %s, and changes nothing', async (_case, setup) => {
    const h = loggerHarness();
    await h.render();
    await h.appear();
    await setup(h);
    const selection = h.captured.picker!.selection;
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
    expect(h.captured.picker!.selection).toBe(selection);
    expect(h.captured.ai!.cameraRequest).toBe(0);
  });

  it('refuses while a description typed in Manual’s Describe with AI would be lost (worker)', async () => {
    // Only the worker's Manual has its own Describe: with Gemini it is the door beside Manual.
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.appear();
    await h.tab('manual');
    expect(h.captured.sections['Describe with AI']).toBeDefined();
    await h.press('Describe a meal or food');
    await act(async () => { h.captured.inputs['Describe the food'].onChangeText!('two eggs and toast'); });
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
    expect(h.captured.picker!.selection).toBe('manual');
    // cleared again, the sheet holds nothing and takes the press
    await act(async () => { h.captured.inputs['Describe the food'].onChangeText!(' '); });
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.photo!.cameraRequest).toBe(1);
  });

  it('opens Manual straight on its fields with Gemini, which describes through its own door', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    expect(h.captured.sections['Describe with AI']).toBeUndefined();
    expect(h.captured.pressables['Describe a meal or food']).toBeUndefined();
    expect(h.captured.fields.Name).toBeDefined();
  });

  it('starts over when asked before the sheet has appeared, and opens the camera once it has', async () => {
    const h = loggerHarness({ params: { day: '2026-11-02' } });
    await h.render();
    await h.ask();
    expect(h.refusePress).not.toHaveBeenCalled();
    expect(h.captured.context!.selectedKey).toBe('2026-11-03');
    expect(h.captured.picker!.selection).toBe('photo');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    await h.appear();
    expect(h.captured.ai!.cameraRequest).toBe(1);
  });

  it('refuses over a Save as meal sheet whose foods are gone', async () => {
    const h = loggerHarness({ params: { saveEntries: 'gone' } });
    await h.render();
    expect(h.text()).toContain('Those foods are no longer in your log.');
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
  });

  it('opens the camera straight from Add photo, with no choices asked first, and holds a press off while it is up', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await h.press('Add top view photo');
    expect(h.captured.choices).toBeUndefined();
    expect(h.openCamera).toHaveBeenCalledOnce();
    await h.ask();
    expect(h.refusePress).not.toHaveBeenCalled();
    expect(h.captured.photo!.cameraRequest).toBe(0);
    // closed with nothing taken: the tab is as it was, and the next press opens the camera again
    await h.press('Close');
    await h.flush();
    expect(h.captured.photo!.draft.photos).toEqual({});
    expect(h.text()).not.toContain('Camera');
    await h.ask();
    await h.flush();
    expect(h.captured.photo!.cameraRequest).toBe(1);
    expect(h.openCamera).toHaveBeenCalledTimes(2);
    await h.shoot();
    expect(h.analyze).toHaveBeenCalledOnce();
  });

  it('offers to replace or remove a photo already there, and holds a press off while it asks', async () => {
    const h = loggerHarness({ worker: true });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await h.press('Add top view photo');
    await h.shoot();
    expect(h.captured.photo!.draft.photos).toEqual({ top: { uri: 'cam', width: 10, height: 10 } });
    await h.press('Top view, meal photo added');
    expect(h.captured.choices!.options.options).toEqual(['Replace photo', 'Remove photo', 'Cancel']);
    await h.ask();
    expect(h.refusePress).not.toHaveBeenCalled();
    expect(h.captured.photo!.cameraRequest).toBe(0);
    // Replace photo: the same camera, whose library gives the new one
    await act(async () => { await h.captured.choices!.callback(0); });
    expect(h.openCamera).toHaveBeenCalledTimes(2);
    await h.press('Photo library');
    await h.flush();
    expect(h.library).toHaveBeenCalledOnce();
    expect(h.cameraUp()).toBe(false);
    expect(h.captured.photo!.draft.photos).toEqual({ top: { uri: 'lib', width: 12, height: 9 } });
    await h.press('Top view, meal photo added');
    await act(async () => { await h.captured.choices!.callback(1); });
    expect(h.captured.photo!.draft.photos).toEqual({});
    expect(h.openCamera).toHaveBeenCalledTimes(2);
  });

  it('adds a photo from the camera screen’s library on AI, and stays on the camera when the library is cancelled', async () => {
    const h = loggerHarness({ realAi: true });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await h.press('Add photo');
    expect(h.captured.choices).toBeUndefined();
    expect(h.cameraUp()).toBe(true);
    await act(async () => { h.captured.viewfinder!.onCameraReady!(); });
    h.library.mockResolvedValueOnce({ canceled: true, assets: [] });
    await h.press('Photo library');
    await h.flush();
    expect(h.cameraUp()).toBe(true);
    expect(h.cameraText()).not.toContain('Opening photo…');
    expect(h.captured.viewfinder).toMatchObject({ active: true });
    expect(h.captured.pressables['Take photo'].disabled).toBe(false);
    await h.press('Photo library');
    await h.flush();
    expect(h.cameraUp()).toBe(false);
    expect(h.captured.ai!.draft.photos).toEqual([{ uri: 'lib', width: 12, height: 9 }]);
    // Add photo again: the camera's shot, retaken once before it is used
    await h.press('Add photo');
    await act(async () => { h.captured.viewfinder!.onCameraReady!(); });
    h.shutter.mockResolvedValueOnce({ uri: 'blurry', width: 10, height: 10 });
    await h.press('Take photo');
    await h.flush();
    expect(h.captured.viewfinder).toMatchObject({ active: false });
    await h.press('Retake');
    await h.press('Take photo');
    await h.flush();
    await h.press('Use Photo');
    await h.flush();
    expect(h.shutter).toHaveBeenCalledTimes(2);
    expect(h.captured.ai!.draft.photos).toEqual([{ uri: 'lib', width: 12, height: 9 }, { uri: 'cam', width: 10, height: 10 }]);
    // two is the most: Add photo goes
    expect(h.captured.pressables['Add photo']).toBeUndefined();
  });

  it('goes back once when Close is pressed while a library photo is still arriving', async () => {
    const h = loggerHarness({ realAi: true });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await h.press('Add photo');
    expect(h.cameraUp()).toBe(true);
    // The picker has gone; the photo it chose is still being read.
    const picked = deferred<PickerResult>();
    h.library.mockReturnValueOnce(picked.promise);
    await h.press('Photo library');
    await h.press('Close');
    expect(h.cameraUp()).toBe(false);
    await act(async () => { picked.resolve({ canceled: false, assets: [{ uri: 'late', width: 12, height: 9, type: 'image' }] }); });
    await h.flush();
    // Back from the camera only, never from Log food under it.
    expect(h.cameraBack).toHaveBeenCalledOnce();
    expect(h.captured.ai!.draft.photos).toEqual([]);
  });

  it('says a library photo is opening while it arrives, instead of a frozen viewfinder', async () => {
    const h = loggerHarness({ realAi: true });
    await h.render();
    await h.appear();
    await h.tab('photo');
    await h.press('Add photo');
    await act(async () => { h.captured.viewfinder!.onCameraReady!(); });
    expect(h.cameraText()).not.toContain('Opening photo…');
    // The picker has gone; iOS is still handing over the photo (from iCloud, say).
    const picked = deferred<PickerResult>();
    h.library.mockReturnValueOnce(picked.promise);
    await h.press('Photo library');
    expect(h.cameraText()).toContain('Opening photo…');
    expect(h.captured.viewfinder).toMatchObject({ active: false });
    expect(h.captured.pressables['Take photo'].disabled).toBe(true);
    expect(h.captured.pressables['Photo library'].disabled).toBe(true);
    await act(async () => { picked.resolve({ canceled: false, assets: [{ uri: 'lib', width: 12, height: 9, type: 'image' }] }); });
    await h.flush();
    expect(h.cameraUp()).toBe(false);
    expect(h.captured.ai!.draft.photos).toEqual([{ uri: 'lib', width: 12, height: 9 }]);
  });

  it('switches the flash for the shot', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    await h.render();
    await h.appear();
    await settle();
    expect(h.captured.viewfinder!.flash).toBe('off');
    expect(h.captured.pressables.Flash.accessibilityValue).toEqual({ text: 'Off' });
    await h.press('Flash');
    expect(h.captured.viewfinder!.flash).toBe('on');
    expect(h.captured.pressables.Flash.accessibilityValue).toEqual({ text: 'On' });
  });

  // The real camera screen behind a snap on the worker's Photo tab.
  it('says the camera isn’t available on the simulator, with the library still there', async () => {
    const h = loggerHarness({ worker: true, device: false, params: { start: 'camera' } });
    await h.render();
    await h.appear();
    await settle();
    expect(h.cameraUp()).toBe(true);
    expect(h.permission).not.toHaveBeenCalled();
    expect(h.captured.viewfinder).toBeUndefined();
    expect(h.cameraText()).toContain('The camera isn’t available here.');
    expect(h.captured.pressables['Take photo'].disabled).toBe(true);
    expect(h.captured.pressables['Open Settings']).toBeUndefined();
    // closed: the tab says why there was no photo
    await h.press('Close');
    await h.flush();
    expect(h.text()).toContain('The camera isn’t available here.');
    expect(h.captured.buttons['Open Settings']).toBeUndefined();
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it.each(['Photo library', 'Choose from library'])('opens %s when there is no camera and analyzes the picked photo once', async (button) => {
    const h = loggerHarness({ worker: true, device: false, params: { start: 'camera' } });
    await h.render();
    await h.appear();
    await settle();
    expect(h.captured.pressables['Photo library']).toBeDefined();
    await h.press(button);
    await h.flush();
    expect(h.library).toHaveBeenCalledOnce();
    expect(h.cameraUp()).toBe(false);
    expect(h.captured.photo!.draft.photos).toEqual({ top: { uri: 'lib', width: 12, height: 9 } });
    expect(h.analyze).toHaveBeenCalledOnce();
  });

  it('asks for camera access as it opens, and when refused says so with Open Settings and the library', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    h.readAccess.mockResolvedValueOnce({ granted: false, status: 'undetermined', canAskAgain: true });
    h.permission.mockResolvedValueOnce({ granted: false, status: 'denied', canAskAgain: false });
    await h.render();
    await h.appear();
    await settle();
    expect(h.permission).toHaveBeenCalledOnce();
    expect(h.captured.viewfinder).toBeUndefined();
    expect(h.cameraText()).toContain('Camera access is off');
    expect(h.captured.pressables['Photo library']).toBeDefined();
    expect(h.captured.pressables['Choose from library']).toBeDefined();
    expect(h.captured.pressables['Take photo'].disabled).toBe(true);
    await h.press('Open Settings');
    expect(h.openSettings).toHaveBeenCalledOnce();
    await h.press('Close');
    await h.flush();
    expect(h.text()).toContain('Camera access is off. Allow Camera for hyPer in Settings, then try again.');
    await h.click('Open Settings');
    expect(h.openSettings).toHaveBeenCalledTimes(2);
    expect(h.analyze).not.toHaveBeenCalled();
    const { foodPickerUp } = h.imports['~/fuel/photoPicker'] as { foodPickerUp: () => boolean };
    expect(foodPickerUp()).toBe(false);
  });

  it('opens the camera at once when access was given before', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    await h.render();
    await h.appear();
    await settle();
    expect(h.permission).not.toHaveBeenCalled();
    expect(h.captured.viewfinder).toBeDefined();
    expect(h.captured.pressables['Take photo'].disabled).toBe(true);
    await act(async () => { h.captured.viewfinder!.onCameraReady!(); });
    expect(h.captured.pressables['Take photo'].disabled).toBe(false);
  });

  it('turns away a video from the library and stays on the camera', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    h.library.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'clip', width: 10, height: 10, type: 'video' }] });
    await h.render();
    await h.appear();
    await settle();
    await h.press('Photo library');
    await h.flush();
    expect(h.cameraUp()).toBe(true);
    expect(h.cameraText()).toContain('Please choose an image file.');
    expect(h.captured.photo!.draft.photos).toEqual({});
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('keeps the camera open with a note when the shot fails', async () => {
    const h = loggerHarness({ worker: true, params: { start: 'camera' } });
    h.shutter.mockRejectedValueOnce(new Error('capture failed'));
    await h.render();
    await h.appear();
    await settle();
    await act(async () => { h.captured.viewfinder!.onCameraReady!(); });
    await h.press('Take photo');
    await h.flush();
    expect(h.cameraUp()).toBe(true);
    expect(h.cameraText()).toContain('Couldn’t take the photo. Try again.');
    expect(h.announce).toHaveBeenCalledWith('Couldn’t take the photo. Try again.');
  });
});

describe('native food logger amounts and replacements', () => {
  it('keeps quick decimal-pad edits through Next and selects only a filled value on return', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    const fields = h.captured.fields;
    await act(async () => { fields.Name.onChangeText('Oats and yogurt'); });
    for (const [label, text] of [['Calories', '280'], ['Protein', '24'], ['Carbs', '43'], ['Fat', '4.5']]) {
      const field = fields[label];
      expect(field).toMatchObject({
        grows: true, selectTextOnFocus: false, keyboardType: 'decimal-pad',
        returnKeyType: label === 'Fat' ? 'done' : 'next',
      });
      await act(async () => {
        // iOS can emit a selection change with the same text before the second digit.
        field.onChangeText(text[0]);
        field.onChangeText(text[0]);
        field.onChangeText(text);
      });
      expect(fields[label]).toMatchObject({ value: text, selectTextOnFocus: true });
    }
    await h.click('Log entry');
    expect(h.resolveFood).toHaveBeenCalledWith(expect.objectContaining({
      values: expect.objectContaining({ calories: 280, protein: 24, carbs: 43, fat: 4.5 }),
    }));
  });

  it('opens exact entry from the Servings label without stepping the portion', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    const focus = vi.fn();
    h.captured.inputs['Exact servings'].ref!.current = { focus };
    await h.press('Servings');
    expect(focus).toHaveBeenCalledOnce();
    expect(h.captured.inputs['Exact servings'].value).toBe('1');
  });

  it('prevents a blank or invalid amount from logging a whole serving and previews the corrected portion', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    await act(async () => {
      h.captured.fields.Name.onChangeText('Toast');
      h.captured.fields.Calories.onChangeText('160');
      h.captured.fields.Protein.onChangeText('8');
    });
    for (const amount of ['', '0', '0.001', '1.2.3', '-1']) {
      await act(async () => { h.captured.inputs['Exact servings'].onChangeText!(amount); });
      expect(h.captured.buttons['Log entry'].disabled).toBe(true);
      expect(h.text()).toContain('Enter at least 0.01 servings.');
    }
    await act(async () => { h.captured.inputs['Exact servings'].onChangeText!('1,25'); });
    expect(h.text()).toContain('This entry · 200 kcal · 10 g protein');
    await h.click('Log entry');
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({ servings: 1.25 }));
  });

  it('shows the whole product name and keeps the spelling supplied when advancing to calories', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    expect(h.captured.fields.Name).toMatchObject({ grows: true, autoCorrect: false, returnKeyType: 'next' });
    const name = 'OatLY blueberry oatmeal with chia and Greek yogurt';
    await act(async () => { h.captured.fields.Name.onChangeText(name); });
    await act(async () => { h.captured.fields.Calories.onChangeText('220'); });
    await h.click('Log entry');
    expect(h.resolveFood).toHaveBeenCalledWith(expect.objectContaining({ values: expect.objectContaining({ name }) }));
  });

  it('keeps a malformed macro from logging a partial number', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    await act(async () => {
      h.captured.fields.Name.onChangeText('Oats');
      h.captured.fields.Calories.onChangeText('1.6.0');
    });
    expect(h.captured.fields.Calories.invalid).toBe(true);
    expect(h.captured.buttons['Log entry'].disabled).toBe(true);
    expect(h.text()).toContain('Check calories');
    await act(async () => { h.captured.fields.Calories.onChangeText('160'); });
    expect(h.captured.buttons['Log entry'].disabled).toBe(false);
  });

  it('logs comma decimals in Manual as typed, as the iOS decimal pad types them in many regions', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    await act(async () => {
      h.captured.fields.Name.onChangeText('Oats');
      h.captured.fields.Calories.onChangeText('150,5');
      h.captured.fields.Protein.onChangeText('5,5');
      h.captured.inputs['Exact servings'].onChangeText!('0,5');
    });
    await h.click('Log entry');
    expect(h.resolveFood).toHaveBeenCalledWith(expect.objectContaining({ values: expect.objectContaining({ calories: 150.5, protein: 5.5 }) }));
    expect(h.saveFood).toHaveBeenCalledWith(expect.objectContaining({ servings: 0.5 }));
  });

  it('takes a comma decimal as a meal ingredient amount', async () => {
    const h = loggerHarness({ savedMeal: true });
    await h.render();
    await act(async () => { h.captured.inputs['Amount of Milk, ml'].onChangeText!('150,5'); });
    await h.click('Save changes');
    const [draft] = h.saveMeal.mock.lastCall as unknown as [composition.MealDraft];
    expect(draft.ingredients[0].servings).toBeCloseTo(150.5 / 240);
  });

  it('saves a comma decimal from the saved meal editor', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('saved');
    await act(async () => { h.captured.saved!.onEditSavedMeal(savedMilk); });
    await h.openSavedEditor();
    await act(async () => { h.captured.fields.Calories.onChangeText('130,5.0'); });
    expect(h.captured.buttons.Save.disabled).toBe(true);
    await act(async () => { h.captured.fields.Calories.onChangeText('130,5'); });
    await h.click('Save');
    expect(h.replaceSimple).toHaveBeenCalledWith('user-a', savedMilk.id, expect.objectContaining({ calories: 130.5 }));
  });

  it('shows a competing edit without closing the saved meal editor or discarding the typed calories', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('saved');
    await act(async () => { h.captured.saved!.onEditSavedMeal(savedMilk); });
    const editor = await h.openSavedEditor();
    await act(async () => { h.captured.fields.Calories.onChangeText('130'); });
    h.replaceSimple.mockResolvedValueOnce({ id: null, message: 'Reopen the latest saved meal.' });
    await h.click('Save');
    expect(editor.textContent).toContain('Reopen the latest saved meal.');
    expect(h.back).not.toHaveBeenCalled();
    expect(h.captured.fields.Calories.value).toBe('130');
  });

  it('retries a failed saved meal edit on the same meal', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('saved');
    await act(async () => { h.captured.saved!.onEditSavedMeal(savedMilk); });
    await h.openSavedEditor();
    await act(async () => { h.captured.fields.Calories.onChangeText('130'); });
    h.replaceSimple.mockResolvedValueOnce({ id: null });
    await h.click('Save');
    expect(h.back).not.toHaveBeenCalled();

    await h.click('Save');
    expect(h.replaceSimple).toHaveBeenLastCalledWith('user-a', savedMilk.id, expect.objectContaining({ calories: 130 }));
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('retries a failed Update saved meal on the same meal, after a tab switch too', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    await act(async () => {
      h.captured.manual!.setDraft((draft) => ({
        ...draft,
        fields: { name: savedMilk.name, calories: '130', protein: '8', carbs: '12', fat: '5' },
        selectedSavedMealId: savedMilk.id,
      }));
    });
    h.replaceSimple.mockResolvedValueOnce({ id: null });
    await h.click('Update saved meal');
    expect(h.captured.manual!.draft.selectedSavedMealId).toBe(savedMilk.id);

    await h.tab('recent');
    await h.tab('manual');
    await h.click('Update saved meal');
    expect(h.replaceSimple).toHaveBeenLastCalledWith('user-a', savedMilk.id, expect.objectContaining({ calories: 130 }));
    expect(h.captured.manual!.draft.selectedSavedMealId).toBe(`replacement-${savedMilk.id}`);
  });

  it('keeps a meal picked while Update saved meal runs, so a later update cannot write that meal over the first', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    const pick = async (meal: Food, calories: string) => {
      await act(async () => {
        h.captured.manual!.setDraft((draft) => ({
          ...draft,
          fields: { name: meal.name, calories, protein: '8', carbs: '12', fat: '5' },
          selectedSavedMealId: meal.id,
        }));
      });
    };
    await pick(savedMilk, '130');
    const reply = deferred<{ id: string | null; message?: string }>();
    h.replaceSimple.mockImplementationOnce(() => reply.promise);
    await h.click('Update saved meal');
    // Another saved meal is picked before the answer arrives.
    await pick(recipe, '200');
    await act(async () => { reply.resolve({ id: `replacement-${savedMilk.id}` }); });
    await h.flush();
    expect(h.captured.manual!.draft.selectedSavedMealId).toBe(recipe.id);
    expect(h.captured.manual!.draft.fields.calories).toBe('200');
  });

  it('refuses to put several photo foods into one edited entry, unless they log as one meal', async () => {
    localStorage.setItem(photoReview.COMBINE_MEAL_KEY, '0');
    const h = loggerHarness({ editing: true, worker: true });
    await h.render();
    await h.changeFood();
    await h.tab('photo');
    const plate = [photoItem, { ...photoItem, id: 'photo-oats', name: 'Oats' }];
    await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: plate })); });
    // each item would be written onto the same entry, so all but the last were lost
    expect(h.captured.buttons['Log 2 items'].disabled).toBe(true);
    expect(h.saveTogether).not.toHaveBeenCalled();
    await h.close();

    localStorage.setItem(photoReview.COMBINE_MEAL_KEY, '1');
    await h.render();
    await h.changeFood();
    await h.tab('photo');
    await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: plate })); });
    expect(h.captured.buttons['Log 1 meal'].disabled).not.toBe(true);
  });

  it('never offers Update saved meal for a built meal picked in Manual, which would replace its recipe', async () => {
    const h = loggerHarness();
    await h.render();
    await h.tab('manual');
    const pick = async (meal: Food) => {
      await act(async () => {
        h.captured.manual!.setDraft((draft) => ({
          ...draft,
          fields: { name: meal.name, calories: '200', protein: '8', carbs: '12', fat: '5' },
          selectedSavedMealId: meal.id,
        }));
      });
    };
    await pick(recipe);
    expect(h.captured.buttons['Update saved meal']).toBeUndefined();
    await pick(savedMilk);
    expect(h.captured.buttons['Update saved meal']).toBeDefined();
  });
});

describe('native food logger holds the sheet while a save runs', () => {
  const oats: foodTrial.TrialFoodItem & { key: string } = {
    key: 'oats', name: 'Oats', quantity: 1, unit: 'cup', basisQuantity: 1, calories: 300, protein: 10, carbs: 50, fat: 5,
    evidence: 'estimate', notes: '', sourceIndexes: [], amountConfirmed: true,
  };
  const oatsResult = {
    provider: 'gemini', model: 'test', modelVersion: null, responseId: null, summary: 'Oats',
    clarification: null, items: [oats], sources: [], searchSuggestionsHtml: null, originalText: '',
  } as unknown as foodTrial.FoodTrialResult;

  it('ignores a close while a new Manual entry saves, then closes once it is logged', async () => {
    const h = loggerHarness();
    const write = deferred<void>();
    h.saveFood.mockReturnValueOnce(write.promise);
    await h.render();
    await h.tab('manual');
    await act(async () => { h.captured.fields.Name.onChangeText('Oats'); });
    await h.click('Log entry');
    // Asking "Discard this entry?" here would close the sheet while the entry still lands.
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.resolve(); });
    expect(h.back).toHaveBeenCalledOnce();
    expect(h.captured.guard!.on).toBe(false);
  });

  it('keeps a failed entry edit on screen with its error, and asks again only once the save is over', async () => {
    const h = loggerHarness({ editing: true });
    const write = deferred<void>();
    h.saveFood.mockReturnValueOnce(write.promise);
    await h.render();
    await h.changeFood();
    await act(async () => { h.captured.fields.Calories.onChangeText('140'); });
    await h.click('Save changes');
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.reject(new Error('offline')); });
    expect(h.back).not.toHaveBeenCalled();
    expect(h.text()).toContain('Not logged. Try again.');
    expect(h.captured.guard).toMatchObject({ on: true, busy: false, message: { title: 'Discard your changes?' } });
  });

  it('holds a reviewed food while it logs, with Back off, and shows a failure instead of closing', async () => {
    const h = loggerHarness({ realReview: true });
    const write = deferred<void>();
    h.saveFood.mockReturnValueOnce(write.promise);
    await h.render();
    expect(h.captured.guard!.on).toBe(false);
    await act(async () => { h.captured.context!.chooseFood(milk); });
    await h.click('Log entry');
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    expect(h.captured.buttons.Back.disabled).toBe(true);
    await act(async () => { write.reject(new Error('offline')); });
    expect(h.back).not.toHaveBeenCalled();
    expect(h.text()).toContain('Not logged. Try again.');
    expect(h.captured.foodReview!.food).toEqual(milk);
    // Nothing is left unsaved, so the sheet closes freely again.
    expect(h.captured.guard!.on).toBe(false);
    expect(h.captured.buttons.Back.disabled).toBe(false);
  });

  it('holds the sheet while an AI estimate logs', async () => {
    const h = loggerHarness({ realAi: true });
    const write = deferred<boolean>();
    h.saveTogether.mockReturnValueOnce(write.promise);
    await h.render();
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'a cup of oats', result: oatsResult, items: [oats] })); });
    await h.click('Log meal');
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.resolve(true); });
    expect(h.back).toHaveBeenCalledOnce();
    expect(h.captured.guard!.on).toBe(false);
  });

  it('logs an AI estimate’s foods in one save; one not confirmed keeps them all, and its retry is the same entries', async () => {
    const h = loggerHarness({ realAi: true });
    h.saveTogether.mockResolvedValueOnce(false);
    await h.render();
    const items = [oats, { ...oats, key: 'banana', name: 'Banana', evidence: 'label' as const }, { ...oats, key: 'coffee', name: 'Coffee' }];
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'breakfast', result: oatsResult, items })); });
    await h.click('Log meal');
    expect(h.saveTogether).toHaveBeenCalledOnce();
    expect(h.saveTogether.mock.calls[0][0]).toMatchObject({
      foods: [
        { id: 'oats', servings: 1, source: 'gemini_estimate', food: { name: 'Oats', calories: 300, source: 'manual_entry' } },
        { id: 'banana', servings: 1, source: 'gemini_label', food: { name: 'Banana' } },
        { id: 'coffee', servings: 1, source: 'gemini_estimate', food: { name: 'Coffee' } },
      ],
      when: { time: '10:00' },
    });
    // Every food is still in the review, held as it was sent, with the way to try again.
    expect(h.back).not.toHaveBeenCalled();
    expect(h.captured.ai!.draft.items).toEqual(items);
    expect(h.text()).toContain('Couldn’t confirm these 3 foods were logged. They’re all still here, and trying again won’t log any twice.');
    expect(h.captured.buttons['Change meal'].disabled).toBe(true);

    await h.click('Log meal');
    expect(h.saveTogether.mock.calls[1][0].foods.map(({ id }) => id)).toEqual(['oats', 'banana', 'coffee']);
    expect(h.back).toHaveBeenCalledOnce();
    expect(h.captured.ai!.draft.items).toEqual([]);
  });

  it('puts an AI estimate’s one food in place of the entry being edited', async () => {
    const h = loggerHarness({ realAi: true, editing: true });
    h.saveTogether.mockResolvedValueOnce(false);
    await h.render();
    await h.changeFood();
    await h.tab('ai');
    await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'a cup of oats', result: oatsResult, items: [oats] })); });
    await h.click('Save changes');
    expect(h.saveTogether).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ editingId: loggedMilk.id }));
    expect(h.text()).toContain('Not logged. Try again.');
  });

  it('holds the sheet while a photo plate logs', async () => {
    const h = loggerHarness({ worker: true });
    const write = deferred<boolean>();
    h.saveTogether.mockReturnValueOnce(write.promise);
    await h.render();
    await h.tab('photo');
    await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: [photoItem] })); });
    await h.click('Log 1 item');
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.resolve(true); });
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('keeps every photo food after a save that was not confirmed, and says what that try may have logged', async () => {
    localStorage.setItem(photoReview.COMBINE_MEAL_KEY, '0');
    const h = loggerHarness({ worker: true });
    h.saveTogether.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await h.render();
    await h.tab('photo');
    const plate = [photoItem, { ...photoItem, id: 'photo-oats', name: 'Oats' }];
    await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: plate })); });
    await h.click('Log 2 items');
    const sent = (call: number) => {
      const { foods, unconfirmed } = h.saveTogether.mock.calls[call][0];
      return { foods: foods.map(({ id, food }) => [id, food.name]), unconfirmed: [...unconfirmed!] };
    };
    expect(h.captured.photo!.draft.items).toEqual(plate);
    expect(h.text()).toContain('Couldn’t confirm these 2 foods were logged.');

    // Logged as one meal instead: the two that may be in the diary are named, to be taken out.
    await act(async () => { (h.captured.toggles['Log as one meal'] as unknown as { onChange: (on: boolean) => void }).onChange(true); });
    await h.click('Log 1 meal');
    const [[mealId, name]] = sent(1).foods;
    expect(name).toBe('Milk and Oats');
    expect(sent(1).unconfirmed).toEqual(expect.arrayContaining(['photo-milk', 'photo-oats']));

    // One food removed, and the rest logged: the removed one and the whole plate are named too.
    await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: [plate[1]] })); });
    await h.click('Log 1 item');
    expect(sent(2).foods).toEqual([['photo-oats', 'Oats']]);
    expect(sent(2).unconfirmed.sort()).toEqual([mealId, 'photo-milk', 'photo-oats'].sort());
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('holds the sheet while editing only the saved recipe opened from You', async () => {
    const h = loggerHarness({ savedMeal: true });
    const write = deferred<void>();
    h.saveMeal.mockReturnValueOnce(write.promise);
    await h.render();
    await h.click('Save changes');
    expect(h.saveMeal).toHaveBeenCalledWith(expect.anything(), 'user-a', expect.objectContaining({ editSavedMealId: recipe.id, editEntryId: undefined }));
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.resolve(); });
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('keeps a save holding the sheet when a lookup ends meanwhile', async () => {
    const h = loggerHarness();
    const write = deferred<void>();
    h.saveFood.mockReturnValueOnce(write.promise);
    await h.render();
    await h.tab('manual');
    let lookup!: () => void;
    await act(async () => { lookup = h.captured.context!.beginBusy(); });
    await act(async () => { h.captured.fields.Name.onChangeText('Oats'); });
    await h.click('Log entry');
    await act(async () => { lookup(); });
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    await act(async () => { write.resolve(); });
    expect(h.captured.guard!.on).toBe(false);
  });

  it('offers no Discard or Add while a built meal checks its meal, and logs it once', async () => {
    const h = loggerHarness();
    const read = deferred<{ groupId: string | null; mealType: 'lunch' | null }>();
    h.resolveDestination.mockReturnValueOnce(read.promise);
    await h.render();
    await h.click('Build a meal');
    await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1)]); });
    await h.click('Review meal');
    await act(async () => { h.captured.review!.update({ name: 'Milk meal', groupId: 'lunch' }); });
    expect(h.captured.sections.Ingredients.action?.title).toBe('Add');
    // A Discard alert opened just before the save.
    await act(async () => { h.captured.pressables.Discard.onPress!(); });
    const [, , buttons] = h.alert.mock.lastCall as unknown as [string, string, AlertButton[]];
    await h.click('Log meal');
    expect(h.resolveDestination).toHaveBeenCalledOnce();
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    expect(h.captured.pressables.Discard).toBeUndefined();
    expect(h.captured.sections.Ingredients.action).toBeUndefined();
    await act(async () => { buttons.find((button) => button.text === 'Discard')!.onPress!(); });
    // The meal being saved is not cleared from under its save.
    expect(composition.loadMealDraft('user-a', 'new')?.name).toBe('Milk meal');
    await act(async () => { read.resolve({ groupId: 'lunch', mealType: 'lunch' }); });
    expect(h.saveMeal).toHaveBeenCalledOnce();
    expect(h.saveMeal).toHaveBeenCalledWith(expect.objectContaining({ name: 'Milk meal' }), 'user-a', expect.objectContaining({ mealType: 'lunch' }));
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('logs one manual entry when the reply is lost and the retry comes after switching tabs', async () => {
    const h = loggerHarness();
    const oneOff = { id: 'oats', key: 'user-a|oats|100|0|0|0' };
    const choice = { foodId: oneOff.id, createdSavedMeal: false, oneOff };
    h.resolveFood.mockResolvedValue(choice);
    h.saveFood.mockImplementation(async ({ pending }) => {
      h.entries.set(pending.take(), oneOff.id);
      if (h.saveFood.mock.calls.length === 1) throw new Error('Reply lost');
      pending.clear();
    });
    await h.render();
    await h.tab('manual');
    await act(async () => { h.captured.fields.Name.onChangeText('Oats'); });
    await h.click('Log entry');
    expect(h.text()).toContain('Not logged. Try again.');
    await h.tab('recent');
    await h.tab('manual');
    expect(h.captured.fields.Name.value).toBe('Oats');
    await h.click('Log entry');
    expect(h.saveFood).toHaveBeenCalledTimes(2);
    expect([...h.entries.values()]).toEqual(['oats']);
    expect(h.resolveFood).toHaveBeenLastCalledWith(expect.objectContaining({ cachedOneOff: oneOff }));
    expect(h.back).toHaveBeenCalledOnce();
  });

  it('keeps Manual on screen while its entry saves, so a failure is not lost on another tab', async () => {
    const h = loggerHarness();
    const write = deferred<void>();
    h.saveFood.mockReturnValueOnce(write.promise);
    await h.render();
    // Build a meal shows on Recent and Saved only, so Manual offers no way into a meal mid-save.
    delete h.captured.buttons['Build a meal'];
    await h.tab('manual');
    await act(async () => { h.captured.fields.Name.onChangeText('Oats'); });
    await h.click('Log entry');
    // Wait for the result before leaving Manual and its error message.
    expect(h.captured.picker!.disabled).toBe(true);
    expect(h.captured.buttons['Build a meal']).toBeUndefined();
    await act(async () => { h.captured.picker!.onSelectionChange('describe'); });
    expect(h.captured.picker!.selection).toBe('manual');
    await act(async () => { write.reject(new Error('offline')); });
    expect(h.text()).toContain('Not logged. Try again.');
    expect(h.captured.picker!.disabled).toBe(false);
    await h.tab('recent');
    expect(h.captured.picker!.selection).toBe('recent');
    expect(h.captured.buttons['Build a meal'].disabled).toBe(false);
  });
});

describe('Snap a meal over a quick add that was not confirmed', () => {
  it('refuses, so the sheet keeps the failed save and its retry', async () => {
    const h = loggerHarness({ realLists: true });
    h.persistEntry.mockImplementationOnce(async () => { throw new Error('response lost'); });
    await h.render();
    await h.appear();
    await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
    await h.ask();
    expect(h.refusePress).toHaveBeenCalledOnce();
    expect(h.captured.picker!.selection).toBe('recent');
    expect(h.captured.ai!.cameraRequest).toBe(0);
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
  });
});

describe('real Recent and Saved quick-add', () => {
  it('opens with a screenful of quick adds, then fills the list without resetting a selection', async () => {
    const logs = Array.from({ length: recentFoods.RECENT_LIMIT }, (_, index) => {
      const id = `food-${index}`;
      const food = { ...milk, id, name: `Milk ${String(index).padStart(2, '0')}` };
      return { ...loggedMilk, id: `log-${index}`, food_id: id, food };
    });
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>().mockResolvedValue({ logs, error: null });
    const h = loggerHarness({ realLists: true, readRecent, height: 874 });
    await h.render();
    expect(h.captured.pressables['Add Milk 09']).toBeDefined();
    expect(h.captured.pressables['Add Milk 24']).toBeUndefined();
    await h.press('Add Milk 00');
    await h.appear();
    expect(h.captured.pressables['Milk 00 added. Take it out']).toBeDefined();
    expect(h.captured.pressables['Add Milk 24']).toBeDefined();
    expect(h.persistEntry).toHaveBeenCalledOnce();
    expect(readRecent).toHaveBeenCalledOnce();
  });

  it('opens on the last list this phone read while the fresh one loads, and takes the fresh one in', async () => {
    const kept = { ...loggedMilk, food_id: milk.id };
    const fresh = deferred<Awaited<ReturnType<typeof recentFoods.loadRecentLogs>>>();
    const h = loggerHarness({ realLists: true, readRecent: () => fresh.promise, keptRecent: [kept] });
    await h.render();
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.captured.pressables['Add Oats']).toBeUndefined();
    await act(async () => { fresh.resolve({ logs: [kept, { ...kept, food_id: 'oats', food: { ...milk, id: 'oats', name: 'Oats' } }], error: null }); });
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.captured.pressables['Add Oats']).toBeDefined();
  });

  it('holds the list still from the first touch, so a fresh read never swaps the row under a finger', async () => {
    const kept = { ...loggedMilk, food_id: milk.id };
    const fresh = deferred<Awaited<ReturnType<typeof recentFoods.loadRecentLogs>>>();
    const h = loggerHarness({ realLists: true, readRecent: () => fresh.promise, keptRecent: [kept] });
    await h.render();
    await act(async () => { h.captured.touchList!(); });
    await act(async () => { fresh.resolve({ logs: [{ ...kept, food_id: 'oats', food: { ...milk, id: 'oats', name: 'Oats' } }], error: null }); });
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.captured.pressables['Add Oats']).toBeUndefined();
  });

  it('waits for the read when everything the phone kept has left the window', async () => {
    const fresh = deferred<Awaited<ReturnType<typeof recentFoods.loadRecentLogs>>>();
    const h = loggerHarness({ realLists: true, readRecent: () => fresh.promise, keptRecent: [{ ...loggedMilk, food_id: milk.id, date: '2026-01-05' }] });
    await h.render();
    expect(h.captured.pressables['Add Milk']).toBeUndefined();
    await act(async () => { fresh.resolve({ logs: [{ ...loggedMilk, food_id: milk.id }], error: null }); });
    expect(h.captured.pressables['Add Milk']).toBeDefined();
  });

  it('stays on the kept list with no connection, and still offers Retry when nothing was kept', async () => {
    const readRecent = async () => ({ logs: null, error: new Error('offline') });
    const h = loggerHarness({ realLists: true, readRecent, keptRecent: [{ ...loggedMilk, food_id: milk.id }] });
    await h.render();
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.text()).not.toContain('Recent foods could not load.');
    const first = loggerHarness({ realLists: true, readRecent });
    await first.render();
    expect(first.text()).toContain('Recent foods could not load.');
  });

  it('marks the current saved version among earlier logs with the same name', async () => {
    const previous = { ...loggedMilk, food: { ...milk, calories: 110, protein: 7 } };
    const current = { ...loggedMilk, id: 'new', food_id: savedMilk.id, food: savedMilk, servings: 0.5 };
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>().mockResolvedValue({ logs: [previous, current], error: null });
    const h = loggerHarness({ realLists: true, readRecent });
    await h.render();
    expect(h.text()).toContain('120 ml · 4 g protein · Saved');
    expect(h.text()).toContain('240 ml · 7 g protein');
    expect(h.text()).not.toContain('240 ml · 7 g protein · Saved');
  });

  it('brings the recent foods that could not load once the signal is back', async () => {
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ logs: [{ ...loggedMilk, food_id: milk.id }], error: null });
    const h = loggerHarness({ realLists: true, readRecent });
    await h.render();
    expect(h.captured.pressables[`Add ${milk.name}`]).toBeUndefined();
    await signalReturns();
    expect(readRecent).toHaveBeenCalledTimes(2);
    expect(h.captured.pressables[`Add ${milk.name}`]).toBeDefined();
  });

  it('refreshes the shown food and quick-add after its nutrition changes without a log changing', async () => {
    const oldLog = { ...loggedMilk, food_id: milk.id };
    const editedFood = { ...milk, calories: 180, protein: 12, carbs: 18, fat: 7 };
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>()
      .mockResolvedValueOnce({ logs: [oldLog], error: null })
      .mockResolvedValue({ logs: [{ ...oldLog, food: editedFood }], error: null });
    const h = loggerHarness({ realLists: true, readRecent });
    await h.render();
    expect(h.text()).toContain('120');
    await h.close();
    await h.render();
    expect(readRecent).toHaveBeenCalledTimes(2);
    expect(h.text()).toContain('180');
    expect(h.text()).not.toContain('120');
    await h.press('Add Milk');
    expect(h.ensureFood).toHaveBeenCalledWith(editedFood);
    expect(h.persistEntry).toHaveBeenCalledWith(expect.objectContaining({ food_id: 'food-row', servings: 1 }), undefined, expect.any(String), undefined, expect.any(Function));
    expect(oldLog.food.calories).toBe(120);
  });

  it('opens a built meal from Recent at the amount usually logged, as a food opens', async () => {
    const half = { ...loggedMilk, id: 'log-shake', food_id: recipe.id, food: recipe, servings: 0.5 };
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>().mockResolvedValue({ logs: [half], error: null });
    const h = loggerHarness({ realLists: true, readRecent });
    await h.render();
    const row = Object.keys(h.captured.pressables).find((name) => name.startsWith(`${recipe.name},`))!;
    expect(row).toContain('0.5 meals');
    await h.press(row);
    expect(h.captured.review!.draft).toMatchObject({ name: recipe.name, amount: 0.5, ingredients: [{ servings: 0.5 }] });
    expect(h.captured.fields.Amount.value).toBe('0.5');
  });

  it.each(['recent', 'saved'])('holds %s while writing and preserves a failed retry across tabs', async (tab) => {
    const h = loggerHarness({ realLists: true });
    const response = deferred<void>();
    h.persistEntry.mockImplementationOnce(async (payload, _editingId, retryId) => {
      // The server committed, but its response never reached the app.
      h.entries.set(retryId!, payload);
      await response.promise;
    });
    await h.render();
    if (tab === 'saved') await h.tab(tab);
    await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
    expect(h.persistEntry).toHaveBeenCalledOnce();
    expect(h.captured.guard).toMatchObject({ on: true, busy: true });
    expect(h.captured.picker!.disabled).toBe(true);
    // the list's way to make something holds still too
    expect(h.captured.buttons[tab === 'saved' ? 'New saved meal' : 'Build a meal'].disabled).toBe(true);
    await act(async () => {
      h.captured.picker!.onSelectionChange('manual');
      h.captured.context!.chooseFood(milk);
    });
    expect(h.captured.picker!.selection).toBe(tab);
    expect(h.captured.foodReview).toBeUndefined();
    await act(async () => { response.reject(new Error('response lost')); });
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
    expect(h.captured.guard).toMatchObject({ on: true, busy: false });
    await h.tab('manual');
    await h.tab(tab);
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
    await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
    expect(h.persistEntry.mock.calls[1][2]).toBe(h.persistEntry.mock.calls[0][2]);
    expect(h.entries.size).toBe(1);
    expect(h.text()).toContain('Added');
    expect(h.captured.guard).toMatchObject({ on: false, busy: false });
    expect(h.captured.picker!.disabled).toBe(false);
    // A confirmed log must not stop this food being added to a new meal.
    if (tab === 'saved') await h.tab('recent');
    await h.click('Build a meal');
    expect(h.captured.pressables['Add Milk'].disabled).not.toBe(true);
    await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
    expect(h.text()).toContain('1 ingredient');
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
  });
});


describe('quick add: each food to the meal it went to', () => {
  const lunch: NutritionGroup = { id: 'lunch', user_id: 'user-a', date: '2026-11-03', kind: 'meal', label: 'lunch', sort_order: 1 };
  type Harness = ReturnType<typeof loggerHarness>;
  /** Changes the destination from the line under the title: 0 is No meal, then the day's meals. */
  const sendTo = async (h: Harness, line: string, index: number) => {
    await h.press(`${line}. Change`);
    await act(async () => { await h.captured.choices!.callback(index); });
  };

  it('ticks a food for the meal it went to only, and adds it to another meal as its own entry', async () => {
    const h = loggerHarness({ realLists: true, dayGroups: [lunch] });
    await h.render();
    await h.press('Add Milk');
    expect(h.captured.pressables['Milk added. Take it out']).toBeDefined();
    await sendTo(h, 'Adds to today', 1);
    expect(h.text()).toContain('Adds to Lunch');
    expect(h.text()).not.toContain('Added');
    expect(h.captured.pressables['Milk added. Take it out']).toBeUndefined();
    expect(h.captured.pressables['Add Milk'].disabled).not.toBe(true);
    await h.press('Add Milk');
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
    const [first, second] = h.persistEntry.mock.calls;
    expect(first[0]).toMatchObject({ group_id: null });
    expect(second[0]).toMatchObject({ group_id: 'lunch' });
    expect(second[2]).not.toBe(first[2]);
    expect(h.entries.size).toBe(2);
    // Back where it first went: still done, and it can't go there twice.
    await sendTo(h, 'Adds to Lunch', 0);
    expect(h.captured.pressables['Milk added. Take it out']).toBeDefined();
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
  });

  it('takes a quick add back out with a tap on its tick, and the + returns', async () => {
    const h = loggerHarness({ realLists: true });
    await h.render();
    await h.press('Add Milk');
    const written = h.persistEntry.mock.calls[0][2];
    await h.press('Milk added. Take it out');
    const fuel = (h.imports['~/lib/fuel'] as { useFuelStore: { getState: () => { deleteEntry: ReturnType<typeof vi.fn> } } }).useFuelStore.getState();
    // The entry the + wrote, by the id it wrote under.
    expect(written).toBeTruthy();
    expect(fuel.deleteEntry).toHaveBeenCalledWith(written);
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.persistEntry).toHaveBeenCalledTimes(1);
  });

  /** The food row's VoiceOver actions (its hold menu's and swipe's), and a way to run one. */
  const rowActions = (h: Harness, food: string) => {
    const [, row] = savedRow(h, food);
    const actions = row.accessibilityActions ?? [];
    return {
      labels: actions.map((action) => action.label),
      run: (label: string) => {
        const action = actions.find((candidate) => candidate.label === label)!;
        return act(async () => { row.onAccessibilityAction!({ nativeEvent: { actionName: action.name } }); });
      },
    };
  };
  const deleteEntryOf = (h: Harness) =>
    (h.imports['~/lib/fuel'] as { useFuelStore: { getState: () => { deleteEntry: ReturnType<typeof vi.fn> } } }).useFuelStore.getState().deleteEntry;

  it.each([['recent', 'Log 240 ml now'], ['saved', 'Log one serving now']])('offers %s’s Log only until the food is added, then Take it out, and Log never removes it', async (tab, log) => {
    const h = loggerHarness({ realLists: true, rowActions: true });
    await h.render();
    if (tab === 'saved') await h.tab(tab);
    const before = rowActions(h, 'Milk');
    expect(before.labels).toContain(log);
    expect(before.labels).not.toContain('Take it out');
    await before.run(log);
    expect(h.persistEntry).toHaveBeenCalledOnce();
    const written = h.persistEntry.mock.calls[0][2];

    const added = rowActions(h, 'Milk');
    expect(added.labels).not.toContain(log);
    expect(added.labels).toContain('Take it out');
    // A Log from a menu drawn before the add (still open) logs nothing and removes nothing.
    await before.run(log);
    expect(deleteEntryOf(h)).not.toHaveBeenCalled();
    expect(h.persistEntry).toHaveBeenCalledOnce();
    expect(h.text()).toContain('Added');

    await added.run('Take it out');
    expect(deleteEntryOf(h)).toHaveBeenCalledWith(written);
    expect(rowActions(h, 'Milk').labels).toContain(log);
    expect(h.captured.pressables['Add Milk']).toBeDefined();
  });

  it('logs nothing while a removal is on its way, so its answer can’t clear a new entry’s tick', async () => {
    const h = loggerHarness({ realLists: true, rowActions: true });
    await h.render();
    const removal = deferred<boolean>();
    deleteEntryOf(h).mockImplementationOnce(() => removal.promise);
    const log = rowActions(h, 'Milk');
    await h.press('Add Milk');
    await act(async () => { h.captured.pressables['Milk added. Take it out'].onPress!(); });
    expect(deleteEntryOf(h)).toHaveBeenCalledOnce();

    // A Log from an older menu writes nothing meanwhile, and the menu offers neither Log nor Take it out.
    await log.run('Log 240 ml now');
    expect(h.persistEntry).toHaveBeenCalledOnce();
    const removing = rowActions(h, 'Milk');
    expect(removing.labels).not.toContain('Log 240 ml now');
    expect(removing.labels).not.toContain('Take it out');

    await act(async () => { removal.resolve(true); });
    expect(h.captured.pressables['Add Milk']).toBeDefined();
    expect(h.text()).not.toContain('Added');
    // Logged again afterwards, it is a new entry of its own.
    await h.press('Add Milk');
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
    expect(h.persistEntry.mock.calls[1][2]).not.toBe(h.persistEntry.mock.calls[0][2]);
  });

  it('takes one write for a second tap that lands before the row redraws', async () => {
    const h = loggerHarness({ realLists: true });
    const response = deferred<void>();
    h.persistEntry.mockImplementationOnce(async (payload, _editingId, retryId) => {
      h.entries.set(retryId!, payload);
      await response.promise;
    });
    await h.render();
    const plus = h.captured.pressables['Add Milk'];
    await act(async () => { plus.onPress!(); plus.onPress!(); });
    await h.flush();
    expect(h.persistEntry).toHaveBeenCalledOnce();
    await act(async () => { response.resolve(); });
    expect(h.text()).toContain('Added');
    expect(h.entries.size).toBe(1);
  });

  it('says only what is known after a failed add, and retries it as the entry it first sent', async () => {
    const h = loggerHarness({ realLists: true, dayGroups: [lunch] });
    h.persistEntry.mockImplementationOnce(async () => { throw new Error('response lost'); });
    await h.render();
    await h.press('Add Milk');
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
    expect(h.text()).not.toContain('Not saved');
    expect(h.captured.pressables["Milk, Couldn't confirm. Use Add to try again., 120 kcal"]).toBeDefined();
    expect(h.announce).toHaveBeenCalledWith("Couldn't confirm Milk");
    // The way out says the same: it may be logged, and + tries again.
    expect(h.captured.guard).toMatchObject({
      on: true,
      message: { title: 'Leave without confirming?', message: "A food couldn't be confirmed and may already be in your log. Tap its + to try again." },
    });
    // Another meal is a new add; the unconfirmed one waits under its own.
    await sendTo(h, 'Adds to today', 1);
    expect(h.text()).not.toContain("Couldn't confirm");
    expect(h.captured.guard!.on).toBe(true);
    await sendTo(h, 'Adds to Lunch', 0);
    expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
    // A time changed since doesn't move the entry the retry confirms.
    const sheet = () => h.captured.context as unknown as { when: { date: Date; time: string; groupId: string | null }; setWhen: (when: object) => void };
    await act(async () => { sheet().setWhen({ ...sheet().when, time: '12:30' }); });
    await h.press('Add Milk');
    expect(h.persistEntry).toHaveBeenCalledTimes(2);
    const [first, retry] = h.persistEntry.mock.calls;
    expect(retry[2]).toBe(first[2]);
    expect(retry[0]).toEqual(first[0]);
    expect(h.entries.size).toBe(1);
    expect(h.text()).toContain('Added');
    expect(h.captured.guard!.on).toBe(false);
  });
});

describe('Log food lists: one header each, no column label', () => {
  it('labels no kcal column over Recent', async () => {
    const h = loggerHarness({ realLists: true });
    await h.render();
    expect(h.text()).toContain('Milk');
    expect(h.text()).toContain('120');
    expect(h.text()).not.toContain('kcal');
  });

  it('gives Saved no Edit mode: the list, then New saved meal', async () => {
    const h = loggerHarness({ realLists: true });
    await h.render();
    await h.tab('saved');
    expect(h.text()).toContain('Protein shake');
    expect(h.text()).toContain('Milk');
    for (const name of ['Edit', 'Done', 'New', 'Delete Milk', 'Delete Protein shake']) expect(h.captured.pressables[name]).toBeUndefined();
    expect(h.text()).not.toContain('Edit');
    expect(h.captured.buttons['New saved meal']).toBeDefined();
    // a tap on a meal opens it to log, never to edit
    await act(async () => { savedRow(h, 'Milk')[1].onPress!(); });
    expect(h.captured.foodReview?.food.id).toBe(savedMilk.id);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('still offers each saved meal’s Edit and Delete to VoiceOver, as its swipe and hold do', async () => {
    const h = loggerHarness({ realLists: true, rowActions: true });
    await h.render();
    await h.tab('saved');
    for (const meal of ['Milk', 'Protein shake']) {
      const labels = (savedRow(h, meal)[1].accessibilityActions ?? []).map((action) => action.label);
      // the hold menu's items, and the swipe's Edit (its Delete is the menu's)
      expect(labels).toEqual(expect.arrayContaining(['Review and log', 'Edit saved meal', 'Delete', 'Edit']));
      expect(labels.filter((label) => label === 'Delete')).toHaveLength(1);
    }
    const act11y = (meal: string, label: string) => {
      const [, row] = savedRow(h, meal);
      const action = row.accessibilityActions!.find((candidate) => candidate.label === label)!;
      return act(async () => { row.onAccessibilityAction!({ nativeEvent: { actionName: action.name } }); });
    };
    // Edit opens the saved food's own editor; a built meal opens in its builder
    await act11y('Milk', 'Edit');
    expect(h.push).toHaveBeenCalledWith({ pathname: '/saved-meal', params: { id: savedMilk.id } });
    await act11y('Milk', 'Edit saved meal');
    expect(h.push).toHaveBeenCalledTimes(2);
    // Delete takes the meal out at once, as a swipe does
    await act11y('Milk', 'Delete');
    await h.flush();
    expect(h.retire).toHaveBeenCalledWith('user-a', savedMilk.id);
    expect(h.alert).not.toHaveBeenCalled();
    expect(savedRow(h, 'Milk', false)).toBeUndefined();
    await act11y('Protein shake', 'Edit');
    expect(h.text()).toContain('Edit saved meal');
  });
});

/** A saved meal's row as VoiceOver names it ("Milk, 240 ml · 8 g protein, 120 kcal"). */
function savedRow(h: ReturnType<typeof loggerHarness>, meal: string, present = true): [string, Press] {
  const found = Object.entries(h.captured.pressables).find(([name]) => name.startsWith(`${meal}, `));
  if (present) expect(found).toBeDefined();
  return found!;
}

describe('Log food: the pinned head', () => {
  /** The scroll view's rendered children (empty ones dropped), and the one stickyHeaderIndices={[0]} pins. */
  const head = (h: ReturnType<typeof loggerHarness>) => {
    const scroll = h.captured.scroll!;
    expect(scroll.stickyHeaderIndices).toEqual([0]);
    const host = h.container()!;
    const child0 = host.querySelector('[data-scroll-child="0"]');
    const child1 = host.querySelector('[data-scroll-child="1"]');
    const parts = (node: Element | null) => ({
      search: Boolean(node?.querySelector('[data-part="search"]')),
      segments: Boolean(node?.querySelector('[data-part="segments"]')),
      methods: Boolean(node?.querySelector('[data-part="methods"]')),
      reviewMeal: Boolean(node?.querySelector('[data-part="capsule"][data-title="Review meal"]')),
    });
    return { pinned: parts(child0), title: child0?.textContent ?? '', next: parts(child1) };
  };

  it('pins the title, Search foods, Recent | Saved and the entry methods at the standard sizes', async () => {
    const h = loggerHarness();
    await h.render();
    const { pinned, title, next } = head(h);
    expect(title).toContain('Log food');
    expect(title).toContain('Adds to today');
    expect(pinned).toEqual({ search: true, segments: true, methods: true, reviewMeal: false });
    expect(next).toEqual({ search: false, segments: false, methods: false, reviewMeal: false });
    await h.click('Build a meal');
    expect(head(h).pinned).toEqual({ search: true, segments: true, methods: true, reviewMeal: true });
  });

  it('leaves room for manual entry above the keyboard on a short phone', async () => {
    const h = loggerHarness({ height: 667 });
    await h.render();
    expect(head(h).pinned.methods).toBe(true);
    await h.tab('manual');
    expect(h.captured.scroll!.bottomOffset).toBe(60);
    expect(h.captured.manual).toBeDefined();
    expect(head(h).pinned).toEqual({ search: true, segments: false, methods: false, reviewMeal: false });
    expect(head(h).next).toEqual({ search: false, segments: true, methods: true, reviewMeal: false });
  });

  it('pins only the title and Search foods at the accessibility sizes; the lists, methods and meal line scroll', async () => {
    const h = loggerHarness({ large: true });
    await h.render();
    const { pinned, title, next } = head(h);
    expect(title).toContain('Log food');
    expect(title).toContain('Adds to today');
    expect(title).not.toContain('Recent');
    expect(pinned).toEqual({ search: true, segments: false, methods: false, reviewMeal: false });
    // right under the pinned head, before the list they open
    expect(next).toEqual({ search: false, segments: true, methods: true, reviewMeal: false });
    // they still work from there
    await h.tab('manual');
    expect(h.captured.manual).toBeDefined();
    await h.tab('recent');
    await h.click('Build a meal');
    expect(head(h).pinned).toEqual({ search: true, segments: false, methods: false, reviewMeal: false });
    expect(head(h).next).toEqual({ search: false, segments: true, methods: true, reviewMeal: true });
    // while searching only the field shows, still pinned, with the meal line under it
    await h.search('milk');
    expect(head(h).pinned).toEqual({ search: true, segments: false, methods: false, reviewMeal: false });
    expect(head(h).next).toEqual({ search: false, segments: false, methods: false, reviewMeal: true });
  });

  it('adds no unpinned head at the accessibility sizes when nothing goes in it', async () => {
    const h = loggerHarness({ large: true });
    await h.render();
    await h.search('milk');
    const host = h.container()!;
    expect(Boolean(host.querySelector('[data-scroll-child="0"] [data-part="search"]'))).toBe(true);
    // the results come straight after the pinned head
    expect(Boolean(host.querySelector('[data-scroll-child="1"] [data-part="searchTab"]'))).toBe(true);
  });
});


describe('food writes invalidate old reminder totals', () => {
  it.each(['log', 'edit', 'quick-add', 'built meal'])('keeps %s successful but blocks stale reminders when its refresh fails', async (path) => {
    const real = nativeFuelStore('user-a');
    real.read.mockResolvedValue({ data: [{ ...loggedMilk, user_id: 'user-a', food_id: loggedMilk.food.id }], error: null });
    await real.useFuelStore.getState().loadToday('2026-11-03');
    expect(real.useFuelStore.getState().totalsNeedRefresh).toBe(false);
    real.read.mockResolvedValue({ data: null, error: new Error('offline') });
    const h = loggerHarness({ editing: path === 'edit', realLists: path === 'quick-add', fuelActions: real.useFuelStore.getState() });
    await h.render();
    if (path === 'quick-add') {
      await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
      expect(h.persistEntry).toHaveBeenCalledOnce();
      expect(h.text()).toContain('Added');
    } else if (path === 'built meal') {
      await h.click('Build a meal');
      await act(async () => { h.captured.context!.addIngredients([composition.createMealIngredient(milk, 1)]); });
      await h.click('Review meal');
      await act(async () => { h.captured.review!.update({ name: 'Milk meal' }); });
      await h.click('Log meal');
      expect(h.saveMeal).toHaveBeenCalledOnce();
      expect(h.back).toHaveBeenCalledOnce();
    } else {
      if (path === 'log') await h.tab('manual');
      if (path === 'edit') await h.changeFood();
      await act(async () => { h.captured.fields.Name.onChangeText('Milk'); });
      await h.click(path === 'edit' ? 'Save changes' : 'Log entry');
      expect(h.saveFood).toHaveBeenCalledOnce();
      expect(h.back).toHaveBeenCalledOnce();
    }
    expect(real.useFuelStore.getState().totalsNeedRefresh).toBe(true);
    expect(real.useFuelStore.getState().todayTotals.calories).toBeGreaterThan(0);
  });
});

describe('auto-slotting by time of day, quick-add group readiness, and late-night yesterday', () => {
  it('re-slots the meal as WhenBlock time changes, then stops once a meal is chosen manually', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T09:15:00'));
    const h = loggerHarness({ realClock: true, realWhen: true });
    await h.render();
    await h.tab('manual');
    expect(h.captured.context!.when).toMatchObject({ time: '09:15', groupId: '2026-11-28:breakfast' });
    expect(h.text()).toContain('Adds to Breakfast');

    // Time moves into Lunch, Dinner, and small hours (No meal).
    await act(async () => { h.captured.pickers.Time.onChange(new Date('2026-11-28T13:20:00')); });
    expect(h.captured.context!.when).toMatchObject({ time: '13:20', groupId: '2026-11-28:lunch' });
    expect(h.text()).toContain('Adds to Lunch');

    await act(async () => { h.captured.pickers.Time.onChange(new Date('2026-11-28T22:30:00')); });
    expect(h.captured.context!.when).toMatchObject({ time: '22:30', groupId: '2026-11-28:dinner' });
    expect(h.text()).toContain('Adds to Dinner');

    await act(async () => { h.captured.pickers.Time.onChange(new Date('2026-11-28T01:45:00')); });
    expect(h.captured.context!.when).toMatchObject({ time: '01:45', groupId: null });
    expect(h.text()).toContain('Adds to today');

    // Manually picking Breakfast locks the destination across later time changes.
    await h.press('Adds to today. Change');
    await act(async () => { await h.captured.choices!.callback(1); });
    expect(h.captured.context!.when.groupId).toBe('2026-11-28:breakfast');
    await act(async () => { h.captured.pickers.Time.onChange(new Date('2026-11-28T19:00:00')); });
    expect(h.captured.context!.when).toMatchObject({ time: '19:00', groupId: '2026-11-28:breakfast' });
  });

  it('keeps the meal fixed when opened from a specific meal button or editing an entry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T09:15:00'));
    const fromMeal = loggerHarness({ realClock: true, realWhen: true, params: { group: '2026-11-28:breakfast' } });
    await fromMeal.render();
    await fromMeal.tab('manual');
    await act(async () => { fromMeal.captured.pickers.Time.onChange(new Date('2026-11-28T18:30:00')); });
    expect(fromMeal.captured.context!.when).toMatchObject({ time: '18:30', groupId: '2026-11-28:breakfast' });

    const edit = loggerHarness({
      editing: true,
      entry: { ...loggedMilk, date: '2026-11-28', logged_at: '2026-11-28T09:00:00', group_id: '2026-11-28:breakfast' },
      realClock: true,
      realWhen: true,
      realReview: true,
    });
    await edit.render();
    await act(async () => { edit.captured.pickers.Time.onChange(new Date('2026-11-28T18:30:00')); });
    expect(edit.captured.context!.when).toMatchObject({ time: '18:30', groupId: '2026-11-28:breakfast' });
  });

  it('re-slots a past day once a time is chosen in WhenBlock, and autofills the live clock on yesterday during 00:00–03:59', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 1:35 AM on Nov 28: yesterday (Nov 27) autofills 01:35 in No meal; scrolling to 21:30 slots into Dinner.
    vi.setSystemTime(new Date('2026-11-28T01:35:00'));
    const yesterday = loggerHarness({ realClock: true, realWhen: true, params: { day: '2026-11-27' } });
    await yesterday.render();
    await yesterday.tab('manual');
    expect(yesterday.captured.context!.when).toMatchObject({ time: '01:35', groupId: null });
    await act(async () => { yesterday.captured.pickers.Time.onChange(new Date('2026-11-27T21:30:00')); });
    expect(yesterday.captured.context!.when).toMatchObject({ time: '21:30', groupId: '2026-11-27:dinner' });

    // Opening a saved composed meal on yesterday at 1:35 AM also autofills 01:35 and re-slots as Time changes.
    await yesterday.tab('recent');
    await act(async () => { yesterday.captured.context!.composeMeal(recipe); });
    expect(yesterday.captured.review!.draft).toMatchObject({ date: '2026-11-27', time: '01:35', groupId: null });
    await act(async () => { yesterday.captured.pickers.Time.onChange(new Date('2026-11-27T12:15:00')); });
    expect(yesterday.captured.review!.draft).toMatchObject({ time: '12:15', groupId: '2026-11-27:lunch' });
    // Manually choosing No meal in MealReview stops further auto-slotting.
    await yesterday.click('Add to');
    await act(async () => { await yesterday.captured.choices!.callback(0); });
    expect(yesterday.captured.review!.draft.groupId).toBeNull();
    await act(async () => { yesterday.captured.pickers.Time.onChange(new Date('2026-11-27T19:00:00')); });
    expect(yesterday.captured.review!.draft).toMatchObject({ time: '19:00', groupId: null });

    // Two days ago at 1:35 AM still defaults to midnight (00:00).
    const older = loggerHarness({ realClock: true, realWhen: true, params: { day: '2026-11-26' } });
    await older.render();
    await older.tab('manual');
    expect(older.captured.context!.when).toMatchObject({ time: '00:00', groupId: null });

    // Yesterday at 4:00 AM (after small hours) also defaults to midnight (00:00).
    vi.setSystemTime(new Date('2026-11-28T04:00:00'));
    const morningYesterday = loggerHarness({ realClock: true, realWhen: true, params: { day: '2026-11-27' } });
    await morningYesterday.render();
    await morningYesterday.tab('manual');
    expect(morningYesterday.captured.context!.when).toMatchObject({ time: '00:00', groupId: null });
  });

  it('waits for day groups to finish loading before quick-adding via +, landing in the auto-slotted meal', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-28T12:30:00'));
    const loadGroups = deferred<NutritionGroup[]>();
    const h = loggerHarness({
      realClock: true,
      realLists: true,
      readDayGroups: () => loadGroups.promise,
    });
    await h.render();
    // Tap + twice before loadDayGroups resolves: nothing writes yet and the duplicate tap is ignored.
    await act(async () => {
      void h.captured.pressables['Add Milk'].onPress!();
      void h.captured.pressables['Add Milk'].onPress!();
    });
    expect(h.persistEntry).not.toHaveBeenCalled();

    const groups: NutritionGroup[] = [
      { id: '2026-11-28:breakfast', user_id: 'user-a', date: '2026-11-28', kind: 'meal', label: 'breakfast', sort_order: 0 },
      { id: '2026-11-28:lunch', user_id: 'user-a', date: '2026-11-28', kind: 'meal', label: 'lunch', sort_order: 1 },
      { id: '2026-11-28:dinner', user_id: 'user-a', date: '2026-11-28', kind: 'meal', label: 'dinner', sort_order: 2 },
    ];
    await act(async () => { loadGroups.resolve(groups); });
    await h.flush();

    expect(h.persistEntry).toHaveBeenCalledTimes(1);
    expect(h.persistEntry.mock.calls[0][0]).toMatchObject({ date: '2026-11-28', group_id: '2026-11-28:lunch', meal_type: 'lunch' });
    // Tick stays on Lunch once the sheet updates to Lunch, and tapping it takes the entry back out.
    expect(h.text()).toContain('Adds to Lunch');
    expect(h.captured.pressables['Milk added. Take it out']).toBeDefined();
  });

  describe('when the day’s meals can’t be read', () => {
    const lunchtime: NutritionGroup[] = (['breakfast', 'lunch', 'dinner'] as const).map((label, sort_order) => (
      { id: `2026-11-28:${label}`, user_id: 'user-a', date: '2026-11-28', kind: 'meal', label, sort_order }
    ));
    const intoLunch = { date: '2026-11-28', group_id: '2026-11-28:lunch', meal_type: 'lunch' };
    /** Log food at lunchtime, opened with no signal. */
    async function openOffline(real: Parameters<typeof loggerHarness>[0] = {}) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-28T12:30:00'));
      const readDayGroups = vi.fn<() => Promise<NutritionGroup[] | null>>(async () => null);
      const h = loggerHarness({ realClock: true, realLists: true, ...real, readDayGroups });
      await h.render();
      return { h, readDayGroups };
    }

    it('reads them again once the signal is back, and picks the meal', async () => {
      const { h, readDayGroups } = await openOffline();
      expect(h.text()).not.toContain('Adds to Lunch');
      readDayGroups.mockImplementation(async () => lunchtime);
      await signalReturns();
      await h.flush();
      expect(h.text()).toContain('Adds to Lunch');
      await h.press('Add Milk');
      expect(readDayGroups).toHaveBeenCalledTimes(2);
      expect(h.persistEntry.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining(intoLunch)]);
      await signalReturns();
      expect(readDayGroups).toHaveBeenCalledTimes(2);
    });

    it('reads them before a + logs, and logs nothing without them', async () => {
      const { h, readDayGroups } = await openOffline();
      await h.press('Add Milk');
      await h.flush();
      expect(readDayGroups).toHaveBeenCalledTimes(2);
      expect(h.persistEntry).not.toHaveBeenCalled();
      expect(h.text()).toContain('Not logged. Tap + to try again.');
      readDayGroups.mockImplementation(async () => lunchtime);
      await h.press('Add Milk');
      await h.flush();
      expect(h.persistEntry.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining(intoLunch)]);
      expect(h.text()).toContain('Adds to Lunch');
      expect(h.text()).not.toContain('Not logged.');
      expect(h.captured.guard!.on).toBe(false);
    });

    it('still says a food was not logged once the signal is back and the meal is known', async () => {
      const { h, readDayGroups } = await openOffline();
      await h.press('Add Milk');
      await h.flush();
      readDayGroups.mockImplementation(async () => lunchtime);
      await signalReturns();
      await h.flush();
      expect(h.text()).toContain('Adds to Lunch');
      expect(h.text()).toContain('Not logged. Tap + to try again.');
      expect(h.captured.guard).toMatchObject({ on: true, message: { title: 'Leave without logging?' } });
      await h.press('Add Milk');
      expect(h.persistEntry.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining(intoLunch)]);
      expect(h.text()).toContain('Added');
      expect(h.captured.guard!.on).toBe(false);
    });

    it('takes only a food that was not sent along to another meal', async () => {
      const { h, readDayGroups } = await openOffline();
      const pick = async (groupId: string) => {
        const sheet = h.captured.context as unknown as { when: object; setWhen: (when: object) => void };
        await act(async () => { sheet.setWhen({ ...sheet.when, groupId }); });
      };
      await h.press('Add Milk');
      await h.flush();
      await pick('2026-11-28:dinner');
      expect(h.text()).toContain('Not logged. Tap + to try again.');
      readDayGroups.mockImplementation(async () => lunchtime);
      h.persistEntry.mockRejectedValueOnce(new Error('Network request failed'));
      await h.press('Add Milk');
      await h.flush();
      expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
      await pick('2026-11-28:breakfast');
      expect(h.text()).not.toContain('Tap + to try again.');
      expect(h.captured.guard).toMatchObject({ on: true, message: { title: 'Leave without confirming?' } });
    });

    it('keeps a food that was sent and may be in the log as it was, when the meals arrive', async () => {
      const { h, readDayGroups } = await openOffline();
      readDayGroups.mockImplementation(async () => lunchtime);
      h.persistEntry.mockRejectedValueOnce(new Error('Network request failed'));
      await h.press('Add Milk');
      await h.flush();
      const unconfirmed = () => {
        expect(h.text()).toContain("Couldn't confirm. Tap + to try again.");
        expect(h.captured.guard).toMatchObject({ on: true, message: { title: 'Leave without confirming?' } });
      };
      unconfirmed();
      await signalReturns();
      await h.flush();
      unconfirmed();
      await h.press('Add Milk');
      const [first, again] = h.persistEntry.mock.calls;
      expect(again.slice(0, 3)).toEqual(first.slice(0, 3));
      expect(h.captured.guard!.on).toBe(false);
    });

    it('logs a + that waits for the meals where the person says meanwhile', async () => {
      const { h, readDayGroups } = await openOffline();
      const reading = deferred<NutritionGroup[] | null>();
      readDayGroups.mockImplementation(() => reading.promise);
      await h.press('Add Milk');
      const sheet = h.captured.context as unknown as { when: object; setWhen: (when: object) => void };
      await act(async () => { sheet.setWhen({ ...sheet.when, groupId: null }); });
      await act(async () => { reading.resolve(null); });
      await h.flush();
      expect(h.persistEntry.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining({ group_id: null })]);
      expect(h.text()).toContain('Added');
    });

    describe('and one of the main buttons logs', () => {
      const oats = { key: 'oats', name: 'Oats', quantity: 1, unit: 'cup', basisQuantity: 1, calories: 300, protein: 10, carbs: 50, fat: 5, evidence: 'estimate' as const, notes: '', sourceIndexes: [], amountConfirmed: true };
      type Logger = Awaited<ReturnType<typeof openOffline>>['h'];

      it.each<[string, Parameters<typeof loggerHarness>[0], string, 'saveFood' | 'saveTogether', (h: Logger) => Promise<void>]>([
        ['a food’s own page', { realReview: true }, 'Log entry', 'saveFood', async (h) => {
          await act(async () => { h.captured.context!.chooseFood(milk); });
        }],
        ['Manual', {}, 'Log entry', 'saveFood', async (h) => {
          await h.tab('manual');
          await act(async () => {
            h.captured.fields.Name.onChangeText('Oats');
            h.captured.fields.Calories.onChangeText('150');
          });
        }],
        ['an estimate', { realAi: true }, 'Log meal', 'saveTogether', async (h) => {
          const result = { provider: 'gemini', summary: 'Oats', clarification: null, items: [oats], sources: [], originalText: '' } as unknown as foodTrial.FoodTrialResult;
          await act(async () => { h.captured.ai!.setDraft((draft) => ({ ...draft, hint: 'oats', result, items: [oats] })); });
        }],
        ['a photo', { worker: true }, 'Log 1 item', 'saveTogether', async (h) => {
          await h.tab('photo');
          await act(async () => { h.captured.photo!.setDraft((draft) => ({ ...draft, items: [photoItem] })); });
        }],
      ])('reads them first, and logs into the meal, from %s', async (_name, real, button, saved, fill) => {
        const { h, readDayGroups } = await openOffline(real);
        await fill(h);
        readDayGroups.mockImplementation(async () => lunchtime);
        await h.click(button);
        await h.flush();
        const [[sent]] = h[saved].mock.calls as unknown as [[{ when: { groupId: string | null }; groups: NutritionGroup[] }]];
        expect(sent.when.groupId).toBe(intoLunch.group_id);
        expect(sent.groups).toEqual(lunchtime);
      });
    });

    it('logs where the person says, without them', async () => {
      const { h } = await openOffline();
      const sheet = h.captured.context as unknown as { when: object; setWhen: (when: object) => void };
      await act(async () => { sheet.setWhen({ ...sheet.when, groupId: null }); });
      await h.press('Add Milk');
      expect(h.persistEntry.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining({ group_id: null })]);
    });
  });

  it('keeps search indexing out of the opening transition and cancels idle work on unmount', async () => {
    const idleTasks: Array<{ id: number; run: () => void }> = [];
    const requestIdle = vi.fn((callback: () => void) => {
      const id = idleTasks.length + 1;
      idleTasks.push({ id, run: callback });
      return id;
    });
    const cancelIdle = vi.fn();
    vi.stubGlobal('requestIdleCallback', requestIdle);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);

    const h = loggerHarness();
    await h.render();
    expect(requestIdle).not.toHaveBeenCalled();
    await h.appear();
    expect(requestIdle).toHaveBeenCalledTimes(1);
    expect(h.prepareGenericFoods).not.toHaveBeenCalled();

    // Once the idle callback fires, prepareGenericFoods runs off the opening frame.
    idleTasks[0].run();
    expect(h.prepareGenericFoods).toHaveBeenCalledTimes(1);

    // Unmounting cancels the scheduled idle handle cleanly.
    await h.close();
    expect(cancelIdle).toHaveBeenCalledWith(1);
  });
});

describe('Log food P2 decomposition: render isolation, lazy PhotoTab, and React Compiler', () => {
  it('never requires or mounts early-access PhotoTab in default Gemini mode, and compiles cleanly with React Compiler', { timeout: 15_000 }, async () => {
    // Omitting ~/fuel/PhotoTab proves neither log-food.tsx nor AiTab.tsx ever requires it in Gemini mode.
    const h = loggerHarness({ realAi: true, realLists: true, compile: true, omitPhotoTab: true });
    await h.render();
    expect(h.text()).toContain('Log food');
    expect(h.text()).toContain('Milk');
    await h.press('Add Milk');
    expect(h.persistEntry).toHaveBeenCalledOnce();
    expect(h.text()).toContain('Added');
  });

  it('isolates quick-add state updates to the tapped row without re-rendering sibling rows, header, or hidden AiTab', { timeout: 15_000 }, async () => {
    const oats: Food = {
      ...milk,
      id: 'oats',
      name: 'Oats',
      calories: 150,
      protein: 5,
      carbs: 27,
      fat: 3,
      serving_size: 40,
      serving_unit: 'g',
    };
    const loggedOats = { ...loggedMilk, id: 'log-oats', food_id: oats.id, food: oats };
    const readRecent = vi.fn<typeof recentFoods.loadRecentLogs>().mockResolvedValue({ logs: [loggedMilk, loggedOats], error: null });

    let milkRowRenders = 0;
    let oatsRowRenders = 0;
    let aiTabRenders = 0;
    let headerTitleRenders = 0;

    const h = loggerHarness({ realLists: true, readRecent, compile: true });
    // Instrument PickerFoodRow, AiTab, and BlancText headline renders cleanly without breaking behavior.
    const rawLists = h.imports['~/fuel/FoodLists'] as NativeModule & { PickerFoodRow: ComponentType<{ food: Food }> };
    const OrigPickerFoodRow = rawLists.PickerFoodRow;
    const SpiedPickerFoodRow = (props: { food: Food }) => {
      if (props.food.id === milk.id) milkRowRenders += 1;
      if (props.food.id === oats.id) oatsRowRenders += 1;
      return createElement(OrigPickerFoodRow, props);
    };
    const listImports: Record<string, unknown> = {
      ...h.imports,
      '@/lib/foodUnits': foodUnits,
      '@/lib/genericFoods': { prepareGenericFoods: h.prepareGenericFoods, searchGenericFoods: () => [] },
      '@/lib/nutritionLedger': nutritionLedger,
      '@/lib/saveNutritionEntry': saveNutrition,
      '@/lib/usdaClient': {},
      '~/lib/foodLogger': {
        ...(h.imports['~/lib/foodLogger'] as NativeModule),
        saveFoodEntry: loadNativeModule<NativeModule>('lib/foodLogger.ts', {
          ...h.imports,
          '@/lib/saveNutritionEntry': { ...saveNutrition, persistNutritionEntry: h.persistEntry },
          '@/lib/supabase': {},
        }).saveFoodEntry,
      },
    };
    listImports['./useQuickAdd'] = loadNativeModule<NativeModule>('fuel/useQuickAdd.ts', listImports, { compile: true });
    const spiedLists = { ...rawLists, PickerFoodRow: SpiedPickerFoodRow };
    h.imports['~/fuel/FoodLists'] = spiedLists;
    h.imports['~/fuel/RecentTab'] = loadNativeModule('fuel/RecentTab.tsx', {
      ...listImports,
      './FoodLists': spiedLists,
      '@/lib/recentFoods': recentFoods,
      './recent': {
        useRecentLogs: () => ({ logs: [loggedMilk, loggedOats], failed: false, version: 0, settle: noop, retry: noop }),
        useHiddenRecentFoods: () => ({ hidden: {}, hide: noop }),
      },
    }, { compile: true });

    // Install spies BEFORE loading AiTab so AiTab and LoggerSession both receive the spied Section / BlancText.
    const OrigBlancText = (h.imports['~/components/BlancText'] as { BlancText: ComponentType<PropsWithChildren<{ variant?: string }>> }).BlancText;
    h.imports['~/components/BlancText'] = {
      ...(h.imports['~/components/BlancText'] as NativeModule),
      BlancText: (props: PropsWithChildren<{ variant?: string }>) => {
        if (props.variant === 'headline' && props.children === 'Log food') headerTitleRenders += 1;
        return createElement(OrigBlancText, props);
      },
    };
    h.imports['~/components/Section'] = {
      Section: (props: SectionProps) => {
        if (props.title === 'Your meal') aiTabRenders += 1;
        h.captured.sections[props.title] = props;
        return Wrap(props);
      },
    };

    const realAiModule = loadNativeModule<NativeModule>('fuel/AiTab.tsx', {
      ...h.imports,
      '@/lib/appVisibility': { isAppVisible: () => true, onAppVisible: () => noop },
      '@/lib/foodAnalysisActivitySync': {
        foodAnalysisMealLabel: () => 'Your meal',
        foodAnalysisRunningPayload: () => ({ phase: 'running', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisReadyPayload: () => ({ phase: 'ready', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisClarifyPayload: () => ({ phase: 'clarify', title: '', detail: '', startedAtEpochMs: 0 }),
        foodAnalysisFailedPayload: () => ({ phase: 'failed', title: '', detail: '', startedAtEpochMs: 0 }),
      },
      '~/lib/foodAnalysisActivity': {
        syncFoodAnalysisActivity: noop,
        endFoodAnalysisActivity: noop,
        startFoodAnalysisBackgroundTask: () => ({ isExpired: () => false, wasBackgrounded: () => false, end: noop }),
        waitForAppForeground: async () => {},
      },
      '@/lib/foodTrial': { ...foodTrial, getFoodAnalysisMode: () => 'gemini' },
      '@/lib/foodTrialReview': foodTrialReview,
      '@/lib/foodTrialUsage': { usageResetLabel: () => 'at 5 PM' },
      '@/lib/keptEstimates': keptEstimates,
      '@/stores/authStore': { useAuthStore: { getState: () => ({ user: { id: 'user-a' } }) } },
      '~/lib/aiConsent': { askAiConsent: async () => true },
      '~/lib/appConfig': { useAiPaused: () => false },
      '@/lib/analysisProgress': analysisProgress,
      './AnalysisProgress': { AnalysisProgress: Empty },
    }, { compile: true });
    h.imports['~/fuel/AiTab'] = realAiModule;

    const Sheet = loadNativeModule<{ default: ComponentType }>('app/log-food.tsx', h.imports, { compile: true }).default;
    const host = document.createElement('div');
    const localRoot = createRoot(host);
    active.push(async () => { await act(async () => { localRoot.unmount(); }); });
    await act(async () => { localRoot.render(createElement(Sheet)); });

    const baselineMilk = milkRowRenders;
    const baselineOats = oatsRowRenders;
    const baselineAi = aiTabRenders;
    const baselineHeader = headerTitleRenders;
    expect(baselineMilk).toBeGreaterThanOrEqual(1);
    expect(baselineOats).toBeGreaterThanOrEqual(1);
    expect(baselineAi).toBeGreaterThanOrEqual(1);
    expect(baselineHeader).toBeGreaterThanOrEqual(1);

    // Tap + on Milk: ONLY Milk row re-renders; sibling Oats row, header title, and hidden AiTab do 0 extra renders!
    const write = deferred<void>();
    h.persistEntry.mockImplementationOnce(async (payload, _editingId, retryId) => {
      h.entries.set(retryId!, payload);
      await write.promise;
    });
    await act(async () => { h.captured.pressables['Add Milk'].onPress!(); });
    expect(milkRowRenders).toBeGreaterThan(baselineMilk);
    expect(oatsRowRenders).toBe(baselineOats);
    expect(headerTitleRenders).toBe(baselineHeader);
    expect(aiTabRenders).toBe(baselineAi);

    await act(async () => { write.resolve(); });
    await h.flush();
    expect(h.captured.pressables['Milk added. Take it out']).toBeDefined();
    expect(oatsRowRenders).toBe(baselineOats);
    expect(headerTitleRenders).toBe(baselineHeader);
    expect(aiTabRenders).toBe(baselineAi);

    // Reloading saved meals or updating destination does NOT re-render hidden AiTab.
    await act(async () => { h.captured.focus?.(); });
    await h.flush();
    expect(aiTabRenders).toBe(baselineAi);
  });
});
