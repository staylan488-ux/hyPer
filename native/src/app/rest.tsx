import { router, useNavigation } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, useWindowDimensions, View } from 'react-native';

import { parseRestInput, type RestTimerSession } from '@/lib/restTimer';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Chip } from '~/components/Chip';
import { RestAdjustment } from '~/components/RestBreak';
import { RollingText } from '~/components/RollingText';
import { SheetHeader } from '~/components/SheetHeader';
import { announce, spokenClock, useLargeText } from '~/lib/accessibility';
import { adaptive } from '~/lib/adaptive';
import { formatClock } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import {
  extendRest,
  pauseRest,
  restLeft,
  restSecondsFor,
  resumeRest,
  setRestLength,
  startRest,
  stopRest,
  useRestStore,
} from '~/lib/rest';
import { useSessionModel } from '~/lib/session';
import { figureLead, restingFigure, space, useBlanc } from '~/theme/blanc';

/**
 * The lengths offered on the track, the 90 s default among them; anything
 * else is a custom length, chosen under Custom.
 */
const PRESETS = [60, 90, 120, 180, 300];

/**
 * Each choice on the track shares its width out, as a segmented control's do
 * (a 44 pt target at the least): at the standard text size all six fit one
 * line on the narrowest iPhone, 375 pt.
 */
const TRACK_CHIP = { flexGrow: 1, minWidth: 44, paddingHorizontal: 8 };

/**
 * The clear band above and below the track's fill: 34 pt chips on a 2 pt
 * pad make a 38 pt fill, and 3 pt more each way makes the 44 pt a chip's
 * hitSlop needs to reach inside the track's bounds.
 */
const TRACK_REACH = 3;

/** Seconds left on the rest just after a button changed it. */
function restLeftNow(): number {
  return restLeft(useRestStore.getState().session, Date.now()) ?? 0;
}

/**
 * Rest between sets, opened from the timer button in Train's header: start one
 * without logging a set, pause it, add time, change a movement's rest length,
 * or end it early.
 */
export default function RestSheet() {
  const c = useBlanc();
  const large = useLargeText();
  const { width, fontScale } = useWindowDimensions();
  const session = useSessionModel();
  const active = useRestStore((state) => state.session);
  const navigation = useNavigation();
  // A newly opened timer is idle even when the store still holds the
  // previous rest. Only a countdown that finishes on this sheet closes it.
  const [atOpen] = useState(active);
  const [typingLength, setTypingLength] = useState(false);
  // Keep the countdown on screen as the sheet slides away. Resetting the
  // store would otherwise flash a new length and Start rest on the way out.
  const [ending, setEnding] = useState<RestTimerSession | null>(null);
  const rest = ending ?? (active?.status === 'completed' && active === atOpen ? null : active);
  const finished = rest?.status === 'completed';
  useEffect(() => {
    if (!finished || typingLength) return;
    const timeout = setTimeout(() => {
      if (navigation.isFocused() && useRestStore.getState().session === rest) router.back();
    }, 750);
    return () => clearTimeout(timeout);
  }, [finished, navigation, rest, typingLength]);
  const prefs = useRestStore((state) => state.prefs);
  const chosen = useRestStore((state) => state.chosen);

  const pausedLeft = rest?.status === 'paused' ? restLeft(rest, 0) : null;
  const paused = pausedLeft !== null;
  const running = rest?.status === 'running';
  // A rest in progress belongs to the movement it follows; otherwise the next one.
  const exerciseId = rest ? (rest.exerciseId ?? null) : (session?.current?.movement.exerciseId ?? null);
  const movementName = session?.movements.find((movement) => movement.exerciseId === exerciseId)?.name ?? null;
  // Quick adjustments change only this rest. The track sets the saved length.
  const stack = large || (adaptive && !!rest && width < 70 + 280 * fontScale);
  const length = restSecondsFor(exerciseId, prefs, chosen);
  const custom = !PRESETS.includes(length);

  const choose = (seconds: number) => {
    haptics.select();
    setRestLength(exerciseId, seconds);
  };

  const chooseCustom = () => {
    haptics.tap();
    setTypingLength(true);
    Alert.prompt(
      'Rest length',
      'Minutes, or minutes and seconds like 1:30.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => setTypingLength(false) },
        {
          text: 'Set',
          onPress: (value?: string) => {
            setTypingLength(false);
            const seconds = parseRestInput(value ?? '');
            if (seconds === null) {
              haptics.error();
              Alert.alert('Not a rest length', 'Use 0:05 to 60:00, like 1:30 or 4.');
              return;
            }
            choose(seconds);
          },
        },
      ],
      'plain-text',
      formatClock(length),
      'numbers-and-punctuation',
    );
  };

  // The buttons' results, for VoiceOver: the figure changes, or the buttons
  // change under its focus, without a word.
  const start = () => {
    startRest(exerciseId);
    announce(`Rest started, ${spokenClock(length)}`);
  };
  const pause = () => {
    pauseRest();
    announce(`Rest paused, ${spokenClock(restLeftNow())} left`);
  };
  const resume = () => {
    resumeRest();
    announce(`Rest resumed, ${spokenClock(restLeftNow())} left`);
  };
  const addTime = () => {
    extendRest(30);
    announce(`${spokenClock(restLeftNow())} left`);
  };
  const end = () => {
    setEnding(rest);
    stopRest();
    announce('Rest ended');
    router.back();
  };

  // Magic Tap (a two-finger double tap) pauses or resumes the rest, or
  // starts one, as the sheet's main button does.
  const magicTap = () => {
    if (finished) return;
    haptics.tap();
    if (running) pause();
    else if (paused) resume();
    else start();
  };

  const content = (
    <>
      <SheetHeader title="Rest" subtitle={movementName} />

      {/* The big time only reads: the length, or the rest left. The track below is the one way to change the length. */}
      <RestFigure rest={rest} length={length} />

      {/* The lengths share one track, as a segmented control's choices do, so the chosen one reads at a glance;
          Custom, last, types any other and reads as chosen while the length is none of the presets. The track
          spans the sheet's inset like Start rest below, and wraps only when its lengths outgrow one line.
          A chip's reach (its hitSlop) ends at the track's edge, so the track is a clear 44 pt band around the
          fill it draws, and its margins take the band back out: it looks and sits as the 38 pt fill alone. */}
      <View
        pointerEvents={finished ? 'none' : 'auto'}
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 2,
          marginTop: 22 - TRACK_REACH,
          marginBottom: -TRACK_REACH,
          marginHorizontal: space.inset,
          paddingHorizontal: 2,
          paddingVertical: 2 + TRACK_REACH,
        }}>
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: TRACK_REACH,
            bottom: TRACK_REACH,
            left: 0,
            right: 0,
            borderRadius: 19,
            borderCurve: 'continuous',
            backgroundColor: c.fill,
          }}
        />
        {PRESETS.map((seconds) => (
          <Chip
            key={seconds}
            label={formatClock(seconds)}
            accessibilityLabel={spokenClock(seconds)}
            selected={length === seconds}
            tabular
            inTrack
            haptic={false}
            style={TRACK_CHIP}
            onPress={() => choose(seconds)}
          />
        ))}
        <Chip
          label="Custom"
          accessibilityLabel={custom ? `Custom, ${spokenClock(length)}` : 'Custom'}
          accessibilityHint="Type a rest length"
          selected={custom}
          inTrack
          haptic={false}
          style={TRACK_CHIP}
          onPress={chooseCustom}
        />
      </View>

      {/* At the accessibility text sizes the buttons stack, each as wide as the sheet. */}
      <View
        pointerEvents={finished ? 'none' : 'auto'}
        style={{ flexDirection: stack ? 'column' : 'row', gap: 10, marginTop: 24, paddingHorizontal: space.inset, opacity: finished ? 0.4 : 1 }}>
        {rest ? (
          <>
            {adaptive ? <RestAdjustment rest={rest} size="large" /> : (
              <View style={stack ? undefined : { flex: 1 }}>
                <Capsule title="+30 s" variant="quiet" size="large" fill accessibilityLabel="Add 30 seconds" onPress={addTime} />
              </View>
            )}
            <View style={stack ? undefined : { flex: 1 }}>
              {running || finished ? (
                <Capsule title="Pause" variant="quiet" size="large" fill onPress={pause} />
              ) : (
                <Capsule title="Resume" size="large" fill onPress={resume} />
              )}
            </View>
            <View style={stack ? undefined : { flex: 1 }}>
              <Capsule title="End rest" variant={paused ? 'quiet' : undefined} size="large" fill onPress={end} />
            </View>
          </>
        ) : (
          <View style={large ? undefined : { flex: 1 }}>
            <Capsule title="Start rest" size="large" fill onPress={start} />
          </View>
        )}
      </View>
    </>
  );

  // The sheet fits its content; at the accessibility text sizes that can be
  // taller than the screen, so it scrolls.
  return stack ? (
    <ScrollView showsVerticalScrollIndicator={false} onMagicTap={magicTap} style={{ backgroundColor: c.ground }} contentContainerStyle={{ paddingBottom: 36 }}>
      {content}
    </ScrollView>
  ) : (
    // The floating sheet keeps its own inset from the screen's foot: the button needs only its side margin below it.
    <View onMagicTap={magicTap} style={{ backgroundColor: c.ground, paddingBottom: 16 }}>
      {content}
    </View>
  );
}

/**
 * Whole seconds left while a rest is running: ticks at 4 Hz only while running
 * and only updates state when the whole second changes.
 */
function useRunningRestSeconds(rest: RestTimerSession | null): number | null {
  const running = rest?.status === 'running';
  const [ticked, setTicked] = useState<{ session: RestTimerSession; left: number | null } | null>(() =>
    running && rest ? { session: rest, left: restLeft(rest, Date.now()) } : null,
  );

  useEffect(() => {
    if (!running || !rest) return;
    const sync = () => {
      const next = restLeft(rest, Date.now());
      setTicked((prev) => (prev?.session === rest && prev.left === next ? prev : { session: rest, left: next }));
    };
    sync();
    const timer = setInterval(sync, 250);
    return () => clearInterval(timer);
  }, [running, rest]);

  if (!running || !rest) return null;
  if (ticked?.session === rest) return ticked.left;
  return rest.remainingSeconds ?? null;
}

/**
 * The big time: the movement's rest length when idle, the frozen countdown
 * when paused, or a live countdown that ticks at 4 Hz only while running and
 * re-renders only when the whole second changes.
 */
function RestFigure({ rest, length }: { rest: RestTimerSession | null; length: number }) {
  const running = rest?.status === 'running';
  const runningLeft = useRunningRestSeconds(rest);
  const pausedLeft = rest?.status === 'paused' ? restLeft(rest, 0) : null;
  const paused = pausedLeft !== null;
  const left = running ? runningLeft : pausedLeft;
  // No rest under way: the time shown is the length, at rest. Paused keeps the countdown's digits, so Pause and Resume don't reflow it.
  const idle = !rest;
  const figure = idle ? length : (left ?? 0);
  // Stopped, the time is the length and needs no word; the line stays, so starting a rest doesn't resize the sheet.
  const caption = running ? 'left' : paused ? 'paused' : idle ? null : 'Rest over';
  const text = formatClock(figure);

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={
        running
          ? `${spokenClock(figure)} of rest left`
          : paused
            ? `Rest paused, ${spokenClock(figure)} left`
            : idle ? `Rest length, ${spokenClock(figure)}` : 'Rest over'
      }
      style={{ alignItems: 'center', marginTop: 18 }}>
      {/* Counts down like the Clock app's timer: each second rolls, on tabular digits so they don't jitter. With
          no rest under way the length rests in proportional digits, so its "1" leaves no gap ("1 :30"). */}
      {/* Centred by its ink: a tabular "1" would otherwise sit the time off to the right. */}
      <RollingText
        variant="figure"
        size={84}
        tone={paused ? 'graphite' : 'ink'}
        spoken={false}
        style={{ ...(idle ? restingFigure : null), letterSpacing: -2, textAlign: 'center', marginLeft: figureLead(text, 84, { tabular: !idle }) }}>
        {text}
      </RollingText>
      <BlancText variant="secondary" tone="graphite" spoken={false} style={caption ? undefined : { opacity: 0 }}>
        {caption ?? ' '}
      </BlancText>
    </View>
  );
}
