import { useIsFocused } from 'expo-router';
import { useMemo, useState } from 'react';
import { useWindowDimensions, View, type AccessibilityActionEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';

import type { MovementHistory } from '@/lib/movementHistory';
import { speak, useLargeText } from '~/lib/accessibility';
import { chartGesture } from '~/lib/gestures';
import { haptics } from '~/lib/haptics';
import { movementGlass, sessionAt } from '~/lib/movementGlass';
import { liftWords, trendPointLabel, trendSummary } from '~/lib/movementLines';
import { restingFigure, space, useBlancTheme } from '~/theme/blanc';

import { HyperTrendView } from '../../modules/hyper-glass-field';
import { BestMark } from './BestMark';
import { BlancText } from './BlancText';
import { pageInset } from './DailyPage';
import { Label } from './Label';
import { RollingText } from './RollingText';
import { TrendChart } from './TrendChart';

/** The glass's height, and how much of its clear top lies behind the words: Body weight's own on You. */
const GLASS = 300;
const BEHIND = 46;
/** A line of the words under the figure, before the text size. */
const LINE = 20;

/** Words that take each other's place fade, with Reduce Motion too. */
const wordsEnter = FadeIn.duration(180).reduceMotion(ReduceMotion.Never);

/**
 * A lift over time as a bed of layered glass, hot at the latest session, with
 * copper run into it under the all-time best. Over it, the latest session's
 * estimated max (or most reps) and how far it has come. A tap reads the session
 * under the finger, holding and sliding reads them in turn, and VoiceOver
 * swipes up and down through them. With no sessions it lies level and cold.
 */
export function LiftHero({ history, todayKey }: { history: MovementHistory; todayKey: string }) {
  const { dark, contrast } = useBlancTheme();
  const large = useLargeText();
  const focused = useIsFocused();
  const { width, fontScale } = useWindowDimensions();
  const { trend, mode } = history;
  const glass = useMemo(() => movementGlass(history), [history]);
  // Held by its workout, so a session that leaves takes its reading with it.
  const [reading, setReading] = useState<string | null>(null);
  const found = reading === null ? -1 : trend.findIndex((point) => point.workoutId === reading);
  const chosen = found < 0 || trend.length < 2 ? null : found;

  const gesture = useMemo(() => {
    const at = (x: number) => (trend.length < 2 ? undefined : trend[sessionAt(glass.positions, x, width)]?.workoutId);
    const select = (x: number) => {
      const next = at(x);
      if (!next) return;
      setReading((current) => {
        if (current === next) return current;
        haptics.select();
        return next;
      });
    };
    // A tap on the session already read puts the latest back.
    const tap = (x: number) => {
      const next = at(x);
      if (!next) return;
      haptics.select();
      setReading((current) => (current === next ? null : next));
    };
    return chartGesture(select, tap, () => setReading(null));
  }, [trend, glass, width]);

  const words = liftWords(history, glass.best, chosen, todayKey);
  const several = trend.length >= 2;

  // VoiceOver: the first swipe reads the latest session, then one at a time.
  const step = (direction: 1 | -1) => {
    const last = trend.length - 1;
    const next = chosen === null ? last : Math.min(last, Math.max(0, chosen + direction));
    if (next !== chosen) haptics.select();
    setReading(trend[next].workoutId);
  };
  const onAction = ({ nativeEvent }: AccessibilityActionEvent) => {
    if (nativeEvent.actionName === 'increment') step(1);
    if (nativeEvent.actionName === 'decrement') step(-1);
    if (nativeEvent.actionName === 'summary') setReading(null);
  };
  const spoken = words ? speak([`${words.figure} ${words.unit}`, ...words.parts.map((part) => (part === 'Est. max' ? 'estimated max' : part)), words.line].filter(Boolean).join(', ')) : undefined;
  const subject = mode === 'load' ? 'Estimated max' : 'Most reps';
  const adjustable = several && HyperTrendView
    ? {
        accessibilityRole: 'adjustable' as const,
        accessibilityLabel: `${subject} by session, ${trend.length} sessions`,
        accessibilityHint: 'Swipe up or down to read a session.',
        accessibilityValue: { text: spoken },
        accessibilityActions: [
          { name: 'increment' },
          { name: 'decrement' },
          ...(chosen === null ? [] : [{ name: 'summary', label: 'Show summary' }]),
        ],
        onAccessibilityAction: onAction,
      }
    : { accessibilityLabel: spoken };

  // The words keep the room of the longest reading, so nothing under them moves.
  const lines = (large ? (mode === 'load' ? 3 : 2) : 1) + (several ? 1 : 0);
  const written = words ? (
    <View style={[pageInset, { paddingTop: 10, alignItems: 'center', gap: 2 }]}>
      {/* At the accessibility text sizes the unit may wrap below the capped figure. */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, ...(large ? { flexWrap: 'wrap', justifyContent: 'center', rowGap: 0 } : null) }}>
        <RollingText variant="figure" size={80} style={{ ...restingFigure, fontWeight: '200' }}>{words.figure}</RollingText>
        <BlancText variant="secondary" tone="graphite">{words.unit}</BlancText>
      </View>
      <Animated.View key={chosen === null ? 'rest' : 'reading'} entering={wordsEnter} style={{ alignItems: 'center', gap: 2, minHeight: lines * LINE * fontScale + 2 }}>
        {large ? words.parts.map((part) => (
          <BlancText key={part} variant="secondary" tone={chosen === null ? 'graphite' : 'ink'} style={{ textAlign: 'center' }}>{part}</BlancText>
        )) : (
          <BlancText variant="secondary" tone={chosen === null ? 'graphite' : 'ink'} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ textAlign: 'center' }}>
            {words.parts.join(' · ')}
          </BlancText>
        )}
        {words.line && HyperTrendView ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            {words.best ? <BestMark /> : null}
            <BlancText variant="secondary" tone={words.best ? 'ink' : 'graphite'} style={{ textAlign: 'center', flexShrink: 1 }}>{words.line}</BlancText>
          </View>
        ) : null}
      </Animated.View>
    </View>
  ) : null;

  if (!HyperTrendView) {
    // A build without the glass draws the same sessions as a line, which reads itself.
    return (
      <>
        {written ? <View accessible accessibilityLabel={spoken}>{written}</View> : null}
        {several ? (
          <Label style={{ marginTop: 24, padding: space.labelPad, paddingRight: space.gutter, paddingBottom: 12 }}>
            <TrendChart
              points={trend.map((point) => ({ day: point.day, value: point.value, label: trendPointLabel(point, mode) }))}
              height={160}
              summary={trendSummary(history, todayKey)}
              name={`${subject} by session`}
              minSpan={mode === 'load' ? 10 : 2}
            />
          </Label>
        ) : null}
      </>
    );
  }
  return (
    // With nothing to read, the page's own words say so.
    <View {...(words ? { accessible: true, ...adjustable } : { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const })}>
      {/* The words lie over the glass and let a finger through to it. */}
      <View pointerEvents="none" style={{ zIndex: 1 }}>{written}</View>
      <GestureDetector gesture={gesture}>
        <View style={{ height: GLASS, marginTop: written ? -BEHIND : 0 }}>
          <HyperTrendView
            pointerEvents="none"
            style={{ flex: 1 }}
            line={glass.line}
            marks={glass.marks}
            lit={trend.length > 0}
            peak={glass.peak}
            selected={chosen === null ? -1 : glass.positions[chosen]}
            active={focused}
            light={!dark}
            contrast={contrast}
          />
        </View>
      </GestureDetector>
    </View>
  );
}
