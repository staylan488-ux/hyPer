import { afterEach, expect, it, vi } from 'vitest';

import * as visibility from '@/lib/appVisibility';
import { loadNativeModule } from './helpers/loadNativeModule';
import { visibilityPage } from './helpers/visibilityPage';

afterEach(() => { vi.unstubAllGlobals(); });

function observe(app: typeof visibility) {
  const events: string[] = [];
  const stopShow = app.onAppVisible(() => events.push('show'));
  const stopHide = app.onAppHidden(() => events.push('hide'));
  return { events, stop() { stopShow(); stopHide(); } };
}

it('follows visibility and unload in the default environment used by shared tests', () => {
  expect(visibility.isAppVisible()).toBe(true);
  const page = visibilityPage();
  const { events, stop } = observe(visibility);
  page.hide();
  expect(visibility.isAppVisible()).toBe(false);
  expect(events).toEqual(['hide']);
  page.show();
  expect(visibility.isAppVisible()).toBe(true);
  page.unload();
  expect(events).toEqual(['hide', 'show', 'hide']);

  stop();
  page.hide();
  page.show();
  page.unload();
  expect(events).toHaveLength(3);
});

function phone(initial: string) {
  const listeners = new Set<(state: string) => void>();
  const AppState = {
    currentState: initial,
    addEventListener(event: string, listener: (state: string) => void) {
      expect(event).toBe('change');
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const app = loadNativeModule<typeof visibility>('platform/appVisibility.ts', { 'react-native': { AppState } });
  const change = (...states: string[]) => {
    for (const state of states) {
      AppState.currentState = state;
      for (const listener of listeners) listener(state);
    }
  };
  return { ...app, change };
}

it('ignores Control Center and reports one return after leaving the app', () => {
  const app = phone('active');
  const { events, stop } = observe(app);
  app.change('inactive');
  expect(app.isAppVisible()).toBe(true);
  app.change('active');
  expect(events).toEqual([]);

  app.change('inactive', 'background');
  expect(app.isAppVisible()).toBe(false);
  app.change('inactive');
  expect(events).toEqual(['hide']);
  app.change('active', 'active');
  expect(app.isAppVisible()).toBe(true);
  expect(events).toEqual(['hide', 'show']);

  stop();
  app.change('background', 'active');
  expect(events).toHaveLength(2);
});

it('reports the first return even when observation started in the background', () => {
  const app = phone('background');
  const { events, stop } = observe(app);
  app.change('active');
  expect(events).toEqual(['show']);
  stop();
});
