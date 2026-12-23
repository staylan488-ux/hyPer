// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, createElement, useImperativeHandle, type ReactNode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { create } from 'zustand';

import type { RestTimerSession } from '@/lib/restTimer';
import type { WorkoutSet } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import * as pourModel from '../native/src/lib/pourModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The workout as a block of glass: a layer for each logged set, the last one
// cooling with its rest (native/src/lib/pourModel.ts, components/WorkoutGlass.tsx).

const { aheadOf, blockHeight, coolingOf, GLASS_HEIGHT, layerCenter, layerFor, pieceHeight, pourOf, SETTLE_SECONDS, spread } = pourModel;

/** `at`: the minute it was logged, or null while it is still to do. */
const set = (id: string, exercise: string, at: number | null) => ({
  id, exercise_id: exercise, completed: at !== null,
  completed_at: at === null ? null : new Date(Date.UTC(2026, 11, 21, 10, at)).toISOString(),
}) as WorkoutSet;
const day = (sets: WorkoutSet[], flexible = false) => ({ sets, flexible });
/** The movements a session makes of its sets. `pairs`: which superset each is in. */
const movementsOf = (sets: WorkoutSet[], pairs: Record<string, string> = {}) =>
  [...new Set(sets.map((entry) => entry.exercise_id))].map((exerciseId) => ({
    exerciseId, sets: sets.filter((entry) => entry.exercise_id === exerciseId), superset: pairs[exerciseId] ? { groupId: pairs[exerciseId] } : null,
  })) as unknown as Parameters<typeof aheadOf>[0]['movements'];

describe('the layers', () => {
  it('stacks sets in the order they were logged, each movement in its own tone', () => {
    // A superset: its sets are grouped by movement in the workout, and alternate in the glass.
    const block = pourOf(day([set('a1', 'row', 1), set('a2', 'row', 5), set('a3', 'row', null), set('b1', 'curl', 2), set('b2', 'curl', 6)]));
    expect(block.sets).toEqual(['a1', 'b1', 'a2', 'b2']);
    expect(block.tones).toEqual([0, 1, 0, 1]);
    expect(block.total).toBe(5);
    expect(block.pouredAt).toBe(Date.UTC(2026, 11, 21, 10, 6) / 1000);
  });

  it('pours only what was logged since the glass was last seen', () => {
    const sets = [set('a1', 'row', 1), set('b1', 'curl', 2), set('a2', 'row', null)];
    expect(pourOf(day(sets), []).from).toBe(0);
    expect(pourOf(day(sets), ['a1']).from).toBe(1);
    expect(pourOf(day(sets), ['a1', 'b1']).from).toBe(2);
  });

  it('leaves a corrected set where it is, though saving it again gives it a new time', () => {
    const block = pourOf(day([set('a1', 'row', 9), set('b1', 'curl', 2), set('b2', 'curl', 10)]), ['a1', 'b1']);
    expect(block.sets).toEqual(['a1', 'b1', 'b2']);
    expect(block.from).toBe(2);
  });

  it('drops the layer of a set that is no longer logged', () => {
    const block = pourOf(day([set('a1', 'row', 1), set('a2', 'row', null)]), ['a1', 'a2']);
    expect(block).toMatchObject({ sets: ['a1'], from: 1, total: 2 });
  });

  it('ends full when the rest of the workout is skipped, and keeps room in one built as it goes', () => {
    // A skipped movement's sets are out of the session's own list.
    expect(pourOf(day([set('a1', 'row', 1), set('a2', 'row', 2)])).total).toBe(2);
    expect(pourOf(day([set('a1', 'row', 1), set('a2', 'row', 2)], true)).total).toBeGreaterThan(2);
    expect(pourOf(day([])).total).toBe(1);
  });
});

describe('the last layer', () => {
  const rest = (changes: Partial<RestTimerSession> = {}): RestTimerSession => ({
    workoutId: 'w', durationSeconds: 90, startedAt: '2026-12-21T10:00:00.000Z', endsAt: '2026-12-21T10:01:30.000Z',
    remainingSeconds: 90, status: 'running', completedAt: null, ...changes,
  });

  it('cools with the rest, and holds its heat while the rest is paused', () => {
    expect(coolingOf(rest(), 0)).toEqual({ endsAt: Date.UTC(2026, 11, 21, 10, 1, 30) / 1000, held: 90, duration: 90 });
    expect(coolingOf(rest({ status: 'paused', remainingSeconds: 41 }), 0)).toEqual({ endsAt: null, held: 41, duration: 90 });
  });

  it('sets by itself after the last set, which starts no rest', () => {
    expect(coolingOf(null, 1000)).toMatchObject({ endsAt: 1000 + SETTLE_SECONDS, duration: SETTLE_SECONDS });
    expect(coolingOf(null, null).duration).toBe(0);
  });
});

describe('the finished block', () => {
  it('stands taller the more sets it holds, within the room there is', () => {
    expect(blockHeight(5, 420)).toBe(blockHeight(6, 420));
    expect(blockHeight(12, 420)).toBeGreaterThan(blockHeight(6, 420));
    expect(blockHeight(30, 420)).toBe(420);
    expect(blockHeight(30, 90)).toBe(GLASS_HEIGHT);
  });

  it('counts its layers from the floor up', () => {
    const [first, middle, last] = [0, 1, 2].map((layer) => layerCenter(layer, 3, 300));
    expect(middle).toBeCloseTo(150);
    expect(first).toBeGreaterThan(200);
    expect(last).toBeCloseTo(300 - first);
  });

  it('points a movement at the layer that broke its record, else at its middle one', () => {
    expect(layerFor([3, 4, 5])).toBe(4);
    expect(layerFor([3, 4, 5], 5)).toBe(5);
    // Superset partners alternate: each has a layer of its own.
    expect([layerFor([0, 2, 4]), layerFor([1, 3, 5])]).toEqual([2, 3]);
  });

  it('keeps the words level with their layers until they would touch, and inside the page', () => {
    expect(spread([20, 120], [40, 40], 200, 10)).toEqual([20, 120]);
    expect(spread([20, 30, 40], [40, 40, 40], 200, 10)).toEqual([20, 70, 120]);
    expect(spread([-8, 190], [40, 40], 200, 10)).toEqual([0, 160]);
  });
});

describe('the sets still to do', () => {
  it('follow the ones logged, in the order they will be trained, each in the tone it will take', () => {
    const sets = [set('a1', 'row', 1), set('a2', 'row', null), set('b1', 'curl', null), set('b2', 'curl', null)];
    expect(aheadOf({ sets, flexible: false, movements: movementsOf(sets) })).toEqual([0, 1, 1]);
    // Nothing logged yet: the whole day.
    const fresh = sets.map((entry) => ({ ...entry, completed: false, completed_at: null }));
    expect(aheadOf({ sets: fresh, flexible: false, movements: movementsOf(fresh) })).toEqual([0, 0, 1, 1]);
  });

  it('takes turns between superset partners, and lets the longer one finish alone', () => {
    const sets = [set('a1', 'row', null), set('a2', 'row', null), set('b1', 'curl', null), set('b2', 'curl', null), set('b3', 'curl', null), set('c1', 'dip', null)];
    expect(aheadOf({ sets, flexible: false, movements: movementsOf(sets, { row: 'pair', curl: 'pair' }) })).toEqual([0, 1, 0, 1, 1, 2]);
  });

  it('leaves out a skipped movement’s sets, which the session no longer counts', () => {
    const sets = [set('a1', 'row', null), set('b1', 'curl', null)];
    expect(aheadOf({ sets: sets.slice(0, 1), flexible: false, movements: movementsOf(sets) })).toEqual([0]);
  });
});

it('stands a longer workout taller on the week’s shelf, never past its room', () => {
  expect(pieceHeight(4)).toBeLessThan(pieceHeight(16));
  expect(pieceHeight(60)).toBe(48);
});

describe('on screen', () => {
  type Props = Record<string, unknown> & { children?: ReactNode };
  type Workout = { id: string; sets: WorkoutSet[] } | null;

  function glass(workout: Workout, { drawn = true, focused = true, contrast = false } = {}) {
    let state = { currentWorkout: workout };
    const listeners = new Set<(next: typeof state) => void>();
    const useAppStore = { getState: () => state, subscribe: (listener: (next: typeof state) => void) => listeners.add(listener) };
    const views: Props[] = [];
    const memory = loadNativeModule<typeof import('../native/src/lib/workoutGlass')>('lib/workoutGlass.ts', {
      zustand: { create }, '@/stores/appStore': { useAppStore }, './pourModel': pourModel,
    });
    const Place = ({ ref, children }: Props & { ref?: Ref<unknown> }) => {
      useImperativeHandle(ref, () => ({ measureInWindow: (done: (...place: number[]) => void) => done(136, 180, 148, 224) }));
      return children;
    };
    const { WorkoutGlass } = loadNativeModule<{ WorkoutGlass: (props: Props) => ReactNode }>('components/WorkoutGlass.tsx', {
      'expo-router': { useIsFocused: () => focused },
      'react-native': { View: Place },
      'react-native-reanimated': {
        default: { View: ({ children, accessibilityLabel }: Props) => createElement('div', { 'aria-label': accessibilityLabel as string }, children) },
        FadeIn: { duration: () => null },
      },
      '~/lib/pourModel': pourModel,
      '~/lib/workoutGlass': memory,
      '~/theme/blanc': { useBlancTheme: () => ({ dark: true, contrast }) },
      '../../modules/hyper-glass-field': { HyperPourView: drawn ? (props: Props) => { views.push(props); return null; } : null },
    }, { compile: true });
    return {
      memory,
      set(next: Workout) { state = { currentWorkout: next }; listeners.forEach((listener) => listener(state)); },
      show(rest: RestTimerSession | null = null, whileUp?: () => void, today = false) {
        const { id, sets } = state.currentWorkout!;
        const host = document.body.appendChild(document.createElement('div'));
        const root = createRoot(host);
        const session = { workoutId: id, sets, flexible: false, doneCount: sets.filter((entry) => entry.completed).length, movements: movementsOf(sets) };
        act(() => root.render(createElement(WorkoutGlass, { session, rest, height: 200, today })));
        const label = host.querySelector('div')?.getAttribute('aria-label') ?? null;
        whileUp?.();
        act(() => root.unmount());
        return { label, view: views.at(-1) };
      },
    };
  }
  afterEach(() => { document.body.innerHTML = ''; });

  it('pours a new set once, and shows it settled when you come back', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', 1), set('a2', 'row', null)] });
    app.set({ id: 'w', sets: [set('a1', 'row', 1), set('a2', 'row', 2)] });
    expect(app.show()).toMatchObject({ label: '2 of 2 sets done', view: { tones: [0, 0], from: 1, total: 2 } });
    expect(app.show().view).toMatchObject({ from: 2 });
  });

  it('starts empty with a new workout, and has what was already done when the app opens', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', 1)] });
    expect(app.show().view).toMatchObject({ from: 1 });
    app.set({ id: 'next', sets: [set('n1', 'row', null)] });
    app.set({ id: 'next', sets: [set('n1', 'row', 1)] });
    expect(app.show().view).toMatchObject({ from: 0, tones: [0] });
  });

  it('keeps its light moving only once the block is finished, not between sets', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', 1)] });
    const rest = { status: 'running', endsAt: '2026-12-21T10:01:30.000Z', remainingSeconds: 90, durationSeconds: 90 } as RestTimerSession;
    expect(app.show(rest).view).toMatchObject({ finished: false });
    expect(app.show().view).toMatchObject({ finished: true });
  });

  it('shows on Today what is still to do, over what is done, and leaves the words to the page', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', 1), set('a2', 'row', null), set('b1', 'curl', null)] });
    const { label, view } = app.show(null, undefined, true);
    expect(view).toMatchObject({ tones: [0], ahead: [0, 1], total: 3, finished: false });
    expect(label).toBe('1 of 3 sets done');
    // Every set logged: its light moves until Finish.
    app.set({ id: 'w', sets: [set('a1', 'row', 1), set('a2', 'row', 2), set('b1', 'curl', 3)] });
    expect(app.show(null, undefined, true).view).toMatchObject({ ahead: [], finished: true });
    // Train's own glass has the set list under it.
    expect(app.show().view).toMatchObject({ ahead: [] });
  });

  it('does not pour a set again on Today once Train has shown it', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', null), set('a2', 'row', null)] });
    app.set({ id: 'w', sets: [set('a1', 'row', 1), set('a2', 'row', null)] });
    expect(app.show().view).toMatchObject({ from: 0 });
    expect(app.show(null, undefined, true).view).toMatchObject({ from: 1 });
  });

  it('is left out in a build without it', () => {
    expect(glass({ id: 'w', sets: [set('a1', 'row', 1)] }, { drawn: false }).show().label).toBeNull();
  });

  it('says where it is while it is on screen, for the finished block to start from', () => {
    const app = glass({ id: 'w', sets: [set('a1', 'row', 1)] });
    app.memory.keepGlassPlace('w', null);
    expect(app.memory.glassPlace('w')).toBeNull();
    app.show(null, () => app.memory.keepGlassPlace('w', null));
    expect(app.memory.glassPlace('w')).toEqual({ x: 136, y: 180, width: 148, height: 224, rest: null });
    expect(app.memory.glassPlace('another')).toBeNull();
    // Finished from Today while Train is behind it: there is no glass on screen to start from.
    const behind = glass({ id: 'w', sets: [set('a1', 'row', 1)] }, { focused: false });
    behind.show(null, () => behind.memory.keepGlassPlace('w', null));
    expect(behind.memory.glassPlace('w')).toBeNull();
  });

  it('passes Increase Contrast from the theme into HyperPourView', () => {
    expect(glass({ id: 'w', sets: [set('a1', 'row', 1)] }, { contrast: false }).show().view).toMatchObject({ contrast: false });
    expect(glass({ id: 'w', sets: [set('a1', 'row', 1)] }, { contrast: true }).show().view).toMatchObject({ contrast: true });
  });
});

it('never waits for the screen on the main thread, and stops drawing once the glass has set', () => {
  const view = readFileSync('native/modules/hyper-glass-field/ios/HyperPourModule.swift', 'utf8');
  const [renderer, screen] = view.split('final class HyperPourView');
  expect(renderer).toContain('.nextDrawable()');
  expect(screen).not.toContain('.nextDrawable()');
  expect(screen).toContain('PourRenderer.worker.async');
  expect(screen).toMatch(/\(cold && ebb == 1\) \|\| settled == 1 \{ stop\(\) \}/);
  // The finished block's light stops too: the screen stays on during a workout.
  expect(screen).toMatch(/let ebb = driftFrom\.map \{ min\(1, max\(0, \(now - \$0 - Self\.driftFor\) \/ 5\)\) \} \?\? 1/);
});
