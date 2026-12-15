import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { loadNativeModule } from './helpers/loadNativeModule';

type Layout = { screenLayout: (args: { children: ReactNode }) => ReactNode };

it.each(['#F2F1ED', '#000000'])('keeps both pages visible during back swipes over %s', (ground) => {
  // iOS can display both routes at once. Only the paper changes opacity.
  const Stack = ({ screenLayout }: Layout) =>
    createElement(Fragment, null, ...['Fuel', 'History'].map((name) =>
      createElement('article', { key: name }, screenLayout({ children: name })),
    ));
  const interpolate = vi.fn(() => 'paint');
  const { TabStack } = loadNativeModule<{ TabStack: () => ReactNode }>('components/TabStack.tsx', {
    'expo-router': { Stack },
    'react-native': { Animated: { View: 'div' }, View: 'main' },
    'react-native-screens': { useTransitionProgress: () => ({ progress: { interpolate } }) },
    '~/theme/blanc': { useBlanc: () => ({ ground }) },
    './GlassField': { GlassField: () => createElement('canvas'), glassTouchHandlers: {} },
  });
  const pages = renderToStaticMarkup(createElement(TabStack));
  expect(pages.match(/<canvas/g)).toHaveLength(1);
  expect(pages).toContain('background-color:paint">Fuel');
  expect(pages).toContain('background-color:paint">History');
  expect(pages).not.toContain('opacity');
  expect(interpolate).toHaveBeenCalledTimes(2);
  expect(interpolate).toHaveBeenCalledWith(expect.objectContaining({
    inputRange: [0, expect.any(Number), expect.any(Number), 1],
    outputRange: [ground + '00', ground, ground, ground + '00'],
  }));
});
