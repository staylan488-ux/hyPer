import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { format, parseISO, startOfWeek } from 'date-fns';
import { Stack } from 'expo-router';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { ActivityIndicator, RefreshControl, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { LinearTransition } from 'react-native-reanimated';
import Svg, { Line } from 'react-native-svg';
import { create } from 'zustand';

import { averageLoggedDays, useWeeklyNutrition, type DailyNutrition } from '@/hooks/useWeeklyNutrition';
import { warnsOverTarget } from '@/lib/fuelSummary';
import {
  daysInRange,
  fromFirstLogged,
  loggedDays,
  longestNutritionSpan,
  NUTRITION_RANGES,
  nutritionRangeSpan,
  spanWords,
  weeklyAverages,
  type NutritionRange,
} from '@/lib/nutritionRange';
import { fetchTrainingHours } from '@/lib/trainingHours';
import { doneOfPlanned, weekLine } from '@/lib/muscleProgress';
import { TRAINING_WEEK, type TrainingHoursPoint } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { MuscleFigure } from '~/components/MuscleFigure';
import { inWords, MuscleRow } from '~/components/MuscleRow';
import { Hairline } from '~/components/Row';
import { Section } from '~/components/Section';
import { TabScroll } from '~/components/TabScroll';
import { WeekBody } from '~/components/WeekBody';
import { useCurrentDayKey } from '~/lib/accountData';
import { adaptive } from '~/lib/adaptive';
import { speak, spokenClock, useAnnounce, useLargeText } from '~/lib/accessibility';
import { formatMinutes, formatWhole } from '~/lib/format';
import { chartGesture } from '~/lib/gestures';
import { haptics } from '~/lib/haptics';
import { useBlanc } from '~/theme/blanc';
import { openTrain } from '~/lib/openTrain';
import { useWeekMuscles } from '~/lib/weekMuscles';

/**
 * Progress: this week's sets by muscle as done of planned, training time over
 * eight weeks, and eating over the days before today (a week unless another
 * range is chosen). Each section names its own span, since they differ. The
 * week says what is done and what is next, never what was missed.
 */
export default function ProgressScreen() {
  const week = useWeekMuscles();
  const { dayKey, plan, done, planned, program, usual, rows, loaded: volumeRead, failed: musclesFailed, read: readMuscles, retry: retryVolume } = week;
  const [hours, setHours] = useState<TrainingHoursPoint[] | null>(null);
  // A read that fails says so: with nothing shown yet it offers Retry; over a chart already drawn, the chart stays and a line says it couldn't refresh.
  const [hoursFailed, setHoursFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // Pull to refresh reads everything again in place, keeping existing nutrition charts visible.
  const nutritionRef = useRef<{ refetch: () => Promise<void> }>(null);
  const [refreshing, setRefreshing] = useState(false);
  const active = useRef(true);
  const large = useLargeText();
  // The clock's day: past midnight the nutrition block reads again, for the seven days before the new one.
  const todayKey = useCurrentDayKey();

  const load = useCallback(async () => {
    await Promise.all([
      fetchTrainingHours()
        .then((points) => {
          if (!active.current) return;
          if (points) setHours(points);
          setHoursFailed(!points);
        })
        .catch(() => {
          if (active.current) setHoursFailed(true);
        }),
      useAppStore.getState().fetchMacroTarget(),
    ]);
  }, []);

  useEffect(() => {
    active.current = true;
    void load().catch(() => {});
    return () => {
      active.current = false;
    };
  }, [load]);

  // VoiceOver hears a failure it can't see happen.
  useAnnounce(hoursFailed ? (hours ? 'Training time couldn’t refresh.' : 'Training time couldn’t load.') : null);
  useAnnounce(musclesFailed ? 'Muscles couldn’t load.' : null);

  const retryHours = async () => {
    setHoursFailed(false);
    const points = await fetchTrainingHours().catch(() => null);
    if (!active.current) return;
    if (points) setHours(points);
    setHoursFailed(!points);
  };

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([
      readMuscles(),
      load().catch(() => {}),
      nutritionRef.current?.refetch().catch(() => {}),
    ]);
    if (active.current) setRefreshing(false);
  };

  const muscles = useMemo(() => rows.map((row) => row.muscle), [rows]);

  const pick = (muscle: string | null) => {
    haptics.select();
    setOpen(muscle);
  };
  const chosen = open ? rows.find((row) => row.muscle === open) ?? null : null;
  // What is done and what is next; never what was missed.
  const line = weekLine({ done: plan.weekDone, target: plan.weekTarget, next: plan.upNext?.day_name });
  // Sets count immediately, even before the first session is finished.
  const trained = rows.filter((row) => row.done > 0).length;
  const summary = trained ? `${trained} muscle ${trained === 1 ? 'group' : 'groups'} trained` : 'Nothing logged yet this week';
  const caption = chosen ? `${chosen.label} · ${doneOfPlanned(chosen.done, chosen.planned)}` : line ?? summary;

  return (
    <>
      <Stack.Screen options={{ title: 'Progress' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        {adaptive ? <WeekBody week={week} chosen={chosen} line={line} trained={trained} onPick={pick} /> : <Section title="Muscles" note={`Week of ${format(startOfWeek(parseISO(dayKey), TRAINING_WEEK), 'MMMM d')}`} style={{ marginTop: 6 }}>
          {!volumeRead ? (
            // In the figure card's place, with its padding: a spinner while the week is read, or what happened and a way to try again.
            <Label style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 15 }}>
              {musclesFailed ? (
                <View style={{ minHeight: FIGURE_SPACE, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                  <BlancText variant="secondary" tone="graphite">
                    Muscles couldn’t load.
                  </BlancText>
                  <Capsule title="Retry" variant="quiet" onPress={retryVolume} />
                </View>
              ) : (
                <Waiting height={FIGURE_SPACE} label="Loading muscles" />
              )}
            </Label>
          ) : rows.length === 0 ? (
            <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16, gap: 12 }}>
              <BlancText variant="headline">Nothing trained yet this week</BlancText>
              <BlancText variant="secondary" tone="graphite">
                Log a session and Progress counts each muscle&apos;s sets this week.
              </BlancText>
              <View style={{ alignSelf: 'flex-start' }}>
                <Capsule title="Start training" onPress={openTrain} />
              </View>
            </Label>
          ) : (
            <>
              <Label style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 15 }}>
                {/*
                  One line either way, so a tap on a muscle never moves the figure
                  (at the accessibility text sizes it wraps). No announcement when
                  the choice changes: VoiceOver chooses on the figure (which speaks
                  its new value) or on a muscle's row.
                */}
                <BlancText
                  variant="headline"
                  numberOfLines={large ? undefined : 1}
                  style={{ paddingHorizontal: 6, minHeight: 22 }}
                  accessibilityLabel={inWords(caption)}>
                  {caption}
                </BlancText>
                <MuscleFigure done={done} planned={planned} muscles={muscles} selected={open} onPick={pick} />
              </Label>

              {/* Each muscle's sets this week against the plan; a tap opens the program's week and the usual one. */}
              <Label style={{ overflow: 'hidden', marginTop: 12 }}>
                {rows.map((row, index) => (
                  <Animated.View key={row.muscle} layout={LinearTransition.duration(220)}>
                    {index > 0 ? <Hairline /> : null}
                    <MuscleRow
                      row={row}
                      program={program ? program.get(row.muscle) ?? 0 : null}
                      usual={usual?.sets.get(row.muscle)}
                      open={open === row.muscle}
                      onToggle={() => pick(open === row.muscle ? null : row.muscle)}
                    />
                  </Animated.View>
                ))}
              </Label>
            </>
          )}
        </Section>}

        <Section title="Training time" note="Last 8 weeks">
          <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16 }}>
            {hours ? (
              <>
                <HoursChart points={hours} />
                {hoursFailed ? (
                  <BlancText variant="footnote" tone="graphite" style={{ marginTop: 10 }}>
                    Couldn’t refresh. Pull down to try again.
                  </BlancText>
                ) : null}
              </>
            ) : hoursFailed ? (
              // Not the blank space of a read still running: what happened, and a way to try again.
              <View style={{ minHeight: 150, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                <BlancText variant="secondary" tone="graphite">
                  Training time couldn’t load.
                </BlancText>
                <Capsule title="Retry" variant="quiet" onPress={() => void retryHours()} />
              </View>
            ) : (
              <Waiting height={150} label="Loading training time" />
            )}
          </Label>
        </Section>

        <NutritionSection ref={nutritionRef} todayKey={todayKey} />
      </TabScroll>
    </>
  );
}

/**
 * The figure card's space inside its padding: the caption's 22 pt line and
 * the 204 pt figure 6 pt under it (MuscleFigure's default height and head room).
 */
const FIGURE_SPACE = 232;

/**
 * A figure with its units, inside a graphite line: the numbers in ink, the
 * units ("h", "min") left graphite, as "1,342 kcal" reads. One run of text,
 * so VoiceOver and the line's wrapping treat it as the parent's.
 */
function FigureWithUnits({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d[\d,.]*)/).map((part, index) =>
        index % 2 === 1 ? (
          <BlancText key={index} variant="secondary" weight="500">
            {part}
          </BlancText>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** Training time as VoiceOver says it: "1 hour 20 minutes", or "no training", as a week read says it. */
const spokenMinutes = (minutes: number) => (minutes > 0 ? spokenClock(minutes * 60) : 'no time logged');

/** Between a scale figure and the line it names, as the body-weight chart leaves it. */
const SCALE_GAP = 8;
/**
 * How far a bar's top stays from a line whose figure sits on it, in points:
 * half the figure's line at its largest text size, and a little room.
 */
const SCALE_CLEAR = 12;

/**
 * The scale figure's box, in points: taller than its line at the largest
 * size it grows to (the footnote's 18 pt line at 1.3×), so the figure always
 * has room. A box of no height made iOS shrink the text to fit it, to nothing.
 */
const SCALE_BOX = 26;

/**
 * A chart's scale or target figure, in the system font with lined-up digits as every chart label is:
 * at the right end of the line it names, centred on it as the body-weight
 * chart sets its scale. The card shows behind it, so the line stops just
 * short of the figure while every plot still runs the card's full width and
 * stacked charts line up. `bottom` is its line; `above` lifts it to sit just
 * above `bottom` instead, where a bar would run into it on the line.
 */
function ScaleLabel({ bottom, above = false, children }: { bottom: `${number}%`; above?: boolean; children: string }) {
  const c = useBlanc();
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom,
        height: SCALE_BOX,
        alignItems: 'flex-end',
        // Centred on the line, or resting just above it.
        ...(above ? { marginBottom: 3, justifyContent: 'flex-end' } : { marginBottom: -SCALE_BOX / 2, justifyContent: 'center' }),
      }}>
      {/* Sized to the figure, never shrunk to fit. */}
      <View style={{ paddingLeft: SCALE_GAP, backgroundColor: c.ground }}>
        <BlancText variant="footnote" tone="graphite" numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ fontVariant: ['tabular-nums'] }}>
          {children}
        </BlancText>
      </View>
    </View>
  );
}

/** The target line's dashes and the gaps between them, in points. */
const DASH = '4 3';

/**
 * A dashed line across the plot. iOS draws a dashed border on one side only
 * as a solid line, so the dashes are drawn.
 */
function DashedLine({ bottom, color }: { bottom: `${number}%`; color: string }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom, height: 1 }}>
      <Svg width="100%" height={1}>
        <Line x1="0" y1="0.5" x2="100%" y2="0.5" stroke={color} strokeWidth={1} strokeDasharray={DASH} />
      </Svg>
    </View>
  );
}

/** Between a chart's header line and its plot: room for a figure lifted above the plot's top line. */
const HOURS_GAP = 20;
const MACRO_GAP = 20;
/** The plots' heights, in points. */
const HOURS_PLOT = 110;
const MACRO_PLOT = 72;

/** Between bars, in points: the training chart's weeks and the nutrition charts' days. */
const HOURS_BAR_GAP = 6;
const MACRO_BAR_GAP = 8;

/**
 * The shortest bar a chart draws for any amount, so a small day or week
 * never reads as an empty one.
 */
const MIN_BAR = 4;

/**
 * A week without training is a true zero, not a gap: a bar of no height,
 * drawn as a short tick on the zero line, half the shortest bar's height.
 */
const ZERO_BAR = 2;

/** The mark for nothing recorded. */
const RING = 6;

/**
 * The mark for a column with nothing recorded (a day with no food logged,
 * which isn't 0 kcal): a small hollow ring just above the zero line, so it
 * never reads as a recorded zero (a bar, however short, is something
 * recorded). Training time has no such column: a week without training is 0 h.
 */
function NothingMark({ onPlot = true, read = false }: { onPlot?: boolean; read?: boolean }) {
  const c = useBlanc();
  return (
    <View
      style={{
        ...(onPlot ? { alignSelf: 'center', marginBottom: 2 } : null),
        width: RING,
        height: RING,
        borderRadius: RING / 2,
        borderWidth: 1.25,
        // In ink while its column is the one read, as a read bar is.
        borderColor: read ? c.ink : c.mark,
      }}
    />
  );
}

/**
 * A read still running: one quiet spinner in the space the chart will take,
 * so the card never sits blank. A read that fails says so in its own words.
 */
function Waiting({ height, label }: { height: number; label: string }) {
  const c = useBlanc();
  return (
    <View style={{ height, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator color={c.graphite} accessibilityLabel={label} />
    </View>
  );
}

/**
 * Reading a bar chart one bar at a time, as Body weight's chart reads a day:
 * tap a bar to read it (tap it again to let go), or hold and slide across the
 * bars, and letting go puts the summary back. Sliding straight away is left
 * to the page (scrolling, or iOS's swipe back). The bar read is the chart's
 * value, which VoiceOver speaks as it changes: swiping up and down steps
 * through the bars, the first swipe reading the latest. `keys` names the bars
 * oldest first; `gap` is the room between them, so a finger picks the
 * nearest bar, in a gap too.
 */
function useBarReading(keys: string[], gap: number) {
  const [reading, setReading] = useState<string | null>(null);
  // The bars' width, gaps included, as laid out.
  const [width, setWidth] = useState(0);
  const index = reading === null ? -1 : keys.indexOf(reading);
  // Each bar owns its width and half the gap either side; past either end is the end bar.
  const barAt = useCallback(
    (x: number) => {
      if (width <= 0 || keys.length === 0) return null;
      return Math.min(keys.length - 1, Math.max(0, Math.floor(((x + gap / 2) * keys.length) / (width + gap))));
    },
    [keys.length, width, gap],
  );
  const select = useCallback(
    (x: number) => {
      const at = barAt(x);
      if (at === null) return;
      const picked = keys[at];
      setReading((current) => {
        if (current !== picked) haptics.select();
        return picked;
      });
    },
    [barAt, keys],
  );
  // A tap on the bar already read puts the summary back.
  const tap = useCallback(
    (x: number) => {
      const at = barAt(x);
      if (at === null) return;
      const picked = keys[at];
      haptics.select();
      setReading((current) => (current === picked ? null : picked));
    },
    [barAt, keys],
  );
  const step = (direction: 1 | -1) => {
    if (keys.length === 0) return;
    const last = keys.length - 1;
    const next = index === -1 ? last : Math.min(last, Math.max(0, index + direction));
    if (next !== index) haptics.select();
    setReading(keys[next]);
  };
  const gesture = useMemo(() => chartGesture(select, tap, () => setReading(null)), [select, tap]);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setWidth((current) => (current === next ? current : next));
  }, []);
  return {
    /** The bar read, or -1 while the chart shows its summary. */
    index,
    gesture,
    /** For the view the bars are laid out in, from the first bar's left edge. */
    onLayout,
    /** For the chart's one accessible element. */
    adjustable: {
      accessibilityRole: 'adjustable' as const,
      accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
      onAccessibilityAction: (event: AccessibilityActionEvent) => {
        if (event.nativeEvent.actionName === 'increment') step(1);
        if (event.nativeEvent.actionName === 'decrement') step(-1);
      },
    },
  };
}

/**
 * The nutrition targets' figures sit in a column of their own at the plot's
 * right, as the body-weight chart sets its scale, so a bar that runs past
 * its target never meets the figure. Wide enough for "2,600" at the largest
 * size the figure grows to.
 */
const TARGET_COLUMN = 56;

/** What the dashed line means, once under the nutrition charts. */
function TargetKey() {
  const c = useBlanc();
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 }}>
      <Svg width={14} height={1}>
        <Line x1="0" y1="0.5" x2="14" y2="0.5" stroke={c.mark} strokeWidth={1} strokeDasharray={DASH} />
      </Svg>
      <BlancText variant="footnote" tone="graphite">
        Target
      </BlancText>
    </View>
  );
}

/** What the ring means, once under the nutrition charts. VoiceOver hears each day's own "nothing logged". */
function NothingKey({ children }: { children: string }) {
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 }}>
      <NothingMark onPlot={false} />
      <BlancText variant="footnote" tone="graphite">
        {children}
      </BlancText>
    </View>
  );
}

/** The top of the training chart: the next whole hour at or above the longest week. */
const hoursScale = (peak: number) => Math.max(60, Math.ceil(peak / 60) * 60);

/**
 * Eight weeks of training time, against a scale in whole hours: this week in
 * ink, past weeks in `mark` (3:1 or more on the card in every palette), so
 * this week leads without the others going faint. A week without training is
 * 0 h, a zero bar: a 2 pt tick on the zero line, so it needs no key. Any week
 * reads in the header line (useBarReading), in ink while it is read; the
 * dates under the plot are its two ends.
 */
function HoursChart({ points }: { points: TrainingHoursPoint[] }) {
  const c = useBlanc();
  const large = useLargeText();
  const top = hoursScale(Math.max(0, ...points.map((point) => point.totalMinutes)));
  const current = points[points.length - 1];
  // The scale's figure sits on its line over the last two weeks' bars; one
  // that reaches up under it lifts it above the line.
  const lifted = (Math.max(0, ...points.slice(-2).map((point) => point.totalMinutes)) / top) * HOURS_PLOT > HOURS_PLOT - SCALE_CLEAR;
  // At the accessibility text sizes a line that no longer fits wraps; the right-hand words stay right.
  const wrap = large ? ({ flexWrap: 'wrap', columnGap: 12 } as const) : null;
  const right = large ? ({ flexGrow: 1, textAlign: 'right' } as const) : undefined;
  const weekKeys = useMemo(() => points.map((point) => point.weekStart), [points]);
  const read = useBarReading(weekKeys, HOURS_BAR_GAP);
  // The week read; with none, the header reads this week so far.
  const chosen = read.index >= 0 ? points[read.index] : null;
  // The one ink bar: the week read, or else this week.
  const inked = chosen ? read.index : points.length - 1;
  // The week the header reads: the one read, or this week so far.
  const headed = chosen ?? current;
  const spokenValue = chosen
    ? `Week of ${format(parseISO(chosen.weekStart), 'MMMM d')}, ${spokenMinutes(chosen.totalMinutes)}`
    : `Week to date, ${spokenMinutes(current?.totalMinutes ?? 0)}`;
  return (
    <View
      accessible
      accessibilityLabel="Training time, last 8 weeks"
      accessibilityHint={points.length > 0 ? 'Swipe up or down to read a week.' : undefined}
      accessibilityValue={{ text: spokenValue }}
      {...read.adjustable}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', ...wrap }}>
        {/* This week is still under way; a week read is named by its Monday. */}
        <BlancText variant="secondary" tone="graphite">
          {chosen ? `Week of ${chosen.label}` : 'Week to date'}
        </BlancText>
        <BlancText variant="secondary" tone="graphite" style={[{ fontVariant: ['tabular-nums'] }, right]}>
          {(headed?.totalMinutes ?? 0) <= 0 ? 'No time logged' : <FigureWithUnits text={formatMinutes(headed?.totalMinutes ?? 0)} />}
        </BlancText>
      </View>
      <GestureDetector gesture={read.gesture}>
        <View style={{ height: HOURS_PLOT, marginTop: HOURS_GAP }} onLayout={read.onLayout}>
          {/* The scale's top, named at its right end, and the zero line; a week without training is a zero bar on it. */}
          <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 1, backgroundColor: c.hairline }} />
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, backgroundColor: c.hairline }} />
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: HOURS_BAR_GAP, height: '100%' }}>
            {points.map((point, index) => (
              <View key={point.weekStart} style={{ flex: 1, height: '100%', justifyContent: 'flex-end' }}>
                {point.totalMinutes > 0 ? (
                  <View
                    style={{
                      height: `${(point.totalMinutes / top) * 100}%`,
                      minHeight: MIN_BAR,
                      borderRadius: 3,
                      borderCurve: 'continuous',
                      backgroundColor: index === inked ? c.ink : c.mark,
                    }}
                  />
                ) : (
                  <View style={{ height: ZERO_BAR, borderRadius: ZERO_BAR / 2, backgroundColor: index === inked ? c.ink : c.mark }} />
                )}
              </View>
            ))}
          </View>
          {/* Over the bars, so a bar never covers it. */}
          <ScaleLabel bottom="100%" above={lifted}>
            {formatMinutes(top)}
          </ScaleLabel>
        </View>
      </GestureDetector>
      {/*
        The first week's date and this week's, at the plot's two ends: one
        even step that never runs together (at the accessibility text sizes
        the two wrap). Any other week reads in the header.
      */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6, ...wrap }}>
        <BlancText variant="footnote" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
          {points[0]?.label}
        </BlancText>
        <BlancText variant="footnote" tone="graphite" style={[right, { fontVariant: ['tabular-nums'] }]}>
          {current?.label}
        </BlancText>
      </View>
    </View>
  );
}

/** The range the nutrition charts show: a week until another is chosen, kept while the app runs. */
const useNutritionRange = create<{ range: NutritionRange }>(() => ({ range: 'week' }));

/** Between bars, by range: fewer, wider bars sit further apart. */
const RANGE_BAR_GAP: Record<NutritionRange, number> = { week: MACRO_BAR_GAP, twoWeeks: 6, month: 3, threeMonths: 6 };

/**
 * Eating over the days before today: one read of the longest range (thirteen
 * weeks), from which each range takes its days, so changing range is instant.
 * A week shows each of its seven days. A longer range starts at the first day
 * with food logged when the logging began inside it ("Since Oct 31"), and
 * three months draws a bar per week. Every average counts logged days only:
 * a day with nothing logged is never a 0.
 */
function NutritionSection({ ref, todayKey }: { ref?: Ref<{ refetch: () => Promise<void> }>; todayKey: string }) {
  const longest = longestNutritionSpan(todayKey);
  const { weeklyNutrition: read, loading, error, refetch } = useWeeklyNutrition(longest.lastKey, longest.days);
  useImperativeHandle(ref, () => ({ refetch: () => (refetch ? refetch() : Promise.resolve()) }), [refetch]);
  const range = useNutritionRange((state) => state.range);
  const target = useAppStore((state) => state.macroTarget);
  const goal = useAppStore((state) => state.nutritionProfile?.goal);
  const hasData = read.length > 0;
  const failed = "Couldn't load your nutrition. Pull down to try again.";
  const refreshFailed = 'Couldn’t refresh. Pull down to try again.';
  // The days arrive after the screen does; a failure would pass unheard.
  useAnnounce(!loading && error ? (hasData ? refreshFailed : failed) : null);
  const span = nutritionRangeSpan(todayKey, range);
  const inRange = daysInRange(read, todayKey, range);
  const days = range === 'week' ? inRange : fromFirstLogged(inRange);
  const logged = loggedDays(days);
  // Started later than the range: named by its first day.
  const since = range !== 'week' && days.length > 0 && days[0].date > span.firstKey ? parseISO(days[0].date) : null;
  const words = spanWords(span.firstKey, span.lastKey);
  const written = since ? `Since ${format(since, 'MMM d')}` : words.written;
  const spoken = since ? `since ${format(since, 'MMMM d')}` : words.spoken;
  // How many of the days have anything logged, said once for both charts while some are missing.
  const shown = !loading && (!error || hasData) && logged > 0 && logged < days.length;
  const note = `${written}${shown ? ` · ${logged} ${logged === 1 ? 'day' : 'days'} logged` : ''}`;
  const weekly = range === 'threeMonths';
  const bars = weekly ? weeklyAverages(days) : days;
  const gap = RANGE_BAR_GAP[range];
  const choose = (next: NutritionRange) => {
    if (next === range) return;
    haptics.select();
    useNutritionRange.setState({ range: next });
  };
  return (
    <Section title="Nutrition" note={note}>
      <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16 }}>
        {loading ? (
          <Waiting height={120} label="Loading nutrition" />
        ) : error && !hasData ? (
          <BlancText variant="secondary" tone="live">
            {failed}
          </BlancText>
        ) : (
          <View>
            {/* The ranges, once there is anything logged in the longest of them. */}
            {read.length > 0 ? (
              <View style={{ marginBottom: 18 }}>
                <Host ignoreSafeArea="all" matchContents={{ vertical: true }}>
                  <Picker selection={range} onSelectionChange={(value: NutritionRange) => choose(value)} modifiers={[pickerStyle('segmented')]}>
                    {NUTRITION_RANGES.map((option) => (
                      <SwiftText key={option.id} modifiers={[tag(option.id)]}>
                        {option.label}
                      </SwiftText>
                    ))}
                  </Picker>
                </Host>
              </View>
            ) : null}
            {logged === 0 ? (
              // Today's meals are in Fuel; a day shows here from the next.
              <BlancText variant="secondary" tone="graphite">
                Days you log in Fuel show here once they’re over.
              </BlancText>
            ) : (
              <>
                <View style={{ gap: 22 }}>
                  <MacroBars key={`calories:${range}`} days={days} bars={bars} weekly={weekly} gap={gap} span={spoken} macro="calories" label="Calories" unit="kcal" target={target?.calories ?? 0} warnOver={warnsOverTarget('calories', goal)} />
                  <MacroBars key={`protein:${range}`} days={days} bars={bars} weekly={weekly} gap={gap} span={spoken} macro="protein" label="Protein" unit="g" target={target?.protein ?? 0} warnOver={warnsOverTarget('protein', goal)} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 }}>
                  {(target?.calories ?? 0) > 0 || (target?.protein ?? 0) > 0 ? <TargetKey /> : null}
                  {bars.some((bar) => bar.calories <= 0 || bar.protein <= 0) ? <NothingKey>No entry</NothingKey> : null}
                </View>
                {weekly ? (
                  <BlancText variant="footnote" tone="graphite" style={{ marginTop: 12 }}>
                    Each bar is a week: the average of its logged days.
                  </BlancText>
                ) : null}
              </>
            )}
            {error && hasData ? (
              <BlancText variant="footnote" tone="graphite" style={{ marginTop: 10 }}>
                {refreshFailed}
              </BlancText>
            ) : null}
          </View>
        )}
      </Label>
    </Section>
  );
}

/**
 * One macro across the days before today, against its daily target (dashed,
 * named on its line, "2,600 target"). Every day is a past one, so every bar
 * is `mark` (3:1 or more on the card in every palette), and a day with
 * nothing logged is marked by the hollow ring (unlogged isn't 0 kcal). A day
 * well past target is red only where that is a warning for the goal. The
 * header is the daily average of the logged days ("Avg 2,410 kcal"); a single
 * logged day is given as its figure, named by its date ("Nov 3 1,342 kcal"),
 * since an average of one day is no average. How many days are logged is
 * said once, in the section's note. Any bar reads in the header line
 * (useBarReading), "Tue, Nov 3 · 2,410 kcal", its bar in ink while it is read.
 * `weekly` bars are weeks, each its logged days' average, read as "Week of
 * Oct 6 · Avg 2,540 kcal". A week's seven bars are named by their weekdays;
 * more are dated at their two ends, as the training chart is.
 */
function MacroBars({
  days,
  bars,
  weekly,
  gap,
  span,
  macro,
  label,
  unit,
  target,
  warnOver,
}: {
  /** The days, for the average. */
  days: DailyNutrition[];
  /** What each bar shows, oldest first: the days, or the weeks' averages when `weekly`. */
  bars: DailyNutrition[];
  weekly: boolean;
  /** Between bars, in points. */
  gap: number;
  /** The days in words, for VoiceOver: "October 29 to November 4". */
  span: string;
  macro: 'calories' | 'protein';
  label: string;
  unit: string;
  target: number;
  warnOver: boolean;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const average = averageLoggedDays(days, macro);
  // The days the average is of.
  const counted = days.filter((day) => day[macro] > 0).length;
  // One day is said plainly, and named, so the figure never reads as a total or an average.
  const singleDay = counted === 1 ? days.find((day) => day[macro] > 0) : undefined;
  const figure = `${formatWhole(average)} ${unit}`;
  const headline = singleDay
    ? `${figure} on ${format(parseISO(singleDay.date), 'MMMM d')}, the only day logged`
    : counted > 0
      ? `${figure}, the daily average of the logged days, ${span}`
      : `none logged, ${span}`;
  const max = Math.max(1, target * 1.3, ...bars.map((bar) => bar[macro]));
  const isOver = (day: DailyNutrition) => warnOver && target > 0 && day[macro] > target * 1.05;
  // The target's figure sits at its line's height in the column at the
  // plot's right, so it names the right height and no bar can reach it.
  const column = target > 0 ? TARGET_COLUMN : 0;
  const barKeys = useMemo(() => bars.map((bar) => bar.date), [bars]);
  const read = useBarReading(barKeys, gap);
  // The bar read; with none, the header reads the average.
  const chosen = read.index >= 0 ? bars[read.index] : null;
  const spokenValue = speak(
    chosen
      ? `${weekly ? `Week of ${format(parseISO(chosen.date), 'MMMM d')}` : format(parseISO(chosen.date), 'EEEE, MMMM d')}, ${chosen[macro] > 0 ? `${weekly ? 'average ' : ''}${formatWhole(chosen[macro])} ${unit}` : 'nothing logged'}${isOver(chosen) ? ', over' : ''}`
      : `${headline}${target > 0 ? ` · target ${formatWhole(target)}` : ''}`,
  );
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityHint={bars.length > 0 ? `Swipe up or down to read a ${weekly ? 'week' : 'day'}.` : undefined}
      accessibilityValue={{ text: spokenValue }}
      {...read.adjustable}>
      {/* At the accessibility text sizes the average wraps under the name. */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', ...(large ? { flexWrap: 'wrap', columnGap: 12 } : null) }}>
        <BlancText variant="secondary" tone="graphite">
          {label}
        </BlancText>
        {chosen ? (
          // The dot stays with the date when the line wraps at the largest text sizes.
          <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
            {weekly ? `Week of ${format(parseISO(chosen.date), 'MMM d')}` : format(parseISO(chosen.date), 'EEE, MMM d')}
            {'\u00a0· '}
            {chosen[macro] > 0 ? (
              <>
                {weekly ? 'Avg ' : null}
                <BlancText variant="secondary" weight="500">
                  {formatWhole(chosen[macro])}
                </BlancText>{' '}
                {unit}
              </>
            ) : (
              'Nothing logged'
            )}
          </BlancText>
        ) : singleDay ? (
          <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
            {format(parseISO(singleDay.date), 'MMM d')}{' '}
            <BlancText variant="secondary" weight="500">
              {formatWhole(average)}
            </BlancText>{' '}
            {unit}
          </BlancText>
        ) : counted > 0 ? (
          <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
            Avg{' '}
            <BlancText variant="secondary" weight="500">
              {formatWhole(average)}
            </BlancText>{' '}
            {unit}
          </BlancText>
        ) : (
          <BlancText variant="secondary" tone="graphite">
            None logged
          </BlancText>
        )}
      </View>
      <GestureDetector gesture={read.gesture}>
        <View style={{ height: MACRO_PLOT, marginTop: MACRO_GAP, flexDirection: 'row' }}>
          <View style={{ flex: 1 }} onLayout={read.onLayout}>
            {/* The zero line; a day with nothing logged draws the ring for nothing recorded (an unlogged day isn't 0 kcal). */}
            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, backgroundColor: c.hairline }} />
            {/* The target in `mark`, at full strength: read, but never ahead of the bars. */}
            {target > 0 ? <DashedLine bottom={`${(target / max) * 100}%`} color={c.mark} /> : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap, height: '100%' }}>
              {bars.map((day, index) => (
                <View key={day.date} style={{ flex: 1, height: '100%', justifyContent: 'flex-end' }}>
                  {day[macro] > 0 ? (
                    <View
                      style={{
                        height: `${(day[macro] / max) * 100}%`,
                        minHeight: MIN_BAR,
                        borderRadius: 3,
                        borderCurve: 'continuous',
                        // The day read in ink, over target or not: the header says its figure.
                        backgroundColor: index === read.index ? c.ink : isOver(day) ? c.live : c.mark,
                      }}
                    />
                  ) : (
                    <NothingMark read={index === read.index} />
                  )}
                </View>
              ))}
            </View>
          </View>
          {target > 0 ? (
            <View style={{ width: column }}>
              <ScaleLabel bottom={`${(target / max) * 100}%`}>{formatWhole(target)}</ScaleLabel>
            </View>
          ) : null}
        </View>
      </GestureDetector>
      {bars.length <= 7 && !weekly ? (
        <View style={{ flexDirection: 'row', gap, marginTop: 6, marginRight: column }}>
          {bars.map((day) => (
            <BlancText key={day.date} variant="footnote" tone="graphite" style={{ flex: 1, textAlign: 'center' }}>
              {format(parseISO(day.date), 'EEEEE')}
            </BlancText>
          ))}
        </View>
      ) : (
        // The first bar's date and the last's, at the plot's two ends; any other reads in the header.
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6, marginRight: column, ...(large ? { flexWrap: 'wrap', columnGap: 12 } : null) }}>
          <BlancText variant="footnote" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
            {bars[0] ? format(parseISO(bars[0].date), 'MMM d') : ''}
          </BlancText>
          <BlancText variant="footnote" tone="graphite" style={[{ fontVariant: ['tabular-nums'] }, large ? { flexGrow: 1, textAlign: 'right' } : null]}>
            {bars.length > 1 ? format(parseISO(bars[bars.length - 1].date), 'MMM d') : ''}
          </BlancText>
        </View>
      )}
    </View>
  );
}
