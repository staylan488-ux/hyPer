import { useIsFocused } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import type { DemoSlug } from '@/lib/exerciseDemos';
import { speak } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useBlancTheme } from '~/theme/blanc';

import { HyperLiftView, LIFT_LINE_HEIGHT } from '../../modules/hyper-glass-field';

/** The lifts this binary can draw live. The others still have a movie. */
const LIVE: readonly DemoSlug[] = ['barbell-back-squat'];

export const drawsLive = (slug: DemoSlug) => HyperLiftView !== null && LIVE.includes(slug);

/**
 * A rep of a movement, drawn as it plays: drag across it to turn it, pinch to
 * come closer, tap to play or pause. The line under it moves through the rep.
 * It opens where the lift reads best, and two taps go back there.
 */
export function LiveLift({ slug, name, playing, onToggle, onEnd, onStop, onFail }: {
  slug: DemoSlug;
  /** The movement as the screen calls it, for VoiceOver. */
  name: string;
  playing: boolean;
  onToggle: () => void;
  onEnd: () => void;
  /** Moved through by hand, out of sight, or something else took the screen. */
  onStop: () => void;
  onFail: () => void;
}) {
  const { c, dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  if (!HyperLiftView) return null;
  return (
    <View style={{ width: '100%', maxWidth: 440, alignSelf: 'center' }}>
      <View style={{ aspectRatio: 4 / 3 }} />
      <View style={{ height: LIFT_LINE_HEIGHT }} />
      <HyperLiftView
        style={StyleSheet.absoluteFill}
        lift={slug}
        label={speak(`${name}, one rep, to look at from any side`)}
        playing={playing}
        active={focused}
        light={!dark}
        contrast={contrast}
        ink={c.ink}
        line={c.hairline}
        onTap={() => {
          haptics.tap();
          onToggle();
        }}
        onEnd={onEnd}
        onStop={onStop}
        onFail={onFail}
      />
    </View>
  );
}
