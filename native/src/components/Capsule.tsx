import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useEffectEvent, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';

import { useLargeText, useReduceMotion } from '~/lib/accessibility';
import { emitGlassPress } from '~/lib/glassPress';
import { haptics } from '~/lib/haptics';
import { useBlancTheme } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { glassDemoOn, useScriptedCapsule, type ScriptedCapsule } from './GlassDemo';
import { dismissOpenSwipeRow, isRowGestureActive } from './SwipeRow';
import { BloomClip, DemoFinger, readPressDemo, useTapBloom, type BloomTone, type PressDemo, type TapBloom } from './TapBloom';

type CapsuleProps = {
  title: string;
  onPress: () => void;
  /** A small mark before the title, such as a provider logo. */
  icon?: ReactNode;
  /** The screen's main action, or a quieter one beside it. */
  variant?: 'primary' | 'quiet';
  /**
   * `effort` for the workout actions (Log set and its Retry, Resume, Start,
   * Finish workout): the light under the finger is warm and the glass field
   * behind the app sends its wave up from the press. Every other button
   * blooms a neutral light.
   */
  tone?: BloomTone;
  /** `small` sits beside a section's heading (Log food): 36 pt drawn, with a 44 pt target. */
  size?: 'small' | 'regular' | 'large';
  busy?: boolean;
  disabled?: boolean;
  fill?: boolean;
  accessibilityLabel?: string;
  style?: ViewStyle;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const pressSpring = { damping: 20, stiffness: 420, mass: 0.6 };

// Liquid Glass needs iOS 26; before it (and off iOS) capsules keep Blanc's fills.
const glassAvailable = (() => {
  try {
    return isLiquidGlassAvailable();
  } catch {
    return false;
  }
})();

/**
 * Blanc's button: a capsule of Apple's interactive Liquid Glass with its title
 * in ink. Under the finger it gives a little and lights up from the fingertip
 * (warm for workout actions), with a light haptic tap. At the accessibility
 * text sizes it grows taller and its title wraps instead of being cut short.
 */
export function Capsule({
  title,
  onPress,
  icon,
  variant = 'primary',
  tone = 'neutral',
  size = 'regular',
  busy,
  disabled,
  fill,
  accessibilityLabel,
  style,
}: CapsuleProps) {
  const { c, dark } = useBlancTheme();
  const large = useLargeText();
  const reduceMotion = useReduceMotion();
  const scale = useSharedValue(1);
  const height = size === 'large' ? 54 : size === 'small' ? 36 : 44;
  const primary = variant === 'primary';
  const inactive = disabled || busy;
  // A capsule that cannot be used yet is not glass: it sits back in a flat
  // grey with a dimmed title, so it never reads as something to press (in
  // dark the quieter fill, since lit glass there is itself a lighter grey).
  // A busy one stays glass (its press is still lighting it). Without Liquid
  // Glass (before iOS 26) Blanc's fills stay: an ink primary, a quiet fill,
  // and a primary that cannot be used yet in the track's grey.
  const glass = glassAvailable && !(disabled && !busy);
  const resting = glassAvailable ? disabled && !busy : primary && disabled && !busy;

  const demo = readPressDemo();
  const demoOn = demo !== null && demo.title === title;
  const slow = demoOn ? demo.slow : 1;
  const bloom = useTapBloom({ tone, dark, reduceMotion, slow });

  const sizeRef = useRef({ width: 0, height });
  const pressAt = useRef({ pageX: 0, pageY: 0, landed: false });
  const viewRef = useRef<ComponentRef<typeof View>>(null);

  // A full-width capsule gives a little; a small one more, so both move by about the same few points.
  // Reduce Motion: no give at all; the light's short fade answers the press.
  const sunk = reduceMotion ? 1 : fill ? 0.985 : 0.96;
  const spring = { damping: pressSpring.damping / slow, stiffness: pressSpring.stiffness / (slow * slow), mass: pressSpring.mass };
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  const pressIn = (event: GestureResponderEvent) => {
    scale.set(withSpring(sunk, spring));
    const { locationX, locationY, pageX, pageY } = event.nativeEvent;
    const box = sizeRef.current;
    pressAt.current = { pageX, pageY, landed: false };
    bloom.play(clamp(locationX, 0, box.width || locationX), clamp(locationY, 0, box.height));
  };

  const pressOut = () => {
    scale.set(withSpring(1, spring));
    // onPress comes just before or just after this (React Native holds the
    // press out for a short minimum); a press that never lands was a scroll.
    setTimeout(() => {
      if (!pressAt.current.landed) bloom.cancel();
    }, 0);
  };

  const press = () => {
    if (isRowGestureActive()) {
      bloom.cancel();
      return;
    }
    dismissOpenSwipeRow();
    pressAt.current.landed = true;
    haptics.tap();
    if (tone === 'effort') emitGlassPress({ x: pressAt.current.pageX, y: pressAt.current.pageY, tone: 'effort' });
    onPress();
  };

  const radius = height / 2;
  const look = glassLook(primary, dark);

  return (
    <AnimatedPressable
      ref={__DEV__ && (glassDemoOn || demoOn) ? viewRef : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: !!inactive, busy: !!busy }}
      disabled={inactive}
      // A small capsule keeps a 44 pt target around its 36 pt shape.
      hitSlop={size === 'small' ? 4 : undefined}
      onLayout={(event: LayoutChangeEvent) => {
        sizeRef.current = { width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height };
      }}
      onPressIn={pressIn}
      onPressOut={pressOut}
      onPress={press}
      style={[
        {
          // The drawn height below the accessibility text sizes; at them, at
          // least that and as tall as the title needs.
          ...(large ? { minHeight: height, paddingVertical: 10 } : { height }),
          // A capsule that fills its space only needs room for its round ends,
          // so short titles fit when several share a row.
          paddingHorizontal: fill ? 12 : size === 'large' ? 26 : size === 'small' ? 14 : 20,
          borderRadius: radius,
          borderCurve: 'continuous',
          alignItems: 'center',
          justifyContent: 'center',
          alignSelf: fill ? 'stretch' : 'flex-start',
          backgroundColor: glass ? 'transparent' : resting ? (glassAvailable && dark ? c.fill : c.track) : primary ? c.capsule : c.fill,
          opacity: !glass && disabled && !resting ? 0.4 : 1,
        },
        animated,
        style,
      ]}>
      {glass ? <CapsuleGlass look={look} radius={radius} busy={busy} /> : null}
      <BloomClip radius={radius}>{bloom.layer}</BloomClip>
      {busy ? (
        <ActivityIndicator color={glass ? c.ink : primary ? c.onCapsule : c.ink} />
      ) : (
        <View pointerEvents="none" style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, large ? { flexShrink: 1 } : null]}>
          {icon}
          <BlancText
            variant="headline"
            tone={resting ? 'upcoming' : glass ? 'ink' : primary ? 'onCapsule' : 'ink'}
            size={size === 'large' ? 17 : 16}
            weight={glass && !primary ? look.quietWeight : undefined}
            numberOfLines={large ? 3 : 1}
            spoken={false}
            style={[{ lineHeight: size === 'large' ? 22 : 20 }, large ? { flexShrink: 1, textAlign: 'center' } : null]}>
            {title}
          </BlancText>
        </View>
      )}
      {__DEV__ && glassDemoOn ? (
        <ScriptedCapsuleBridge
          title={title}
          viewRef={viewRef}
          onPress={(x, y) => {
            scale.set(withSpring(sunk, spring));
            bloom.play(x, y);
            if (tone === 'effort') {
              viewRef.current?.measureInWindow((wx, wy) => emitGlassPress({ x: wx + x, y: wy + y, tone: 'effort' }));
            }
          }}
          onRelease={() => scale.set(withSpring(1, spring))}
        />
      ) : null}
      {__DEV__ && demoOn && demo ? (
        <PressDemoOverlay
          demo={demo}
          dark={dark}
          slow={slow}
          sunk={sunk}
          spring={spring}
          tone={tone}
          scale={scale}
          bloom={bloom}
          sizeRef={sizeRef}
          viewRef={viewRef}
        />
      ) : null}
    </AnimatedPressable>
  );
}

function CapsuleGlass({ look, radius, busy }: { look: GlassLook; radius: number; busy?: boolean }) {
  const shape = { borderRadius: radius, borderCurve: 'continuous' } as const;
  return (
    <>
      <GlassView
        key={busy ? 'busy' : 'live'}
        glassEffectStyle={look.style}
        tintColor={look.tint}
        isInteractive={!busy}
        style={[StyleSheet.absoluteFill, shape]}
      />
      {look.ring ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, shape, { borderWidth: StyleSheet.hairlineWidth * 2, borderColor: look.ring }]} />
      ) : null}
    </>
  );
}

/** One quiet glass surface for controls with individual touch targets. */
export function CapsuleGroup({ children, size = 'regular' }: { children: ReactNode; size?: 'regular' | 'large' }) {
  const { c, dark } = useBlancTheme();
  const height = size === 'large' ? 54 : 44;
  return (
    <View style={{ flexDirection: 'row', minHeight: height, borderRadius: height / 2, borderCurve: 'continuous', backgroundColor: glassAvailable ? 'transparent' : c.fill }}>
      {glassAvailable ? <CapsuleGlass look={glassLook(false, dark)} radius={height / 2} /> : null}
      {children}
    </View>
  );
}

/** Debug only: registers a capsule with the glass demo's scripted finger (-hyperDemo glass). */
function ScriptedCapsuleBridge({
  title,
  viewRef,
  onPress,
  onRelease,
}: {
  title: string;
  viewRef: RefObject<ComponentRef<typeof View> | null>;
  onPress: (x: number, y: number) => void;
  onRelease: () => void;
}) {
  const handlers = useRef({ onPress, onRelease });
  useEffect(() => {
    handlers.current = { onPress, onRelease };
  }, [onPress, onRelease]);
  const [scripted] = useState<ScriptedCapsule>(() => ({
    measure: () =>
      new Promise((resolve) => {
        const view = viewRef.current;
        if (!view) resolve({ x: 0, y: 0, width: 0, height: 0 });
        else view.measureInWindow((x, y, width, h) => resolve({ x, y, width, height: h }));
      }),
    press: (x, y) => handlers.current.onPress(x, y),
    release: () => handlers.current.onRelease(),
  }));
  useScriptedCapsule(title, scripted);
  return null;
}

/** Debug only: plays a scripted press on this capsule (-hyperPress). */
function PressDemoOverlay({
  demo,
  dark,
  slow,
  sunk,
  spring,
  tone,
  scale,
  bloom,
  sizeRef,
  viewRef,
}: {
  demo: PressDemo;
  dark: boolean;
  slow: number;
  sunk: number;
  spring: { damping: number; stiffness: number; mass: number };
  tone: BloomTone;
  scale: SharedValue<number>;
  bloom: TapBloom;
  sizeRef: RefObject<{ width: number; height: number }>;
  viewRef: RefObject<ComponentRef<typeof View> | null>;
}) {
  const [finger, setFinger] = useState<{ x: number; y: number } | null>(null);
  const runDemo = useEffectEvent((timers: ReturnType<typeof setTimeout>[]) => {
    const box = sizeRef.current;
    const x = box.width * demo.at;
    const y = box.height / 2;
    setFinger({ x, y });
    if (demo.hold !== null) {
      scale.set(sunk);
      bloom.hold(x, y, demo.hold);
      return;
    }
    scale.set(withSpring(sunk, spring));
    bloom.play(x, y);
    if (tone === 'effort') {
      viewRef.current?.measureInWindow((wx, wy) => emitGlassPress({ x: wx + x, y: wy + y, tone: 'effort' }));
    }
    timers.push(
      setTimeout(() => {
        scale.set(withSpring(1, spring));
        setFinger(null);
      }, 110 * slow),
    );
  });

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    timers.push(setTimeout(() => runDemo(timers), 2500));
    if (demo.hold === null) {
      const every = setInterval(() => runDemo(timers), 2600 * slow);
      return () => {
        clearInterval(every);
        timers.forEach(clearTimeout);
      };
    }
    return () => timers.forEach(clearTimeout);
  }, [demo.hold, slow]);

  return <DemoFinger x={finger?.x ?? 0} y={finger?.y ?? 0} dark={dark} shown={finger !== null} />;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

type GlassLook = {
  style: 'regular' | 'clear';
  tint?: string;
  ring?: string;
  quietWeight?: '500';
};

/**
 * The main action and a quiet one, both in glass.
 * Dark: plain frost for both, near-black on the page as in the approved
 * clip (a white tint turned the main action into a grey slab); the quiet
 * one has the lighter title.
 * Light: tinting glass only greys it, so the main action is plain white
 * frost and the quiet one clear glass drawn by a hairline (clear glass in
 * dark brightens to a grey slab, so dark keeps frost for both).
 */
function glassLook(primary: boolean, dark: boolean): GlassLook {
  if (dark) {
    return primary ? { style: 'regular' } : { style: 'regular', quietWeight: '500' };
  }
  return primary ? { style: 'regular', tint: 'rgba(255,255,255,0.9)' } : { style: 'clear', ring: 'rgba(0,0,0,0.16)', quietWeight: '500' };
}
