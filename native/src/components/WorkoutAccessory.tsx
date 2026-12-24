import { router } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { SymbolView } from 'expo-symbols';
import { Pressable, View, type TextStyle } from 'react-native';

import type { RestTimerSession } from '@/lib/restTimer';
import { speak, spokenClock, useScreenReader } from '~/lib/accessibility';
import { adaptive } from '~/lib/adaptive';
import { formatClock } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { restLeft, useRestStore } from '~/lib/rest';
import { useSessionModel, type SessionModel } from '~/lib/session';
import { useBlanc } from '~/theme/blanc';
import { openTrain } from '~/lib/openTrain';

import { BlancText } from './BlancText';
import { LiveClock, useSecondClock } from './LiveClock';

/**
 * The bar's height is iOS's own, so its text grows only a little with the
 * text size (as the tab bar's labels do).
 */
const ACCESSORY_MAX_SCALE = 1.2;

/**
 * The live workout above the tab bar, like Music's now-playing bar: what's
 * next, or the rest countdown. Tap to return to the workout, which is the rest
 * itself while one is under way. In the previous layout the tap also opens the
 * rest panel then, as the timer button in Train's header does. iOS shows two copies (full and inline), so
 * all state comes from the stores.
 */
export function WorkoutAccessory() {
  const session = useSessionModel();
  if (!session) return null;
  return <ActiveWorkoutAccessory session={session} />;
}

function ActiveWorkoutAccessory({ session }: { session: SessionModel }) {
  const c = useBlanc();
  const placement = NativeTabs.BottomAccessory.usePlacement();
  const rest = useRestStore((state) => state.session);
  const screenReader = useScreenReader();

  const running = rest?.status === 'running';
  const pausedLeft = rest?.status === 'paused' ? restLeft(rest, 0) : null;
  const paused = pausedLeft !== null;
  // Only subscribe the outer bar to the shared 1 s clock when VoiceOver needs
  // a live spoken countdown or workout elapsed time; sighted views tick inside
  // their leaf text (RestCountdownText / LiveClock).
  const now = useSecondClock(screenReader && !paused);

  // The set is named as Train's card names it, per movement; the end states use Train's words.
  const idleStatus = session.current
    ? `${session.current.movement.name} · Set ${session.current.setNumber} of ${session.current.movement.sets.length}`
    : session.movements.length === 0
      ? 'No movements yet'
      : session.sets.length > 0
        ? 'All sets logged'
        : 'Nothing left to log';
  const inlineIdleStatus = session.current
    ? `${session.current.movement.name} · Set ${session.current.setNumber}`
    : idleStatus;

  const restingLeft = running && screenReader ? restLeft(rest, now) : null;
  // The clock in words: "Rest, 1 minute 5 seconds left".
  const spokenStatus = running
    ? restingLeft !== null
      ? `Rest, ${spokenClock(restingLeft)} left`
      : 'Rest'
    : paused
      ? `Rest paused, ${spokenClock(pausedLeft)} left`
      : idleStatus;
  const spokenElapsed =
    !running && !paused && screenReader
      ? `, ${spokenClock(Math.max(0, (now - session.startedAt.getTime()) / 1000))}`
      : '';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speak(
        `${session.dayName}, ${spokenStatus}${spokenElapsed}. ${!adaptive && (running || paused) ? 'Open rest timer.' : 'Open workout.'}`,
      )}
      onPress={() => {
        haptics.tap();
        openTrain();
        if (!adaptive && (running || paused)) router.push('/rest');
      }}
      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18 }}>
      {placement === 'inline' ? (
        // Beside the shrunk tab bar there is room for one line: what's up now (or the rest), and the clock.
        <>
          {running && rest ? (
            <RestCountdownText rest={rest} fallback={inlineIdleStatus} style={{ flex: 1, minWidth: 0 }} />
          ) : (
            <BlancText
              variant="footnote"
              weight="600"
              numberOfLines={1}
              maxFontSizeMultiplier={ACCESSORY_MAX_SCALE}
              spoken={false}
              style={{ flex: 1, minWidth: 0, fontVariant: ['tabular-nums'] }}>
              {paused ? `Rest paused · ${formatClock(pausedLeft)}` : inlineIdleStatus}
            </BlancText>
          )}
          {running || paused ? null : (
            <LiveClock startedAt={session.startedAt} variant="footnote" tone="ink" weight="600" maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} />
          )}
        </>
      ) : (
        <>
          {/* What's up now leads, as in the shrunk bar; the session's name follows. */}
          <View style={{ flex: 1, minWidth: 0 }}>
            {running && rest ? (
              <RestCountdownText rest={rest} fallback={idleStatus} />
            ) : session.current && !paused ? (
              // A long name is cut at its end; the set count always shows.
              <View style={{ flexDirection: 'row' }}>
                <BlancText variant="footnote" weight="600" numberOfLines={1} maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} spoken={false} style={{ flexShrink: 1 }}>
                  {session.current.movement.name}
                </BlancText>
                <BlancText variant="footnote" weight="600" numberOfLines={1} maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} spoken={false} style={{ fontVariant: ['tabular-nums'] }}>
                  {` · Set ${session.current.setNumber} of ${session.current.movement.sets.length}`}
                </BlancText>
              </View>
            ) : (
              <BlancText variant="footnote" weight="600" numberOfLines={1} maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} spoken={false} style={{ fontVariant: ['tabular-nums'] }}>
                {paused ? `Rest paused · ${formatClock(pausedLeft)}` : idleStatus}
              </BlancText>
            )}
            <BlancText variant="footnote" tone="graphite" numberOfLines={1} maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} spoken={false}>
              {session.dayName}
            </BlancText>
          </View>
          {running || paused ? (
            <SymbolView name="timer" size={17} tintColor={c.ink} />
          ) : (
            // The workout's clock, where a media bar would put play: the bar opens the workout, it doesn't play anything.
            <LiveClock startedAt={session.startedAt} variant="footnote" tone="ink" weight="600" maxFontSizeMultiplier={ACCESSORY_MAX_SCALE} />
          )}
        </>
      )}
    </Pressable>
  );
}

/** Ticks only while a rest is running, isolating 1 Hz updates from the rest of the bar. */
function RestCountdownText({ rest, fallback, style }: { rest: RestTimerSession; fallback: string; style?: TextStyle }) {
  const now = useSecondClock(true);
  const left = restLeft(rest, now);
  return (
    <BlancText
      variant="footnote"
      weight="600"
      numberOfLines={1}
      maxFontSizeMultiplier={ACCESSORY_MAX_SCALE}
      spoken={false}
      style={[style, { fontVariant: ['tabular-nums'] }]}>
      {left !== null && left > 0 ? `Rest ${formatClock(left)}` : fallback}
    </BlancText>
  );
}
