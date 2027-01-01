import { Image } from 'expo-image';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { DemoSlug } from '@/lib/exerciseDemos';
import { speak } from '~/lib/accessibility';
import { DEMO_STILLS } from '~/lib/demoStills';
import { haptics } from '~/lib/haptics';
import { useBlancTheme } from '~/theme/blanc';

import { HyperLiftView, LIFT_LINE_HEIGHT } from '../../modules/hyper-glass-field';

/** Whether this phone can draw a lift. Without it there is the still, and nothing to play. */
export const DRAWS_LIFTS = HyperLiftView !== null;

/**
 * A rep of a movement, drawn as it plays: drag across it to turn it, pinch to
 * come closer, tap to play or pause. The line under it moves through the rep.
 * It opens where the lift reads best, and two taps go back there. Until it is
 * drawn, and where it cannot be, its first moment stands there as a picture.
 */
export function LiveLift({ slug, name, playing, failed, onToggle, onEnd, onStop, onFail }: {
  slug: DemoSlug;
  /** The movement as the screen calls it, for VoiceOver. */
  name: string;
  playing: boolean;
  failed: boolean;
  onToggle: () => void;
  onEnd: () => void;
  /** Moved through by hand, out of sight, or something else took the screen. */
  onStop: () => void;
  onFail: () => void;
}) {
  const { c, dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  const [drawn, setDrawn] = useState(false);
  const Lift = failed ? null : HyperLiftView;
  return (
    <View style={{ width: '100%', maxWidth: 440, alignSelf: 'center' }}>
      <View style={{ aspectRatio: 4 / 3 }}>
        {Lift && drawn ? null : (
          // The lines under it say all it shows, so VoiceOver goes from Play to them.
          <Image accessible={false} source={DEMO_STILLS[slug][dark ? 'dark' : 'light']} style={StyleSheet.absoluteFill} contentFit="contain" transition={0} />
        )}
      </View>
      {Lift ? (
        <>
          <View style={{ height: LIFT_LINE_HEIGHT }} />
          <Lift
            style={StyleSheet.absoluteFill}
            lift={slug}
            label={speak(`${name}, one rep, to look at from any side`)}
            revealed={drawn}
            playing={playing}
            active={focused}
            light={!dark}
            contrast={contrast}
            ink={c.ink}
            line={c.hairline}
            onReady={() => setDrawn(true)}
            onTap={() => {
              haptics.tap();
              onToggle();
            }}
            onEnd={onEnd}
            onStop={onStop}
            onFail={() => {
              setDrawn(false);
              onFail();
            }}
          />
        </>
      ) : null}
    </View>
  );
}
