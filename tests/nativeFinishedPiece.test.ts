// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkoutSet } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as finishedModel from '../native/src/lib/finished';
import * as format from '../native/src/lib/format';
import * as pourModel from '../native/src/lib/pourModel';
import type { SessionModel } from '../native/src/lib/sessionModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The page after Finish in the Adaptive layout (native/src/components/FinishedPiece.tsx):
// the workout's glass as one finished piece, and beside each part what it was.

const { blockWords, summarize } = finishedModel;
type BlockMovement = finishedModel.BlockMovement;

const set = (id: string, exercise: string, minute: number | null, weight = 100, reps = 8) => ({
  id, exercise_id: exercise, exercise: { name: exercise === 'bench' ? 'Bench Press' : 'Barbell Row' }, weight, reps,
  completed: minute !== null, completed_at: minute === null ? null : new Date(Date.UTC(2026, 11, 21, 17, minute)).toISOString(),
}) as unknown as WorkoutSet;
const session = (sets: WorkoutSet[]) => ({
  workoutId: 'w', dayName: 'Upper A', startedAt: new Date('2026-12-21T17:00:00.000Z'), sets, movements: [], flexible: false,
}) as unknown as SessionModel;
const before = { heaviest: { weight: 100, reps: 8 } } as never;

describe('what the block remembers', () => {
  it.each([
    [50, 5, 40, 7], // A back-off set with more volume.
    [120, 1, 100, 6], // Same estimated max.
    [50, 5, 0, 80],
    [50, 5, 200, 0],
    [0, 15, 0, 10],
    [0, 15, 200, 0],
    [100, 0, 80, 0],
  ])('picks %i × %i over %i × %i for both the movement and session', (weight, reps, otherWeight, otherReps) => {
    const pair = [set('a', 'bench', 1, weight, reps), set('b', 'bench', 2, otherWeight, otherReps)];
    for (const ordered of [pair, [...pair].reverse()]) {
      const summary = summarize(session(ordered));
      expect(summary.best).toMatchObject({ weight, reps });
      expect(summary.block.movements[0].best).toEqual({ weight, reps });
      expect(summary.volume).toBe(weight * reps + otherWeight * otherReps);
    }
  });

  it('has no best for a logged hold', () => {
    const summary = summarize(session([set('a', 'bench', 1, 0, 0)]));
    expect(summary.best).toBeNull();
    expect(summary.block.movements[0].best).toBeNull();
  });

  // A superset, ended a set early.
  const sets = [set('a1', 'bench', 1), set('a2', 'bench', 5, 105, 6), set('b1', 'row', 2, 80, 10), set('b2', 'row', null)];

  it('has a layer for each logged set, in the order they were logged, and what each movement did', () => {
    const { block } = summarize(session(sets), {}, new Date(), { bench: before });
    expect(block).toMatchObject({ tones: [0, 1, 0], planned: 4 });
    expect(block.movements).toEqual([
      expect.objectContaining({ name: 'Bench Press', layers: [0, 2], best: { weight: 100, reps: 8 }, recordLayer: 2 }),
      expect.objectContaining({ name: 'Barbell Row', layers: [1], best: { weight: 80, reps: 10 }, record: null }),
    ]);
    expect(block.movements[1]).not.toHaveProperty('recordLayer');
  });

  it('keeps the order the glass was built in when a set was corrected since', () => {
    const { block } = summarize(session(sets), {}, new Date(), {}, {}, {}, ['b1', 'a1', 'a2']);
    expect(block.movements.map(({ exerciseId, layers }) => [exerciseId, layers])).toEqual([['row', [0]], ['bench', [1, 2]]]);
  });

  it('is empty when nothing was logged', () => {
    expect(summarize(session([set('a1', 'bench', null)])).block).toMatchObject({ tones: [], movements: [] });
  });
});

describe('the words beside it', () => {
  const bench: BlockMovement = { exerciseId: 'bench', name: 'Bench Press', layers: [0, 1, 2], best: { weight: 100, reps: 8 }, record: null };
  const record = (kind: 'max' | 'heaviest' | 'reps', weight: number, reps: number) => ({ exerciseId: 'bench', name: 'Bench Press', kind, set: { weight, reps } });

  it('says how much was done and the best of it, once', () => {
    expect(blockWords(bench)).toEqual({ record: null, detail: '3 sets, best 100 lb × 8' });
    expect(blockWords({ ...bench, layers: [0] }).detail).toBe('100 lb × 8');
    expect(blockWords({ ...bench, best: null }).detail).toBe('3 sets');
  });

  it('leads with the record it broke, and the set that did it', () => {
    expect(blockWords({ ...bench, record: record('heaviest', 105, 6) })).toEqual({ record: 'Heaviest yet · 105 lb × 6', detail: '3 sets, best 100 lb × 8' });
    expect(blockWords({ ...bench, record: record('heaviest', 100, 8) })).toEqual({ record: 'Heaviest yet · 100 lb × 8', detail: '3 sets' });
    expect(blockWords({ ...bench, record: record('max', 185, 6) })).toEqual({ record: 'New est. max · 222 lb', detail: 'From 185 lb × 6' });
    expect(blockWords({ ...bench, best: { weight: 0, reps: 14 }, record: record('reps', 0, 14) })).toEqual({ record: 'Most reps yet · 14 reps', detail: '3 sets' });
  });
});

describe('the page', () => {
  type Props = Record<string, unknown> & { children?: ReactNode };
  const View = ({ children, accessible, accessibilityLabel, accessibilityRole }: Props) =>
    createElement('div', { 'data-stop': accessible ? 'true' : undefined, 'aria-label': accessibilityLabel as string, 'data-role': accessibilityRole as string }, children);
  const Text = ({ children, accessibilityLabel }: Props) => createElement('span', { 'aria-label': accessibilityLabel as string }, children);
  const views: Props[] = [];
  const delays: number[] = [];
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    views.length = 0;
    delays.length = 0;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  function show({ sets, beats = null, place = null, drawn = true, reduceMotion = false }: {
    sets: WorkoutSet[]; beats?: string | null; place?: object | null; drawn?: boolean; reduceMotion?: boolean;
  }) {
    const animation = { delay: (ms: number) => { delays.push(ms); return animation; }, duration: () => animation };
    const value = (initial: unknown) => ({ get: () => initial, set: () => undefined });
    const { FinishedPiece } = loadNativeModule<{ FinishedPiece: (props: Props) => ReactNode }>('components/FinishedPiece.tsx', {
      'date-fns': dates,
      'expo-router': { useIsFocused: () => true },
      'react-native': { ScrollView: View, StyleSheet: { absoluteFill: {} }, View, useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1 }) },
      'react-native-reanimated': {
        default: { View }, Easing: { bezier: () => null }, FadeIn: animation,
        useAnimatedStyle: () => ({}), useSharedValue: value, withDelay: () => 1, withTiming: () => 1,
      },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) },
      '~/lib/accessibility': { ...silentAccessibility, useReduceMotion: () => reduceMotion },
      '~/lib/finished': finishedModel,
      '~/lib/format': format,
      '~/lib/pourModel': pourModel,
      '~/lib/workoutGlass': { glassPlace: () => place },
      '~/theme/blanc': { space: { gutter: 16, inset: 16 }, useBlanc: () => ({}), useBlancTheme: () => ({ dark: true }) },
      '../../modules/hyper-glass-field': { HyperPourView: drawn ? (props: Props) => { views.push(props); return null; } : null },
      './BlancText': { BlancText: Text },
      './LeaderLine': { LeaderLine: () => null },
      './DailyPage': { Headline: Text, MainAction: ({ title }: Props) => createElement('button', null, title as string), pageInset: {} },
    }, { compile: true });
    const summary = summarize(session(sets), {}, new Date(), { bench: before });
    act(() => root.render(createElement(FinishedPiece, { summary, outcome: `${summary.sets} of ${summary.marks.length} sets`, beats, saved: 'Saved to History', done: () => undefined })));
  }
  /** What VoiceOver stops on: grouped facts as one, and text that stands on its own. */
  const stops = () => [...host.querySelectorAll<HTMLElement>('[data-stop], span, button')]
    .filter((element) => element.dataset.stop || !element.closest('[data-stop]'))
    .map((element) => element.getAttribute('aria-label') ?? element.textContent);
  const sets = [set('a1', 'bench', 1), set('a2', 'bench', 5, 105, 6), set('b1', 'row', 8, 80, 10), set('b2', 'row', null)];
  const place = { x: 1, y: 1, width: 148, height: 224, rest: null };

  it('reads as the workout: how it ended, the block, each movement top to bottom, then what it came to', () => {
    show({ sets, beats: '2 targets hit' });
    expect(stops()).toEqual([
      expect.stringMatching(/^Upper A\. 3 of 4 sets, Monday, December 21, /),
      '3 of 4 sets logged',
      'Barbell Row, 80 pounds × 10',
      'Bench Press, Heaviest yet, 105 pounds × 6, 2 sets, best 100 pounds × 8',
      '2 targets hit',
      '2,230 pounds lifted in 8 minutes',
      'Saved to History',
      'Done',
    ]);
    expect(delays[0] - delays[1]).toBe(90);
  });

  it('carries the glass over as it was, then closes it over what was never logged and lights the record', () => {
    show({ sets, place });
    expect(views.at(-1)).toMatchObject({ tones: [0, 0, 1], from: 3, total: 4, lit: [] });
    act(() => { vi.advanceTimersByTime(300); });
    expect(views.at(-1)).toMatchObject({ total: 3, lit: [] });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(views.at(-1)).toMatchObject({ total: 3, lit: [1], finished: true });
  });

  it('is simply there with Reduce Motion, or when the glass was not on screen', () => {
    show({ sets, place, reduceMotion: true });
    expect(views[0]).toMatchObject({ total: 3, lit: [1] });
    act(() => root.unmount());
    root = createRoot(host);
    views.length = 0;
    show({ sets });
    expect(views[0]).toMatchObject({ total: 3, lit: [1] });
  });

  it('keeps every fact in a build without the glass, and with nothing logged', () => {
    show({ sets, drawn: false });
    expect(host.textContent).toContain('Heaviest yet · 105 lb × 6');
    act(() => root.unmount());
    root = createRoot(host);
    show({ sets: [set('a1', 'bench', null)] });
    expect(stops().slice(1)).toEqual(['No sets logged', 'Saved to History', 'Done']);
    act(() => root.unmount());
    root = createRoot(host);
    show({ sets: [set('a1', 'bench', 6, 0, 14)] });
    expect(host.textContent).toContain('Trained for 6 min');
  });
});
