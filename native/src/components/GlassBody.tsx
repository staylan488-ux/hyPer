import { parseISO } from 'date-fns';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { doneOfPlanned } from '@/lib/muscleProgress';
import { muscleLabel } from '@/lib/muscleVolume';
import { announce } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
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
 * still warm. Tap any of the 13 muscles to choose it, and the rest step back;
 * tap it again, or away from every muscle, to let go. To VoiceOver it is the
 * same one adjustable element as the flat figure, which an older binary still shows.
 */
export function GlassBody({ week, selected, onPick }: { week: WeekMuscles; selected: string | null; onPick: (muscle: string | null) => void }) {
  const { dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  // Cross midnight immediately with the caption, and cool smoothly every 5 minutes between days.
  const dayKey = useCurrentDayKey();
  const ticked = useNow(300_000);
  const now = Math.max(ticked, parseISO(dayKey).getTime());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { done, planned, volume } = week;
  // VoiceOver can step through all 13 drawn muscles just as sighted touch can.
  const choice = { done, planned, muscles: BODY_MUSCLES, selected, onPick };
  const { shares, warmth } = bodyGlass(volume, planned, now);
  if (!HyperBodyView) return <MuscleFigure {...choice} height={280} />;
  const { touch, element } = choosing(choice);
  return (
    <View {...element} style={{ width: '100%', maxWidth: 460, alignSelf: 'center' }}>
      <Pressable
        accessible={false}
        style={{ aspectRatio: BODY_BOX.width / BODY_BOX.height }}
        onLayout={({ nativeEvent: { layout } }) =>
          setSize((prev) => (prev.width === layout.width && prev.height === layout.height ? prev : { width: layout.width, height: layout.height }))
        }
        onPress={({ nativeEvent }) => {
          const hit = bodyMuscleAt(nativeEvent.locationX, nativeEvent.locationY, size.width, size.height);
          const next = hit ? (selected === hit ? null : hit) : null;
          touch(hit);
          if (next) {
            const sets = done.get(next) ?? 0;
            const target = planned ? planned.get(next) ?? 0 : null;
            const words = sets === 0 && !(target && target > 0) ? 'nothing this week' : doneOfPlanned(sets, target);
            announce(`${muscleLabel(next)}, ${words}`);
          }
        }}>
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
