import { useIsFocused } from 'expo-router';
import { useEffect, useRef, useState, type ComponentProps, type ComponentRef } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import type { RestTimerSession } from '@/lib/restTimer';
import { aheadOf, coolingOf, glassWidth, pourOf } from '~/lib/pourModel';
import type { SessionModel } from '~/lib/session';
import { layersSeen, seeLayers, showGlass, useLayersSeen } from '~/lib/workoutGlass';
import { useBlancTheme } from '~/theme/blanc';

import { HyperPourView } from '../../modules/hyper-glass-field';

const SET = { endsAt: null, held: 0, duration: 0 };

/** A block of glass on a page: it only moves while that page is in front. Nothing shows in an older binary. */
export function Glass({ height, width, tones, total, from, finished = false, ...pour }:
  { height: number; width?: number; tones: number[]; total: number; from?: number; finished?: boolean }
  & Partial<Pick<ComponentProps<NonNullable<typeof HyperPourView>>, 'ahead' | 'lit' | 'endsAt' | 'held' | 'duration'>>) {
  const { dark, contrast = false } = useBlancTheme();
  const focused = useIsFocused();
  if (!HyperPourView) return null;
  return (
    <HyperPourView
      style={{ width: width ?? glassWidth(height), height }}
      tones={tones}
      total={total}
      from={from ?? tones.length}
      finished={finished}
      {...SET}
      {...pour}
      active={focused}
      light={!dark}
      contrast={contrast}
    />
  );
}

/**
 * The workout as a block of glass, a layer poured for each set logged. The
 * newest layer cools as the rest runs down. On `today` the sets still to do
 * are etched into it, and the words beside it say how many are done.
 */
export function WorkoutGlass({ session, rest = null, height, today = false, style }: {
  session: SessionModel;
  rest?: RestTimerSession | null;
  height: number;
  today?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const focused = useIsFocused();
  const { workoutId } = session;
  // Train's glass comes up with each set. Today's stays up behind it, and must not pour that set again.
  const [atFirst] = useState(() => layersSeen(workoutId));
  const latest = useLayersSeen(workoutId);
  const known = today ? latest : atFirst;
  const { sets, tones, total, from, pouredAt } = pourOf(session, known);
  useEffect(() => { if (focused) seeLayers(workoutId, sets); }, [focused, workoutId, sets]);
  // The finished block starts from here.
  const glass = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => (focused ? showGlass((done) => glass.current?.measureInWindow(done)) : undefined), [focused]);
  if (!HyperPourView) return null;
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      accessible={!today}
      accessibilityRole="image"
      accessibilityLabel={`${session.doneCount} of ${session.sets.length} sets done`}
      style={style}>
      <View ref={glass} collapsable={false}>
        <Glass
          height={height}
          tones={tones}
          ahead={today && !session.flexible ? aheadOf(session, known) : []}
          total={total}
          from={from}
          {...coolingOf(rest, pouredAt)}
          finished={!rest && (!today || tones.length >= total)}
        />
      </View>
    </Animated.View>
  );
}
