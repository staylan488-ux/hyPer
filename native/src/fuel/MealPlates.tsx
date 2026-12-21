import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, LinearGradient, Path, Stop } from 'react-native-svg';

import { useReduceMotion } from '~/lib/accessibility';
import { palettes, useBlancTheme } from '~/theme/blanc';

// Each dish has its own native transform. Move the rim, bowl and reflection
// together so filling the stack never redraws paths on the JS thread.
function Plate({ index, open, count }: { index: number; open: boolean; count: number }) {
  const { c, dark } = useBlancTheme();
  const reduce = useReduceMotion();
  const lit = !open || index < count;
  const lift = useSharedValue(open ? 1 : 0);
  const light = useSharedValue(lit ? 1 : 0);
  useEffect(() => {
    lift.set(reduce ? Number(open) : withSpring(Number(open), { damping: 18, stiffness: 210, mass: 0.76 }));
    light.set(reduce ? Number(lit) : withTiming(Number(lit), { duration: 280 }));
  }, [lift, light, open, lit, reduce]);
  const move = useAnimatedStyle(() => {
    const a = light.get();
    return {
      opacity: 0.43 + a * 0.57,
      transform: [{ translateY: -index * 2.8 * lift.get() - 4 * Math.sin(a * Math.PI) }],
    };
  });
  const spec = palettes.light.label;
  const shade = dark ? palettes.dark.ground : palettes.light.graphite;
  const metal = dark ? palettes.dark.graphite : palettes.light.mark;
  const inner = dark ? c.label : c.chosen;
  return (
    <Animated.View style={[{ position: 'absolute', left: 0, top: (64 - index * 16.8 - 16) * 0.85 }, move]}>
      <Svg width={93.5} height={34} viewBox="0 -16 110 40">
        <Defs>
          <LinearGradient id="rim" x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor={spec} />
            <Stop offset="0.1" stopColor={metal} />
            <Stop offset="0.21" stopColor={shade} stopOpacity={0.65} />
            <Stop offset="0.32" stopColor={spec} />
            <Stop offset="0.49" stopColor={metal} stopOpacity={0.72} />
            <Stop offset="0.67" stopColor={shade} stopOpacity={0.57} />
            <Stop offset="0.87" stopColor={spec} />
            <Stop offset="1" stopColor={metal} />
          </LinearGradient>
          <LinearGradient id="bowl" x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor={shade} stopOpacity={0.3} />
            <Stop offset="0.07" stopColor={spec} />
            <Stop offset="0.19" stopColor={metal} stopOpacity={0.44} />
            <Stop offset="0.33" stopColor={inner} />
            <Stop offset="0.5" stopColor={shade} stopOpacity={0.35} />
            <Stop offset="0.7" stopColor={c.label} stopOpacity={0.9} />
            <Stop offset="0.83" stopColor={spec} stopOpacity={0.88} />
            <Stop offset="0.96" stopColor={metal} stopOpacity={0.65} />
            <Stop offset="1" stopColor={spec} />
          </LinearGradient>
          <LinearGradient id="face" x1="0%" x2="46%" y1="15%" y2="100%">
            <Stop offset="0" stopColor={spec} />
            <Stop offset="0.13" stopColor={metal} stopOpacity={0.65} />
            <Stop offset="0.36" stopColor={c.ground} />
            <Stop offset="0.73" stopColor={inner} />
            <Stop offset="0.94" stopColor={metal} stopOpacity={0.33} />
            <Stop offset="1" stopColor={spec} stopOpacity={0.83} />
          </LinearGradient>
        </Defs>
        <Path d="M6 0 Q11 20 45 21 L66 21 Q99 19 104 0Z" fill="url(#bowl)" stroke="url(#rim)" strokeWidth={0.75} />
        <Path d="M7 2Q15 17 55 17T103 2" fill="none" stroke={shade} opacity={0.42} strokeWidth={2.4} />
        <Ellipse cx={55} cy={0} rx={49} ry={14.4} fill="url(#face)" stroke="url(#rim)" strokeWidth={1.9} />
        <Ellipse cx={55} cy={-0.25} rx={46.6} ry={12.3} fill="none" stroke={spec} opacity={0.68} strokeWidth={0.85} />
        <Ellipse cx={55} cy={1} rx={35} ry={9.25} stroke="url(#rim)" fill={open && lit ? c.ink : 'url(#face)'} fillOpacity={open && lit ? 0.7 : 0.95} />
        <Path d="M10 4 Q24 15 55 14.7T101 4" fill="none" stroke={spec} opacity={0.86} strokeWidth={1.3} />
      </Svg>
    </Animated.View>
  );
}

export function MealPlates({ open, count, small = false }: { open: boolean; count: number; small?: boolean }) {
  const reduce = useReduceMotion();
  const scale = useSharedValue(small ? 0.74 : 1);
  useEffect(() => {
    const next = small ? 0.74 : 1;
    scale.set(reduce ? next : withTiming(next, { duration: 300 }));
  }, [small, reduce, scale]);
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  return (
    <View pointerEvents="none" accessibilityElementsHidden style={{ width: small ? 66 : 94, height: 89, alignItems: 'center' }}>
      <Animated.View style={[{ width: 94, height: 89 }, motion]}>
        {[0, 1, 2].map((index) => <Plate key={index} index={index} open={open} count={count} />)}
      </Animated.View>
    </View>
  );
}
