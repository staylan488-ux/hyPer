// @vitest-environment happy-dom
import { act, createElement, Fragment, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Half = { accessibilityLabel: string; onPress: () => void; onLongPress?: () => void; onPressOut: () => void };

it('counts both taps, steps as soon as a hold consumes the tap, and stops on release or at a bound', () => {
  let plus!: Half;
  const tick = vi.fn();
  const { Stepper } = loadNativeModule<{ Stepper: ComponentType<Record<string, unknown>> }>('components/Stepper.tsx', {
    'expo-symbols': { SymbolView: () => null },
    'react-native': { StyleSheet: { hairlineWidth: 1 }, View: ({ children }: React.PropsWithChildren) => createElement(Fragment, null, children) },
    'react-native-gesture-handler': { Pressable: (props: Half) => {
      if (props.accessibilityLabel === 'More') plus = props;
      return null;
    } },
    '~/lib/haptics': { haptics: { select: tick } },
    '~/theme/blanc': { useBlanc: () => ({}) },
  });
  const root = createRoot(document.createElement('div'));
  const add = vi.fn();
  const render = (canPlus: boolean) => act(() => root.render(createElement(Stepper, {
    plusLabel: 'More', minusLabel: 'Fewer', repeat: true, onPlus: add, canPlus,
  })));
  vi.useFakeTimers();
  try {
    render(true);
    plus.onPress();
    plus.onPress();
    expect(add).toHaveBeenCalledTimes(2);
    plus.onLongPress!();
    plus.onPressOut();
    vi.advanceTimersByTime(500);
    expect(add).toHaveBeenCalledTimes(3);
    plus.onLongPress!();
    vi.advanceTimersByTime(225);
    expect(add).toHaveBeenCalledTimes(6);
    render(false);
    vi.advanceTimersByTime(500);
    render(true);
    vi.advanceTimersByTime(500);
    expect(add).toHaveBeenCalledTimes(6);
    expect(tick).toHaveBeenCalledTimes(6);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});
