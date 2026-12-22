import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { BODY_MUSCLES } from '~/lib/anatomy';
import { BODY_BOX, bodyGlass, bodyMuscleAt } from '~/lib/bodyGlass';
import { useNow } from '~/lib/session';
import type { WeekMuscles } from '~/lib/weekMuscles';
import { useBlancTheme } from '~/theme/blanc';

import { HyperBodyView } from '../../modules/hyper-glass-field';
import { choosing, MuscleFigure } from './MuscleFigure';

/**
 * The week's training as a body of glass, front and back: each muscle turns
 * from clear to solid as its planned sets are done, and one trained today is
 * still warm. Tap a muscle to choose it, and the rest step back; tap it again,
 * or away from every muscle, to let go. To VoiceOver it is the same one
 * adjustable element as the flat figure, which an older binary still shows.
 */
export function GlassBody({ week, selected, onPick }: { week: WeekMuscles; selected: string | null; onPick: (muscle: string | null) => void }) {
  const { dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  // It cools while the page stays open.
  const now = useNow(300_000);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { done, planned, volume } = week;
  const choice = { done, planned, muscles: week.rows.map((row) => row.muscle), selected, onPick };
  const { shares, warmth } = bodyGlass(volume, planned, now);
  if (!HyperBodyView) return <MuscleFigure {...choice} height={280} />;
  const { touch, element } = choosing(choice);
  return (
    <View {...element} style={{ width: '100%', maxWidth: 460, alignSelf: 'center' }}>
      <Pressable
        accessible={false}
        style={{ aspectRatio: BODY_BOX.width / BODY_BOX.height }}
        onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}
        onPress={({ nativeEvent }) => touch(bodyMuscleAt(nativeEvent.locationX, nativeEvent.locationY, size.width, size.height))}>
        <HyperBodyView
          pointerEvents="none"
          style={{ flex: 1 }}
          shares={shares}
          warmth={warmth}
          chosen={selected ? BODY_MUSCLES.findIndex((muscle) => muscle === selected) : -1}
          active={focused}
          light={!dark}
          contrast={contrast}
        />
      </Pressable>
    </View>
  );
}
