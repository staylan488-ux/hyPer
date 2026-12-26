import { presentChoices } from '~/lib/choices';
import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { disabled, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { format, isSameDay, startOfDay } from 'date-fns';
import { router, useFocusEffect, useLocalSearchParams, useNavigation, type NativeStackNavigationProp } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Alert, Keyboard, Pressable, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { KeyboardAwareScrollView, KeyboardStickyView, type KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { toLocalTimeInput } from '@/lib/foodLoggerUtils';
import { getFoodAnalysisMode } from '@/lib/foodTrial';
import { getCompatibleMeasurementUnits } from '@/lib/foodUnits';
import { warmGenericFoods } from '@/lib/genericFoods';
import {
  clearMealDraft,
  decodeMealComposition,
  expandMealIngredients,
  getMealTotals,
  loadMealDraft,
  mealAmount,
  mealDraftTotals,
  saveMealDraft,
  savedMealParts,
  type MealDraft,
  type MealIngredient,
} from '@/lib/mealComposition';
import { legacyMealTypeForGroup, NO_MEAL, nutritionGroupTitle } from '@/lib/nutritionGroups';
import { readSavedFoodsCache, writeSavedFoodsCache } from '@/lib/savedFoodsCache';
import { mealFromLoggedFoods } from '@/lib/savedMealFromLog';
import { loadSavedMeals } from '@/lib/savedMeals';
import { getSessionUserId } from '@/lib/sessionUser';
import { useAuthStore } from '@/stores/authStore';
import type { Food, NutritionGroup } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { TextAction } from '~/components/DailyPage';
import { GlassField, glassTouchHandlers } from '~/components/GlassField';
import { GlassButton } from '~/components/GlassButton';
import { Label } from '~/components/Label';
import { RollingText } from '~/components/RollingText';
import { Row } from '~/components/Row';
import { dismissOpenSwipeRow } from '~/components/SwipeRow';
import { aiHasDraft, AiTab, aiTakesPhoto, emptyAi, type AiDraft } from '~/fuel/AiTab';
import {
  LoggerProvider,
  takeReview,
  type ChosenMeta,
  type LoggerActionsValue,
  type LoggerDestinationValue,
  type LoggerStateValue,
  type QuickAddDestination,
} from '~/fuel/context';
import { EntryMethods, type EntryMethod } from '~/fuel/EntryMethods';
import { Empty, SavedTab, SearchField, SearchTab } from '~/fuel/FoodLists';
import { FoodReview } from '~/fuel/FoodReview';
import { createManualRetry, emptyManual, manualFromFood, manualHasChanges, ManualTab, type ManualDraft, type ManualPad } from '~/fuel/ManualTab';
import { MealBuilder } from '~/fuel/MealBuilder';
import { MealReview } from '~/fuel/MealReview';
import { foodPickerUp } from '~/fuel/photoPicker';
import type { PhotoDraft } from '~/fuel/PhotoTab';
import {
  beginBusyClaim,
  beginLoggerSession,
  beginReadClaim,
  beginSaveClaim,
  endLoggerSession,
  getLoggerClaims,
  hasQuickAddError,
  isLoggerSaving,
  moveUnsentQuickAdds,
  useLoggerBusy,
  useLoggerSaving,
  useQuickAddHasError,
  useQuickAddOnlyUnsent,
} from '~/fuel/quickAddStore';
import { RecentTab } from '~/fuel/RecentTab';
import { ScanTab } from '~/fuel/ScanTab';
import { announce, useLargeText } from '~/lib/accessibility';
import { adaptive } from '~/lib/adaptive';
import { initialWhen, timeAsDate, usesDayGroups, type When } from '~/lib/foodLogger';
import { formatWhole } from '~/lib/format';
import { groupsForDay, loadDayGroups, suggestedGroup, today, useFuelStore, useTodayKey, usesLiveClockForDay, type FoodLog } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { refusePress } from '~/lib/launch';
import { sheetSnap, snapMealDate, useLaunchStore } from '~/lib/launchActions';
import { holdLogFoodLinks } from '~/lib/launchLink';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { loadYouMeals, useYouMealsStore } from '~/lib/you';
import { useBlanc } from '~/theme/blanc';

type Tab = 'recent' | 'saved' | 'search' | 'scan' | 'manual' | 'photo';
/** Recent and Saved are the segments' lists to pick from; Scan, Manual and Photo/Describe are ways to enter a food. */
type BrowseTab = 'recent' | 'saved';
const isBrowse = (tab: Tab): tab is BrowseTab => tab === 'recent' || tab === 'saved';
/** Search foods takes the sheet over from the field above the segments: neither a segment nor an entry method. */
const isList = (tab: Tab): tab is BrowseTab | 'search' => isBrowse(tab) || tab === 'search';
/** The segmented control's value while an entry method shows: no segment has it, so none is chosen. */
const NO_LIST = 'none';

/** The destination line's reach past its 18-point footnote line: 44 points tall to touch, and 16 more each side. */
const DESTINATION_REACH = { vertical: 13, horizontal: 16 } as const;

/** Fuel's alert for a write that did not go through, as its own report() says it. */
const CHECK_CONNECTION = 'Check your connection and try again.';

/** Leaving a saved meal's review with an ingredient added or removed: only this log's changes go. */
const SAVED_MEAL_STAYS = { title: 'Discard your changes?', message: 'Your saved meal stays as it is.' };
/** A meal's ingredients, to tell whether one was added or removed. */
const mealPartIds = (draft: MealDraft) => draft.ingredients.map((part) => part.id).join('|');
/** A meal's ingredients and amounts, to tell whether it changed. */
const mealPartsKey = (draft: MealDraft) => draft.ingredients.map((part) => `${part.id}:${part.servings}`).join('|');

/**
 * A new entry today goes to the meal that fits the clock; on another day the
 * clock says nothing about the meal, so it starts in no meal.
 * A Snap press supplies the clock and day it actually happened on.
 */
const suggestFor = (selectedKey: string, list: NutritionGroup[], pressedAt: Date | null = null) =>
  (selectedKey === (pressedAt ? format(pressedAt, 'yyyy-MM-dd') : today()) ? suggestedGroup(list, pressedAt ?? undefined)?.id ?? null : null);

/**
 * The meal suggested for `value`: once the time picker was changed, follow the
 * chosen time on the sheet's day; otherwise follow the sheet's initial clock rule.
 */
const suggestForWhen = (selectedKey: string, value: When, list: NutritionGroup[], pressedAt: Date | null, timeEdited: boolean) => {
  if (!usesDayGroups(value, selectedKey)) return null;
  if (timeEdited) return suggestedGroup(list, timeAsDate(value.date, value.time))?.id ?? null;
  return suggestFor(selectedKey, list, pressedAt);
};

/** The same groups as far as the sheet reads them (destination, labels, order). */
const sameGroups = (a: NutritionGroup[], b: NutritionGroup[]) =>
  a.length === b.length &&
  a.every((group, index) => {
    const other = b[index];
    return group.id === other.id && group.date === other.date && group.kind === other.kind && group.label === other.label && group.sort_order === other.sort_order;
  });

/**
 * Schedules off-frame idle work using React Native 0.88's `requestIdleCallback`
 * (React Native removed `InteractionManager` in favor of `requestIdleCallback`),
 * falling back to `setTimeout` when unavailable, and returns a cleanup handle.
 */
function scheduleIdle(work: () => void): () => void {
  if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
    const id = requestIdleCallback(() => work());
    return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(work, 0);
  return () => clearTimeout(timer);
}

/** The same saved foods, field for field, in the same order. */
const sameFoods = (a: Food[], b: Food[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

/** Validates combined meal totals outside the component body so React Compiler compiles addIngredients cleanly. */
function validateMealTotals(ingredients: MealIngredient[]): { ok: true } | { ok: false; failure: unknown; message: string } {
  try {
    getMealTotals(ingredients);
    return { ok: true };
  } catch (failure) {
    return { ok: false, failure, message: failure instanceof Error ? failure.message : 'Could not add ingredient.' };
  }
}

type PhotoTabModule = typeof import('~/fuel/PhotoTab');
let cachedPhotoTabModule: PhotoTabModule | null = null;

/**
 * Loads the early-access worker PhotoTab lazily so default Gemini users never
 * evaluate or mount the 659-line worker UI.
 */
function loadPhotoTabModule(): PhotoTabModule {
  if (!cachedPhotoTabModule) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedPhotoTabModule = require('~/fuel/PhotoTab') as PhotoTabModule;
  }
  return cachedPhotoTabModule;
}

function LazyPhotoTab(props: ComponentProps<PhotoTabModule['PhotoTab']>) {
  const { PhotoTab } = loadPhotoTabModule();
  return <PhotoTab {...props} />;
}

/**
 * Whether a food carries its own serving size or unit (not a plain "1 serving"
 * manual entry), so editing opens FoodReview rather than overwriting its basis in Manual.
 */
function hasOwnServingBasis(food: Food): boolean {
  if (getCompatibleMeasurementUnits(food.serving_unit).length > 1) return true;
  const unit = food.serving_unit?.trim().toLowerCase() ?? '';
  return Boolean((unit && unit !== 'serving') || Number(food.serving_size) !== 1 || food.serving_label?.trim());
}

/**
 * Owns the sheet's day groups, auto-slotted meal destination, and quick-add
 * destination readiness in one consolidated effect with zero dep-less ref mirrors.
 */
function useLoggerDestinationState({
  editing,
  selectedKey,
  groupParam,
  snapAt,
}: {
  editing: FoodLog | null;
  selectedKey: string;
  groupParam: string | null;
  snapAt: Date | null;
}) {
  const [initialGroups] = useState<NutritionGroup[]>(() => useFuelStore.getState().groups.filter((group) => group.date === selectedKey));
  const [groups, setGroupsState] = useState<NutritionGroup[]>(initialGroups);
  const [initialWhenValue] = useState<When>(() =>
    initialWhen(editing, selectedKey, initialGroups, groupParam ?? suggestFor(selectedKey, initialGroups, snapAt), snapAt),
  );
  const [when, setWhenState] = useState<When>(initialWhenValue);
  const [groupLocked, setGroupLocked] = useState(Boolean(editing || groupParam));

  const groupTouched = useRef(Boolean(editing || groupParam));
  const timeTouched = useRef(false);
  const groupsRef = useRef<NutritionGroup[]>(initialGroups);
  const whenRef = useRef<When>(initialWhenValue);
  const dayGroupsSettled = useRef(false);
  const dayGroupsPromise = useRef<Promise<QuickAddDestination> | null>(null);
  const readGroups = useRef<(() => Promise<QuickAddDestination>) | null>(null);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const addingGroup = useRef(false);

  // A + that was not sent waits wherever the food goes now.
  const place = useCallback((next: When) => {
    moveUnsentQuickAdds(whenRef.current, next);
    whenRef.current = next;
    setWhenState(next);
  }, []);

  const setWhen = useCallback(
    (next: When, options?: { keepAutoGroup?: boolean }) => {
      let resolved = next;
      if (options?.keepAutoGroup) {
        if (next.time !== whenRef.current.time) timeTouched.current = true;
        if (!groupTouched.current) {
          const groupId = usesDayGroups(next, selectedKey)
            ? (suggestedGroup(groupsRef.current, timeAsDate(next.date, next.time))?.id ?? null)
            : null;
          resolved = { ...next, groupId };
        }
      } else {
        groupTouched.current = true;
        setGroupLocked(true);
      }
      place(resolved);
    },
    [selectedKey, place],
  );

  // Consolidates initial loadDayGroups and late-arriving Fuel store group updates
  // into a single subscription/effect without re-rendering on unrelated store changes.
  useEffect(() => {
    let current = true;
    dayGroupsSettled.current = false;

    const applyLoaded = (loaded: NutritionGroup[], onlyFillMissing: boolean): QuickAddDestination => {
      if (!sameGroups(groupsRef.current, loaded)) {
        groupsRef.current = loaded;
        setGroupsState(loaded);
      }
      if (groupTouched.current) return { when: whenRef.current, groups: groupsRef.current };
      const nextGroupId = suggestForWhen(selectedKey, whenRef.current, loaded, snapAt, timeTouched.current);
      if (onlyFillMissing && (whenRef.current.groupId || whenRef.current.groupId === nextGroupId)) {
        return { when: whenRef.current, groups: groupsRef.current };
      }
      const nextWhen = whenRef.current.groupId === nextGroupId ? whenRef.current : { ...whenRef.current, groupId: nextGroupId };
      if (nextWhen !== whenRef.current) place(nextWhen);
      return { when: nextWhen, groups: groupsRef.current };
    };

    // Meals that can't be read are not a day without any: the next + reads them
    // again before it logs, and so does the signal's return.
    const read = () => {
      const reading = loadDayGroups(selectedKey)
        .catch(() => null)
        .then((loaded): QuickAddDestination => {
          if (!current) return { when: whenRef.current, groups: groupsRef.current };
          dayGroupsSettled.current = loaded !== null;
          setGroupsFailed(!loaded);
          if (!loaded) {
            dayGroupsPromise.current = null;
            return { when: whenRef.current, groups: groupsRef.current, unread: !groupTouched.current };
          }
          return applyLoaded(loaded, false);
        });
      dayGroupsPromise.current = reading;
      return reading;
    };
    readGroups.current = read;
    void read();

    const unsubscribe =
      typeof useFuelStore.subscribe === 'function'
        ? useFuelStore.subscribe((state, previous) => {
            if (!current || state.groups === previous.groups) return;
            const fromStore = groupsForDay(selectedKey);
            if (fromStore.length > 0) applyLoaded(fromStore, true);
          })
        : undefined;

    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [selectedKey, snapAt, place]);
  useRetryWhenBack(groupsFailed, () => dayGroupsPromise.current ?? readGroups.current?.());

  const getDestination = useCallback((): QuickAddDestination => ({ when: whenRef.current, groups: groupsRef.current }), []);

  const resolveQuickAddDestination = useCallback((): QuickAddDestination | Promise<QuickAddDestination> => {
    const currentWhen = whenRef.current;
    const currentGroups = groupsRef.current;
    if (groupTouched.current || !usesDayGroups(currentWhen, selectedKey) || dayGroupsSettled.current) {
      return { when: currentWhen, groups: currentGroups };
    }
    return dayGroupsPromise.current ?? readGroups.current?.() ?? { when: currentWhen, groups: currentGroups };
  }, [selectedKey]);

  const resetWhenForSnap = useCallback(
    (at: Date) => {
      timeTouched.current = false;
      const next = initialWhen(null, selectedKey, groupsRef.current, suggestFor(selectedKey, groupsRef.current, at), at);
      place(next);
    },
    [selectedKey, place],
  );

  // A new meal or snack, made as Fuel makes one, becomes the destination,
  // unless another meal or day was chosen while it was made.
  const addDestination = useCallback(
    async (kind: 'meal' | 'snack') => {
      if (addingGroup.current) return;
      addingGroup.current = true;
      // Chosen by the person: the day's meals arriving meanwhile pick nothing.
      groupTouched.current = true;
      setGroupLocked(true);
      const before = whenRef.current;
      const created = await useFuelStore.getState().addGroup(kind).catch(() => null);
      addingGroup.current = false;
      if (!created) {
        haptics.error();
        Alert.alert('Not added', CHECK_CONNECTION);
        return;
      }
      haptics.success();
      const list = groupsForDay(selectedKey);
      groupsRef.current = list;
      setGroupsState(list);
      const now = whenRef.current;
      if (created.date !== selectedKey || now.groupId !== before.groupId || format(now.date, 'yyyy-MM-dd') !== format(before.date, 'yyyy-MM-dd')) return;
      place({ ...now, groupId: created.id });
      // The line changes under VoiceOver's focus without a word: say where food now goes.
      announce(`${editing ? 'In' : 'Adds to'} ${nutritionGroupTitle(created, list)}`);
    },
    [selectedKey, editing, place],
  );

  const isDestinationUntouched = useCallback(() => !groupTouched.current && !timeTouched.current, []);
  const isGroupTouched = useCallback(() => groupTouched.current, []);

  return {
    groups,
    when,
    groupLocked,
    setWhen,
    getDestination,
    resolveQuickAddDestination,
    resetWhenForSnap,
    addDestination,
    isDestinationUntouched,
    isGroupTouched,
  };
}

/** Keeps the cached Saved meals list fresh across focus visits without redundant redraws. */
function useSavedMealsCache(userId: string) {
  const [initialSavedMeals] = useState<Food[] | null>(() => readSavedFoodsCache(userId));
  const [savedMeals, setSavedMealsState] = useState<Food[] | null>(initialSavedMeals);
  const savedMealsRef = useRef<Food[] | null>(initialSavedMeals);
  const savedMealsRead = useRef(0);
  const [failed, setFailed] = useState(false);

  const reloadSavedMeals = useCallback(async () => {
    const request = ++savedMealsRead.current;
    const id = await getSessionUserId();
    if (!id || request !== savedMealsRead.current) return;
    const { meals, error } = await loadSavedMeals(id);
    if (request !== savedMealsRead.current) return;
    setFailed(Boolean(error));
    if (error) {
      if (savedMealsRef.current === null) {
        savedMealsRef.current = [];
        setSavedMealsState([]);
      }
      return;
    }
    // An unchanged list keeps its array, so Saved doesn't redraw on every focus.
    if (!savedMealsRef.current || !sameFoods(savedMealsRef.current, meals)) {
      savedMealsRef.current = meals;
      setSavedMealsState(meals);
    }
    writeSavedFoodsCache(id, meals);
  }, []);

  useFocusEffect(
    useCallback(() => {
      // A separate saved-food editor returns here without remounting the logger.
      void reloadSavedMeals();
    }, [reloadSavedMeals]),
  );
  useRetryWhenBack(failed, reloadSavedMeals);

  return { savedMeals, savedMealsRef, reloadSavedMeals };
}

/** Null-rendering sibling that owns the leave guard so saving/busy/quick-add error changes never re-render LoggerSession. */
function LoggerLeaveGuard({
  baseUnsaved,
  estimate,
  savingChanged,
  reviewChanged,
  editing,
  closing,
}: {
  baseUnsaved: boolean;
  estimate: boolean;
  savingChanged: boolean;
  reviewChanged: boolean;
  editing: boolean;
  closing: boolean;
}) {
  const saving = useLoggerSaving();
  const busy = useLoggerBusy();
  const quickAddFailed = useQuickAddHasError();
  const onlyUnsent = useQuickAddOnlyUnsent();
  const unsaved = baseUnsaved || busy || quickAddFailed;

  useLeaveGuard(
    (unsaved || saving) && !closing,
    onlyUnsent
      ? { title: 'Leave without logging?', message: "A food isn't in your log yet. Tap its + to try again." }
      : quickAddFailed
      ? { title: 'Leave without confirming?', message: "A food couldn't be confirmed and may already be in your log. Tap its + to try again." }
      : busy
        ? { title: 'Stop the analysis?', message: 'The result is lost if you close now.' }
        : estimate
          ? { title: 'Discard this estimate?', message: 'You have not logged it yet.' }
          : savingChanged
            ? { title: 'Discard this meal?', message: 'It has not been saved.' }
            : reviewChanged
              ? SAVED_MEAL_STAYS
              : editing
                ? { title: 'Discard your changes?', message: 'The entry stays as it was.' }
                : { title: 'Discard this entry?', message: 'It has not been logged yet.' },
    { busy: saving },
  );
  return null;
}

/** Back button in the sheet header; only this leaf re-renders when saving toggles. */
function HeaderBackButton({ onPress }: { onPress: () => void }) {
  const saving = useLoggerSaving();
  return <GlassButton symbol="chevron.left" accessibilityLabel="Back" disabled={saving} onPress={onPress} />;
}

/** Discard button in the sheet header; only this leaf re-renders when saving toggles. */
function HeaderDiscardButton({ onPress }: { onPress: () => void }) {
  const saving = useLoggerSaving();
  if (saving) return <View style={{ width: 44 }} />;
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({ width: 64, height: 44, alignItems: 'flex-end', justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
      {/* Capped like a bar button, so the word stays on one line in its 64-point box. */}
      <BlancText variant="bodyStrong" size={15} maxFontSizeMultiplier={1.2}>
        Discard
      </BlancText>
    </Pressable>
  );
}

/** Search field + Cancel action; isolates saving-disabled updates from the rest of the header. */
function SearchBarControls({
  query,
  searching,
  onChange,
  onFocus,
  onCancel,
  capture,
  waiting,
}: {
  capture?: (method: 'photo' | 'scan') => void;
  waiting: boolean;
  query: string;
  searching: boolean;
  onChange: (text: string) => void;
  onFocus: () => void;
  onCancel: () => void;
}) {
  const saving = useLoggerSaving();
  const c = useBlanc();
  const large = useLargeText();
  const icons = capture && !query ? (
    <View style={{ flexDirection: 'row' }}>
      {(['photo', 'scan'] as const).map((method) => (
        <Pressable
          key={method}
          accessibilityRole="button"
          accessibilityLabel={method === 'photo' ? (waiting ? 'Photo, estimate waiting' : 'Photo of a meal') : 'Scan barcode'}
          disabled={saving}
          onPress={() => capture(method)}
          style={({ pressed }) => ({
            width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
            opacity: pressed ? 0.45 : method === 'photo' ? 0.87 : 1, transform: [{ scale: pressed ? 0.9 : 1 }],
          })}>
          <SymbolView name={method === 'photo' ? 'camera' : 'barcode.viewfinder'} size={method === 'photo' ? 23 : 22} weight="regular" tintColor={c.ink} />
          {method === 'photo' && waiting ? <View style={{ position: 'absolute', right: 4, top: 6, width: 5, height: 5, backgroundColor: c.ink, borderRadius: 3 }} /> : null}
        </Pressable>
      ))}
    </View>
  ) : null;
  return (
    <View style={{ flexDirection: large && capture ? 'column' : 'row', alignItems: large && capture ? 'stretch' : 'center', gap: large && capture ? 2 : 12 }}>
      <SearchField
        value={query}
        onChange={onChange}
        onFocus={onFocus}
        // A save holds the tabs still, so the field can't start a search
        // then; while searching it stays live (a quick add keeps the keyboard up).
        editable={!saving || searching}
        placeholder="Search foods"
        trailing={large ? null : icons}
        style={{ flex: large && capture ? undefined : 1, marginHorizontal: 0, marginTop: 0 }}
      />
      {large && icons ? <View style={{ alignItems: 'flex-end' }}>{icons}</View> : null}
      {searching && !capture ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Ends the search"
          disabled={saving}
          hitSlop={8}
          onPress={onCancel}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: saving ? 0.4 : pressed ? 0.45 : 1 })}>
          {/* Capped like a bar button, so the field keeps its room. */}
          <BlancText variant="body" maxFontSizeMultiplier={1.3} numberOfLines={1}>
            Cancel
          </BlancText>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Recent | Saved SwiftUI Picker + entry method buttons; isolates saving-disabled updates. */
function BrowseControls({
  tab,
  door,
  gemini,
  photoWaiting,
  onSelectBrowse,
  onSelectMethod,
}: {
  tab: Tab;
  door: 'photo' | 'describe';
  gemini: boolean;
  photoWaiting: boolean;
  onSelectBrowse: (value: BrowseTab) => void;
  onSelectMethod: (method: EntryMethod) => void;
}) {
  const saving = useLoggerSaving();
  return (
    <>
      {/* The lists to pick from. While an entry method is on screen no
          segment is chosen, so the control never claims a list that
          isn't showing; a tap on one goes back to it. */}
      <Host ignoreSafeArea="all" matchContents={{ vertical: true }}>
        {/* Keep a save's result visible on its original tab. */}
        <Picker
          selection={isBrowse(tab) ? tab : NO_LIST}
          onSelectionChange={(value: BrowseTab | typeof NO_LIST) => {
            if (value !== NO_LIST) onSelectBrowse(value);
          }}
          modifiers={[pickerStyle('segmented'), disabled(saving)]}>
          <SwiftText modifiers={[tag('recent')]}>Recent</SwiftText>
          <SwiftText modifiers={[tag('saved')]}>Saved</SwiftText>
        </Picker>
      </Host>
      {/* The ways to enter a food that isn't listed. */}
      <EntryMethods
        selected={isList(tab) ? null : tab === 'photo' && gemini ? door : tab}
        gemini={gemini}
        photoWaiting={photoWaiting}
        disabled={saving}
        onSelect={onSelectMethod}
      />
    </>
  );
}

/** Meal builder progress line; isolates busy-disabled updates from LoggerSession. */
function MealProgressLine({
  large,
  mealCount,
  emptyIngredients,
  onReview,
}: {
  large: boolean;
  mealCount: string;
  emptyIngredients: boolean;
  onReview: () => void;
}) {
  const busy = useLoggerBusy();
  return (
    <View
      style={
        // At the accessibility sizes Review meal goes under the count instead of squeezing it.
        large ? { alignItems: 'flex-start', gap: 8, marginHorizontal: 20, marginTop: 12 } : { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20, marginTop: 12 }
      }>
      {/* The total rolls on one line; at the accessibility sizes it wraps instead. */}
      {large ? (
        <BlancText variant="secondary" tone="graphite">
          {mealCount}
        </BlancText>
      ) : (
        <RollingText variant="secondary" tone="graphite" style={{ flex: 1 }}>
          {mealCount}
        </RollingText>
      )}
      <Capsule title="Review meal" disabled={emptyIngredients || busy} onPress={onReview} />
    </View>
  );
}

/** Meal action beside a list (Build a meal, New saved meal, Resume pending meal); isolates busy/saving. */
function ListActionRow({ title, detail, onPress }: { title: string; detail: string; onPress: () => void }) {
  const busy = useLoggerBusy();
  const saving = useLoggerSaving();
  return (
    <View style={{ marginTop: 14 }}>
      <Label>
        <Row title={title} detail={detail} chevron disabled={busy || saving} onPress={onPress} />
      </Label>
    </View>
  );
}

/** FoodReview wrapper isolating saving-gated onChangeFood from LoggerSession. */
function FoodReviewSlot({
  food,
  meta,
  servings,
  onAmountChange,
  canChangeFood,
  onChangeFood,
}: {
  food: Food;
  meta: ChosenMeta;
  servings?: number;
  onAmountChange?: (servings: number | null) => void;
  canChangeFood: boolean;
  onChangeFood: () => void;
}) {
  const saving = useLoggerSaving();
  return (
    <FoodReview
      food={food}
      meta={meta}
      servings={servings}
      onAmountChange={onAmountChange}
      onChangeFood={canChangeFood && !saving ? onChangeFood : undefined}
    />
  );
}

/**
 * Log food, or edit an entry: Search foods (USDA) above Recent and Saved to
 * pick from; Barcode, Manual, Photo and Describe (Photo alone on the worker)
 * to enter a food; a review for a chosen food, and the meal builder.
 * Params: `entry` (an entry id to edit), `day` (yyyy-MM-dd, default today),
 * `group` (the meal to add to), `savedMeal` (a built saved meal to change),
 * `saveEntries` (comma-separated logged entries to keep as a new saved meal),
 * `newSavedMeal=1` (an empty meal to build and keep as a saved meal, nothing logged),
 * `start=camera`, `atMs` (Snap a meal: press time, straight into the camera),
 * `review=1` (Fuel's close-the-gap pick handed over through `offerReview`: its
 * review at the usual amount, or a built meal's builder).
 */
export default function LogFoodSheet() {
  const params = useLocalSearchParams<{ entry?: string; day?: string; group?: string; savedMeal?: string; saveEntries?: string; newSavedMeal?: string; start?: string; atMs?: string; review?: string }>();
  const userId = useAuthStore((state) => state.user?.id) ?? '';
  // read once: the entry being edited stays as it was when the sheet opened
  const [editing] = useState<FoodLog | null>(() => (params.entry ? useFuelStore.getState().logs.find((log) => log.id === params.entry) ?? null : null));
  // A built meal opened from You's Saved meals, to change for future logs.
  const [savedMeal] = useState<Food | null>(() =>
    params.savedMeal ? useYouMealsStore.getState().meals?.find((meal) => meal.id === params.savedMeal) ?? null : null,
  );
  // A close-the-gap pick from Fuel, to review before logging.
  const [reviewing] = useState(() => (params.review ? takeReview() : null));
  // Fuel's "Save as meal": logged entries, in the day's order, to keep as a new saved meal.
  // You's "New saved meal" starts the same save-only meal with no foods yet.
  const [saveFrom] = useState<FoodLog[] | null>(() => {
    if (params.newSavedMeal) return [];
    if (!params.saveEntries) return null;
    const logs = useFuelStore.getState().logs;
    const found = params.saveEntries.split(',').flatMap((id) => logs.filter((log) => log.id === id));
    return found.length > 0 ? found : null;
  });
  // The sheet has finished sliding up; iOS can't present the camera before that.
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const [appeared, setAppeared] = useState(false);
  useLayoutEffect(
    () =>
      navigation.addListener('transitionEnd', (event) => {
        if (!event.data.closing) setAppeared(true);
      }),
    [navigation],
  );
  // Snap a meal pressed over this sheet while it holds nothing: start over for now.
  const [snapRestart, setSnapRestart] = useState(0);
  const [pressedAt, setPressedAt] = useState<Date | null>(() => (params.start === 'camera' ? snapMealDate(params.atMs) : null));
  // Snap a meal (lib/launch.ts): a new entry, straight into the camera.
  const startCamera = !editing && !savedMeal && !saveFrom && (snapRestart > 0 || params.start === 'camera');
  const selectedKey = editing?.date ?? saveFrom?.[0]?.date ?? (pressedAt ? format(pressedAt, 'yyyy-MM-dd') : params.day ?? today());
  // A sheet with nothing to log into still answers Snap a meal pressed over it: it can't take it.
  const blank = !userId || (Boolean(params.saveEntries) && !saveFrom);
  useEffect(() => {
    if (!blank) return;
    return useLaunchStore.subscribe((state, previous) => {
      if (state.cameraAsks !== previous.cameraAsks) refusePress();
    });
  }, [blank]);
  if (!userId) return <Empty text="Sign in to log food." />;
  if (params.saveEntries && !saveFrom) return <Empty text="Those foods are no longer in your log." />;
  return (
    <LoggerSession
      key={`${userId}:${editing?.id ?? savedMeal?.id ?? (saveFrom ? `save:${params.saveEntries ?? 'new'}` : snapRestart > 0 ? `snap:${snapRestart}` : 'new')}`}
      userId={userId}
      editing={editing}
      savedMeal={savedMeal}
      saveFrom={saveFrom}
      selectedKey={selectedKey}
      groupParam={snapRestart > 0 ? null : params.group ?? null}
      reviewing={snapRestart > 0 || editing || savedMeal || saveFrom ? null : reviewing}
      startCamera={startCamera}
      pressedAt={pressedAt}
      appeared={appeared}
      onSnapRestart={(at) => {
        setPressedAt(at);
        setSnapRestart((count) => count + 1);
      }}
    />
  );
}

function LoggerSession({ userId, editing, savedMeal, saveFrom, selectedKey, groupParam, reviewing, startCamera, pressedAt, appeared, onSnapRestart }: {
  userId: string;
  editing: FoodLog | null;
  savedMeal: Food | null;
  /** Logged entries the meal builder opens with, to save as a meal without logging it. */
  saveFrom: FoodLog[] | null;
  selectedKey: string;
  groupParam: string | null;
  /** A food to open on: its review at the usual amount, or a built meal's builder. */
  reviewing: { food: Food; servings: number } | null;
  /** Snap a meal: open on the analysis tab and bring up the camera once the sheet is up. */
  startCamera: boolean;
  /** Validated time of the press that opened this session. */
  pressedAt: Date | null;
  /** The sheet has finished sliding up. */
  appeared: boolean;
  /** Snap a meal over this sheet while it holds nothing: a fresh session for now. */
  onSnapRestart: (at: Date) => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const short = useWindowDimensions().height < 740;
  const inPlace = adaptive && !editing && !saveFrom && !savedMeal;
  const [reviewDetails, setReviewDetails] = useState(false);
  const [allRecent, setAllRecent] = useState(false);
  const scanRequested = useRef(false);
  const takeScanRequest = useCallback(() => {
    const requested = scanRequested.current;
    scanRequested.current = false;
    return requested;
  }, []);

  // Reset scoped quick-add and sheet-claim stores on session mount/unmount.
  useLayoutEffect(() => {
    const sessionId = beginLoggerSession();
    return () => endLoggerSession(sessionId);
  }, []);

  // An idle callback can run before iOS starts the push. Wait for the page
  // to arrive before indexing foods. Search can still prepare it on demand.
  useEffect(() => {
    if (appeared) return scheduleIdle(warmGenericFoods);
  }, [appeared]);

  // Save as meal names the entries' day; read each render so it follows midnight.
  const todayKey = useTodayKey();
  const [snapAt, setSnapAt] = useState(pressedAt);

  const {
    groups,
    when,
    groupLocked,
    setWhen,
    getDestination,
    resolveQuickAddDestination,
    resetWhenForSnap,
    addDestination,
    isDestinationUntouched,
    isGroupTouched,
  } = useLoggerDestinationState({ editing, selectedKey, groupParam, snapAt });

  const { savedMeals, savedMealsRef, reloadSavedMeals } = useSavedMealsCache(userId);

  // ── Active tab, search query, and chosen food ──
  const initialTab: Tab = editing ? 'manual' : startCamera ? 'photo' : 'recent';
  const [tab, setTabState] = useState<Tab>(initialTab);
  const tabRef = useRef<Tab>(initialTab);
  const [query, setQuery] = useState('');
  // What showed when Search took over (a list or an entry method), for Cancel to return to.
  const [beforeSearch, setBeforeSearch] = useState<Tab>('recent');
  const searching = tab === 'search';

  const [chosen, setChosen] = useState<{ food: Food; meta: ChosenMeta; servings?: number; ingredientId?: string } | null>(() =>
    editing?.food && !decodeMealComposition(editing.food.description) && hasOwnServingBasis(editing.food)
      ? { food: editing.food, meta: null, servings: editing.servings }
      : reviewing && !decodeMealComposition(reviewing.food.description)
        ? { food: reviewing.food, meta: null, servings: reviewing.servings }
        : null,
  );
  // An entry opened to edit, or a close-the-gap pick handed over to review,
  // shows that food's review first: ✕ closes it (back to where it came from),
  // and Change food (under the name) goes to the lists, where ‹ alone said neither.
  const editingOwnFood = Boolean(editing && chosen && editing.food?.id === chosen.food.id);
  const openedOnFood = editingOwnFood || Boolean(!editing && reviewing && chosen && chosen.food.id === reviewing.food.id);

  // ── Manual & AI / worker Photo drafts ──
  const [initialManual] = useState<ManualDraft>(() =>
    editing?.food ? { ...emptyManual, fields: manualFromFood(editing.food), servings: String(editing.servings) } : emptyManual,
  );
  const [manual, setManualState] = useState<ManualDraft>(initialManual);
  const [manualRetry, setManualRetry] = useState(createManualRetry);
  const [manualPad, setManualPad] = useState<ManualPad | null>(null);
  // What the sheet itself last put in Manual: typing away from it is work to keep.
  const [manualBase, setManualBaseState] = useState<ManualDraft>(initialManual);
  const manualRef = useRef<ManualDraft>(initialManual);
  const manualBaseRef = useRef<ManualDraft>(initialManual);

  const updateManual = useCallback((update: ManualDraft | ((current: ManualDraft) => ManualDraft)) => {
    const next = typeof update === 'function' ? update(manualRef.current) : update;
    manualRef.current = next;
    setManualState(next);
  }, []);

  const loadManual = useCallback((next: ManualDraft) => {
    setManualRetry(createManualRetry());
    manualRef.current = next;
    manualBaseRef.current = next;
    setManualState(next);
    setManualBaseState(next);
  }, []);

  // Text typed in Manual's Describe with AI, which only ManualTab keeps (Snap a meal must not drop it).
  const manualDescribed = useRef(false);
  const describedInManual = useCallback((typed: boolean) => {
    manualDescribed.current = typed;
  }, []);

  // The owner logs food with Gemini; the worker photo flow stays for a device set to it (lazy-loaded).
  const [analysisMode] = useState(getFoodAnalysisMode);
  const gemini = analysisMode === 'gemini';
  const [ai, setAi] = useState<AiDraft>(() => emptyAi());
  const [photo, setPhoto] = useState<PhotoDraft | null>(() => (gemini ? null : loadPhotoTabModule().emptyPhoto()));
  const updatePhoto = useCallback((update: (draft: PhotoDraft) => PhotoDraft) => {
    setPhoto((current) => update(current ?? loadPhotoTabModule().emptyPhoto()));
  }, []);

  // A confirmed save (or a discarded meal edit) closes the sheet without
  // asking about the work it settled: the guard sees `closing` first, then an
  // effect closes.
  const [closing, setClosing] = useState(false);
  const photoWaiting = !gemini && tab !== 'photo' && Boolean(photo && photo.items.length > 0);

  // Declared before enterManually / focusAiFromCard / snapAsked so React Compiler sees a valid declaration order.
  const setTab = useCallback((next: Tab) => {
    tabRef.current = next;
    setTabState(next);
  }, []);

  const showTab = useCallback(
    (next: Tab) => {
      const previous = tabRef.current;
      setTab(next);
      setChosen(null);
      // Leaving Search by any way (Cancel, Snap a meal) empties its field and puts the keyboard away.
      if (next !== 'search') {
        setQuery('');
        if (previous === 'search') Keyboard.dismiss();
      }
      // a barcode binding only survives the guided miss → manual path
      if (next !== 'manual') updateManual((current) => (current.barcodeBinding ? { ...current, barcodeBinding: null } : current));
    },
    [setTab, updateManual],
  );

  // ── Meal builder ──
  const [savedTarget, setSavedTargetState] = useState<Food | undefined>();
  const savedTargetRef = useRef<Food | undefined>(undefined);
  const setSavedTarget = useCallback((next: Food | undefined) => {
    savedTargetRef.current = next;
    setSavedTargetState(next);
  }, []);

  // Saving logged entries as a meal starts from those entries every time:
  // closing it is cancelling, so nothing is kept for next time.
  const saveKey = saveFrom ? `save:${saveFrom.map((log) => log.id).join(',')}` : null;
  // Opening Saved → Edit changes the meal's target, even when this sheet
  // started from a logged entry. Its draft and save must use that same target.
  const editingMealEntryId = savedTarget ? undefined : editing?.id;
  const draftKey = savedTarget ? `saved:${savedTarget.id}` : editingMealEntryId ? `edit:${editingMealEntryId}` : saveKey ?? 'new';
  const keepsDraft = draftKey !== saveKey;
  const draftKeyRef = useRef(draftKey);
  const keepsDraftRef = useRef(keepsDraft);
  const logsOnlyRef = useRef(!savedTarget && !editing && !saveFrom);

  const makeDraft = useCallback(
    (food?: Food, servings = 1): MealDraft => {
      // how much of the meal, as a log keeps it (two decimals)
      const amount = mealAmount(Number(servings)) ?? 1;
      const day = editing?.date ?? selectedKey;
      const dayDate = new Date(`${day}T12:00:00`);
      const now = new Date();
      const clockSource = editing
        ? (isSameDay(dayDate, now) ? now : startOfDay(dayDate))
        : usesLiveClockForDay(dayDate, now)
          ? now
          : startOfDay(dayDate);
      const time = toLocalTimeInput(editing?.logged_at ?? null, clockSource);
      const { when: currentWhen, groups: currentGroups } = getDestination();
      const sameAsSheet = !editing && usesDayGroups(currentWhen, day);
      const groupId = editing
        ? (editing.group_id ?? null)
        : sameAsSheet
          ? (isGroupTouched()
              ? currentWhen.groupId
              : currentGroups.length > 0
                ? (suggestedGroup(currentGroups, timeAsDate(dayDate, time))?.id ?? null)
                : currentWhen.groupId)
          : null;
      return {
        name: food?.name || '',
        ...(food ? savedMealParts(food, amount) : { ingredients: [] }),
        // part of the meal ("0.5"), as its Amount row shows it
        ...(food && amount !== 1 ? { amount } : null),
        date: day,
        time,
        groupId,
        method: 'barcode',
        entryId: crypto.randomUUID(),
        saveAsReusableMeal: false,
        locked: false,
      };
    },
    [editing, selectedKey, getDestination, isGroupTouched],
  );

  const [initialMeal] = useState<MealDraft | null>(() => {
    if (saveFrom) return { ...makeDraft(), ...mealFromLoggedFoods(saveFrom), saveAsReusableMeal: true };
    const kept = loadMealDraft(userId, editing ? `edit:${editing.id}` : 'new');
    // An earlier build kept a saved meal that was only opened to log, so Log
    // food opened on it every time: that one is dropped. A save still to
    // retry stays.
    if (kept && !editing && kept.method === 'saved' && !kept.locked) clearMealDraft(userId, 'new');
    else if (kept) return kept;
    if (editing?.food && decodeMealComposition(editing.food.description)) return makeDraft(editing.food, editing.servings);
    return null;
  });
  const [meal, setMealState] = useState<MealDraft | null>(initialMeal);
  const mealRef = useRef<MealDraft | null>(initialMeal);
  // what Save as meal opened with, so closing asks only once it was changed
  const [savingFrom] = useState(() => (saveFrom ? initialMeal : null));
  // A saved meal (or one from Recent or Fuel) opened only to log it is a
  // review, as a food's is: ‹ goes back to the lists, there is no Discard, and
  // nothing of it is kept for next time. Only a meal being built is kept.
  const logsOnly = !savedTarget && !editing && !saveFrom;
  const loggingSaved = logsOnly && meal?.method === 'saved';
  // The ingredients it opened with, so leaving asks only once one was added or removed.
  const [openedParts, setOpenedParts] = useState<string | null>(null);
  const reviewChanged = loggingSaved && meal !== null && openedParts !== null && mealPartIds(meal) !== openedParts;
  // A new saved meal opens on its foods to add; anything else with a meal opens on its review.
  const [mealReview, setMealReview] = useState(Boolean(initialMeal) && !(saveFrom && saveFrom.length === 0)
    && !(inPlace && initialMeal && !initialMeal.locked && !initialMeal.ingredients.length));
  // Snap a meal over a meal kept from last time: the meal waits under Resume pending meal.
  const [paused, setPaused] = useState(() => startCamera && initialMeal !== null);
  const [storageFailed, setStorageFailed] = useState(false);
  const [captureKey, setCaptureKey] = useState(0);
  const [mealError, setMealError] = useState('');
  const settledMealIds = useRef(new Set<string>());
  const lockedMealIds = useRef(new Set<string>(initialMeal?.locked ? [initialMeal.entryId] : []));

  useEffect(() => {
    draftKeyRef.current = draftKey;
    keepsDraftRef.current = keepsDraft;
    logsOnlyRef.current = logsOnly;
  }, [draftKey, keepsDraft, logsOnly]);

  const updateMeal = useCallback(
    (patch: Partial<MealDraft>) => {
      const current = mealRef.current;
      if (!current) return;
      const next = { ...current, ...patch };
      mealRef.current = next;
      if (next.locked) lockedMealIds.current.add(next.entryId);
      else if (patch.locked === false) lockedMealIds.current.delete(next.entryId);
      // React may run this updater after an immediately successful save or
      // discard cleared storage. Never recreate a draft that was settled.
      // A saved meal only being logged is kept once its save is under way, for the retry.
      const kept = keepsDraftRef.current && (next.locked || !(logsOnlyRef.current && next.method === 'saved'));
      if (kept && !settledMealIds.current.has(next.entryId)) setStorageFailed(!saveMealDraft(userId, next, draftKeyRef.current));
      setMealState(next);
    },
    [userId],
  );

  const startMeal = useCallback(
    (food?: Food, editSaved = false, servings = 1) => {
      const next = makeDraft(food, servings);
      next.saveAsReusableMeal = editSaved;
      // A saved meal opened to log is already saved: its review offers no second save.
      if (food) next.method = 'saved';
      const target = editSaved ? food : undefined;
      const targetKey = target ? `saved:${target.id}` : editing ? `edit:${editing.id}` : 'new';
      setSavedTarget(target);
      draftKeyRef.current = targetKey;
      keepsDraftRef.current = targetKey !== saveKey;
      logsOnlyRef.current = !target && !editing && !saveFrom;
      const value = loadMealDraft(userId, targetKey) ?? next;
      mealRef.current = value;
      if (value.locked) lockedMealIds.current.add(value.entryId);
      setPaused(false);
      setMealState(value);
      // Opened only to log (see loggingSaved): nothing is kept. A meal being built, kept from before, still comes first.
      const review = value === next && Boolean(food) && !target && !editing && !saveFrom;
      setOpenedParts(review ? mealPartIds(next) : null);
      setStorageFailed(review ? false : !saveMealDraft(userId, value, targetKey));
      setMealReview(Boolean(food) || value !== next);
      setChosen(null);
    },
    [makeDraft, userId, editing, saveFrom, saveKey, setSavedTarget],
  );

  // Opened from You to change a built meal: straight into its builder.
  const openedSaved = useRef(false);
  useEffect(() => {
    if (!savedMeal || openedSaved.current || !decodeMealComposition(savedMeal.description)) return;
    openedSaved.current = true;
    startMeal(savedMeal, true);
  }, [savedMeal, startMeal]);
  // A built meal picked on Fuel opens in its builder, as Recent opens one.
  const openedReview = useRef(false);
  useEffect(() => {
    if (!reviewing || openedReview.current || !decodeMealComposition(reviewing.food.description)) return;
    openedReview.current = true;
    startMeal(reviewing.food, false, reviewing.servings);
  }, [reviewing, startMeal]);

  // Checked synchronously when pressed: a Discard alert opened just before a
  // save must not clear the meal that save is writing.
  const discardMeal = useCallback(() => {
    const current = mealRef.current;
    if (isLoggerSaving() || current?.locked || (current && lockedMealIds.current.has(current.entryId))) return;
    if (current) settledMealIds.current.add(current.entryId);
    clearMealDraft(userId, draftKeyRef.current);
    mealRef.current = null;
    setPaused(false);
    setMealState(null);
    setSavedTarget(undefined);
    setMealReview(false);
    setMealError('');
    if (editing || savedMeal || saveFrom) setClosing(true);
  }, [userId, editing, savedMeal, saveFrom, setSavedTarget]);

  const capturing = Boolean(meal) && !mealReview && !paused;
  const purpose: LoggerStateValue['purpose'] = capturing ? 'ingredients' : 'log';

  const complete = useCallback(() => {
    void useFuelStore.getState().refreshAfterWrite();
    // The sheet closes on a save: VoiceOver says it went through.
    announce(savedTargetRef.current ? 'Saved meal updated' : editing ? 'Changes saved' : 'Logged');
    setClosing(true);
  }, [editing]);

  const addIngredients = useCallback(
    (ingredients: MealIngredient[]) => {
      const current = mealRef.current;
      if (!current) return;
      const next = expandMealIngredients(ingredients);
      const replacing = chosen?.ingredientId;
      const combined = replacing
        ? current.ingredients.flatMap((part) => part.id === replacing ? next : [part])
        : [...current.ingredients, ...next];
      const check = validateMealTotals(combined);
      if (!check.ok) {
        setMealError(check.message);
        throw check.failure;
      }
      haptics.success();
      updateMeal({ ingredients: combined });
      // The capture starts over below, so VoiceOver loses its place: say what was added.
      announce(replacing ? 'Ingredient updated' : next.length === 1 ? `${next[0].food.name} added to the meal` : `${next.length} ingredients added to the meal`);
      // the capture starts fresh for the next ingredient
      setChosen(null);
      loadManual(emptyManual);
      if (!gemini) setPhoto(loadPhotoTabModule().emptyPhoto());
      setAi(emptyAi());
      setCaptureKey((key) => key + 1);
      setMealError('');
    },
    [gemini, updateMeal, loadManual, chosen?.ingredientId],
  );

  // Search's "Enter manually": reads latest Manual/Saved refs synchronously so actions stay stable.
  const enterManually = useCallback(
    (name: string) => {
      if (isLoggerSaving()) return;
      if (!manualHasChanges(manualRef.current, manualBaseRef.current, savedMealsRef.current)) {
        loadManual({ ...emptyManual, fields: { ...emptyManual.fields, name: name.trim().slice(0, 120) } });
      }
      showTab('manual');
    },
    [loadManual, showTab, savedMealsRef],
  );

  const selection = useMemo(() => {
    if (!inPlace || !capturing || !meal) return undefined;
    const byFood = new Map(meal.ingredients.filter((part) => part.food.id).map((part) => [part.food.id, part]));
    return {
      byFood,
      remove: (id: string) => {
        const current = mealRef.current;
        if (!current || current.locked || isLoggerSaving()) return;
        updateMeal({ ingredients: current.ingredients.filter((part) => part.id !== id) });
        setMealError('');
        announce('Ingredient removed');
      },
    };
  }, [capturing, meal, inPlace, updateMeal]);

  const chooseFood = useCallback((food: Food, meta: ChosenMeta = null, servings?: number) => {
    if (isLoggerSaving()) return;
    const existing = selection?.byFood.get(food.id);
    setChosen(existing
      ? { food: existing.food, meta, servings: existing.servings, ingredientId: existing.id }
      : { food, meta, servings });
  }, [selection]);

  const composeMeal = useCallback(
    (food: Food, editSaved?: boolean, servings?: number) => {
      if (isLoggerSaving()) return;
      // A paused meal owns the builder's draft and retry slot. Review the
      // selected recipe as one food so its portion can be logged independently.
      if (inPlace && paused && !editSaved) {
        chooseFood(food, null, servings);
        return;
      }
      startMeal(food, editSaved, servings);
    },
    [chooseFood, inPlace, paused, startMeal],
  );

  // ── Split context values: stable actions, structural state, destination, savedMeals ──
  const loggerActions = useMemo<LoggerActionsValue>(
    () => ({
      selectedKey,
      setWhen,
      getDestination,
      resolveQuickAddDestination,
      reloadSavedMeals,
      chooseFood,
      addIngredients,
      composeMeal,
      enterManually,
      complete,
      beginBusy: beginBusyClaim,
      beginRead: beginReadClaim,
      beginSave: beginSaveClaim,
    }),
    [selectedKey, setWhen, getDestination, resolveQuickAddDestination, reloadSavedMeals, chooseFood, addIngredients, composeMeal, enterManually, complete],
  );

  const activeEditing = savedTarget ? null : editing;
  const loggerState = useMemo<LoggerStateValue>(
    () => ({
      purpose,
      editing: activeEditing,
      inPlace,
      selection,
      selectedKey,
    }),
    [purpose, activeEditing, selectedKey, inPlace, selection],
  );

  const loggerDestination = useMemo<LoggerDestinationValue>(
    () => ({
      selectedKey,
      groups,
      when,
    }),
    [selectedKey, groups, when],
  );

  // Closing (✕, swipe down) with work that is not logged yet asks first.
  const estimate = ai.items.length > 0 || Boolean(photo && photo.items.length > 0);
  const savingChanged =
    !keepsDraft &&
    meal !== null &&
    savingFrom !== null &&
    (meal.name.trim() !== savingFrom.name.trim() || mealPartsKey(meal) !== mealPartsKey(savingFrom));
  const baseUnsaved =
    savingChanged ||
    reviewChanged ||
    aiHasDraft(ai) ||
    (!gemini && Boolean(photo && (photo.items.length > 0 || photo.photos.top || photo.photos.side))) ||
    manualHasChanges(manual, manualBase, savedMeals) ||
    (Boolean(meal) && storageFailed);

  // Closes once the guard has seen `closing`, as the other sheets do.
  useEffect(() => {
    if (closing) router.back();
  }, [closing]);

  const sameDay = usesDayGroups(when, selectedKey);
  const destination = sameDay ? groups.find((group) => group.id === when.groupId) ?? null : null;
  const chooseDestination = () => {
    haptics.tap();
    // Fuel's addGroup makes the meal on the day Fuel shows, so New meal and New
    // snack are offered only for that day.
    const canAddGroup = !capturing && sameDay && selectedKey === useFuelStore.getState().selected;
    const added = canAddGroup ? ['New meal', 'New snack'] : [];
    const options = [NO_MEAL, ...groups.map((group) => nutritionGroupTitle(group, groups)), ...added, 'Cancel'];
    presentChoices({ title: 'Add to', options, cancelButtonIndex: options.length - 1 }, (index) => {
      if (index === options.length - 1) return;
      if (index > groups.length) {
        void addDestination(index === groups.length + 1 ? 'meal' : 'snack');
        return;
      }
      haptics.select();
      const groupId = index === 0 ? null : groups[index - 1].id;
      if (capturing) updateMeal({ groupId });
      setWhen({ ...when, groupId });
    });
  };
  /** "today", or the day as "Nov 3". */
  const dayWords = format(when.date, 'yyyy-MM-dd') === todayKey
    ? 'today'
    : format(when.date, format(when.date, 'yyyy') === todayKey.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy');
  const daySuffix = dayWords === 'today' ? '' : ` · ${dayWords}`;

  const inMeal = Boolean(meal) && !paused;
  const title = inMeal
    ? savedTarget
      ? 'Edit saved meal'
      : saveFrom
        ? saveFrom.length > 0 ? 'Save as meal' : 'New saved meal'
        : editing
          ? 'Edit meal'
          : loggingSaved
            ? 'Log meal'
            : 'Build a meal'
    : editing
      ? 'Edit entry'
      : 'Log food';
  const subtitle = inMeal
    ? capturing
      ? 'Add ingredients'
      : saveFrom?.[0] && !savedTarget
        ? `From ${saveFrom[0].date === todayKey ? 'today' : format(new Date(`${saveFrom[0].date}T12:00:00`), 'EEE, MMM d')}`
        : null
    : // Where the food goes, said positively: the meal set (suggestFor's, or
      // the one chosen), else the day itself; the line adds no guess of its own.
      !sameDay
      ? `${editing ? 'Moves to' : 'Adds to'} ${dayWords}`
      : destination
        ? `${editing ? 'In' : 'Adds to'} ${nutritionGroupTitle(destination, groups)}${daySuffix}`
        : editing
          ? `${NO_MEAL}${daySuffix}`
          : `Adds to ${dayWords}`;
  // The line says only where food goes; a tap on it changes that.
  const changesDestination = sameDay && (!inMeal || (inPlace && capturing && !loggingSaved && !savedTarget && meal?.date === selectedKey));

  // Tapping the meal-analysis Live Activity brings back this open sheet and
  // focuses its AI tab if the person had switched away, never opening a second sheet.
  const focusAiFromCard = useEffectEvent(() => {
    if (!isLoggerSaving() && gemini && !chosen && !(meal && mealReview && !paused) && tab !== 'photo') {
      showTab('photo');
    }
  });
  useEffect(() => holdLogFoodLinks(() => focusAiFromCard()), []);

  const openTab = useCallback(
    (next: Tab) => {
      if (isLoggerSaving()) return;
      haptics.select();
      showTab(next);
    },
    [showTab],
  );

  // Only focus starts a search. iOS can send the last text again as the
  // keyboard closes, after Cancel has already returned to the previous tab.
  const startSearch = useCallback(() => {
    if (isLoggerSaving() || tabRef.current === 'search') return;
    setBeforeSearch(tabRef.current);
    showTab('search');
  }, [showTab]);

  const cancelSearch = useCallback(() => {
    if (isLoggerSaving()) return;
    haptics.tap();
    showTab(beforeSearch);
  }, [beforeSearch, showTab]);

  // ── Photo and Describe: two doors into the one meal view ──
  // Photo opens the camera and adds what it takes; Describe puts the cursor in
  // Your meal. Either can be combined with the other before Analyze meal; only
  // Snap a meal (below) estimates on its own.
  const [door, setDoor] = useState<'photo' | 'describe'>('photo');
  const [addPhotoRequest, setAddPhotoRequest] = useState(0);
  const [focusRequest, setFocusRequest] = useState(0);
  const chooseMethod = useCallback(
    (method: EntryMethod) => {
      if (isLoggerSaving()) return;
      if (method === 'photo' || method === 'describe') {
        if (tabRef.current !== 'photo') openTab('photo');
        else haptics.select();
        setDoor(method);
        if (method === 'describe') setFocusRequest((count) => count + 1);
        else if (gemini ? aiTakesPhoto(ai) : Boolean(photo && loadPhotoTabModule().photoTakesPhoto(photo))) setAddPhotoRequest((count) => count + 1);
        return;
      }
      if (tabRef.current !== method) openTab(method);
    },
    [ai, gemini, openTab, photo],
  );

  // ── Snap a meal (lib/launch.ts) ──
  // The camera comes up once the sheet has (iOS can't present it mid-slide),
  // and again when Snap a meal is pressed with this sheet on top.
  const [cameraRequest, setCameraRequest] = useState(0);
  const cameraPending = useRef(startCamera);
  const requestCamera = useEffectEvent(() => {
    cameraPending.current = false;
    // only while the analysis tab is the one on screen
    if (tab !== 'photo' || chosen || (meal && !paused)) return;
    setCameraRequest((count) => count + 1);
  });
  useEffect(() => {
    if (appeared && cameraPending.current) requestCamera();
  }, [appeared]);
  const cameraAsks = useLaunchStore((state) => state.cameraAsks);
  const seenAsks = useRef(cameraAsks);
  const snapAsked = useEffectEvent(() => {
    const at = snapMealDate(useLaunchStore.getState().cameraAtMs);
    const pressDay = format(at, 'yyyy-MM-dd');
    const claims = getLoggerClaims();
    const quickAddFailed = hasQuickAddError();
    const answer = sheetSnap({
      newEntry: !editing && !savedMeal && !saveFrom,
      pickerUp: foodPickerUp(),
      // a save running holds the tabs still (Manual would unmount mid-save): refused, never switched
      occupied:
        closing ||
        claims.busyClaims > 0 ||
        claims.saveClaims > 0 ||
        claims.readClaims > 0 ||
        Boolean(chosen) ||
        Boolean(meal && !paused) ||
        tab === 'scan' ||
        manualDescribed.current,
      holdsWork: baseUnsaved || claims.busyClaims > 0 || quickAddFailed,
      // a quick add left unconfirmed is work too: logging the meal would close the sheet past its retry
      analysisDraftOnly:
        (gemini ? aiTakesPhoto(ai) : Boolean(photo && loadPhotoTabModule().photoTakesPhoto(photo))) &&
        !manualHasChanges(manual, manualBase, savedMeals) &&
        !(meal && storageFailed) &&
        !quickAddFailed,
      forNow: selectedKey === pressDay && isDestinationUntouched(),
    });
    if (answer === 'ignore') return;
    if (answer === 'refuse') {
      refusePress();
      return;
    }
    if (answer === 'restart') {
      onSnapRestart(at);
      return;
    }
    // Use the press, including its meal, even if opening crossed midnight.
    setSnapAt(at);
    resetWhenForSnap(at);
    showTab('photo');
    setDoor('photo');
    if (appeared) setCameraRequest((count) => count + 1);
    else cameraPending.current = true;
  });
  useEffect(() => {
    if (cameraAsks === seenAsks.current) return;
    seenAsks.current = cameraAsks;
    snapAsked();
  }, [cameraAsks]);

  const mealTotals = meal ? mealDraftTotals(meal) : null;
  const mealCount = meal ? `${meal.ingredients.length} ingredient${meal.ingredients.length === 1 ? '' : 's'}${mealTotals ? ' · ' + formatWhole(mealTotals.calories) + ' kcal' : ''}` : '';

  const onEditSavedMeal = useCallback(
    (saved: Food) => {
      if (isLoggerSaving()) return;
      if (decodeMealComposition(saved.description)) {
        startMeal(saved, true);
        return;
      }
      // Editing saved macros has its own sheet, as in You. Loading
      // them into Manual would keep this sheet's logged-entry target.
      // Seed the selected row because You may not have loaded yet.
      useYouMealsStore.setState((state) => {
        const meals = state.meals ?? [];
        return {
          meals: meals.some((candidate) => candidate.id === saved.id)
            ? meals.map((candidate) => (candidate.id === saved.id ? saved : candidate))
            : [...meals, saved],
        };
      });
      router.push({ pathname: '/saved-meal', params: { id: saved.id } });
    },
    [startMeal],
  );

  const group = capturing && meal ? groups.find((g) => g.id === meal.groupId) ?? null : destination;
  const showLibrary = inPlace && (tab === 'recent' || (searching && !query && beforeSearch === 'recent')) && !allRecent;
  const showAll = inPlace && tab === 'recent' && allRecent;
  const confirmDiscard = () => {
    if (!meal?.ingredients.length) return discardMeal();
    Alert.alert('Discard this meal?', 'The meal you are building is cleared.', [
      { text: 'Keep', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: discardMeal },
    ]);
  };
  const moreMethods = () => {
    if (isLoggerSaving()) return;
    haptics.tap();
    const actions = [
      ...(gemini ? [{ name: 'Describe', run: () => chooseMethod('describe') }] : []),
      { name: 'Manual entry', run: () => chooseMethod('manual') },
      ...(inMeal && !meal?.locked && !loggingSaved && keepsDraft ? [{ name: 'Discard meal', run: confirmDiscard }] : []),
    ];
    presentChoices({
      title: 'More ways to log',
      destructiveButtonIndex: actions.findIndex((action) => action.name === 'Discard meal'),
      options: [...actions.map((action) => action.name), 'Cancel'],
      cancelButtonIndex: actions.length,
    }, (index) => actions[index]?.run());
  };
  const capture = (method: 'photo' | 'scan') => {
    if (isLoggerSaving()) return;
    Keyboard.dismiss();
    if (method === 'scan') scanRequested.current = true;
    chooseMethod(method);
  };

  // Each tab is built on its own, so typing in one never rebuilds another.
  const buildMeal = !inPlace && !editing && !meal && tab === 'recent'
    ? <ListActionRow title="Build a meal" detail="Combine several foods into one entry" onPress={() => startMeal()} />
    : null;
  const newSavedMeal = !editing && purpose === 'log' && tab === 'saved'
    ? (
      <ListActionRow
        title="New saved meal"
        detail="Macros you enter once, to log in a tap"
        onPress={() => {
          if (isLoggerSaving()) return;
          loadManual({ ...emptyManual, saveAsReusable: true });
          setTab('manual');
        }}
      />
    )
    : null;
  const pendingMeal = !inPlace && !editing && meal && paused
    ? <ListActionRow title="Resume pending meal" detail="Finish saving the meal you built" onPress={() => setPaused(false)} />
    : null;
  const recentTab = tab === 'recent' || showLibrary ? (
    <RecentTab
      userId={userId}
      opening={!appeared}
      shortlist={showLibrary ? {
        meal: legacyMealTypeForGroup(group),
        todayKey,
        openRecent: () => {
          if (isLoggerSaving()) return;
          Keyboard.dismiss();
          openTab('recent');
          setAllRecent(true);
        },
        openSaved: () => { Keyboard.dismiss(); openTab('saved'); },
      } : undefined}
    />
  ) : null;
  const savedTab = tab === 'saved' ? <SavedTab onEditSavedMeal={onEditSavedMeal} /> : null;
  const searchTab = tab === 'search' && !showLibrary ? <SearchTab query={query} /> : null;
  const scanTab = tab === 'scan'
    ? (
      <ScanTab
        takeScanRequest={inPlace ? takeScanRequest : undefined}
        key={captureKey}
        onCreateProduct={(barcode) => {
          loadManual({ ...emptyManual, saveAsReusable: true, barcodeBinding: barcode });
          setTab('manual');
        }}
      />
    )
    : null;
  const manualTab = tab === 'manual'
    ? (
      <ManualTab
        key={captureKey}
        draft={manual}
        retry={manualRetry}
        setDraft={updateManual}
        onPad={setManualPad}
        onDescribeText={describedInManual}
        onGeminiHandoff={
          gemini
            ? (description) => {
                // the hand-off is a tab switch too
                if (isLoggerSaving()) return;
                if (getLoggerClaims().busyClaims > 0) {
                  Alert.alert('Analysis still running', 'Wait for the current AI analysis to finish, then try again.');
                  return;
                }
                const handOff = () => {
                  setAi(emptyAi(description));
                  setTab('photo');
                  // the words arrive through Describe's door
                  setDoor('describe');
                };
                if (!aiHasDraft(ai)) {
                  handOff();
                  return;
                }
                Alert.alert('Replace the current AI meal?', 'Unsaved work on the AI tab will be discarded.', [
                  { text: 'Keep', style: 'cancel' },
                  { text: 'Replace', style: 'destructive', onPress: handOff },
                ]);
              }
            : undefined
        }
      />
    )
    : null;

  // ── The sheet's head: Search foods, then the lists and the entry methods ──
  const picking = !chosen && !(meal && mealReview && !paused);
  // The lists and the forms share one scroll view. Don't carry the keyboard's
  // scroll offset from a form into a list, or bury a title under the pinned
  // controls. Back from a food review returns to the list where it was opened.
  const scroll = useRef<KeyboardAwareScrollViewRef>(null);
  const listOffset = useRef(0);
  const page = picking ? (inPlace && isList(tab) ? (showLibrary ? 'suggestions' : tab) : `${purpose}:${tab}`) : chosen ? 'review' : 'meal';
  const previousPage = useRef(page);
  const rememberListPosition = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (picking && isList(tab)) listOffset.current = Math.max(0, event.nativeEvent.contentOffset.y);
  };
  useLayoutEffect(() => {
    const previous = previousPage.current;
    if (previous === page) return;
    previousPage.current = page;
    if (previous !== 'review' && page !== 'review') listOffset.current = 0;
    const y = previous === 'review' && isList(tab) && picking ? listOffset.current : 0;
    scroll.current?.scrollTo({ y, animated: false });
  }, [page, picking, tab]);
  // iOS can leave the top of an estimate just under the pinned controls
  // after Done. Finish revealing the total without moving a longer edit.
  useEffect(() => {
    if (!picking || tab !== 'photo' || !estimate || large) return;
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      const y = scroll.current?.getNativeScrollRef()?.scrollTop ?? 0;
      if (y > 0 && y < 72) scroll.current?.scrollTo({ y: 0, animated: true });
    });
    return () => hidden.remove();
  }, [picking, tab, estimate, large]);
  const shelf = inPlace && picking && isList(tab);
  const goHome = () => {
    if (isLoggerSaving()) return;
    Keyboard.dismiss();
    setAllRecent(false);
    showTab('recent');
  };
  const searchRow = picking && (!inPlace || shelf) ? (
    <SearchBarControls
      query={query}
      searching={searching}
      capture={inPlace ? capture : undefined}
      waiting={photoWaiting}
      onChange={(text) => {
        if (tabRef.current === 'search') setQuery(text);
      }}
      onFocus={startSearch}
      onCancel={cancelSearch}
    />
  ) : null;
  // While searching, the results sit right under the field.
  const lists = picking && !searching && !inPlace ? (
    <BrowseControls
      tab={tab}
      door={door}
      gemini={gemini}
      photoWaiting={photoWaiting}
      onSelectBrowse={openTab}
      onSelectMethod={chooseMethod}
    />
  ) : null;
  const mealLine = shelf ? (
    <MealBuilder
      count={capturing && meal ? meal.ingredients.length : null}
      calories={mealTotals?.calories ?? null}
      pending={paused}
      start={() => {
        Keyboard.dismiss();
        if (paused) setPaused(false);
        else startMeal();
      }}
      review={() => {
        Keyboard.dismiss();
        setReviewDetails(false);
        setMealReview(true);
      }}
      cancel={discardMeal}
    />
  ) : capturing && meal && !chosen ? (
    <MealProgressLine
      large={large}
      mealCount={mealCount}
      emptyIngredients={meal.ingredients.length === 0}
      onReview={() => setMealReview(true)}
    />
  ) : null;
  const errorLine = mealError ? (
    <BlancText variant="footnote" tone="live" style={{ marginHorizontal: 20, marginTop: 8 }}>
      {mealError}
    </BlancText>
  ) : null;
  // Leave room for fields above the keyboard on short phones and for
  // stacked controls at large text sizes. Keep the title and Search pinned.
  const scrollsWithContent = (large || (shelf && (short || searching)) || (short && (!isList(tab) || capturing))) && Boolean(lists || mealLine || errorLine);
  // Reveal the next row without pushing the name behind the pinned controls.
  // Manual uses centred 22 pt text views in its 52 pt rows.
  // With the shared toolbar, leave the following row and its padding
  // clear of the keys. The keyboard controller measures from the text.
  const formOffset = 52 + (short ? 8 : tab === 'manual' ? 12 : 24) + (manualPad ? 50 + 26 : 0);
  const showNextField = picking && (tab === 'manual' || (tab === 'photo' && estimate));
  const freshReview = inPlace && !savedTarget && !loggingSaved && inMeal && mealReview;
  const reviewTime = freshReview && meal
    ? [groupForReview(), meal.date === todayKey ? null : format(new Date(meal.date + 'T12:00:00'), 'MMM d'),
      format(timeAsDate(new Date(meal.date + 'T12:00:00'), meal.time), 'h:mm a')].filter(Boolean).join(' · ')
    : null;
  function groupForReview() {
    const options = meal && meal.date !== selectedKey ? groupsForDay(meal.date) : groups;
    const match = options.find((candidate) => candidate.id === meal?.groupId);
    return match ? nutritionGroupTitle(match, options) : NO_MEAL;
  }
  const caption = reviewTime ?? (inPlace && capturing && changesDestination
    ? 'Adds to ' + (group ? nutritionGroupTitle(group, groups) : dayWords)
    : subtitle);
  const canChange = changesDestination || (freshReview && !meal?.locked);
  const backToList = inPlace && picking && (tab !== 'recent' || allRecent);
  const analysisVisible = !chosen && !(meal && mealReview && !paused) && tab === 'photo';

  return (
    <LoggerProvider actions={loggerActions} state={loggerState} destination={loggerDestination} savedMeals={savedMeals}>
      <LoggerLeaveGuard
        baseUnsaved={baseUnsaved}
        estimate={estimate}
        savingChanged={savingChanged}
        reviewChanged={reviewChanged}
        editing={Boolean(editing)}
        closing={closing}
      />
      {inPlace ? <GlassField paused={!showLibrary || !picking} /> : null}
      <KeyboardAwareScrollView
        {...(inPlace ? glassTouchHandlers : undefined)}
        ref={scroll}
        showsVerticalScrollIndicator={false}
        // Keep Look up barcode, or the next nutrition row, above the pad's toolbar.
        bottomOffset={picking && tab === 'scan' ? 24 + 12 + 54 : showNextField ? formOffset : 24}
        style={{ flex: 1, backgroundColor: showLibrary && picking ? 'transparent' : c.ground }}
        contentContainerStyle={(showLibrary && picking) || freshReview || (inPlace && chosen) ? { flexGrow: 1, paddingBottom: 28 } : { paddingBottom: 48 }}
        stickyHeaderIndices={[0]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        // Scrolling closes a row left swiped open, as iOS lists do.
        onScrollBeginDrag={() => dismissOpenSwipeRow()}
        onScrollEndDrag={rememberListPosition}
        onMomentumScrollEnd={rememberListPosition}>
        <View style={{ backgroundColor: c.ground, paddingBottom: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 16 }}>
            {backToList ? (
              <HeaderBackButton onPress={searching ? cancelSearch : goHome} />
            ) : freshReview && !meal?.locked ? (
              <HeaderBackButton onPress={() => setMealReview(false)} />
            ) : shelf && capturing && !savedTarget && !loggingSaved ? (
              <HeaderBackButton onPress={() => meal?.ingredients.length ? setPaused(true) : discardMeal()} />
            ) : chosen && !openedOnFood ? (
              <HeaderBackButton onPress={() => setChosen(null)} />
            ) : loggingSaved && mealReview && !paused && !meal?.locked ? (
              // A saved meal's review goes back to the lists, as a food's does.
              <HeaderBackButton
                onPress={() => {
                  if (!reviewChanged) {
                    discardMeal();
                    return;
                  }
                  Alert.alert(SAVED_MEAL_STAYS.title, SAVED_MEAL_STAYS.message, [
                    { text: 'Keep', style: 'cancel' },
                    { text: 'Discard', style: 'destructive', onPress: discardMeal },
                  ]);
                }}
              />
            ) : (
              <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
            )}
            <View style={{ alignItems: 'center', flex: 1 }}>
              <BlancText variant="headline" accessibilityRole="header" numberOfLines={large ? undefined : 1} style={large ? { textAlign: 'center' } : undefined}>
                {freshReview ? 'Review meal' : inPlace && chosen && capturing ? 'Ingredient' : inPlace && picking && !shelf
                  ? tab === 'scan' ? 'Scan barcode' : tab === 'manual' ? 'Manual entry' : 'Log a meal'
                  : title}
              </BlancText>
              {caption ? (
                <Pressable
                  accessibilityRole={canChange ? 'button' : 'text'}
                  accessibilityLabel={canChange ? `${caption}. ${freshReview ? "Time, macros and saving options" : "Change"}` : caption}
                  disabled={!canChange}
                  onPress={freshReview ? () => {
                    setReviewDetails(!reviewDetails);
                    scroll.current?.scrollTo({ y: 0, animated: true });
                  } : chooseDestination}
                  // The pressable itself is 44 points tall around the 18-point line
                  // (and 16 wider each side); the negative margins give the room
                  // back, so the line and the title stay where they sit.
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingVertical: DESTINATION_REACH.vertical,
                    marginVertical: -DESTINATION_REACH.vertical,
                    paddingHorizontal: DESTINATION_REACH.horizontal,
                    marginHorizontal: -DESTINATION_REACH.horizontal,
                    opacity: pressed ? 0.5 : 1,
                  })}>
                  <BlancText variant="footnote" tone="graphite">
                    {caption}
                  </BlancText>
                  {canChange ? <SymbolView name={freshReview && reviewDetails ? "chevron.up" : "chevron.down"} size={10} weight="semibold" tintColor={c.graphite} style={{ marginLeft: 4 }} /> : null}
                </Pressable>
              ) : null}
            </View>
            {/* Save as meal has one way out: closing it cancels. */}
            {shelf ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More ways to log"
                onPress={moreMethods}
                style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
                <SymbolView name="ellipsis" size={20} weight="semibold" tintColor={c.ink} />
              </Pressable>
            ) : !freshReview && !(inPlace && chosen) && inMeal && !meal?.locked && keepsDraft && !loggingSaved ? (
              <HeaderDiscardButton onPress={() => { haptics.tap(); confirmDiscard(); }} />
            ) : (
              <View style={{ width: 44 }} />
            )}
          </View>

          {searchRow ? (
            <View style={{ marginHorizontal: 16, marginTop: 14, gap: 10 }}>
              {searchRow}
              {scrollsWithContent ? null : lists}
            </View>
          ) : null}
          {scrollsWithContent ? null : mealLine}
          {scrollsWithContent ? null : errorLine}
        </View>
        {/* Give back the pinned head's 8-point foot to keep the same spacing. */}
        {scrollsWithContent ? (
          <View style={{ marginTop: -8, paddingBottom: 8 }}>
            {lists ? <View style={{ marginHorizontal: 16, marginTop: 10, gap: 10 }}>{lists}</View> : null}
            {mealLine}
            {errorLine}
          </View>
        ) : null}

        {meal && mealReview && !paused ? (
          <MealReview
            inPlace={freshReview}
            details={reviewDetails}
            draft={meal}
            update={updateMeal}
            userId={userId}
            savedTarget={savedTarget}
            saveOnly={Boolean(saveFrom) && !savedTarget}
            editingEntryId={editingMealEntryId}
            groupLocked={groupLocked}
            storageFailed={storageFailed}
            onAddIngredients={() => setMealReview(false)}
            onPause={() => setPaused(true)}
            onSaved={() => {
              settledMealIds.current.add(meal.entryId);
              clearMealDraft(userId, draftKey);
              if (savedTarget || saveFrom) {
                void reloadSavedMeals();
                void loadYouMeals();
              }
              // a meal saved for later leaves the day's log as it was
              if (saveFrom && !savedTarget) {
                announce('Meal saved');
                setClosing(true);
              } else complete();
            }}
          />
        ) : chosen ? (
          <FoodReviewSlot
            key={chosen.food.id}
            food={chosen.food}
            meta={chosen.meta}
            servings={chosen.servings}
            onAmountChange={
              editing?.food?.id === chosen.food.id
                ? (servings) => updateManual((draft) => ({ ...draft, servings: servings === null ? '' : String(servings) }))
                : undefined
            }
            canChangeFood={openedOnFood}
            onChangeFood={() => setChosen(null)}
          />
        ) : (
          <View style={showLibrary ? { flexGrow: 1 } : undefined}>
            {inPlace && (showAll || tab === 'saved') ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 16, marginTop: 8 }}>
                <BlancText variant="headline" accessibilityRole="header" style={{ flex: 1 }}>{showAll ? 'Recent foods' : 'Saved foods'}</BlancText>
                <TextAction label="Done" onPress={goHome} />
              </View>
            ) : null}
            {/* Only the entry forms need fresh state after adding an ingredient.
                Remounting the lists replays the row animations over themselves. */}
            {recentTab}
            {savedTab}
            {buildMeal}
            {newSavedMeal}
            {pendingMeal}
            {searchTab}
            {scanTab}
            {manualTab}
          </View>
        )}
        {/* The active analysis tab stays mounted while hidden: work in flight and
            retry-safe ids survive a tab switch or a food review. Only starting
            the next ingredient capture drops the old analysis. */}
        {gemini ? (
          <View key={`ai-${captureKey}`} style={analysisVisible ? undefined : { display: 'none' }}>
            <AiTab draft={ai} setDraft={setAi} cameraRequest={cameraRequest} addPhotoRequest={addPhotoRequest} focusRequest={focusRequest} />
          </View>
        ) : photo ? (
          <View key={`photo-${captureKey}`} style={analysisVisible ? undefined : { display: 'none' }}>
            <LazyPhotoTab draft={photo} setDraft={updatePhoto} cameraRequest={cameraRequest} addPhotoRequest={addPhotoRequest} />
          </View>
        ) : null}
      </KeyboardAwareScrollView>
      {/* The native number pad floats Next or Done above the keys on iOS 26.
          Keep fields from showing through the toolbar behind that button. */}
      <KeyboardStickyView accessible={false} style={{ position: 'absolute', left: 0, right: 0, bottom: -50, backgroundColor: c.ground }}>
        {manualPad && picking && tab === 'manual' ? (
          <View style={{ paddingHorizontal: 16, minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 20, borderTopWidth: 1, borderTopColor: c.track }}>
            {manualPad.next ? <TextAction label="Next" onPress={manualPad.next} /> : null}
            <TextAction label="Done" onPress={Keyboard.dismiss} strong />
          </View>
        ) : null}
        <View style={{ height: 50 }} />
      </KeyboardStickyView>
    </LoggerProvider>
  );
}
