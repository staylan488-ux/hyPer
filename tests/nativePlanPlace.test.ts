// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as pourModel from '../native/src/lib/pourModel';
import * as programDays from '../native/src/lib/programDays';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Which of Program's days is in front (usePlanPlace, native/src/components/PlanPage.tsx).

type Place = { front: number; last: number; go: (slot: number) => void };
type Watch = { read: () => number; react: (now: number, was: number | null) => void; was: number | null };

const watches = new Set<Watch>();
const settle = () => watches.forEach((watch) => {
  const now = watch.read();
  if (now !== watch.was) { const { was } = watch; watch.was = now; watch.react(now, was); }
});
const Empty = () => null;
const { usePlanPlace } = loadNativeModule<{ usePlanPlace: (count: number, start: number | null) => Place }>('components/PlanPage.tsx', {
  'expo-router': { useIsFocused: () => true },
  'react-native': { Pressable: Empty, RefreshControl: Empty, ScrollView: Empty, View: Empty, useWindowDimensions: () => ({}) },
  'react-native-gesture-handler': { Gesture: {}, GestureDetector: Empty },
  'react-native-reanimated': {
    default: { View: Empty, createAnimatedComponent: Empty }, ReduceMotion: {}, useAnimatedProps: Empty, useAnimatedStyle: Empty,
    withSpring: (to: number) => to, withTiming: (to: number) => to,
    useSharedValue: (first: number) => {
      const [cell] = useCell(first);
      return cell;
    },
    useAnimatedReaction: (read: () => number, react: Watch['react']) => {
      useEffect(() => {
        const watch: Watch = { read, react, was: read() };
        watches.add(watch);
        return () => { watches.delete(watch); };
      });
    },
  },
  'react-native-worklets': { scheduleOnRN: (run: (slot: number) => void, slot: number) => run(slot) },
  '~/lib/accessibility': silentAccessibility, '~/lib/haptics': { haptics: { select: vi.fn() } },
  '~/lib/historyMotion': { FLICK: {}, flickTo: Empty, held: Empty, REACH: 172 },
  '~/lib/pourModel': pourModel, '~/lib/programDays': programDays, '~/lib/workoutBar': {}, '~/theme/blanc': {},
  '../../modules/hyper-glass-field': { HyperPlanView: null },
  './BlancText': {}, './DailyPage': { pageTop: 4 }, './HoldMenu': {}, './ProgramDay': {}, './TabScroll': {},
}, { compile: true });

const cells = new Map<string, { get: () => number; set: (to: number) => void }>();
/** One value for the whole of a test, as the hook's own shared value is for its page. */
function useCell(first: number) {
  let cell = cells.get('at');
  if (!cell) {
    let value = first;
    cell = { get: () => value, set: (to) => { value = to; } };
    cells.set('at', cell);
  }
  return [cell];
}

let root: Root, place: Place;
const Page = ({ count, start }: { count: number; start: number | null }) => {
  const now = usePlanPlace(count, start);
  useEffect(() => { place = now; });
  return null;
};
const show = async (count: number, start: number | null) => {
  await act(async () => root.render(createElement(Page, { count, start })));
  await act(async () => settle());
};

beforeEach(() => { cells.clear(); watches.clear(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => root.unmount()); });

describe('the day in front', () => {
  it('is the one that is up next, from the first look when that is known', async () => {
    await show(5, 2);
    expect(place.front).toBe(2);
  });

  it('goes to it once it is known', async () => {
    await show(5, null);
    expect(place.front).toBe(0);
    await show(5, 3);
    expect(place.front).toBe(3);
  });

  it('stays where it was put, whatever is found to be next after', async () => {
    await show(5, null);
    await act(async () => { place.go(1); settle(); });
    await show(5, 3);
    expect(place.front).toBe(1);
  });

  it('does not run off when what is next changes later', async () => {
    await show(5, 0);
    await show(5, 2);
    expect(place.front).toBe(0);
  });

  it('falls back to the last one when the end of the row goes', async () => {
    await show(5, 4);
    await show(3, 4);
    expect(place).toMatchObject({ front: 2, last: 2 });
  });
});
