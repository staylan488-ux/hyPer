import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { useBlanc } from '~/theme/blanc';

/**
 * A thin progress line. Past 100% it turns red, the one alarm colour, but
 * only when going past is a warning (`warnOver`, from the shared
 * `warnsOverTarget`); otherwise it stays full in ink, a target met.
 *
 * It appears at its value, so the first sight of a screen is not a fill
 * nobody asked for; only a later change (a food logged or edited) slides,
 * and with Reduce Motion on even that lands at once (withTiming follows the
 * system setting).
 */
export function Track({ progress, warnOver = true }: { progress: number; warnOver?: boolean }) {
  const c = useBlanc();
  // A zero target divides to NaN, which is no width at all.
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const scale = useSharedValue(clamped);
  // The value the line last went to: the first run of the effect has nothing to move.
  const shown = useRef(clamped);

  useEffect(() => {
    if (shown.current === clamped) return;
    shown.current = clamped;
    scale.value = withTiming(clamped, { duration: 650, easing: Easing.out(Easing.cubic) });
  }, [clamped, scale]);

  const fill = useAnimatedStyle(() => ({ transform: [{ scaleX: scale.value }] }));

  return (
    <View style={{ height: 3, borderRadius: 2, backgroundColor: c.track, overflow: 'hidden' }}>
      <Animated.View
        style={[
          { width: '100%', height: 3, borderRadius: 2, backgroundColor: warnOver && progress > 1 ? c.live : c.ink, transformOrigin: 'left' },
          fill,
        ]}
      />
    </View>
  );
}
