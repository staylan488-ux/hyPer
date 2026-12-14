import { useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { spokenClock } from '~/lib/accessibility';
import { formatClock } from '~/lib/format';
import { useBlanc } from '~/theme/blanc';

import { BlancText, type BlancTextProps } from './BlancText';

// One 1 s timer shared across every live clock on screen; stops as soon as the
// last listener unsubscribes.
let clockNow = Date.now();
let clockPrimed = false;
let clockTimer: ReturnType<typeof setInterval> | null = null;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void) {
  if (clockListeners.size === 0) {
    if (!clockPrimed) {
      clockNow = Date.now();
      clockPrimed = true;
    }
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      clockListeners.forEach((notify) => notify());
    }, 1000);
  }
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
      clockPrimed = false;
    }
  };
}

function subscribeNever() {
  return () => {};
}

function getClockNow(): number {
  if (!clockPrimed) {
    clockNow = Date.now();
    clockPrimed = true;
  } else if (clockListeners.size === 0) {
    const now = Date.now();
    if (Math.floor(now / 1000) !== Math.floor(clockNow / 1000)) {
      clockNow = now;
    }
  }
  return clockNow;
}

function getInactiveNow(): number {
  return 0;
}

/**
 * Shared 1 s clock timestamp. When `active` is false, does not subscribe or
 * keep the shared interval alive (returns 0 without re-rendering).
 */
export function useSecondClock(active = true): number {
  return useSyncExternalStore(
    active ? subscribeClock : subscribeNever,
    active ? getClockNow : getInactiveNow,
  );
}

/**
 * The live workout's clock behind the live dot: one format wherever the dot
 * appears (Today's card, Train, the workout bar), ticking on its own so the
 * screen around it stays still.
 */
export function LiveClock({
  startedAt,
  variant = 'footnote',
  tone = 'graphite',
  weight,
  maxFontSizeMultiplier,
}: {
  startedAt: Date;
  variant?: BlancTextProps['variant'];
  tone?: BlancTextProps['tone'];
  weight?: BlancTextProps['weight'];
  maxFontSizeMultiplier?: number;
}) {
  const c = useBlanc();
  const now = useSecondClock(true);
  const seconds = Math.max(0, (now - startedAt.getTime()) / 1000);
  return (
    <View
      accessible
      accessibilityLabel={`Workout time, ${spokenClock(seconds)}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.live }} />
      <BlancText variant={variant} tone={tone} weight={weight} maxFontSizeMultiplier={maxFontSizeMultiplier} spoken={false} style={{ fontVariant: ['tabular-nums'] }}>
        {formatClock(seconds)}
      </BlancText>
    </View>
  );
}
