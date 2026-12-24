// @vitest-environment happy-dom
// History by lift (native/src/components/HistoryLifts.tsx): today's lifts
// first, then the ones done most, each with its latest figure; the search over
// them; and what it says while there is nothing to list. Compiled as shipped.
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { searchExercises } from '@/lib/exerciseSearch';
import { buildLiftSummaries, type AllMovementSetRow, type LiftSummary } from '@/lib/movementHistory';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import * as movementLines from '../native/src/lib/movementLines';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Record<string, unknown> & { children?: ReactNode };
const TODAY = '2026-12-23';

const row = (exercise: string, name: string, day: string, weight: number, reps: number): AllMovementSetRow => ({
  id: `${exercise}-${day}`, workout_id: `w-${day}`, exercise_id: exercise, set_number: 1, weight, reps, completed: true,
  workout: { date: day, created_at: `${day}T18:00:00`, completed: true },
  exercise: { id: exercise, name, muscle_group: 'chest', equipment: 'dumbbell' },
} as AllMovementSetRow);
const summaries = (rows: AllMovementSetRow[]) => buildLiftSummaries(rows, { todayKey: TODAY, now: new Date(2026, 11, 23, 20) });
const squat = ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22'].map((day, index) => row('squat', 'Back Squat', day, 225 - index * 5, 5));
const incline = [row('incline', 'Incline Dumbbell Bench Press', '2026-12-10', 65, 6), row('incline', 'Incline Dumbbell Bench Press', TODAY, 70, 6)];
const pullUp = [row('pull', 'Pull-Up', '2026-12-03', 0, 12), row('pull', 'Pull-Up', '2026-12-11', 0, 14)];

const router = { push: vi.fn() };
const refresh = vi.fn(async () => {});
const said: unknown[] = [];
let large = false;
let home: '/train' | '/you' = '/train';
let root: Root;
let host: HTMLDivElement;

const Box = ({ children }: Props) => createElement('div', null, children);
const Text = ({ children }: Props) => createElement('span', null, children);
const load = () => {
  const mark = loadNativeModule<{ BestMark: () => ReactNode }>('components/BestMark.tsx', {
    'react-native': { View: ({ style }: Props) => createElement('i', { 'data-best': (style as { backgroundColor: string }).backgroundColor }) },
    '~/theme/blanc': { copper: { dark: 'copper' }, useBlancTheme: () => ({ dark: true, contrast: false }) },
  }, { compile: true });
  return loadNativeModule<{ HistoryLifts: (props: Props) => ReactNode }>('components/HistoryLifts.tsx', {
    'expo-router': { router },
    'expo-symbols': { SymbolView: () => null },
    'react-native': {
      ActivityIndicator: ({ accessibilityLabel }: Props) => createElement('div', { 'aria-label': accessibilityLabel }),
      TextInput: ({ value, onChangeText, accessibilityLabel }: Props) => createElement('input', {
        value: value as string, 'aria-label': accessibilityLabel as string,
        onChange: (event: { target: { value: string } }) => (onChangeText as (text: string) => void)(event.target.value),
      }),
      View: Box,
    },
    'react-native-reanimated': { default: { View: Box } },
    '~/lib/accessibility': { ...silentAccessibility, useLargeText: () => large, useAnnounce: (message: unknown) => { said.push(message); } },
    '~/lib/accountData': { useCurrentDayKey: () => TODAY },
    '~/lib/historyRoutes': { useHistoryBase: () => home },
    '~/lib/motion': { rowEnter: {} },
    '~/lib/movementLines': movementLines,
    '~/lib/records': { filterLifts: (lifts: LiftSummary[], query: string) => searchExercises(lifts as never, query) },
    '~/theme/blanc': { type: { field: {} }, useBlanc: () => ({}) },
    './BestMark': mark,
    './BlancText': { BlancText: Text },
    './Capsule': { Capsule: ({ title, onPress }: Props) => createElement('button', { onClick: onPress as () => void }, title as string) },
    './DailyPage': { pageInset: {} },
    './Label': { Label: Box },
    './Row': {
      Hairline: () => null,
      Row: ({ title, detail, trailing, accessibilityLabel, onPress }: Props) =>
        createElement('button', { 'data-lift': title as string, 'data-detail': detail as string, 'aria-label': accessibilityLabel as string, onClick: onPress as () => void }, trailing as ReactNode),
    },
    './Section': { Section: ({ title, accessory, children }: Props) => createElement('section', { 'data-title': title as string }, accessory as ReactNode, children) },
  }, { compile: true }).HistoryLifts;
};

async function open(lifts: LiftSummary[], state: Props = {}) {
  const HistoryLifts = load();
  await act(async () => { root.render(createElement(HistoryLifts, { lifts, loaded: true, failed: false, refresh, ...state })); });
}
const names = (within: ParentNode = host) => [...within.querySelectorAll<HTMLElement>('[data-lift]')].map((lift) => lift.dataset.lift);
const lift = (name: string) => host.querySelector<HTMLElement>(`[data-lift="${name}"]`)!;
const search = async (text: string) => {
  const field = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(() => {
  large = false;
  home = '/train';
  said.length = 0;
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the lifts', () => {
  it("lead with today's, then the ones done most", async () => {
    await open(summaries([...squat, ...incline, ...pullUp]));
    const sections = [...host.querySelectorAll<HTMLElement>('section')];
    expect(sections.map((section) => section.dataset.title)).toEqual(['Today', 'Most trained']);
    expect(names(sections[0])).toEqual(['Incline Dumbbell Bench Press']);
    expect(names(sections[1])).toEqual(['Back Squat', 'Pull-Up']);
  });

  it('go straight into the list on a day without any', async () => {
    await open(summaries([...squat, ...pullUp]));
    expect(host.querySelector('section')).toBeNull();
    expect(names()).toEqual(['Back Squat', 'Pull-Up']);
  });

  it('show the set behind the figure, and how often or when', async () => {
    await open(summaries([...squat, ...incline, ...pullUp]));
    expect(lift('Incline Dumbbell Bench Press').dataset.detail).toBe('70 lb × 6 · 2 sessions');
    expect(lift('Incline Dumbbell Bench Press').textContent).toBe('84lb');
    expect(lift('Back Squat').dataset.detail).toBe('210 lb × 5 · Dec 22');
    // Reps are the figure, so the line under the name does not say them again.
    expect(lift('Pull-Up').dataset.detail).toBe('Dec 11');
    expect(lift('Pull-Up').textContent).toBe('14reps');
  });

  it('mark in copper the ones whose latest session is their best, and say so', async () => {
    await open(summaries([...squat, ...incline]));
    expect(lift('Incline Dumbbell Bench Press').querySelector('[data-best="copper"]')).not.toBeNull();
    expect(lift('Incline Dumbbell Bench Press').getAttribute('aria-label')).toBe('Incline Dumbbell Bench Press, new best, estimated max 84 lb, 70 lb × 6 · 2 sessions');
    expect(lift('Back Squat').querySelector('[data-best]')).toBeNull();
    expect(lift('Back Squat').getAttribute('aria-label')).not.toContain('new best');
  });

  it('write the figure out under the name at the accessibility text sizes', async () => {
    large = true;
    await open(summaries(incline));
    expect(lift('Incline Dumbbell Bench Press').dataset.detail).toBe('New best · Est. max 84 lb · 70 lb × 6 · 2 sessions');
    expect(lift('Incline Dumbbell Bench Press').textContent).toBe('');
  });

  it('open the lift in the tab History is in', async () => {
    home = '/you';
    await open(summaries(incline));
    await act(async () => lift('Incline Dumbbell Bench Press').click());
    expect(router.push).toHaveBeenCalledWith({ pathname: '/you/exercise', params: { id: 'incline', name: 'Incline Dumbbell Bench Press' } });
  });

  it('are all there when there are many', async () => {
    await open(summaries(Array.from({ length: 45 }, (_, index) => row(`x${index}`, `Lift ${index}`, '2026-12-02', 50, 5))));
    expect(names()).toHaveLength(45);
  });
});

describe('searching them', () => {
  it('finds a lift without splitting off today, and says when nothing matches', async () => {
    await open(summaries([...squat, ...incline, ...pullUp]));
    await search('incline');
    expect(names()).toEqual(['Incline Dumbbell Bench Press']);
    expect(host.querySelector('section')).toBeNull();
    await search('zzz');
    expect(names()).toEqual([]);
    expect(host.textContent).toContain('Nothing matches “zzz”');
    await search('  ');
    expect(names()).toHaveLength(3);
    expect(host.querySelector('section')).not.toBeNull();
  });
});

describe('with nothing to list', () => {
  it('waits, then offers to try again when the read failed', async () => {
    await open([], { loaded: false });
    expect(host.querySelector('[aria-label="Loading lifts"]')).not.toBeNull();
    expect(host.querySelector('input')).toBeNull();
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await open([], { loaded: false, failed: true });
    expect(host.textContent).toContain('Lifts couldn’t load.');
    expect(said).toContain("Lifts couldn't load");
    await act(async () => host.querySelector('button')!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('says so before the first workout, without a search', async () => {
    await open([]);
    expect(host.textContent).toContain('No lifts logged yet');
    expect(host.querySelector('input')).toBeNull();
  });

  it('keeps what it had when a refresh fails', async () => {
    await open(summaries(squat), { failed: true });
    expect(names()).toEqual(['Back Squat']);
    expect(host.textContent).toContain('Couldn’t refresh');
    expect(said).toContain("Couldn't refresh");
  });
});
