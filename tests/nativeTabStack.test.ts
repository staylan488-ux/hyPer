import { readFileSync } from 'node:fs';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import { loadNativeModule } from './helpers/loadNativeModule';

type Layout = { children: ReactNode; screenLayout: (args: { children: ReactNode }) => ReactNode };

it('keeps Metal drawable waits off the main thread when a tab reattaches during a push', () => {
  const path = 'native/modules/hyper-glass-field/ios/';
  const world = readFileSync(path + 'GlassWorld.swift', 'utf8');
  const view = readFileSync(path + 'HyperGlassFieldView.swift', 'utf8');
  const render = world.indexOf('private func tick(');
  const present = world.indexOf('DispatchQueue.main.async', render);
  expect(render).toBeGreaterThan(0);
  expect(present).toBeGreaterThan(render);
  for (const wait of ['.nextDrawable()', '.waitUntilScheduled()']) {
    expect(world.slice(0, render)).not.toContain(wait);
    expect(world.slice(render, present)).toContain(wait);
    expect(world.slice(present)).not.toContain(wait);
    // This file also has a private, debug-only simulation.
    expect(view.split('private func updateShared()')[1].split('#if DEBUG')[0]).not.toContain(wait);
  }
});

it.each(['#F2F1ED', '#000000'])('keeps both pages visible during back swipes over %s', (ground) => {
  // iOS can display both routes at once. Only the paper changes opacity.
  const Stack = ({ children, screenLayout }: Layout) =>
    createElement(Fragment, null, children, ...['Fuel', 'History'].map((name) =>
      createElement('article', { key: name }, screenLayout({ children: name })),
    ));
  const screen = vi.fn<(props: { name: string; options: object }) => null>(() => null);
  Stack.Screen = screen;
  const interpolate = vi.fn(() => 'paint');
  const { TabStack } = loadNativeModule<{ TabStack: () => ReactNode }>('components/TabStack.tsx', {
    'expo-router': { Stack },
    '~/lib/adaptive': { adaptive: true },
    'react-native': { Animated: { View: 'div' }, View: 'main' },
    'react-native-screens': { useTransitionProgress: () => ({ progress: { interpolate } }) },
    '~/theme/blanc': { useBlanc: () => ({ ground }) },
    './GlassField': { GlassField: () => createElement('canvas'), glassTouchHandlers: {} },
  });
  const pages = renderToStaticMarkup(createElement(TabStack));
  // A hidden large title still changes the first tab's resting offset on iOS.
  expect(screen.mock.calls[0]?.[0]).toMatchObject({
    name: 'index', options: { headerShown: false, headerLargeTitleEnabled: false },
  });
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
