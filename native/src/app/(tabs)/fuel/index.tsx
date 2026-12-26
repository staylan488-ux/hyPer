import { presentChoices } from '~/lib/choices';
import { addWeeks, format, isAfter, isSameDay, startOfDay } from 'date-fns';
import { router, Stack, useFocusEffect, useLocalSearchParams, useNavigation, type NativeStackNavigationProp } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { Alert, Pressable, ScrollView, useWindowDimensions, View, type AlertButton } from 'react-native';
import { create } from 'zustand';
import Animated, { LayoutAnimationConfig, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useSignalReturns } from '@/hooks/useRetryWhenBack';
import { getLogDate } from '@/lib/nutritionLogUtils';
import { fuelDaySummary, warnsOverTarget, type FuelMacro } from '@/lib/fuelSummary';
import type { NutritionGoal } from '@/lib/nutritionCalculator';
import { decodeMealComposition } from '@/lib/mealComposition';
import { weekDays } from '@/lib/nutritionCalendar';
import { canReorderNutritionGroup, offersMoveToPreviousDay } from '@/lib/nutritionDay';
import { NO_MEAL, nutritionGroupTitle } from '@/lib/nutritionGroups';
import { servingLabel, sortLedgerEntries } from '@/lib/nutritionLedger';
import { logMacro, sumMacros } from '@/lib/nutritionMacros';
import { alreadyOnDay } from '@/lib/repeatEntries';
import { readSavedFoodsCache, subscribeSavedFoodsCache } from '@/lib/savedFoodsCache';
import { canSaveAsMeal } from '@/lib/savedMealFromLog';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { Food, NutritionGroup } from '@/types';
import { Masthead, row, TextAction } from '~/components/DailyPage';
import { FuelOverview, WholeDay } from '~/fuel/WholeDay';
import { adaptive } from '~/lib/adaptive';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { showActionSheet, type MenuAction } from '~/components/HoldMenu';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row, type DetailParts } from '~/components/Row';
import { Section } from '~/components/Section';
import { SwipeRow } from '~/components/SwipeRow';
import { scrolledFromRest, tabBarCover, TabScroll } from '~/components/TabScroll';
import { UndoBar } from '~/components/UndoBar';
import { Track } from '~/components/Track';
import { DayMark } from '~/fuel/DayMark';
import { GapRow } from '~/fuel/GapPicks';
import { announce, screenReaderRunning, speak, useAnnounce, useLargeText, useReduceMotion, useScreenReader } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { dayKey, fuelMonthBeside, prepareFuelMonth, todayLogsInMatchingMeal, useFuelDay, useFuelStore, useTodayKey, type FoodLog } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { foldHolds, foldMeal, mealFoldKey, unfoldMeal, useMealFold } from '~/lib/mealFolds';
import { blockExit, figureLayout, mealExit, rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { useTabBarExpand, useWorkoutBarShown } from '~/lib/workoutBar';
import { useYouMealsStore } from '~/lib/you';
import { figureLead, restingFigure, space, useBlanc } from '~/theme/blanc';

const logFood = (day: string, group?: string) => router.push({ pathname: '/log-food', params: group ? { day, group } : { day } });
type FuelParams = { from?: string };

/** The month sheet, from the date under the title. */
const openMonth = () => {
  haptics.tap();
  router.push('/fuel-month');
};

const CHECK_CONNECTION = 'Check your connection and try again.';
const DELETE_UNCONFIRMED = "Couldn't confirm the delete";
const DELETE_UNCONFIRMED_MESSAGE = 'It may have gone through. Fuel shows what is saved once it reads the day again; check your connection.';

/** How long Undo stays after a delete, as Train's skip does; longer with VoiceOver. */
const UNDO_MS = 5000;
const UNDO_MS_SCREEN_READER = 20000;

/**
 * The entry just deleted, to take back from the bar at the foot for a few
 * seconds (`key` starts that time again), whether Undo is putting it back,
 * and how many of Fuel's alerts are up: the bar's time stands still behind them.
 */
const useDeletedEntry = create<{ entry: FoodLog | null; key: number; restoring: boolean; alerts: number }>(() => ({ entry: null, key: 0, restoring: false, alerts: 0 }));

/**
 * One of Fuel's alerts: a failure, or Copy again's question. While it is up,
 * the Undo bar keeps whatever it offers then (the alert covers it); once
 * dismissed, by any button, that offer gets its full time again.
 */
function holdingUndoAlert(title: string, message: string, buttons: AlertButton[] = [{ text: 'OK' }]) {
  useDeletedEntry.setState((state) => ({ alerts: state.alerts + 1 }));
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    useDeletedEntry.setState((state) => ({ alerts: Math.max(0, state.alerts - 1), key: state.key + 1 }));
  };
  Alert.alert(
    title,
    message,
    buttons.map((button) => ({
      ...button,
      onPress: (value?: string) => {
        release();
        button.onPress?.(value);
      },
    })),
    { cancelable: true, onDismiss: release },
  );
}

/** Deletes an entry at once and offers Undo at the foot, which puts it back as it was. */
function deleteWithUndo(log: FoodLog) {
  useDeletedEntry.setState((state) => ({ entry: log, key: state.key + 1, restoring: false }));
  // A failed delete keeps its Undo: its answer may have been lost after the
  // row went, and Undo writes the row back as it was either way. Its alert
  // says only what is known; the store reads the day again to show what the
  // server has.
  report(useFuelStore.getState().deleteEntry(log.id), DELETE_UNCONFIRMED, DELETE_UNCONFIRMED_MESSAGE);
}

/**
 * Undo: the bar stays, busy, until the entry is confirmed back. Its failure
 * offers Try again for that entry alone; one a newer delete has taken the
 * bar from only says so. Either alert holds the bar while it is up.
 */
function undoDelete() {
  const { entry, restoring } = useDeletedEntry.getState();
  if (!entry || restoring) return;
  useDeletedEntry.setState({ restoring: true });
  const name = entry.food?.name ?? 'Food';
  void useFuelStore
    .getState()
    .restoreEntry(entry)
    .catch(() => false)
    .then((ok) => {
      // Not when a newer delete has the bar now, or Fuel was left.
      const shown = useDeletedEntry.getState().entry === entry;
      if (ok) {
        if (shown) useDeletedEntry.setState({ entry: null, restoring: false });
        haptics.success();
        announce(`${name} back`);
        return;
      }
      haptics.error();
      if (!shown) {
        holdingUndoAlert('Not put back', `${name} couldn't be put back. Check your connection.`);
        return;
      }
      useDeletedEntry.setState({ restoring: false });
      holdingUndoAlert('Not put back', CHECK_CONNECTION, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Try again',
          onPress: () => {
            if (useDeletedEntry.getState().entry === entry) undoDelete();
          },
        },
      ]);
    });
}

/**
 * The week strip's cells are a fixed seven across: their text stops growing
 * at about iOS's largest standard size, as Calendar's do.
 */
const DAY_CELL_TEXT_MAX = 1.3;

/**
 * A Fuel write's result: a success tick, or an error buzz and an alert, so a
 * failed delete or move is never silent.
 */
function report(write: Promise<boolean>, failure: string, message = CHECK_CONNECTION) {
  void write
    .catch(() => false)
    .then((ok) => {
      if (ok) {
        haptics.success();
        return;
      }
      haptics.error();
      holdingUndoAlert(failure, message);
    });
}

/**
 * A past day's meal (or one entry) logged again today: the same foods and
 * amounts at the same times, in today's matching meal; Fuel then shows today.
 * When today's meal already has all of them, it asks before doubling it.
 */
function copyToToday(logs: FoodLog[], group: NutritionGroup | null) {
  const copy = () => report(useFuelStore.getState().copyToToday(logs, group), 'Not copied');
  const inMeal = todayLogsInMatchingMeal(group);
  if (inMeal && alreadyOnDay(logs, inMeal)) {
    holdingUndoAlert('Copy again?', logs.length === 1 ? "Today's meal already has this food." : "Today's meal already has these foods.", [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Copy', onPress: copy },
    ]);
    return;
  }
  copy();
}

/**
 * The saved meals this session last read (Log food's Saved list, else You's),
 * so a built saved meal logged from Saved does not offer Save as meal again.
 * Watched once at FuelScreen, not per row: Save as meal closes without
 * refreshing Fuel, and the offer follows the list it reloads.
 */
function useKnownSavedMeals(userId: string | undefined) {
  const logged = useSyncExternalStore(subscribeSavedFoodsCache, () => readSavedFoodsCache(userId));
  const you = useYouMealsStore((state) => state.meals);
  return logged ?? you;
}

/** Matches `savedMealFromLog`'s normalized food-name key for O(1) per-row lookup. */
const savedMealNameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** Indexes saved meals by normalized name once per list change to avoid O(R * S) scans in rows. */
function indexSavedMeals(meals: readonly Food[] | null | undefined): Map<string, Food[]> {
  const byName = new Map<string, Food[]>();
  if (!meals?.length) return byName;
  for (const meal of meals) {
    const key = savedMealNameKey(String(meal.name ?? ''));
    const bucket = byName.get(key);
    if (bucket) bucket.push(meal);
    else byName.set(key, [meal]);
  }
  return byName;
}

/** O(1) lookup wrapper over `canSaveAsMeal` using the screen-level saved-meals index. */
function canSaveEntriesAsMeal(entries: readonly FoodLog[], savedMealsByName: ReadonlyMap<string, Food[]>): boolean {
  const foods = entries.filter((entry) => entry.food && Number(entry.servings) > 0);
  if (foods.length === 0) return false;
  if (foods.length > 1) return true;
  const food = foods[0].food!;
  const matches = savedMealsByName.get(savedMealNameKey(String(food.name ?? '')));
  return canSaveAsMeal(foods, matches);
}

/** Opens the meal builder with these foods at the amounts eaten, to keep as a saved meal; nothing is logged. */
function saveAsMeal(logs: FoodLog[]) {
  const ids = logs.filter((log) => log.food).map((log) => log.id);
  if (ids.length > 0) router.push({ pathname: '/log-food', params: { saveEntries: ids.join(',') } });
}

/** Opens the targets with that number's field ready to type, as You's Targets does. */
const editTarget = (focus: 'calories' | 'protein' | 'carbs' | 'fat') => {
  haptics.tap();
  router.push({ pathname: '/targets-edit', params: { focus } });
};

/**
 * Whether the day's entries offer Move to yesterday, read from the clock on
 * every render like today's key: the offer ends at 5 am, and the compiler
 * would otherwise keep the answer until the day's entries change.
 */
function useLateNight(live: boolean, logs: FoodLog[]) {
  return live && offersMoveToPreviousDay(logs);
}

export default function FuelScreen() {
  const target = useAppStore((state) => state.macroTarget);
  const userId = useAuthStore((state) => state.user?.id);
  // Only a saved target is measured against: before the account's targets
  // load nothing is shown, and with none saved, one quiet line asks for one.
  const targetKnown = useAppStore((state) => Boolean(userId) && state.macroTargetLoadedForUserId === userId);
  const kcalTarget = target && target.calories > 0 ? target.calories : null;
  // Bulking, going past a target is a good day, not a red one.
  const goal = useAppStore((state) => state.nutritionProfile?.goal);
  const { selected, logs, groups, loaded, status } = useFuelDay();
  const savedMeals = useKnownSavedMeals(userId);
  const savedMealsByName = useMemo(() => indexSavedMeals(savedMeals), [savedMeals]);
  // The latest delete's Undo, for a few seconds; leaving Fuel lets it go.
  const deleted = useDeletedEntry((state) => state.entry);
  const deletedKey = useDeletedEntry((state) => state.key);
  const restoring = useDeletedEntry((state) => state.restoring);
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const [diaryDay, setDiaryDay] = useState<string | null>(null);
  const expanded = expandedDay === selected;
  const diary = diaryDay === selected;
  const workoutBar = useWorkoutBarShown((state) => state.shown);
  useEffect(() => {
    if (!deleted) return;
    const timer = setTimeout(() => {
      const state = useDeletedEntry.getState();
      if (state.key === deletedKey && !state.restoring && state.alerts === 0) useDeletedEntry.setState({ entry: null });
    }, screenReaderRunning() ? UNDO_MS_SCREEN_READER : UNDO_MS);
    return () => clearTimeout(timer);
  }, [deleted, deletedKey]);
  useEffect(() => () => useDeletedEntry.setState({ entry: null, restoring: false }), []);
  const monthLogs = useFuelStore((state) => state.logs);
  const selectedDate = new Date(`${selected}T12:00:00`);
  // Read on every render and handed down, so the rows' "today" changes at
  // midnight with the screen's rather than staying memoized with their entries.
  const todayKey = useTodayKey();
  const live = selected === todayKey;
  const totals = sumMacros(logs);
  const summary = fuelDaySummary({ totals, target, live, selectedDate, goal });
  // The diary still owns just one month. Only the strip needs the days on
  // the other side of a month boundary, sharing Fuel's usual read ahead.
  const strip = !adaptive || expanded;
  const beside = loaded ? fuelMonthBeside(selected, strip) : null;
  const returns = useSignalReturns();
  const [edge, setEdge] = useState<{ userId: string; month: string; logs: FoodLog[] } | null>(null);
  useFocusEffect(useCallback(() => {
    if (!beside || strip) return;
    const timer = setTimeout(() => void prepareFuelMonth(beside), 800);
    return () => clearTimeout(timer);
  }, [beside, strip]));
  useEffect(() => {
    if (!strip || !beside || !userId) return;
    let current = true;
    void prepareFuelMonth(beside, true).then((logs) => {
      if (current && logs) setEdge({ userId, month: beside, logs });
    });
    return () => { current = false; };
  }, [beside, strip, userId, monthLogs, returns]);
  const edgeLogs = edge && edge.userId === userId && edge.month === beside ? edge.logs : null;
  const dayKcal = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const log of edgeLogs ? monthLogs.concat(edgeLogs) : monthLogs) {
      byDay.set(log.date, (byDay.get(log.date) ?? 0) + (logMacro(log, 'calories') ?? 0));
    }
    return byDay;
  }, [monthLogs, edgeLogs]);
  const lateNight = useLateNight(live, logs);
  // The capped figure and the words beside it outgrow one line from the larger
  // standard sizes on; then the words go under the figure.
  const { height, fontScale } = useWindowDimensions();
  const grown = fontScale > 1;
  const figureSize = adaptive ? 30 : 56;
  const reduceMotion = useReduceMotion();
  const diaryScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const mastheadHeight = useRef(0);
  const scrollOffset = useSharedValue(0);
  // Leave a visible editor alone. If the floating bars cover it, reveal
  // its bottom padding without stopping halfway through the title.
  const revealPortion = useCallback((bottom: number) => {
    const overlap = bottom - (height - tabBarCover(workoutBar));
    if (overlap <= 0) return;
    const y = Math.max(mastheadHeight.current, scrollOffset.get() + overlap);
    diaryScroll.current?.scrollTo({ y, animated: !reduceMotion });
  }, [height, workoutBar, scrollOffset, reduceMotion]);
  const loadFailed = status === 'error' && !loaded;
  useAnnounce(loadFailed ? "This day's food could not load." : null);
  const c = useBlanc();
  // Every day is written as Today writes its date ("Monday, November 2"), with the year only when it differs.
  const thisYear = selected.slice(0, 4) === todayKey.slice(0, 4);
  const dayLine = format(selectedDate, thisYear ? 'EEEE, MMMM d' : 'EEEE, MMMM d, yyyy');
  // Preserve the scroll position across days. When the date under Fuel
  // passes behind the bar, keep a past date visible next to the +.
  const [dateInBar, setDateInBar] = useState(false);
  const pastDate = useSharedValue(false);
  // A widget tap asks for today's figures. Consume it once, after navigation
  // succeeds. If the date was scrolled away, give that visit a fresh scroll
  // view so iOS positions the large title itself. Tab taps keep their place.
  const { from } = useLocalSearchParams<FuelParams>();
  const navigation = useNavigation<NativeStackNavigationProp<{ index: FuelParams }>>();
  const [widgetVisit, setWidgetVisit] = useState(0);
  useLayoutEffect(() => {
    if (from !== 'widget') return;
    const diary = useFuelStore.getState();
    if (diary.selected !== todayKey) diary.select(todayKey);
    if (pastDate.get()) {
      pastDate.set(false);
      setDateInBar(false);
      setWidgetVisit((visit) => visit + 1);
      useTabBarExpand.getState().expand();
    }
    // This screen is mounted before the global router on a cold launch.
    navigation.setParams({ from: undefined });
  }, [from, navigation, todayKey, pastDate]);
  const onScrollY = (y: number) => {
    'worklet';
    if (adaptive) {
      scrollOffset.set(y);
      return;
    }
    const hidden = scrolledFromRest(y) > 84;
    if (pastDate.get() === hidden) return;
    pastDate.set(hidden);
    scheduleOnRN(setDateInBar, hidden);
  };
  // A day with nothing logged shows no figures (no 0 kcal, no 0 g): only Nothing logged and Log food.
  const empty = loaded && logs.length === 0;

  // The day's groups in order, Unassigned first when it has entries. Empty
  // named meals stay out of the way; a meal or snack added by hand stays.
  const groupIds = new Set(groups.map((group) => group.id));
  const unassigned = sortLedgerEntries(logs.filter((log) => !log.group_id || !groupIds.has(log.group_id)));
  const sections = groups
    .map((group) => ({ group, logs: sortLedgerEntries(logs.filter((log) => log.group_id === group.id)) }))
    .filter((section) => section.logs.length > 0 || !section.group.label);
  const visibleMeals = new Set(sections.map(({ group }) => group.id));

  // Pull down: the shown day's month and the targets, fresh.
  const [refreshing, setRefreshing] = useState(false);
  // .finally rather than try/finally, which the React Compiler can't compile.
  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([useFuelStore.getState().refresh(), useAppStore.getState().fetchMacroTarget().catch(() => {})]).finally(() =>
      setRefreshing(false),
    );
  };

  return (
    <>
      <Stack.Screen
        options={{
          headerShown: !adaptive,
          title: !live && dateInBar ? format(selectedDate, thisYear ? 'EEE, MMM d' : 'MMM d, yyyy') : 'Fuel',
          // After editing an older entry, get back to today's diary in one tap.
          unstable_headerLeftItems: adaptive ? undefined : () => live ? [] : [{
            type: 'button',
            label: 'Today',
            onPress: () => {
              haptics.select();
              const diary = useFuelStore.getState();
              diary.select(diary.todayKey);
            },
          }],
          // The date under the title opens the month; the clock opens the
          // logged days by week, in Train's History's place, with + at the edge.
          unstable_headerRightItems: adaptive ? undefined : () => [
            {
              type: 'button',
              label: 'History',
              icon: { type: 'sfSymbol', name: 'clock.arrow.circlepath' },
              onPress: () => {
                haptics.tap();
                router.push('/fuel/history');
              },
            },
            {
              type: 'button',
              label: 'Log food',
              icon: { type: 'sfSymbol', name: 'plus' },
              onPress: () => {
                haptics.tap();
                logFood(useFuelStore.getState().selected);
              },
            },
          ],
        }}
      />
      {/* iOS includes the floating bars in its adjusted inset. Allow scrollTo
          to use that space even when the content itself fits the viewport. */}
      <TabScroll
        key={widgetVisit}
        ref={diaryScroll}
        masthead={adaptive}
        scrollToOverflowEnabled={adaptive}
        automaticallyAdjustKeyboardInsets={adaptive}
        keyboardShouldPersistTaps={adaptive ? 'handled' : undefined}
        restoreTabsOnExit={adaptive}
        onScrollY={onScrollY}
        refresh={{ refreshing, refresh }}>
        <View>
        {adaptive ? (
          <>
            <Masthead title="Fuel" onLayout={(event) => { mastheadHeight.current = event.nativeEvent.layout.height; }}>
              <View style={[row, { flexWrap: 'wrap', flexShrink: 1, justifyContent: 'flex-end' }]}>
                {!live ? <TextAction label="Today" onPress={() => useFuelStore.getState().select(todayKey)} /> : null}
                <Pressable onPress={openMonth} accessibilityLabel={dayLine} accessibilityHint="Opens calendar" accessibilityRole="button" style={[row, { minHeight: 44 }]}>
                  <BlancText variant="secondary" tone="graphite">{format(selectedDate, thisYear ? 'EEE, MMM d' : 'MMM d, yyyy')}</BlancText>
                  <SymbolView name="chevron.down" size={11} tintColor={c.graphite} />
                </Pressable>
                <TextAction iconOnly label="History" symbol="clock.arrow.circlepath" onPress={() => router.push('/fuel/history')} />
              </View>
            </Masthead>
            {!loadFailed ? (
              <FuelOverview
                scope={userId + ':' + selected}
                totals={loaded ? totals : null}
                target={targetKnown ? kcalTarget : null}
                protein={targetKnown ? target?.protein : undefined}
                goal={goal}
                live={live}
                expanded={expanded}
                press={{ accessibilityState: { expanded }, accessibilityHint: expanded ? 'Hides daily totals and targets' : 'Shows daily totals and targets' }}
                open={() => setExpandedDay(expanded ? null : selected)}
                log={() => logFood(selected)}
              />
            ) : null}
          </>
        ) : (
          <>
        {/* The date under the large title is the month's button, with the
            small chevron Log food's destination line has. It stays in the
            page, so the native large title keeps its collapse. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={dayLine}
          accessibilityHint="Opens the month"
          // a 15-point line, 44 points to touch
          hitSlop={{ top: 12, bottom: 12, left: space.gutter, right: 16 }}
          onPress={openMonth}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', marginHorizontal: space.gutter, marginTop: 2, opacity: pressed ? 0.5 : 1 })}>
          <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>
            {dayLine}
          </BlancText>
          <SymbolView name="chevron.down" size={11} weight="semibold" tintColor={c.graphite} style={{ marginLeft: 4 }} />
        </Pressable>

          </>
        )}
        {strip ? (
        <Animated.View entering={adaptive ? rowEnter : undefined} exiting={adaptive ? blockExit : undefined}>
        <WeekStrip selected={selectedDate} dayKcal={dayKcal} target={kcalTarget} goal={goal} todayKey={todayKey} />

        {/* The day's figure, its line and the macros are one card, so every
            line starts at the card's inset; each part opens the targets, the
            numbers they measure against. */}
        {empty && !adaptive ? null : (
          <Label style={{ overflow: 'hidden', marginTop: 12 }}>
            <Pressable
              accessibilityRole="button"
              // The figure, its target and the line under it, as one fact.
              accessibilityLabel={speak(
                kcalTarget
                  ? loaded
                    ? `${formatWhole(totals.calories)} of ${formatWhole(kcalTarget)} kcal${live ? ` · ${summary.logLine}` : ''}`
                    : `Target ${formatWhole(kcalTarget)} kcal`
                  : loaded
                    ? `${formatWhole(totals.calories)} kcal`
                    : 'Calories',
              )}
              accessibilityHint={kcalTarget ? 'Edits your calorie target' : 'Sets your calorie target'}
              onPress={() => editTarget('calories')}
              // As Today's Fuel block: the figure's line box carries its own room above the digits, so the top is a little less.
              // Text on the gutter; the line ends on the gutter too, as every right edge on the page.
              style={({ pressed }) => ({ paddingLeft: space.labelPad, paddingRight: space.gutter, paddingTop: 14, paddingBottom: 6, backgroundColor: pressed ? c.pressed : 'transparent' })}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, ...(grown ? { flexWrap: 'wrap' } : null) }}>
                {/* never a 0 that only means "not loaded yet"; a logged food rolls the digits */}
                <RollingText variant="figure" size={figureSize} style={{ ...restingFigure, letterSpacing: -1.25, marginLeft: figureLead(loaded ? formatWhole(totals.calories) : '–', figureSize, { tabular: false }) }}>
                  {loaded ? formatWhole(totals.calories) : '–'}
                </RollingText>
                <Animated.View layout={figureLayout} style={grown ? { flexShrink: 1 } : undefined}>
                  <BlancText variant="secondary" tone="graphite">
                    {kcalTarget ? `of ${formatWhole(kcalTarget)} kcal` : 'kcal'}
                  </BlancText>
                </Animated.View>
              </View>
              {/* The line appears with the day's food, at its value: it holds its
                  place while the day loads rather than filling from a 0 it never was. */}
              {kcalTarget ? (
                <View style={{ marginTop: 10, height: 3 }}>
                  {loaded ? <Track progress={totals.calories / kcalTarget} warnOver={warnsOverTarget('calories', goal)} /> : null}
                </View>
              ) : null}
              {!kcalTarget && targetKnown ? (
                <BlancText variant="secondary" tone="graphite" style={{ marginTop: 10 }}>
                  Set a calorie target
                </BlancText>
              ) : null}
            </Pressable>
            {/* The macros sit side by side under the figure, so the day's food starts on the first screen:
                three columns set apart by space, with no rules between them.
                At the accessibility text sizes they stack as rows. */}
            {grown ? (
              <>
                <Hairline />
                <MacroRow macro="protein" value={totals.protein} target={target?.protein || null} loaded={loaded} goal={goal} />
                <Hairline />
                <MacroRow macro="carbs" value={totals.carbs} target={target?.carbs || null} loaded={loaded} goal={goal} />
                <Hairline />
                <MacroRow macro="fat" value={totals.fat} target={target?.fat || null} loaded={loaded} goal={goal} />
              </>
            ) : (
              <View style={{ flexDirection: 'row' }}>
                <MacroColumn macro="protein" value={totals.protein} target={target?.protein || null} loaded={loaded} goal={goal} place="first" />
                <MacroColumn macro="carbs" value={totals.carbs} target={target?.carbs || null} loaded={loaded} goal={goal} />
                <MacroColumn macro="fat" value={totals.fat} target={target?.fat || null} loaded={loaded} goal={goal} place="last" />
              </View>
            )}
          </Label>
        )}

        </Animated.View>
        ) : null}
        {/* The reminder must be able to open the picks even with totals folded. */}
        {userId ? (
          <Label>
            <GapRow userId={userId} day={todayKey} active={live && loaded} totals={totals} target={target} goal={goal} dayLogs={logs} />
          </Label>
        ) : null}
        <Animated.View layout={adaptive ? rowLayout : undefined}>
        {adaptive && loaded ? (
          <WholeDay
            key={selected}
            logs={logs}
            live={live}
            meals={diary}
            hasGroups={sections.length > 0}
            revealPortion={revealPortion}
            showMeals={(show) => setDiaryDay(show ? selected : null)}
            renderEntry={(entry, adjust, adjusting) => (
              <EntryRow key={entry.id} compact adjust={adjust} adjusting={adjusting} log={entry} groups={groups} lateNight={lateNight} todayKey={todayKey} savedMealsByName={savedMealsByName} />
            )}
          />
        ) : null}
        {!adaptive || diary ? (
        <Animated.View entering={adaptive ? rowEnter : undefined} exiting={adaptive ? blockExit : undefined}>
        {/* One day's list: rows and meals fold away and close up when removed.
            Moving to another day swaps the whole list without that motion. */}
        <LayoutAnimationConfig key={selected} skipEntering skipExiting>
          <View>
            {unassigned.length > 0 ? (
              <Animated.View key="unassigned" entering={rowEnter} exiting={blockExit} layout={rowLayout}>
                <MealSection title={NO_MEAL} logs={unassigned} groups={groups} lateNight={lateNight} day={selected} todayKey={todayKey} userId={userId} savedMealsByName={savedMealsByName} />
              </Animated.View>
            ) : null}
            {/* A reorder swaps two blocks in place. Sliding them through
                each other superimposed both sets of text. Folds and edits
                keep the same order and still slide the rows below them. */}
            {sections.map(({ group, logs: entries }) => (
              <Animated.View key={`${group.id}:${group.sort_order}`} entering={rowEnter} exiting={mealExit} layout={rowLayout}>
                <MealSection title={nutritionGroupTitle(group, groups)} group={group} logs={entries} groups={groups} visibleMeals={visibleMeals} lateNight={lateNight} day={selected} todayKey={todayKey} userId={userId} savedMealsByName={savedMealsByName} />
              </Animated.View>
            ))}

            {!adaptive && loaded && logs.length === 0 ? (
              <Animated.View entering={rowEnter} exiting={blockExit} layout={rowLayout} style={{ marginTop: 36, alignItems: 'center', gap: 6, paddingHorizontal: space.gutter }}>
                <BlancText variant="bodyStrong">{live ? 'Nothing logged yet' : 'Nothing logged'}</BlancText>
                <Capsule title="Log food" onPress={() => logFood(selected)} style={{ marginTop: 12, alignSelf: 'center' }} />
                {live && targetKnown && !kcalTarget ? (
                  <Capsule title="Set a calorie target" variant="quiet" onPress={() => router.push('/you/targets')} style={{ marginTop: 4, alignSelf: 'center' }} />
                ) : null}
              </Animated.View>
            ) : null}

            {/* More food for a day that has begun; a new meal or snack is made in Log food's destination menu. */}
            {!adaptive && loaded && logs.length > 0 ? (
              <Animated.View entering={rowEnter} exiting={blockExit} layout={rowLayout} style={{ alignItems: 'center', marginTop: 28 }}>
                <Capsule title="Log food" variant="quiet" onPress={() => logFood(selected)} style={{ alignSelf: 'center' }} />
              </Animated.View>
            ) : null}
          </View>
        </LayoutAnimationConfig>

        </Animated.View>
        ) : null}
        </Animated.View>
        {loadFailed ? (
          <View style={{ margin: space.gutter, alignItems: 'center', gap: 12 }}>
            <BlancText variant="secondary" tone="live" style={{ textAlign: 'center' }}>
              This day’s food could not load.
            </BlancText>
            <Capsule title={refreshing ? 'Trying…' : 'Try again'} variant="quiet" disabled={refreshing} onPress={() => void refresh()} style={{ alignSelf: 'center' }} />
          </View>
        ) : null}
        </View>
      </TabScroll>

      <UndoBar label={deleted ? `${deleted.food?.name ?? 'Food'} deleted` : null} bottom={tabBarCover(workoutBar) + 8} busy={restoring} onUndo={undoDelete} />
    </>
  );
}

/**
 * Monday-first week, the training week's; swipe for the week before or after.
 * Future days are not selectable. Under each date, the chosen one too, how
 * far its food went toward the target.
 */
function WeekStrip({ selected, dayKcal, target, goal, todayKey }: {
  selected: Date;
  dayKcal: Map<string, number>;
  target: number | null;
  goal: NutritionGoal | undefined;
  todayKey: string;
}) {
  const screenReader = useScreenReader();
  // iOS knows the destination at finger-up. Load the diary then, keeping
  // the existing pages under the native scroll until it finishes sliding.
  const [turn, setTurn] = useState<{ from: Date; to: string } | null>(null);
  const anchor = turn?.to === dayKey(selected) ? turn.from : selected;
  const days = weekDays(anchor);
  const now = startOfDay(new Date(`${todayKey}T12:00:00`));
  const dateForWeek = (weeks: number) => {
    const date = addWeeks(anchor, weeks);
    return isAfter(startOfDay(date), now) ? now : date;
  };
  const go = (weeks: number, sliding = false) => {
    const next = dateForWeek(weeks);
    if (isSameDay(next, selected)) return null;
    setTurn(sliding ? { from: anchor, to: dayKey(next) } : null);
    haptics.select();
    useFuelStore.getState().select(dayKey(next));
    return next;
  };
  // Native paging keeps the dates under the finger, even while the diary
  // is busy. As in History, only the middle page is interactive.
  const { width } = useWindowDimensions();
  const monday = dayKey(days[0]);
  const hasNext = isAfter(now, days[6]);
  // The spoken week actions update the same seven buttons so focus stays put.
  const offsets = screenReader ? [0] : hasNext ? [-1, 0, 1] : [-1, 0];

  const weekActions = [
    { name: 'previousWeek', label: 'Previous week' },
    ...(isSameDay(selected, now) ? [] : [{ name: 'nextWeek', label: 'Next week' }]),
  ];

  return (
    <ScrollView
      // Start each week centred. Reusing the previous scroll position and
      // correcting it in a layout effect briefly shows the wrong week on iOS.
      key={screenReader ? 'spoken' : monday}
      horizontal
      scrollEnabled={!screenReader}
      pagingEnabled
      decelerationRate="fast"
      directionalLockEnabled
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollsToTop={false}
      contentOffset={{ x: screenReader ? 0 : width, y: 0 }}
      style={{ marginTop: 12, flexGrow: 0 }}
      onScrollEndDrag={({ nativeEvent }) => {
        const { contentOffset, targetContentOffset } = nativeEvent;
        const page = Math.round((targetContentOffset?.x ?? width) / width);
        if (page === 0 || (page === 2 && hasNext)) {
          go(page - 1, Math.abs(contentOffset.x - page * width) > 1);
        } else if (!hasNext && contentOffset.x > width + 24) {
          // A further pull from earlier this week returns to today.
          go(1);
        }
      }}
      onMomentumScrollEnd={() => setTurn(null)}>
      {offsets.map((offset) => {
        const current = offset === 0;
        const destination = current ? anchor : dateForWeek(offset);
        const week = current ? days : weekDays(destination);
        return (
          <View
            key={offset}
            pointerEvents={current ? 'auto' : 'none'}
            accessibilityElementsHidden={!current}
            style={{ width, flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12 }}>
            {week.map((day, index) => {
              const key = dayKey(day);
              const isSelected = isSameDay(day, destination);
              const isToday = key === todayKey;
              const future = key > todayKey;
              const kcal = dayKcal.get(key);
              const content = <DiaryDate day={day} isToday={isToday} isSelected={isSelected} kcal={kcal} target={target} goal={goal} />;
              const cell = { width: 46, flexShrink: 1, alignItems: 'center' as const, gap: 6, paddingVertical: 4, opacity: future ? 0.55 : 1 };
              if (!current) return <View key={index} style={cell}>{content}</View>;
              return (
                <Pressable
                  key={index}
                  disabled={future}
                  accessibilityRole="button"
                  accessibilityLabel={`${isToday ? 'Today, ' : ''}${format(day, 'EEEE, MMMM d')}${kcal === undefined ? '' : `, ${speak(`${formatWhole(kcal)} kcal`)}`}`}
                  accessibilityState={{ selected: isSelected, disabled: future }}
                  accessibilityActions={weekActions}
                  onAccessibilityAction={(event) => {
                    const next = go(event.nativeEvent.actionName === 'nextWeek' ? 1 : -1);
                    if (next) announce(`${isSameDay(next, now) ? 'Today, ' : ''}${format(next, 'EEEE, MMMM d')}`);
                  }}
                  onPress={() => {
                    haptics.select();
                    useFuelStore.getState().select(key);
                  }}
                  style={({ pressed }) => [cell, pressed && { opacity: 0.5 }]}>
                  {content}
                </Pressable>
              );
            })}
          </View>
        );
      })}
    </ScrollView>
  );
}

function DiaryDate({ day, isToday, isSelected, kcal, target, goal }: {
  day: Date;
  isToday: boolean;
  isSelected: boolean;
  kcal?: number;
  target: number | null;
  goal?: NutritionGoal;
}) {
  const c = useBlanc();
  return (
    <>
      <BlancText variant="footnote" tone="graphite" maxFontSizeMultiplier={DAY_CELL_TEXT_MAX}>
        {format(day, 'EEEEE')}
      </BlancText>
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: isSelected ? c.capsule : 'transparent',
        }}>
        <BlancText
          variant="body"
          weight={isToday || isSelected ? '600' : '400'}
          tone={isSelected ? 'onCapsule' : 'ink'}
          maxFontSizeMultiplier={DAY_CELL_TEXT_MAX}
          style={{ fontVariant: ['tabular-nums'] }}>
          {format(day, 'd')}
        </BlancText>
      </View>
      {/* Every day shows its food under the date, the chosen one too: on the
          ground below its circle, so a day with food never reads as empty. */}
      <View style={{ marginTop: 3 }}>
        <DayMark logged={kcal !== undefined} kcal={kcal} target={target} goal={goal} />
      </View>
    </>
  );
}

function MealSection({ title, group, logs, groups, visibleMeals, lateNight, day, todayKey, userId, savedMealsByName }: {
  title: string;
  group?: NutritionGroup;
  visibleMeals?: ReadonlySet<string>;
  logs: FoodLog[];
  groups: NutritionGroup[];
  lateNight: boolean;
  day: string;
  todayKey: string;
  userId: string | undefined;
  savedMealsByName: ReadonlyMap<string, Food[]>;
}) {
  const c = useBlanc();
  const kcal = logs.reduce((sum, log) => sum + (logMacro(log, 'calories') ?? 0), 0);
  // A past day's meal can be logged again today, and any day's kept as a
  // saved meal (Unassigned too).
  const copyable = day !== todayKey && logs.some((log) => log.food);
  const savable = canSaveEntriesAsMeal(logs, savedMealsByName);
  // A meal with food folds down to its heading, name and calories, and this
  // phone keeps it so. The fold holds only over the entries it was made
  // with: food logged or moved in opens the meal, so it never lands out of
  // sight, and the fold is then let go rather than closing again if that
  // food is deleted.
  const foldKey = mealFoldKey(day, group?.id);
  const entryIds = logs.map((log) => log.id);
  const fold = useMealFold(userId, foldKey);
  const holds = foldHolds(fold, entryIds);
  const folded = holds && logs.length > 0;
  const outgrown = Boolean(fold) && !holds;
  useEffect(() => {
    if (outgrown) unfoldMeal(userId, foldKey);
  }, [outgrown, userId, foldKey]);
  const toggleFold = () => (folded ? unfoldMeal(userId, foldKey) : foldMeal(userId, foldKey, entryIds));

  const groupMenu = () => {
    const reuse = [
      ...(copyable ? [{ label: 'Copy to today', run: () => copyToToday(logs, group ?? null) }] : []),
      ...(savable ? [{ label: 'Save as meal', run: () => saveAsMeal(logs) }] : []),
    ];
    if (!group) {
      if (reuse.length === 0) return;
      presentChoices({ title, options: [...reuse.map((action) => action.label), 'Cancel'], cancelButtonIndex: reuse.length }, (index) => {
        if (index < reuse.length) reuse[index].run();
      });
      return;
    }
    const store = useFuelStore.getState();
    const actions: { label: string; run: () => void; destructive?: boolean }[] = [
      ...reuse,
      { label: 'Log food here', run: () => logFood(day, group.id) },
    ];
    for (const direction of [-1, 1] as const) {
      if (!canReorderNutritionGroup(groups, group.id, direction, visibleMeals)) continue;
      actions.push({
        label: direction === -1 ? 'Move up' : 'Move down',
        run: () => report(store.reorderGroup(group.id, direction, visibleMeals), 'Not moved'),
      });
    }
    if (!group.label) {
      actions.push({
        label: `Delete ${title}`,
        destructive: true,
        run: () => report(store.deleteGroup(group), DELETE_UNCONFIRMED, DELETE_UNCONFIRMED_MESSAGE),
      });
    }
    const options = [...actions.map((action) => action.label), 'Cancel'];
    const destructive = actions.findIndex((action) => action.destructive);
    presentChoices(
      {
        title,
        message: !group.label && logs.length ? 'Deleting this group moves its foods to No meal.' : undefined,
        options,
        cancelButtonIndex: actions.length,
        destructiveButtonIndex: destructive >= 0 ? destructive : undefined,
      },
      (index) => {
        if (index < actions.length) actions[index].run();
      },
    );
  };

  return (
    <Section
      title={title}
      // A day's meals read as one ledger: closer together than a screen's sections.
      style={{ marginTop: 20 }}
      note={logs.length > 0 ? `${formatWhole(kcal)} kcal` : undefined}
      fold={logs.length > 0 ? { open: !folded, onToggle: toggleFold } : undefined}
      accessory={
        group || copyable || savable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title} options`}
            hitSlop={6}
            onPress={() => {
              haptics.tap();
              groupMenu();
            }}
            style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
            <SymbolView name="ellipsis" size={17} weight="semibold" tintColor={c.graphite} />
          </Pressable>
        ) : undefined
      }>
      {/* The block clips and follows its height, so a fold closes over the
          foods as they fade and the meals below slide up with it. */}
      <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
        {folded ? null : (
          <Animated.View entering={rowEnter} exiting={blockExit}>
            {/* Folding takes the foods away together: none slides off as a deleted one does. */}
            <LayoutAnimationConfig skipEntering skipExiting>
              {logs.map((log, index) => (
                <Animated.View key={log.id} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
                  {index > 0 ? <Hairline /> : null}
                  <EntryRow log={log} groups={groups} lateNight={lateNight} todayKey={todayKey} savedMealsByName={savedMealsByName} />
                </Animated.View>
              ))}
              {logs.length === 0 && group ? (
                <Animated.View entering={rowEnter} layout={rowLayout}>
                  <Row title="Nothing here yet" quiet onPress={() => logFood(day, group.id)} />
                </Animated.View>
              ) : null}
            </LayoutAnimationConfig>
          </Animated.View>
        )}
      </Label>
    </Section>
  );
}

/**
 * An entry's quiet line in parts: what was eaten leads, then the protein, the
 * time and the source word. Only the amount gives way on a narrow line, so
 * the time and "Estimate" (which says how to read the calories) stay whole.
 */
function entryDetail(log: FoodLog): DetailParts {
  const parts = decodeMealComposition(log.food?.description);
  const time = format(getLogDate(log), 'h:mm a');
  // A built meal says how many ingredients; part of one ("0.5 meals") says how much of it instead.
  const amount = parts && Number(log.servings) === 1 ? `${parts.ingredients.length} ingredient${parts.ingredients.length === 1 ? '' : 's'}` : servingLabel(log);
  const protein = Math.round(logMacro(log, 'protein') ?? 0);
  // An AI estimate says so (one word, so the line stays quiet).
  const raw = log.source as string | undefined;
  const source = raw === 'gemini_estimate' || raw === 'gemini_trial' ? 'Estimate' : raw === 'gemini_label' ? 'From label' : null;
  return [amount, ...[protein > 0 ? `${formatWhole(protein)} g protein` : null, time, source].filter((part): part is string => Boolean(part))];
}

/** One entry: tap to edit; swipe for More and Delete (all the way deletes); hold for the menu. */
function EntryRow({ log, groups, lateNight, todayKey, savedMealsByName, compact = false, adjust, adjusting }: {
  adjust?: () => void;
  adjusting?: boolean;
  compact?: boolean;
  log: FoodLog;
  groups: NutritionGroup[];
  lateNight: boolean;
  todayKey: string;
  savedMealsByName: ReadonlyMap<string, Food[]>;
}) {
  const name = log.food?.name ?? 'Food';
  const edit = () => router.push({ pathname: '/log-food', params: { entry: log.id } });
  // The row slides away at once; it comes back if the delete fails, and Undo at the foot brings it back.
  const remove = () => deleteWithUndo(log);

  // Move to opens the day's other meals; the hold menu, the swipe's More
  // and VoiceOver all offer the same list.
  const targets: { id: string | null; label: string }[] = [
    { id: null, label: NO_MEAL },
    ...groups.map((group) => ({ id: group.id, label: nutritionGroupTitle(group, groups) })),
  ].filter((targetGroup) => targetGroup.id !== (log.group_id ?? null));
  const menu: MenuAction[] = [
    { title: 'Edit', symbol: 'pencil', run: edit },
    {
      title: 'Move to',
      symbol: 'arrow.right.square',
      children: targets.map((targetGroup) => ({
        title: targetGroup.label,
        removes: true,
        run: () => report(useFuelStore.getState().moveEntry(log.id, targetGroup.id), 'Not moved'),
      })),
    },
    ...(lateNight
      ? [{ title: 'Move to yesterday', symbol: 'arrow.uturn.backward', removes: true, run: () => report(useFuelStore.getState().moveEntryToYesterday(log.id), 'Not moved') }]
      : []),
    // A past day's entry can be logged again today.
    ...(log.date !== todayKey && log.food
      ? [{ title: 'Copy to today', symbol: 'doc.on.doc', run: () => copyToToday([log], groups.find((group) => group.id === log.group_id) ?? null) }]
      : []),
    // Any entry can be kept as a saved meal, unless it is one already.
    ...(canSaveEntriesAsMeal([log], savedMealsByName) ? [{ title: 'Save as meal', symbol: 'bookmark', run: () => saveAsMeal([log]) }] : []),
    { title: 'Delete', symbol: 'trash', destructive: true, removes: true, run: remove },
  ];

  const detail = entryDetail(log);
  const kcal = formatWhole(logMacro(log, 'calories') ?? 0);
  return (
    <SwipeRow
      name={name}
      actions={[
        { label: 'More', onPress: () => showActionSheet(name, menu) },
        { label: 'Delete', destructive: true, onPress: remove },
      ]}>
      <View>
        <Row
          title={name}
          detail={adjusting ? [format(getLogDate(log), 'h:mm a'), 'Edit details'] : compact ? detail[0] : detail}
          chevron={compact}
          value={compact ? undefined : adaptive ? kcal + ' kcal' : kcal}
          onPress={adjust ?? edit}
          menu={menu}
          accessibilityLabel={`${name}, ${detail.join(' · ')}, ${kcal} kcal`}
        />
      </View>
    </SwipeRow>
  );
}

const MACRO_NAMES: Record<Exclude<FuelMacro, 'calories'>, string> = { protein: 'Protein', carbs: 'Carbs', fat: 'Fat' };

/**
 * One macro against its target; a tap opens that target to change. Its line
 * turns red past target only where that is a warning for the goal: never for
 * protein, never while gaining. Without a saved target it is the grams alone,
 * and "–" until the day has loaded.
 */
function MacroRow({ macro, value, target, loaded, goal }: {
  macro: Exclude<FuelMacro, 'calories'>;
  value: number;
  target: number | null;
  loaded: boolean;
  goal: NutritionGoal | undefined;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const name = MACRO_NAMES[macro];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={loaded ? speak(`${name}, ${formatWhole(value)}${target ? ` of ${formatWhole(target)}` : ''} g`) : name}
      accessibilityHint={`Edits your ${name.toLowerCase()} target`}
      onPress={() => editTarget(macro)}
      style={({ pressed }) => ({ paddingHorizontal: 18, paddingVertical: 14, gap: 9, backgroundColor: pressed ? c.pressed : 'transparent' })}>
      {/* At the accessibility sizes the numbers go under the name when they don't fit beside it. */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', ...(large ? { flexWrap: 'wrap', columnGap: 12 } : null) }}>
        <BlancText variant="body">{name}</BlancText>
        <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
          {/* A figure reads in regular weight: bold is for headings. */}
          <RollingText variant="secondary" style={{ fontVariant: ['tabular-nums'], textAlign: 'right' }}>
            {loaded ? formatWhole(value) : '–'}
          </RollingText>
          <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
            {target ? ` of ${formatWhole(target)} g` : loaded ? ' g' : ''}
          </BlancText>
        </View>
      </View>
      {/* Its place is held while the day loads, so the line appears at its value. */}
      {target ? loaded ? <Track progress={value / target} warnOver={warnsOverTarget(macro, goal)} /> : <View style={{ height: 3 }} /> : null}
    </Pressable>
  );
}

/** One macro of three side by side: its name, the grams against the target and its line; a tap opens that target. */
function MacroColumn({ macro, value, target, loaded, goal, place }: {
  macro: Exclude<FuelMacro, 'calories'>;
  value: number;
  target: number | null;
  loaded: boolean;
  goal: NutritionGoal | undefined;
  /** The first column's words start on the gutter and the last one's line ends on it; 16 pt of space sets the columns apart. */
  place?: 'first' | 'last';
}) {
  const c = useBlanc();
  const name = MACRO_NAMES[macro];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={loaded ? speak(`${name}, ${formatWhole(value)}${target ? ` of ${formatWhole(target)}` : ''} g`) : name}
      accessibilityHint={`Edits your ${name.toLowerCase()} target`}
      onPress={() => editTarget(macro)}
      style={({ pressed }) => ({
        flex: 1,
        // The first column's words start where the meals' do, and the last
        // column's line ends where the calorie line above it does.
        paddingLeft: place === 'first' ? space.labelPad : 8,
        paddingRight: place === 'last' ? space.gutter : 8,
        paddingTop: 13,
        paddingBottom: 15,
        backgroundColor: pressed ? c.pressed : 'transparent',
      })}>
      <BlancText variant="footnote" tone="graphite">
        {name}
      </BlancText>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', marginTop: 3, marginBottom: 9 }}>
        {/* A figure reads in regular weight: bold is for headings. */}
        <RollingText variant="body" style={{ fontVariant: ['tabular-nums'] }}>
          {loaded ? formatWhole(value) : '–'}
        </RollingText>
        <BlancText variant="footnote" tone="graphite" numberOfLines={1} style={{ fontVariant: ['tabular-nums'], flexShrink: 1 }}>
          {target ? ` of ${formatWhole(target)} g` : loaded ? ' g' : ''}
        </BlancText>
      </View>
      {/* Without a target, or while the day loads, the line's place is held. */}
      {target && loaded ? <Track progress={value / target} warnOver={warnsOverTarget(macro, goal)} /> : <View style={{ height: 3 }} />}
    </Pressable>
  );
}

/** A meal's name on Fuel: "Snack" while it is the day's only snack, "Snack 2" once there are more. */
