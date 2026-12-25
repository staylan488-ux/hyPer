import { addMonths, format, isSameMonth, parseISO, startOfMonth } from 'date-fns';
import { router, Stack, useFocusEffect, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, FadeIn, ReduceMotion, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useShallow } from 'zustand/react/shallow';

import { historyWorkoutTitle } from '@/lib/historyMonth';
import { useAppStore } from '@/stores/appStore';
import { announce, useAnnounce, useReduceMotion } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { haptics } from '~/lib/haptics';
import { followToday, historyActivityName, loadHistoryBests, loadHistoryMonth, lookAtHistoryDay, prepareHistoryNeighbours, selectHistoryDay, useHistoryStore } from '~/lib/history';
import { activityActions, useWhoopSync, workoutActions } from '~/lib/historyActions';
import { useHistoryBase } from '~/lib/historyRoutes';
import { FALL, FLICK, letGo, RISE, SLIDE, step, type ShelfMotion } from '~/lib/historyMotion';
import {
  bestsOf, closeStage, GUTTER, keepPlace, monthCount, monthShelves, monthStops, monthTitle, shelfPieces, standingPlaces, stopGlass, stopUnder,
  type Places, type ShelfDay, type ShelfWeek, type Stop,
} from '~/lib/historyShelves';
import { rowLayout } from '~/lib/motion';
import { openTrain } from '~/lib/openTrain';
import { useLiftsSummary } from '~/lib/records';
import { useNow, useSessionModel } from '~/lib/session';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { isPreviewActive } from '~/platform/previewFlag';
import { useBlancTheme } from '~/theme/blanc';

import { HyperShelfView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { pageTop, Rule } from './DailyPage';
import { HistoryClose } from './HistoryClose';
import { HistoryLifts } from './HistoryLifts';
import { HistorySwitch, type HistoryTab } from './HistorySwitch';
import { HoldTap, menuAccessibility, type MenuAction } from './HoldMenu';
import { MonthArrow, WEEKDAYS } from './MonthCalendar';
import { Row } from './Row';
import { tabBarCover, TabScroll } from './TabScroll';

const Shelf = HyperShelfView ? Animated.createAnimatedComponent(HyperShelfView) : null;

/** iOS's bar under the clock, with its buttons. The page starts below it. */
const NAV_BAR = 54;
const TOP = pageTop + NAV_BAR;
/** The month is a fixed grid: its numbers stop growing where Calendar's do, and its words a little later. */
const CELL_TEXT_MAX = 1.3;
const WORDS_MAX = 1.9;

/** What is up close. `ids` and `base` place the month's pieces in their row, the first of them in slot `base`. */
type Close = { open: boolean; front: number; base: number; ids: string; emptyDay: string | null; monthKey: string };
const SHUT: Close = { open: false, front: 0, base: 0, ids: '', emptyDay: null, monthKey: '' };

/**
 * A month of training standing on shelves, each week its own, every workout a
 * block of glass and every run or swim a pebble. A tap lifts one off until it
 * fills the screen while the rest fold into a strip along the bottom; a flick
 * goes on to the next, and a pull down puts it back. The switch under the title
 * lists the lifts instead, and stays where it is while a month slides by.
 */
export function HistoryShelves({ tab = 'days', onTab = () => {} }: { tab?: HistoryTab; onTab?: (tab: HistoryTab) => void }) {
  const { dark, contrast } = useBlancTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const focused = useIsFocused();
  const reduceMotion = useReduceMotion();
  const today = useCurrentDayKey();
  const now = useNow(300_000);
  const { month, workouts, activities, loaded, loading, failed, bests, joined } = useHistoryStore(useShallow(
    ({ month, workouts, activities, loaded, loading, failed, bests, joined }) => ({ month, workouts, activities, loaded, loading, failed, bests, joined }),
  ));
  const whoop = useAppStore((state) => state.whoopConnection);
  const { syncing, sync } = useWhoopSync();
  const live = useSessionModel();
  const covered = tabBarCover(useWorkoutBarShown((state) => state.shown));
  const [refreshing, setRefreshing] = useState(false);
  const [close, setClose] = useState<Close>(SHUT);
  const home = useHistoryBase();
  const byLift = tab === 'lifts';
  const lifts = useLiftsSummary(byLift);
  // How tall the title and the switch are, and where the weeks start under them, once both are laid out.
  const [head, setHead] = useState(101);
  const [monthTop, setMonthTop] = useState(74);
  const gridTop = head + monthTop;

  useEffect(() => {
    // Left on a today that has passed, it opens on the new today (and reads it).
    if (!followToday()) void loadHistoryMonth();
    void useAppStore.getState().fetchWhoopConnection();
  }, []);
  useFocusEffect(useCallback(() => { followToday(parseISO(today)); }, [today]));
  useFocusEffect(useCallback(() => { if (loaded) prepareHistoryNeighbours(month); }, [month, loaded]));
  // The running workout is still being written: it has set nothing yet.
  useEffect(() => { void loadHistoryBests(workouts); }, [workouts]);
  useAnnounce(failed && !loading && !byLift ? loaded ? "Couldn't refresh" : "Couldn't load this month" : null);

  const liveSets = useMemo(() => (live ? { workoutId: live.workoutId, sets: live.sets } : null), [live]);
  const stops = useMemo(() => monthStops(month, workouts, activities, liveSets, loaded ? close.emptyDay : null), [month, workouts, activities, liveSets, loaded, close.emptyDay]);
  const named = useMemo(() => new Map(stops.flatMap((stop) => (stop.kind === 'workout' && !stop.live ? [[stop.id, bestsOf(stop.sets, bests[stop.id])]] : []))), [stops, bests]);
  const { weeks, height: gridHeight } = useMemo(() => monthShelves(month, stops, today, loading), [month, stops, today, loading]);
  const text = Math.max(1, Math.min(fontScale, WORDS_MAX));
  const stage = useMemo(() => closeStage(height, TOP, covered, text), [height, covered, text]);
  const places = useMemo(() => standingPlaces(weeks, month, { width, top: gridTop, strip: stage.strip }), [weeks, month, width, gridTop, stage.strip]);

  const monthKey = format(month, 'yyyy-MM');
  // Up close, the month being turned to: the side its pieces come in from, and which of them is wanted.
  const [turning, setTurning] = useState<{ to: string; side: -1 | 1; newest: boolean } | null>(null);
  const externalMonthChange = close.open && !turning && Boolean(close.monthKey) && close.monthKey !== monthKey;
  // What is in front stays in front when something is added, deleted or merged, even into another.
  const ids = stops.map((stop) => stop.id).join();
  if (ids !== close.ids && !externalMonthChange) {
    // Adding an activity replaces the date placeholder with a real ID, in the same slot.
    const filled = close.emptyDay && stops.find((stop) => stop.day === close.emptyDay && stop.kind !== 'empty');
    const before = close.ids.split(',').map((id) => filled && id === close.emptyDay ? filled.id : joined[id] ?? id);
    const base = close.open ? keepPlace(before, close.base, close.front, ids.split(',')) : 0;
    setClose({ ...close, ids, base, emptyDay: filled || !loaded ? null : close.emptyDay });
  }
  const pieces = useMemo(
    () => JSON.stringify(shelfPieces(stops, places, close.base, stage.fit, (stop) => stopGlass(stop, named.get(stop.id) ?? [], today, now))),
    [stops, places, close.base, stage.fit, named, today, now],
  );

  const openness = useSharedValue(0), at = useSharedValue(0), pullX = useSharedValue(0), pullY = useSharedValue(0);
  const motion = useMemo<ShelfMotion>(() => ({ open: openness, at, pullX, pullY }), [openness, at, pullX, pullY]);
  const scrollY = useSharedValue(-TOP), origin = useSharedValue(-TOP), slide = useSharedValue(0), veil = useSharedValue(1);
  const last = close.base + stops.length - 1;

  // ── Which month ───────────────────────────────────────────────
  const thisMonth = isSameMonth(month, parseISO(today));
  // History looks back: the month after this one is all days to come.
  const hasNext = startOfMonth(month) < startOfMonth(parseISO(today));
  const turnNumber = useSharedValue(0);
  const flying = useSharedValue(false);
  const goTo = (target: Date) => {
    selectHistoryDay(isSameMonth(target, parseISO(today)) ? parseISO(today) : startOfMonth(target));
    announce(format(target, 'MMMM yyyy'));
  };
  const arrive = (turnId: number, side: -1 | 1, target: number, newest = false) => {
    // Back may already have run while this completion waited for the JS thread.
    if (turnNumber.get() !== turnId) return;
    if (close.open) setTurning({ to: format(target, 'yyyy-MM'), side, newest });
    goTo(new Date(target));
    if (close.open) return;
    slide.set(side * width * 0.3);
    slide.set(withSpring(0, SLIDE));
    veil.set(withTiming(1, { duration: 220, reduceMotion: ReduceMotion.Never }));
  };
  /** To the month on that side, or straight back to today, whose newest piece is the one wanted. */
  const turn = (side: -1 | 1, toToday = false) => {
    if (side > 0 && !hasNext) return;
    const turnId = turnNumber.get() + 1;
    turnNumber.set(turnId);
    const when = (toToday ? parseISO(today) : addMonths(startOfMonth(month), side)).getTime();
    if (close.open) {
      flying.set(true);
      at.set(withTiming(side < 0 ? close.base - 2.6 : last + 2.6, { duration: 200 }, (finished) => {
        'worklet';
        if (turnNumber.get() === turnId) flying.set(false);
        if (!finished) return;
        scheduleOnRN(arrive, turnId, side, when, toToday || side < 0);
      }));
      return;
    }
    slide.set(withTiming(-side * width * 0.3, { duration: 150 }));
    veil.set(withTiming(0, { duration: 150, reduceMotion: ReduceMotion.Never }, (finished) => {
      'worklet';
      if (!finished) return;
      scheduleOnRN(arrive, turnId, side, when);
    }));
  };

  // The month turned to up close has been read: its nearest piece comes in from that side.
  useLayoutEffect(() => {
    if (!close.open || !turning || loading || monthKey !== turning.to) return;
    const { side, newest } = turning;
    setTurning(null);
    const front = newest ? Math.max(0, stops.length - 1) : 0;
    setClose((was) => ({ ...was, base: 0, front, monthKey }));
    at.set(front - side * 1.5);
    at.set(withSpring(front, FLICK));
    if (stops[front]) lookAtHistoryDay(stops[front].day);
  }, [close.open, turning, monthKey, loading, stops, at]);

  // ── Up close ──────────────────────────────────────────────────
  const lifted = useRef(false), opensOn = useRef(0);
  // Another tab's History switched to a different month while a piece was lifted here: close cleanly rather than showing an unrelated item.
  useLayoutEffect(() => {
    if (!externalMonthChange) return;
    lifted.current = false;
    turnNumber.set(turnNumber.get() + 1);
    flying.set(false);
    cancelAnimation(at);
    setClose(SHUT);
  }, [externalMonthChange, turnNumber, flying, at]);
  const shut = () => {
    lifted.current = false;
    turnNumber.set(turnNumber.get() + 1);
    flying.set(false);
    cancelAnimation(at);
    setTurning(null);
    setClose((was) => (was.open ? { ...was, open: false } : was));
    haptics.land();
    // The shelves are about today again, so a month left open past midnight still moves on.
    if (isSameMonth(useHistoryStore.getState().month, new Date())) lookAtHistoryDay(format(new Date(), 'yyyy-MM-dd'));
  };
  const lift = (id: string, day: string) => {
    // A second finger, or a tap before the shelves have gone: one piece at a time.
    if (lifted.current || (id === day && !loaded)) return;
    const next = stops.some((stop) => stop.id === id) ? stops : monthStops(month, workouts, activities, liveSets, day);
    const front = next.findIndex((stop) => stop.id === id);
    if (front < 0) return;
    // A shelf tap can land during the short fade to another month.
    turnNumber.set(turnNumber.get() + 1);
    slide.set(0);
    veil.set(1);
    lifted.current = true;
    opensOn.current = front;
    haptics.tap();
    lookAtHistoryDay(day);
    setClose({ open: true, front, base: 0, ids: next.map((stop) => stop.id).join(), emptyDay: next === stops ? close.emptyDay : day, monthKey });
  };
  const opened = close.open;
  const settled = useCallback(() => setClose((was) => (was.open || !was.emptyDay ? was : { ...was, emptyDay: null })), []);
  const everOpened = useRef(false);
  useLayoutEffect(() => {
    if (!opened && !everOpened.current) return;
    everOpened.current = true;
    if (opened) {
      at.set(opensOn.current);
      origin.set(scrollY.get());
      pullX.set(0);
      pullY.set(0);
    } else {
      letGo({ open: openness, at, pullX, pullY });
    }
    // With Reduce Motion it is up or down at once, and the page fades in on it.
    if (reduceMotion) {
      veil.set(0);
      veil.set(withTiming(1, { duration: 240, reduceMotion: ReduceMotion.Never }));
    }
    openness.set(withSpring(opened ? 1 : 0, opened ? RISE : FALL, (finished) => {
      'worklet';
      if (!finished) return;
      if (!opened) scheduleOnRN(settled);
    }));
  }, [opened, reduceMotion, openness, at, origin, scrollY, pullX, pullY, veil, settled]);

  // Whichever piece is nearest the middle is the one the page is about.
  const look = useCallback((slot: number) => {
    setClose((was) => {
      const count = was.ids ? was.ids.split(',').length : 0, front = Math.max(was.base, Math.min(was.base + count - 1, slot));
      return !was.open || count === 0 || was.front === front ? was : { ...was, front };
    });
  }, []);
  useAnimatedReaction(() => Math.round(at.get()), (slot, was) => {
    if (was !== null && slot !== was && !flying.get()) scheduleOnRN(look, slot);
  });
  const front = opened ? stops[close.front - close.base] ?? null : null;
  const frontId = front?.id ?? null, frontDay = front?.day ?? null, felt = useRef<string | null>(null);
  useEffect(() => {
    if (!frontId || !frontDay) { felt.current = null; return; }
    // The rest of the month flying by on the way to another is not being looked at.
    if (turning) return;
    if (felt.current && felt.current !== frontId) {
      haptics.select();
      lookAtHistoryDay(frontDay);
    }
    felt.current = frontId;
  }, [frontId, frontDay, turning]);

  // ── What each piece can do ────────────────────────────────────
  const actionsOf = (stop: Stop): { open: () => void; menu: MenuAction[] } => {
    if (stop.kind === 'empty') return { open: () => addActivity(stop.day), menu: [] };
    if (stop.kind === 'activity') return activityActions(stop.activity, stops.flatMap((other) => (other.kind === 'activity' && other.day === stop.day ? [other.activity] : [])), home);
    if (!stop.live) return workoutActions(stop.workout, home);
    // The one running now is not a past one: it leads back to Train.
    const train = () => (home === '/you' ? openTrain() : router.dismissTo('/train'));
    return { open: train, menu: [{ title: 'Open', symbol: 'arrow.up.right.square', run: train }] };
  };
  const addActivity = (day: string) => router.push({ pathname: '/activity', params: { day } });

  const refresh = async () => {
    setRefreshing(true);
    await loadHistoryMonth();
    setRefreshing(false);
  };
  const show = (next: HistoryTab) => {
    // The month comes back as it does when one is turned to.
    if (next === 'days') {
      veil.set(0);
      veil.set(withTiming(1, { duration: 220, reduceMotion: ReduceMotion.Never }));
    }
    onTab(next);
  };

  const glassProps = useAnimatedProps(() => ({ open: openness.get(), at: at.get(), origin: origin.get(), pullX: pullX.get(), pullY: pullY.get() }));
  const pageStyle = useAnimatedStyle(() => ({ opacity: veil.get(), transform: [{ translateX: slide.get() }] }));
  const shelvesStyle = useAnimatedStyle(() => ({ opacity: 1 - step(0.02, 0.42, openness.get()) }));
  const swipe = Gesture.Pan()
    .enabled(!opened)
    .activeOffsetX([-18, 18])
    .failOffsetY([-12, 12])
    .onStart(() => {
      turnNumber.set(turnNumber.get() + 1);
      veil.set(1);
    })
    .onUpdate(({ translationX: x }) => slide.set(x < 0 && !hasNext ? x * 0.2 : x * 0.7))
    .onEnd(({ translationX: x, velocityX: speed }) => {
      const side = x + speed * 0.1 < -70 ? 1 : x + speed * 0.1 > 70 ? -1 : 0;
      if (side === 0 || (side > 0 && !hasNext)) slide.set(withSpring(0, SLIDE));
      else {
        scheduleOnRN(haptics.select);
        scheduleOnRN(turn, side);
      }
    });

  const count = loading ? 'Loading…' : monthCount(stops);
  const syncAvailable = isPreviewActive() || Boolean(whoop);
  return (
    <View style={{ flex: 1 }} onAccessibilityEscape={opened ? shut : undefined}>
      <Stack.Screen
        options={{
          title: 'History',
          headerLargeTitleEnabled: false,
          // iOS 26 lets a swipe anywhere go back, which a swipe to last month would. The edge still does.
          fullScreenGestureEnabled: false,
          gestureEnabled: !opened,
          // Up close, Back puts the piece down. iOS's own would start to leave before it could be asked not to.
          headerBackVisible: !opened,
          unstable_headerLeftItems: opened
            ? () => [{ type: 'button', label: 'Back', icon: { type: 'sfSymbol', name: 'chevron.backward' }, onPress: shut }]
            : undefined,
          headerTitle: () => <BarTitle open={openness} scrollY={scrollY} />,
          // The lifts have no month to go to, and nothing is added to them here.
          unstable_headerRightItems: () => byLift ? [] : [
            ...(!thisMonth ? [{ type: 'button' as const, label: 'Today', onPress: () => { haptics.tap(); turn(1, true); } }] : []),
            {
              type: 'button' as const,
              label: 'Add an activity',
              icon: { type: 'sfSymbol' as const, name: 'plus' as const },
              onPress: () => { haptics.tap(); addActivity(frontDay ?? today); },
            },
            ...(syncAvailable
              ? [{
                  type: 'menu' as const,
                  label: 'History options',
                  icon: { type: 'sfSymbol' as const, name: 'ellipsis' as const },
                  menu: {
                    items: [{
                      type: 'action' as const,
                      label: syncing ? 'Syncing…' : 'Sync WHOOP',
                      icon: { type: 'sfSymbol' as const, name: 'arrow.triangle.2.circlepath' as const },
                      disabled: syncing,
                      onPress: () => { haptics.tap(); void sync(); },
                    }],
                  },
                }]
              : []),
          ],
        }}
      />
      <TabScroll
        scrollEnabled={!opened}
        onScrollY={(y) => { 'worklet'; scrollY.set(y); }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        refreshControl={byLift
          ? <RefreshControl refreshing={lifts.refreshing} onRefresh={() => void lifts.refresh()} />
          : <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <Animated.View
          style={shelvesStyle}
          pointerEvents={opened ? 'none' : 'auto'}
          accessibilityElementsHidden={opened}
          importantForAccessibility={opened ? 'no-hide-descendants' : 'auto'}
          onLayout={({ nativeEvent }) => setHead(nativeEvent.layout.height)}>
          <BlancText variant="title" accessibilityRole="header" dynamicTypeRamp="largeTitle" maxFontSizeMultiplier={WORDS_MAX}
            style={{ fontSize: 34, lineHeight: 41, marginHorizontal: GUTTER + 4, marginTop: 6 }}>
            History
          </BlancText>
          <HistorySwitch tab={tab} onTab={show} />
        </Animated.View>
        {byLift ? <HistoryLifts lifts={lifts.lifts} loaded={lifts.loaded} failed={lifts.failed} refresh={lifts.refresh} /> : (
        <GestureDetector gesture={swipe}>
          <Animated.View style={pageStyle}>
            <Animated.View style={shelvesStyle} accessibilityElementsHidden={opened} importantForAccessibility={opened ? 'no-hide-descendants' : 'auto'}>
              <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, marginTop: 10, paddingLeft: GUTTER, paddingRight: 4 }}>
                <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 9 }}>
                  <BlancText variant="section" accessibilityRole="header">{monthTitle(month, today)}</BlancText>
                  {count ? (
                    // Most months are read before this shows.
                    <Animated.View key={count} entering={FadeIn.delay(loading ? 500 : 0).duration(200)}>
                      <BlancText variant="secondary" tone="graphite">{count}</BlancText>
                    </Animated.View>
                  ) : null}
                </View>
                <MonthArrow symbol="chevron.left" label="Previous month" onPress={() => turn(-1)} />
                <MonthArrow symbol="chevron.right" label="Next month" disabled={!hasNext} onPress={() => turn(1)} />
              </View>
              {failed && !loading && loaded ? (
                <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: GUTTER }}>Couldn't refresh</BlancText>
              ) : null}
              <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', paddingHorizontal: GUTTER, marginTop: 2 }}>
                {WEEKDAYS.map((weekday, index) => (
                  <BlancText key={index} variant="footnote" tone="upcoming" maxFontSizeMultiplier={CELL_TEXT_MAX} style={{ flex: 1, textAlign: 'center' }}>{weekday}</BlancText>
                ))}
              </View>
              <View style={{ height: gridHeight }} onLayout={({ nativeEvent }) => setMonthTop(nativeEvent.layout.y)}>
                {weeks.map((week) => (
                  <Week key={week.key} week={week} top={gridTop + week.top} places={places} today={today} left={GUTTER} column={(width - GUTTER * 2) / 7} loaded={loaded} enabled={!opened} actionsOf={actionsOf} onLift={lift} />
                ))}
              </View>
              {failed && !loading && !loaded ? (
                <Row title="Couldn't load this month" detail="Tap to try again" quiet onPress={() => void loadHistoryMonth()} />
              ) : loaded && stops.length === 0 ? (
                <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', marginTop: 22 }}>Nothing logged</BlancText>
              ) : null}
            </Animated.View>
            {Shelf ? (
              <Shelf
                pointerEvents="none"
                // It starts at the top of the page, behind the title, and reaches the foot of the
                // screen wherever the page was scrolled to when a piece was opened.
                style={{ position: 'absolute', top: -head, left: 0, width, height: Math.max(height, gridTop + gridHeight + covered + 80) }}
                pieces={pieces}
                scene={format(month, 'yyyy-MM')}
                floor={stage.floor}
                animatedProps={glassProps}
                active={focused}
                light={!dark}
                contrast={contrast}
              />
            ) : null}
          </Animated.View>
        </GestureDetector>
        )}
      </TabScroll>
      {byLift ? null : <HistoryClose
        open={opened}
        motion={motion}
        veil={veil}
        stage={stage}
        stops={stops}
        base={close.base}
        front={close.front}
        month={month}
        today={today}
        named={named}
        places={places}
        status={loading ? 'loading' : failed && stops.length === 0 ? 'failed' : 'ready'}
        hasNext={hasNext}
        maxText={WORDS_MAX}
        actionsOf={actionsOf}
        onTurn={turn}
        onShut={shut}
        onRetry={() => void loadHistoryMonth()}
      />}
    </View>
  );
}

/** "History" in the bar: once its heading has scrolled under it, and while a piece is up close. */
function BarTitle({ open, scrollY }: { open: SharedValue<number>; scrollY: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({ opacity: Math.max(step(0.4, 0.9, open.get()), step(34, 52, scrollY.get() + TOP)) }));
  return (
    <Animated.View style={style} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <BlancText weight="600" maxFontSizeMultiplier={1.2}>History</BlancText>
    </Animated.View>
  );
}

type Actions = (stop: Stop) => { open: () => void; menu: MenuAction[] };

/** A week: its shelf, and its days under it. A tap opens the piece under the finger, or an empty day; a hold offers what can be done with it. */
function Week({ week, top, places, today, left, column, loaded, enabled, actionsOf, onLift }: {
  week: ShelfWeek;
  /** How far down the page it is. */
  top: number;
  places: Places;
  today: string;
  left: number;
  column: number;
  loaded: boolean;
  /** Not while a piece is up close: nothing under it may be tapped, or held. */
  enabled: boolean;
  actionsOf: Actions;
  onLift: (id: string, day: string) => void;
}) {
  return (
    <Animated.View layout={rowLayout} style={{ position: 'absolute', top: week.top, left: 0, right: 0, height: week.height }}>
      {week.shelf !== null ? (
        <Animated.View entering={FadeIn.duration(200)} style={{ position: 'absolute', top: week.shelf, left, right: left }}><Rule /></Animated.View>
      ) : null}
      <View style={{ flex: 1, flexDirection: 'row', marginHorizontal: left }}>
        {week.days.map((day, index) => (
          <View key={index} style={{ flex: 1 }}>
            {day ? <Day day={day} today={today} x={left + column * index} y={top} places={places} loaded={loaded} enabled={enabled} actionsOf={actionsOf} onLift={onLift} /> : null}
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

function Day({ day, today, x, y, places, loaded, enabled, actionsOf, onLift }: { day: ShelfDay; today: string; x: number; y: number; places: Places; loaded: boolean; enabled: boolean; actionsOf: Actions; onLift: (id: string, day: string) => void }) {
  const { key, number, stops } = day;
  const isToday = key === today, future = key > today;
  const numeral = (
    <View style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 13 }}>
      <BlancText variant="footnote" weight={isToday ? '600' : '400'} tone={isToday ? 'ink' : stops.length > 0 ? 'graphite' : 'upcoming'} maxFontSizeMultiplier={CELL_TEXT_MAX}
        style={{ fontVariant: ['tabular-nums'], opacity: future ? 0.6 : 1 }}>
        {String(number)}
      </BlancText>
    </View>
  );
  // Days to come hold nothing, and nothing can be added to them.
  if ((future || !loaded) && stops.length === 0) return <View style={{ flex: 1 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{numeral}</View>;
  const activities = stops.flatMap((stop) => stop.kind === 'activity' ? [stop.activity] : []);
  const name = (stop: Stop) => (stop.kind === 'activity' ? historyActivityName(stop.activity, activities) : stop.kind === 'workout' ? historyWorkoutTitle(stop.workout) : '');
  const label = [
    format(parseISO(key), 'EEEE, MMMM d'),
    isToday ? 'today' : null,
    stops.length ? stops.map(name).join(', ') : 'nothing logged',
  ].filter(Boolean).join(', ');
  const open = (stop: Stop | null) => onLift(stop?.id ?? key, key);
  if (stops.length === 0) {
    return (
      <Pressable disabled={!enabled} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.5 : 1 })} onPress={() => open(null)}>
        {numeral}
      </Pressable>
    );
  }
  const menu = stops.length === 1 ? actionsOf(stops[0]).menu : stops.map((stop): MenuAction => ({ title: name(stop), children: actionsOf(stop).menu }));
  const more = menuAccessibility(enabled && stops.length === 1 ? menu : []);
  return (
    <View
      style={{ flex: 1 }}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityActions={more.actions}
      onAccessibilityAction={({ nativeEvent }) => { more.run(nativeEvent.actionName); }}
      onAccessibilityTap={() => open(stops[0])}>
      <HoldTap style={{ flex: 1 }} enabled={enabled} actions={menu} onPress={(across, down) => open(stopUnder(stops, places, x + across, y + down))}>
        {numeral}
      </HoldTap>
    </View>
  );
}
