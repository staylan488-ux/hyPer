import { format } from 'date-fns';
import { useIsFocused } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { speak, useLargeText, useReduceMotion } from '~/lib/accessibility';
import { blockWords, type BlockMovement, type FinishedBlock, type FinishedSummary } from '~/lib/finished';
import { formatMinutes, formatWhole } from '~/lib/format';
import { BLOCK_WIDTH, blockHeight, coolingOf, GLASS_HEIGHT, layerCenter, layerFor, spread } from '~/lib/pourModel';
import { glassPlace } from '~/lib/workoutGlass';
import { space, useBlanc, useBlancTheme } from '~/theme/blanc';

import { HyperPourView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { Headline, MainAction, pageInset } from './DailyPage';

/** Everything on the page but the block: its height is what is left on the screen. */
const AROUND_BLOCK = 380;
/** Between a movement's words and the block, for the line that joins them. */
const LINE_ROOM = 14;
const WORDS_GAP = 10;
/** The page has faded in, then the glass has reached its place. */
const HOLD_MS = 240;
const MOVE_MS = 640;

/** The workout as one finished piece of glass, with what each part of it was. */
export function FinishedPiece({ summary, outcome, beats, saved, done }: {
  summary: FinishedSummary;
  outcome: string;
  beats: string | null;
  saved: string;
  done: () => void;
}) {
  const c = useBlanc();
  const insets = useSafeAreaInsets();
  const time = formatMinutes(summary.minutes);
  // A bodyweight session moves no load: leave the zero out.
  const totals = summary.sets === 0 ? 'No sets logged' : summary.volume > 0 ? `${formatWhole(summary.volume)} lb lifted in ${time}` : `Trained for ${time}`;
  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 16 }}>
      {/* The outcome is the first thing VoiceOver reads: the day, then how it ended and when. */}
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={`${summary.dayName}. ${outcome}, ${format(summary.startedAt, 'EEEE, MMMM d')}, ${format(summary.startedAt, 'h:mm a')}`}
        style={[pageInset, { gap: 5 }]}>
        <Headline>{summary.dayName}</Headline>
        <BlancText variant="secondary" tone="graphite">{`${outcome} · ${format(summary.startedAt, 'EEE, MMM d, h:mm a')}`}</BlancText>
      </View>
      <View style={[pageInset, { flexGrow: 1, justifyContent: 'center', paddingVertical: 34 }]}>
        {summary.block.movements.length > 0 ? <Piece summary={summary} /> : null}
      </View>
      <View style={[pageInset, { gap: 6, marginBottom: 26 }]}>
        {beats ? <Headline>{beats}</Headline> : null}
        {beats ? <BlancText accessibilityLabel={speak(totals)}>{totals}</BlancText> : <Headline>{totals}</Headline>}
        <BlancText variant="footnote" tone="graphite" style={{ marginTop: 4 }}>{saved}</BlancText>
      </View>
      <View style={{ marginHorizontal: space.inset }}>
        <MainAction title="Done" onPress={done} />
      </View>
    </ScrollView>
  );
}

function Piece({ summary }: { summary: FinishedSummary }) {
  const { block } = summary;
  const { width, height: screen, fontScale } = useWindowDimensions();
  const large = useLargeText();
  const insets = useSafeAreaInsets();
  const layers = block.tones.length;
  const height = large ? GLASS_HEIGHT : blockHeight(layers, screen - insets.top - insets.bottom - AROUND_BLOCK);
  const [sizes, setSizes] = useState<Record<string, { name?: number; height?: number }>>({});
  const measure = (id: string, size: { name?: number; height?: number }) =>
    setSizes((latest) => ({ ...latest, [id]: { ...latest[id], ...size } }));
  const glass = <FinishedGlass workoutId={summary.workoutId} block={block} height={height} label={`${summary.sets} of ${summary.marks.length} sets logged`} />;

  if (large || !HyperPourView) {
    return (
      <View style={{ gap: 28 }}>
        {glass}
        {block.movements.map((movement) => <Words key={movement.exerciseId} movement={movement} />)}
      </View>
    );
  }

  const column = width - space.gutter * 2 - BLOCK_WIDTH - LINE_ROOM;
  // The first line of the words is level with their layer.
  const firstLine = 10 * fontScale;
  // The floor of the block is the first movement, so the words run from the last one down.
  const placed = block.movements
    .map((movement) => ({ movement, size: sizes[movement.exerciseId], center: layerCenter(layerFor(movement.layers, movement.recordLayer), layers, height) }))
    .sort((a, b) => a.center - b.center);
  const heights = placed.map(({ size, movement }) => size?.height ?? (movement.record ? 58 : 40) * fontScale);
  const room = Math.max(height, heights.reduce((sum, value) => sum + value + WORDS_GAP, -WORDS_GAP));
  const above = (room - height) / 2;
  const tops = spread(placed.map(({ center }) => above + center - firstLine), heights, room, WORDS_GAP);
  const spot = new Map(placed.map((entry, index) => [entry.movement.exerciseId, { ...entry, top: tops[index] }]));

  return (
    <View style={{ height: room }}>
      <View style={{ position: 'absolute', right: 0, top: above }}>{glass}</View>
      {block.movements.map((movement, index) => {
        const { top, center, size } = spot.get(movement.exerciseId)!;
        return (
          <Animated.View
            key={movement.exerciseId}
            // In the order they were trained, from the floor of the block up.
            entering={FadeIn.delay(HOLD_MS + 420 + index * 90).duration(360)}
            pointerEvents="none"
            style={StyleSheet.absoluteFill}>
            {size?.name !== undefined
              ? <Line from={size.name + 9} to={column + LINE_ROOM + 1} y={top + firstLine} end={above + center} strong={!!movement.record} />
              : null}
            <View onLayout={(event) => measure(movement.exerciseId, { height: event.nativeEvent.layout.height })} style={{ position: 'absolute', top, width: column }}>
              <Words movement={movement} onName={(name) => measure(movement.exerciseId, { name })} />
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

/** From the first line of a movement's name to its layer. */
function Line({ from, to, y, end, strong }: { from: number; to: number; y: number; end: number; strong: boolean }) {
  const c = useBlanc();
  const turn = Math.max(from, to - 26);
  const bend = (to - turn) * 0.46;
  const color = strong ? c.graphite : c.mark;
  return (
    <Svg style={StyleSheet.absoluteFill}>
      {to - from > 4 ? <Path d={`M${from} ${y}H${turn}C${turn + bend} ${y} ${to - bend} ${end} ${to} ${end}`} stroke={color} strokeWidth={0.75} fill="none" /> : null}
      <Circle cx={to} cy={end} r={1.75} fill={color} />
    </Svg>
  );
}

function Words({ movement, onName }: { movement: BlockMovement; onName?: (width: number) => void }) {
  const { record, detail } = blockWords(movement);
  return (
    <View accessible accessibilityLabel={speak([movement.name, record, detail].filter(Boolean).join(', ').replace(' · ', ', '))}>
      <BlancText variant="secondary" weight="500" onTextLayout={(event) => onName?.(event.nativeEvent.lines[0]?.width ?? 0)}>
        {movement.name}
      </BlancText>
      {record ? <BlancText variant="footnote" weight="500" style={{ fontVariant: ['tabular-nums'] }}>{record}</BlancText> : null}
      <BlancText variant="footnote" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>{detail}</BlancText>
    </View>
  );
}

/**
 * The block itself. When it was on the workout's own page it starts from
 * there: it stays put while the page changes behind it, then moves to its
 * place, closes over the sets that were never logged and lights its records.
 */
function FinishedGlass({ workoutId, block, height, label }: { workoutId: string; block: FinishedBlock; height: number; label: string }) {
  const { dark } = useBlancTheme();
  const focused = useIsFocused();
  const reduceMotion = useReduceMotion();
  const [place] = useState(() => (reduceMotion ? null : glassPlace(workoutId)));
  const [step, setStep] = useState<'held' | 'moving' | 'placed'>(place ? 'held' : 'placed');
  const view = useRef<ComponentRef<typeof View>>(null);
  const start = useSharedValue<{ x: number; y: number; wide: number; tall: number } | null>(null);
  const at = useSharedValue(place ? 0 : 1);

  useLayoutEffect(() => {
    if (!place) return;
    view.current?.measureInWindow((x, y, width, tall) => {
      if (width > 0 && tall > 0) {
        start.set({
          x: place.x + place.width / 2 - (x + width / 2),
          y: place.y + place.height / 2 - (y + tall / 2),
          wide: place.width / width,
          tall: place.height / tall,
        });
      }
      at.set(withDelay(HOLD_MS, withTiming(1, { duration: MOVE_MS, easing: Easing.bezier(0.32, 0.72, 0, 1) })));
    });
  }, [place, start, at]);

  useEffect(() => {
    if (!place) return;
    const timers = [setTimeout(() => setStep('moving'), HOLD_MS), setTimeout(() => setStep('placed'), HOLD_MS + MOVE_MS)];
    return () => timers.forEach(clearTimeout);
  }, [place]);

  const moved = useAnimatedStyle(() => {
    const from = start.get();
    const left = 1 - at.get();
    // Never seen in its new place before it has left the old one.
    if (!from) return { opacity: left === 1 ? 0 : 1, transform: [] };
    return {
      opacity: 1,
      transform: [
        { translateX: from.x * left },
        { translateY: from.y * left },
        { scaleX: 1 + (from.wide - 1) * left },
        { scaleY: 1 + (from.tall - 1) * left },
      ],
    };
  });

  if (!HyperPourView) return null;
  const layers = block.tones.length;
  return (
    <Animated.View
      entering={place ? undefined : FadeIn.duration(420)}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ width: BLOCK_WIDTH, height }}>
      <Animated.View ref={view} style={moved}>
        <HyperPourView
          style={{ width: BLOCK_WIDTH, height }}
          tones={block.tones}
          lit={step === 'placed' ? block.movements.flatMap(({ recordLayer }) => recordLayer ?? []) : []}
          total={step === 'held' ? block.planned : layers}
          from={layers}
          {...coolingOf(step === 'held' ? place?.rest ?? null : null, block.pouredAt)}
          finished
          active={focused}
          light={!dark}
        />
      </Animated.View>
    </Animated.View>
  );
}
