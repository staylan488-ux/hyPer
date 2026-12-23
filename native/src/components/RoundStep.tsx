import { SymbolView } from 'expo-symbols';
import { useEffect, useRef } from 'react';
import { Pressable } from 'react-native-gesture-handler';

import { useBlanc } from '~/theme/blanc';

/**
 * A round minus or plus. Holding it keeps stepping, as iOS's stepper does,
 * until `step` says there is no further to go. VoiceOver steps the number
 * between the two instead.
 */
export function RoundStep({ symbol, enabled, step, size = 44 }: { symbol: 'minus' | 'plus'; enabled: boolean; step: () => boolean; size?: number }) {
  const c = useBlanc();
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <Pressable
      accessible={false}
      disabled={!enabled}
      onPress={step}
      delayLongPress={350}
      onLongPress={() => {
        stop();
        if (step()) timer.current = setInterval(() => { if (!step()) stop(); }, 130);
      }}
      onPressOut={stop}
      style={({ pressed }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.pressed : c.fill })}>
      <SymbolView name={symbol} size={16} weight="medium" tintColor={enabled ? c.ink : c.upcoming} />
    </Pressable>
  );
}
