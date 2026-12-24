import { Alert, Pressable, View, type ViewStyle } from 'react-native';

import { MAX_REST_INPUT_SECONDS, MIN_REST_INPUT_SECONDS, parseRestInput, type RestTimerSession } from '@/lib/restTimer';
import { announce, spokenClock } from '~/lib/accessibility';
import { formatClock } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { setRestLength, useRestStore } from '~/lib/rest';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Chip } from './Chip';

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
export const TRACK_REACH = 3;

export function isCustomRest(length: number): boolean {
  return !PRESETS.includes(length);
}

/** This rest's length when it differs from the saved one, held to what can be saved; null when there is nothing to save. */
export function unsavedRestLength(rest: RestTimerSession | null, saved: number): number | null {
  if (!rest || rest.status === 'completed' || !Number.isFinite(rest.durationSeconds)) return null;
  const length = Math.min(MAX_REST_INPUT_SECONDS, Math.max(MIN_REST_INPUT_SECONDS, Math.round(rest.durationSeconds)));
  return length === saved ? null : length;
}

/** Saves a length and says so, with the rest it ended when that much time had already passed. */
function saveLength(exerciseId: string | null, name: string | null, seconds: number) {
  const before = useRestStore.getState().session;
  const resting = !!before && before.status !== 'completed';
  setRestLength(exerciseId, seconds);
  const ended = resting && !useRestStore.getState().session;
  announce(`${spokenClock(seconds)} saved ${name ? `for ${name}` : 'as the rest length'}${ended ? '. Rest ended' : ''}`);
}

/**
 * The lengths a movement can rest, wherever one is chosen. They share one
 * track, as a segmented control's choices do, so the chosen one reads at a
 * glance; Custom, last, types any other and reads as chosen while the length
 * is none of the presets. It wraps only when its lengths outgrow one line. A
 * chip's reach (its hitSlop) ends at the track's edge, so the track is a clear
 * 44 pt band around the 38 pt fill it draws.
 */
export function RestLengthTrack({ exerciseId, name, length, onChosen, onTyping, disabled, style }: {
  exerciseId: string | null;
  /** The movement, for VoiceOver; null when the length belongs to none. */
  name: string | null;
  length: number;
  onChosen?: () => void;
  /** The custom-length prompt opened or closed. */
  onTyping?: (typing: boolean) => void;
  disabled?: boolean;
  style?: ViewStyle;
}) {
  const c = useBlanc();
  const custom = isCustomRest(length);

  const choose = (seconds: number) => {
    haptics.select();
    saveLength(exerciseId, name, seconds);
    onChosen?.();
  };

  const chooseCustom = () => {
    haptics.tap();
    onTyping?.(true);
    Alert.prompt(
      'Rest length',
      'Minutes, or minutes and seconds like 1:30.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => onTyping?.(false) },
        {
          text: 'Set',
          onPress: (value?: string) => {
            onTyping?.(false);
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

  return (
    <View
      pointerEvents={disabled ? 'none' : 'auto'}
      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, paddingHorizontal: 2, paddingVertical: 2 + TRACK_REACH, ...style }}>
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
  );
}

/** Keeps a length reached with − and + for the movement. The rest under way already runs to it, so nothing moves. */
export function SaveRestLength({ exerciseId, name, seconds, onSaved }: {
  exerciseId: string | null;
  name: string | null;
  seconds: number;
  onSaved?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Save ${spokenClock(seconds)} ${name ? `for ${name}` : 'as the rest length'}`}
      onPress={() => {
        haptics.success();
        saveLength(exerciseId, name, seconds);
        onSaved?.();
      }}
      style={({ pressed }) => ({ minHeight: 44, minWidth: 44, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
      <BlancText variant="secondary" weight="500" spoken={false} style={{ fontVariant: ['tabular-nums'] }}>Save {formatClock(seconds)}</BlancText>
    </Pressable>
  );
}
