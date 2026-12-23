import { useIsFocused } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, Linking, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller';
import Animated, { FadeIn, FadeOut, ReduceMotion, useAnimatedStyle, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatRunDistance, RUN_MODE_LABELS } from '@/lib/runDisplay';
import type { RunMode } from '@/lib/runTracker';
import { speak, useAnnounce, useLargeText, useReduceMotion, useScreenReader } from '~/lib/accessibility';
import { presentChoices } from '~/lib/choices';
import { haptics } from '~/lib/haptics';
import { useLastRunDistance } from '~/lib/lastRun';
import { besidePath, MODE_LINE, openStage, pathEdge, pathOf, pathStage, SPLIT_CHOICES, splitLine } from '~/lib/runPath';
import type { RunSetup, RunTracker } from '~/lib/runSetup';
import { restingFigure, space, useBlanc, useBlancTheme } from '~/theme/blanc';

import { HyperPathView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { TextAction } from './DailyPage';
import { FigureInput } from './FigureInput';
import { GlassButton } from './GlassButton';
import { LeaderLine } from './LeaderLine';
import { RunTopBar } from './RunTopBar';

const GUTTER = space.gutter;
const fill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;
const appear = FadeIn.duration(170).reduceMotion(ReduceMotion.Never);
const leave = FadeOut.duration(220).reduceMotion(ReduceMotion.Never);
/** The path fills the screen and the heat has run out of sight by now, and the run's own numbers take over. */
const HANDOVER = 1250, HANDOVER_FADE = 480;
/** How much of the path still shows behind the choices and Start, so it runs on under them instead of ending. */
const UNDERFOOT = 0.28;

/**
 * Before a run: the way ahead as a path of glass. It is whole for a long run
 * and cut into stones for splits, each as long as its split. Starting opens it
 * out to the whole screen and sends heat along it while the run, which has
 * already begun, comes in over it.
 */
export function RunAhead({ tracker, setup, running, children }: {
  tracker: RunTracker;
  setup: RunSetup;
  running: boolean;
  /** The run under way. */
  children: ReactNode;
}) {
  const { c, contrast } = useBlancTheme();
  const large = useLargeText(), still = useReduceMotion(), reader = useScreenReader();
  // With nothing to watch, the run's numbers come at once.
  const quick = large || still || reader;
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setGone(true), quick ? 250 : HANDOVER + HANDOVER_FADE + 60);
    return () => clearTimeout(timer);
  }, [running, quick]);
  const [comeIn] = useState(() => ({
    now: FadeIn.duration(180).reduceMotion(ReduceMotion.Never),
    after: FadeIn.delay(HANDOVER).duration(HANDOVER_FADE).reduceMotion(ReduceMotion.Never),
  }));

  // ── Where everything stands ───────────────────────────────────
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const bar = insets.top + 56;
  const [head, setHead] = useState(92), [foot, setFoot] = useState(insets.bottom + 126);
  const stage = pathStage(width, bar + head, height - foot);
  const started = running && !quick;
  const at = started ? openStage(height) : stage;

  return (
    <View style={{ flex: 1, backgroundColor: c.ground }}>
      {gone || large ? null : <Path setup={setup} resumable={tracker.resumable} running={started} style={fill} stage={[at.horizon, at.feet, at.focal, started ? 1 : contrast ? 0 : UNDERFOOT]} />}
      {running ? (
        <Animated.View key="run" entering={quick ? comeIn.now : comeIn.after} style={fill}>{children}</Animated.View>
      ) : (
        <Animated.View key="before" exiting={leave} style={fill}>
          {/* Anywhere else is done typing. */}
          <Pressable accessible={false} onPress={Keyboard.dismiss} style={fill} />
          <RunTopBar title="Run" right={setup.preview && !tracker.resumable ? <PositionSource setup={setup} /> : null} />
          {large ? (
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ paddingBottom: 24 }}>
              <Head tracker={tracker} setup={setup} />
              <Path setup={setup} resumable={tracker.resumable} running={false} style={{ width, height: 250, marginVertical: 12 }} stage={[20, 246, Math.min(width, 205), 0]} />
              {tracker.resumable ? null : <View style={{ paddingHorizontal: GUTTER, gap: 16 }}><Beside setup={setup} />{setup.mode === 'intervals' ? <Choices setup={setup} /> : null}</View>}
            </ScrollView>
          ) : (
            <>
              <View pointerEvents="box-none" onLayout={({ nativeEvent }) => setHead(Math.ceil(nativeEvent.layout.height))}>
                <Head tracker={tracker} setup={setup} />
              </View>
              {tracker.resumable ? null : <Beside setup={setup} stage={stage} />}
              <View pointerEvents="none" style={{ flex: 1 }} />
            </>
          )}
          {/* Rides above the keyboard while a split distance is typed, so Start stays in reach. */}
          <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
            <View onLayout={({ nativeEvent }) => setFoot(Math.ceil(nativeEvent.layout.height))} style={{ paddingHorizontal: space.inset, paddingBottom: insets.bottom + 12, ...(large ? { paddingTop: 8, backgroundColor: c.ground } : null) }}>
              {tracker.resumable ? (
                <>
                  <View style={{ minHeight: 44, marginBottom: 12, alignItems: 'center' }}><TextAction label="Discard" spoken="Discard interrupted run" onPress={setup.discardInterrupted} style={{ paddingHorizontal: 16 }} /></View>
                  <Capsule title="Resume run" size="large" fill tone="effort" onPress={() => tracker.resume()} />
                </>
              ) : (
                <>
                  {large ? null : <Choices setup={setup} shown={setup.mode === 'intervals'} />}
                  <Capsule title="Start run" size="large" fill tone="effort" busy={setup.starting} disabled={!setup.valid} onPress={() => { Keyboard.dismiss(); void setup.start(); }} />
                </>
              )}
            </View>
          </KeyboardStickyView>
        </Animated.View>
      )}
    </View>
  );
}

function Path({ setup, resumable, running, stage, style }: { setup: RunSetup; resumable: boolean; running: boolean; stage: number[]; style: object }) {
  const { dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  // An interrupted run lies whole, still warm where it stopped.
  const { cut, stone } = pathOf(resumable ? 'free' : setup.mode, setup.autoLap, setup.customMetres);
  return HyperPathView ? (
    <HyperPathView pointerEvents="none" style={style} stone={stone} cut={cut} heat={running ? 2 : resumable ? 1 : 0} stage={stage} active={focused} light={!dark} contrast={contrast} />
  ) : null;
}

/** The two ways to run as two words, and what the one chosen does. */
function Head({ tracker, setup }: { tracker: RunTracker; setup: RunSetup }) {
  const c = useBlanc();
  const { mode, autoLap, customMetres, locationBlocked, locationMessage } = setup;
  const wrong = mode === 'intervals' && !setup.valid ? 'Enter a whole number from 10 to 100,000 m.' : null;
  // The first digits of a longer number aren't wrong yet.
  const typing = useKeyboardState((state) => state.height > 0);
  useAnnounce(!typing && wrong);
  useAnnounce(!locationBlocked && tracker.gpsError);

  if (tracker.resumable) {
    return (
      <View style={{ paddingHorizontal: GUTTER, paddingTop: 18, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.live }} />
          <BlancText variant="figure" size={42} accessibilityRole="header" style={{ letterSpacing: -1.2, lineHeight: 50, flexShrink: 1 }}>Run in progress</BlancText>
        </View>
        <BlancText variant="secondary" tone="graphite">It was interrupted. Pick it back up, or discard it.</BlancText>
      </View>
    );
  }
  return (
    <View pointerEvents="box-none" style={{ paddingHorizontal: GUTTER, paddingTop: 18 }}>
      <View pointerEvents="box-none" style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, marginBottom: 4 }}>
        <Way mode="free" setup={setup} />
        <Way mode="intervals" setup={setup} />
      </View>
      {locationBlocked ? (
        <>
          <BlancText variant="secondary" tone="live" accessibilityRole="alert">{locationMessage}</BlancText>
          <TextAction label="Open Settings" symbol="gear" onPress={() => void Linking.openSettings()} style={{ alignSelf: 'flex-start' }} />
        </>
      ) : tracker.gpsError || wrong ? (
        <BlancText variant="secondary" tone={tracker.gpsError || !typing ? 'live' : 'graphite'} accessibilityRole="alert">{tracker.gpsError ?? wrong}</BlancText>
      ) : (
        <Animated.View key={mode} entering={appear}>
          <BlancText variant="secondary" tone="graphite">{mode === 'free' ? MODE_LINE : splitLine(autoLap, customMetres)}</BlancText>
        </Animated.View>
      )}
    </View>
  );
}

function Way({ mode, setup }: { mode: RunMode; setup: RunSetup }) {
  const chosen = setup.mode === mode;
  const lit = useAnimatedStyle(() => ({ opacity: withTiming(chosen ? 1 : 0, { duration: 200, reduceMotion: ReduceMotion.Never }) }));
  const word = { letterSpacing: -1.2, lineHeight: 50 };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={RUN_MODE_LABELS[mode]}
      accessibilityState={{ selected: chosen }}
      hitSlop={{ left: 8, right: 8 }}
      onPress={() => {
        if (chosen) return;
        haptics.select();
        Keyboard.dismiss();
        setup.setMode(mode);
      }}
      style={({ pressed }) => ({ opacity: pressed && !chosen ? 0.6 : 1 })}>
      <BlancText variant="figure" size={42} tone="upcoming" spoken={false} style={word}>{RUN_MODE_LABELS[mode]}</BlancText>
      {/* The same word in ink over it, so it lights up where it stands. */}
      <Animated.View pointerEvents="none" style={[fill, lit]}>
        <BlancText variant="figure" size={42} spoken={false} style={word}>{RUN_MODE_LABELS[mode]}</BlancText>
      </Animated.View>
    </Pressable>
  );
}

const BESIDE = 50;

/** Beside the path: how far you went last time, or how long each split is. At the largest text sizes, under it. */
function Beside({ setup, stage }: { setup: RunSetup; stage?: ReturnType<typeof pathStage> }) {
  const { width, height, fontScale } = useWindowDimensions();
  const { mode, autoLap, customMetres } = setup;
  const last = useLastRunDistance();
  const pad = useKeyboardState((state) => state.height);
  const [room, setRoom] = useState(0);
  const custom = mode === 'intervals' && autoLap === 'custom';
  const [figure, caption] = mode === 'intervals'
    ? [autoLap === 'off' ? 'By hand' : `${customOr(autoLap, customMetres)} m`, 'Each split']
    : [last === null ? null : formatRunDistance(last), 'Last run'];
  // Level with the first stone, or clear of Start while the keyboard is up.
  const y = stage ? Math.min(besidePath(stage, fontScale), pad > 0 ? height - pad - 66 - 24 - BESIDE / 2 : height) : 0;
  const move = useAnimatedStyle(() => ({ transform: [{ translateY: withSpring(y - 18, { mass: 1, stiffness: 300, damping: 32 }) }] }));

  if (figure === null) return null;
  const size = stage ? 23 : 44;
  const words = (
    <>
      <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'baseline' }} onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.width)}>
        {custom ? <CustomDistance setup={setup} size={size} /> : null}
        <BlancText variant="figure" size={size} weight="400" spoken={false} accessible={!custom} style={{ ...restingFigure, letterSpacing: -0.5, lineHeight: size + 5 }}>{custom ? ' m' : figure}</BlancText>
      </View>
      <BlancText variant="secondary" size={15} tone="graphite" spoken={false} accessible={!custom}>{caption}</BlancText>
    </>
  );
  const spoken = custom ? {} : { accessible: true, accessibilityLabel: speak(`${caption}, ${figure}`) };
  if (!stage) return <View {...spoken}>{words}</View>;
  return (
    <Animated.View pointerEvents="box-none" style={[{ position: 'absolute', left: 0, right: 0, top: 0 }, move]}>
      <Animated.View key={mode} entering={appear} pointerEvents="box-none" style={{ paddingLeft: GUTTER }} {...spoken}>{words}</Animated.View>
      <LeaderLine from={GUTTER + room + 8} to={pathEdge(width, y, stage)} y={18} end={18} strong={false} />
    </Animated.View>
  );
}

const customOr = (choice: string, custom: string) => (choice === 'custom' ? custom : choice);

/** Custom's own number, typed where it stands. */
function CustomDistance({ setup, size }: { setup: RunSetup; size: number }) {
  return (
    <FigureInput
      fontSize={size}
      autoFocus
      keyboardType="number-pad"
      value={setup.customMetres}
      onChangeText={setup.setCustomMetres}
      accessibilityLabel="Custom split distance in meters"
    />
  );
}

/** Every length a split can be, in reach. In a long run its place is kept, so nothing moves. */
function Choices({ setup, shown = true }: { setup: RunSetup; shown?: boolean }) {
  const typing = useKeyboardState((state) => state.height > 0);
  const show = useAnimatedStyle(() => ({ opacity: withTiming(shown && !typing ? 1 : 0, { duration: 170, reduceMotion: ReduceMotion.Never }) }));
  const hidden = !shown;
  return (
    <Animated.View
      pointerEvents={shown && !typing ? 'auto' : 'none'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 10, minHeight: 44, marginBottom: 12 }, show]}>
      {SPLIT_CHOICES.map(({ value, label, spoken }) => {
        const chosen = setup.autoLap === value;
        return (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityLabel={spoken}
            accessibilityState={{ selected: chosen }}
            hitSlop={{ left: 7, right: 7 }}
            onPress={() => {
              if (chosen) return;
              haptics.select();
              setup.setAutoLap(value);
            }}
            style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed && !chosen ? 0.5 : 1 })}>
            <BlancText weight={chosen ? '600' : '400'} tone={chosen ? 'ink' : 'graphite'} spoken={false}>{label}</BlancText>
          </Pressable>
        );
      })}
    </Animated.View>
  );
}

/** Sample mode only: where the run's position comes from. */
function PositionSource({ setup }: { setup: RunSetup }) {
  return (
    <GlassButton
      symbol="ellipsis"
      accessibilityLabel="Position source"
      onPress={() => presentChoices({
        title: 'Position',
        message: 'Sample mode only: a simulated route plays at ten times speed.',
        options: [...setup.sourceOptions.map((option) => option.label), 'Cancel'],
        cancelButtonIndex: setup.sourceOptions.length,
      }, (index) => {
        const option = setup.sourceOptions[index];
        if (option) setup.setSource(option.value);
      }, true)}
    />
  );
}
