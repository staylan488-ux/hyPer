import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { ReduceMotion, useAnimatedProps, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { speak, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { FLICK, flickTo, held, REACH } from '~/lib/historyMotion';
import { BLOCK_WIDTH, GLASS_HEIGHT } from '~/lib/pourModel';
import { GUTTER, LINE_ROOM, plannedGlass, planStage, rowPlaces, rowSlide, stopLine, wordsHeight, type PlanRow, type PlanStop } from '~/lib/programDays';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { useBlancTheme } from '~/theme/blanc';

import { HyperPlanView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { pageTop, Rule } from './DailyPage';
import { HoldTap, menuAccessibility, type MenuAction } from './HoldMenu';
import { Along, DayRows, StopTitle, type RowActions } from './ProgramDay';
import { tabBarCover } from './TabScroll';

const Glass = HyperPlanView ? Animated.createAnimatedComponent(HyperPlanView) : null;

/** iOS's bar under the clock. The page starts below it. */
const TOP = pageTop + 54;
/** The words of the days this near the one in front are kept ready for a flick. */
const READY = 1;
const WORDS_MAX = 1.35;
const NAME_MAX = 1.3;

/** Which place along the row is in front. */
export type PlanPlace = {
  at: SharedValue<number>;
  front: number;
  last: number;
  go: (slot: number) => void;
};

/**
 * The places along the row, `count` of them. It starts on `start`, or goes
 * there once that is known, unless it has been moved by then.
 */
export function usePlanPlace(count: number, start: number | null): PlanPlace {
  const last = Math.max(0, count - 1), first = Math.min(last, Math.max(0, start ?? 0));
  const at = useSharedValue(first);
  const [front, setFront] = useState(first);
  const moved = useRef(start !== null);
  const go = useCallback((slot: number) => {
    moved.current = true;
    at.set(withSpring(Math.max(0, slot), FLICK));
  }, [at]);
  const look = useCallback((slot: number) => {
    moved.current = true;
    haptics.select();
    setFront(slot);
  }, []);
  useAnimatedReaction(() => Math.round(at.get()), (slot, was) => { if (was !== null && slot !== was) scheduleOnRN(look, slot); });
  useEffect(() => {
    if (start === null || moved.current) return;
    moved.current = true;
    if (start > 0) at.set(withSpring(start, FLICK));
  }, [start, at]);
  // What stood last has gone.
  useEffect(() => { if (front > last) at.set(withSpring(last, FLICK)); }, [front, last, at]);
  return { at, front: Math.max(0, Math.min(front, last)), last, go };
}

export type WeekStop = {
  line: string;
  small: (height: number, active: boolean) => ReactNode;
  body: (place: { head: number; foot: number; active: boolean; wordsHeight: number; measureWords: (height: number) => void }) => ReactNode;
  link: ReactNode;
};

/**
 * A program's days, or the quick starts, as blocks of glass: the one in front
 * stands large with each movement's words beside its layers, and all of them
 * stand small in a row along the bottom. Flick sideways, or tap one there. A
 * movement being changed keeps the light, and its numbers take the row's place.
 */
export function PlanPage({ scene, stops, place, week, whenOf, note, aside, actionsOf, menuOf, under, chosen, panel, onClose, onRefresh }: {
  scene: string;
  stops: readonly PlanStop[];
  place: PlanPlace;
  /** The last stop: the week as a body. */
  week: WeekStop | null;
  whenOf: (stop: PlanStop) => string | null;
  /** Stands in for the line under the day's name: a save that failed. */
  note: ReactNode;
  aside: ReactNode;
  actionsOf: ((stop: PlanStop, row: PlanRow) => RowActions) | null;
  menuOf: (stop: PlanStop, slot: number) => MenuAction[];
  /** Under the day's block. */
  under: (stop: PlanStop) => ReactNode;
  /** The movement of the day in front being changed, and its numbers. */
  chosen: string | null;
  panel: ReactNode;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}) {
  const { dark, contrast } = useBlancTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const large = useLargeText();
  const focused = useIsFocused();
  const covered = tabBarCover(useWorkoutBarShown((state) => state.shown));
  const [refreshing, setRefreshing] = useState(false);
  const { at, front, last, go } = place;
  const text = Math.max(1, Math.min(fontScale, WORDS_MAX));

  // ── Where everything stands ───────────────────────────────────
  const column = width - GUTTER * 2 - BLOCK_WIDTH - LINE_ROOM;
  const free = height - TOP - covered;
  const longest = useMemo(() => Math.max(0, ...stops.map((stop) => stop.rows.reduce((sum, row) => sum + wordsHeight(row, column, text), 0))), [stops, column, text]);
  // At the largest text sizes the words go under the glass instead of beside it, as tall as they come.
  const [flow, setFlow] = useState({ head: 130, list: 320, panel: 240 });
  const measured = (part: Partial<typeof flow>) => setFlow((was) => (Object.entries(part).every(([key, value]) => was[key as keyof typeof flow] === value) ? was : { ...was, ...part }));
  // A long recommendation takes room from the body first. When even the
  // smaller body won't fit, let the whole stage scroll as for a long day.
  const [weekWords, measureWeekWords] = useState(0);
  const beside = planStage(free, text, Math.max(longest, week && weekWords ? weekWords + 112 : 0));
  const floor = large ? flow.head + 20 + GLASS_HEIGHT : beside.floor;
  const list = floor + 52;
  const row = large ? list + flow.list + 96 : beside.row;
  const foot = large ? Math.max(free, row + 60, chosen ? list + flow.panel + 40 : 0) : beside.height;
  const head = large ? floor - GLASS_HEIGHT : beside.head;
  const count = stops.length + (week ? 1 : 0);
  const { gap, first, over } = rowPlaces(width, count);
  const days = useMemo(() => plannedGlass(stops, floor - head), [stops, floor, head]);

  const glassProps = useAnimatedProps(() => ({ at: at.get(), slide: rowSlide(at.get(), gap, over, width) }));
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: -rowSlide(at.get(), gap, over, width) }] }));
  const busy = useSharedValue(0);
  const changing = chosen !== null;
  useEffect(() => { busy.set(withTiming(changing ? 1 : 0, { duration: changing ? 160 : 260, reduceMotion: ReduceMotion.Never })); }, [changing, busy]);
  const rowStyle = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, busy.get() * 1.5) }));

  // A page taller than the screen brings the numbers to where they can be seen,
  // and one with its words under the glass goes back to them after.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0), before = useRef<number | null>(null);
  const tall = foot > free + 8;
  useEffect(() => {
    if (changing && large) {
      if (before.current === null) before.current = scrolled.current;
      scroll.current?.scrollTo({ y: list - TOP - 12, animated: true });
    } else if (changing && tall) scroll.current?.scrollToEnd({ animated: true });
    else if (before.current !== null) {
      scroll.current?.scrollTo({ y: before.current, animated: true });
      before.current = null;
    }
  }, [changing, large, tall, list]);

  // ── From one to the next ──────────────────────────────────────
  const from = useSharedValue(0);
  const drag = Gesture.Pan()
    .enabled(!changing && count > 1)
    .activeOffsetX([-14, 14])
    .failOffsetY([-14, 14])
    .onStart(() => from.set(at.get()))
    .onUpdate(({ translationX: x }) => at.set(held(from.get() - x / REACH, 0, last)))
    .onEnd(({ translationX: x, velocityX: speed }) => {
      const to = Math.min(last, Math.max(0, flickTo(from.get(), x, speed, 0, last)));
      at.set(withSpring(to, { ...FLICK, velocity: -speed / REACH }));
    });

  const refresh = async () => {
    setRefreshing(true);
    await onRefresh();
    setRefreshing(false);
  };
  const onWeek = week !== null && front === stops.length;
  const lineOf = (stop: PlanStop) => stopLine(stop, whenOf(stop));

  return (
    <ScrollView
      ref={scroll}
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={false}
      alwaysBounceVertical
      scrollEventThrottle={100}
      onScroll={({ nativeEvent }) => { scrolled.current = nativeEvent.contentOffset.y; }}
      style={{ flex: 1 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
      <GestureDetector gesture={drag}>
        <View style={{ height: foot }} onAccessibilityEscape={changing ? onClose : undefined}>
          {Glass ? (
            <Glass
              pointerEvents="none"
              style={{ position: 'absolute', top: 0, left: 0, width, height: foot + 40 }}
              days={days}
              scene={scene}
              right={width - GUTTER}
              floor={floor}
              row={row}
              first={first}
              gap={gap}
              animatedProps={glassProps}
              chosen={chosen ?? ''}
              active={focused}
              light={!dark}
              contrast={contrast}
            />
          ) : null}
          {/* Anywhere that is not a movement or its numbers is done with them. */}
          {changing ? <Pressable accessible={false} onPress={onClose} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} /> : null}

          {stops.map((stop, slot) => {
            if (Math.abs(slot - front) > READY) return null;
            const here = slot === front;
            return (
              <View key={slot} pointerEvents={here ? 'box-none' : 'none'} accessibilityElementsHidden={!here} importantForAccessibility={here ? 'auto' : 'no-hide-descendants'} style={fill}>
                <Along slot={slot} at={at}>
                  <View onLayout={here && large ? ({ nativeEvent }) => measured({ head: Math.ceil(nativeEvent.layout.height) }) : undefined}>
                    <StopTitle title={stop.name} line={here && note ? note : lineOf(stop)} aside={here && !changing ? aside : null} wrap={large} />
                  </View>
                  <View pointerEvents="box-none" style={large ? { position: 'absolute', top: list, left: 0, right: 0, opacity: changing ? 0 : 1 } : fill}
                    onLayout={here && large && !changing ? ({ nativeEvent }) => measured({ list: Math.ceil(nativeEvent.layout.height) }) : undefined}>
                    <DayRows stop={stop} width={width} floor={floor} head={head} text={text} chosen={here ? chosen : null} here={here && !(large && changing)} actionsOf={actionsOf ? (each) => actionsOf(stop, each) : null} />
                    {!changing ? <View pointerEvents="box-none" style={large ? { marginTop: 12, marginHorizontal: GUTTER } : { position: 'absolute', top: floor + 12, left: GUTTER, right: GUTTER }}>{under(stop)}</View> : null}
                  </View>
                </Along>
              </View>
            );
          })}

          {week && front >= stops.length - 1 ? (
            <View pointerEvents={onWeek ? 'box-none' : 'none'} accessibilityElementsHidden={!onWeek} importantForAccessibility={onWeek ? 'auto' : 'no-hide-descendants'} style={fill}>
              <Along slot={stops.length} at={at} far>
                <View onLayout={onWeek && large ? ({ nativeEvent }) => measured({ head: Math.ceil(nativeEvent.layout.height) }) : undefined}>
                  <StopTitle title="The week" line={onWeek && note ? note : week.line} wrap={large} />
                </View>
                <View pointerEvents="box-none" style={large ? { position: 'absolute', top: flow.head + 20, left: 0, right: 0, gap: 12 } : fill}
                  onLayout={onWeek && large ? ({ nativeEvent }) => measured({ list: Math.ceil(nativeEvent.layout.height) - GLASS_HEIGHT - 52 }) : undefined}>
                  {week.body({ head, foot: floor + 12, active: focused && onWeek, wordsHeight: weekWords, measureWords: measureWeekWords })}
                  <View pointerEvents="box-none" style={large ? { marginHorizontal: GUTTER } : { position: 'absolute', top: floor + 12, left: GUTTER, right: GUTTER }}>{week.link}</View>
                </View>
              </Along>
            </View>
          ) : null}

          <Animated.View pointerEvents={changing ? 'none' : 'box-none'} accessibilityElementsHidden={changing} style={[{ position: 'absolute', top: row - 60, left: 0, right: 0, height: 110 }, rowStyle]}>
            <View pointerEvents="none" style={{ position: 'absolute', top: 60, left: GUTTER, right: GUTTER }}><Rule /></View>
            <Animated.View pointerEvents="box-none" style={[{ height: 110, width: Math.max(width, first * 2 + gap * (count - 1)) }, slide]}>
              {stops.map((stop, slot) => (
                <Place key={slot} name={stop.name} spoken={`${stop.name}, ${lineOf(stop)}`} here={slot === front} left={first + gap * slot - gap / 2} gap={gap} menu={menuOf(stop, slot)} onPress={() => go(slot)} />
              ))}
              {week ? (
                <Place name="Week" spoken={`The week, ${week.line}`} here={onWeek} left={first + gap * stops.length - gap / 2} gap={gap} menu={[]} onPress={() => go(stops.length)}>
                  {week.small(50, focused && !changing)}
                </Place>
              ) : null}
            </Animated.View>
          </Animated.View>

          {panel ? (
            <View onLayout={large ? ({ nativeEvent }) => measured({ panel: Math.ceil(nativeEvent.layout.height) }) : undefined} style={{ position: 'absolute', left: 0, right: 0, top: large ? list : floor + 34 }}>
              {/* Its own words are out of the way at this size, so it says whose numbers these are. */}
              {large ? <BlancText variant="headline" accessibilityRole="header" style={{ marginHorizontal: GUTTER, marginBottom: 12 }}>{stops[front]?.rows.find((each) => each.key === chosen)?.name}</BlancText> : null}
              {panel}
            </View>
          ) : null}
        </View>
      </GestureDetector>
    </ScrollView>
  );
}

const fill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

/** One of the row's places: its name under it. A tap brings it to the front, and a hold offers what can be done with it. */
function Place({ name, spoken, here, left, gap, menu, onPress, children }: {
  name: string;
  spoken: string;
  here: boolean;
  left: number;
  gap: number;
  menu: MenuAction[];
  onPress: () => void;
  children?: ReactNode;
}) {
  const more = menuAccessibility(menu);
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={speak(spoken)}
      accessibilityState={{ selected: here }}
      accessibilityActions={more.actions}
      onAccessibilityAction={({ nativeEvent }) => { more.run(nativeEvent.actionName); }}
      onAccessibilityTap={onPress}
      style={{ position: 'absolute', left, width: gap, top: 0, height: 98 }}>
      <HoldTap style={{ flex: 1 }} actions={menu} onPress={onPress}>
        {/* The glass of the others is drawn quiet; this one is its own view. */}
        {children ? <View style={{ position: 'absolute', bottom: 38, alignSelf: 'center', opacity: here ? 1 : 0.66 }}>{children}</View> : null}
        <BlancText variant="footnote" size={12} weight={here ? '600' : '400'} tone={here ? 'ink' : 'graphite'} spoken={false} numberOfLines={1} maxFontSizeMultiplier={NAME_MAX}
          style={{ position: 'absolute', top: 67, left: 2, right: 2, lineHeight: 16, textAlign: 'center' }}>
          {name}
        </BlancText>
      </HoldTap>
    </View>
  );
}
