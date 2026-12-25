// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';
import { silentAccessibility } from './helpers/silentAccessibility';
import * as format from '../native/src/lib/format';
import { bestsOf } from '../native/src/lib/historyShelves';
import * as pourModel from '../native/src/lib/pourModel';
import { estimatedMax } from '../src/lib/movementHistory';
import { weekSessionTarget } from '../src/lib/todayModel';
import type { PlanSchedule } from '../src/lib/planSchedule';
import { recordWords, savedLine, type FinishedSummary } from '../native/src/lib/finished';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Session complete in the earlier layout (native/src/app/session-done.tsx; the
// Adaptive one is nativeFinishedPiece.test.ts) is top-anchored, its
// reward first: the day as the large title, one quiet line saying how the
// session ended and when, then the card with the tally, the beats in ink and
// the facts. A session left short is never called complete.

type Props = Record<string, unknown> & { children?: ReactNode };

// Native views as divs that keep what VoiceOver gets, in the order it reads them.
const View = ({ children, accessible, accessibilityRole, accessibilityLabel }: Props) =>
  createElement(
    'div',
    { 'data-accessible': accessible ? 'true' : undefined, 'data-role': accessibilityRole as string | undefined, 'aria-label': accessibilityLabel as string | undefined },
    children,
  );
const Text = ({ children, variant, tone, size, accessibilityRole, accessibilityElementsHidden }: Props) =>
  createElement(
    'span',
    {
      'data-variant': (variant as string | undefined) ?? 'body',
      'data-tone': (tone as string | undefined) ?? 'ink',
      'data-size': size as number | undefined,
      'data-role': accessibilityRole as string | undefined,
      'aria-hidden': accessibilityElementsHidden ? 'true' : undefined,
    },
    children,
  );
const Tally = ({ accessibilityLabel }: Props) => createElement('div', { 'data-tally': 'true', 'data-accessible': 'true', 'aria-label': accessibilityLabel as string });
const Capsule = ({ title }: Props) => createElement('button', { 'data-accessible': 'true' }, title as string);

let summary: FinishedSummary;
// Signed out by default: the week's count never loads, so the footer only says where it went.
let user: { id: string } | null = null;
let schedule: PlanSchedule | null = null;
let weekSessions = 0;
let weekFails = false;
/** The week's completed sessions, as the workouts read answers. */
const weekRead = {
  from: () => weekRead,
  select: () => weekRead,
  eq: () => weekRead,
  gte: () => weekRead,
  then: (resolve: (result: { data: { id: string }[]; error: object | null }) => void) =>
    resolve(weekFails ? { data: [], error: {} } : { data: Array.from({ length: weekSessions }, (_, index) => ({ id: `w${index}` })), error: null }),
};

/** Upper A on Friday, November 6 at 1:17 AM: nine sets planned. */
function finished(sets: number, beat: number): FinishedSummary {
  return {
    workoutId: 'upper-a-friday',
    dayName: 'Upper A',
    startedAt: new Date(2026, 10, 6, 1, 17),
    finishedAt: new Date(2026, 10, 6, 2, 9),
    marks: Array.from({ length: 9 }, (_, index) => index < sets),
    sets,
    beat,
    volume: 12400,
    minutes: 52,
    best: { name: 'Bench Press', weight: 185, reps: 6 },
    records: [],
    block: { tones: [], planned: 9, pouredAt: null, movements: [] },
  };
}

let root: Root;
let host: HTMLDivElement;

async function open() {
  const { default: SessionDone } = loadNativeModule<{ default: () => ReactNode }>(
    'app/session-done.tsx',
    {
      'date-fns': dates,
      'expo-router': { router: { dismiss: vi.fn(), navigate: vi.fn() } },
      'react-native': { ScrollView: View, View },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) },
      '@/lib/planSchedule': { loadPlanSchedule: () => schedule },
      '@/lib/movementHistory': { estimatedMax },
      '@/lib/supabase': { supabase: weekRead },
      '@/lib/todayModel': { weekSessionTarget },
      '@/stores/appStore': { useAppStore: create(() => ({ activeSplit: { id: 'split-1', days_per_week: 4 }, workoutMode: 'split' })) },
      '@/stores/authStore': { useAuthStore: create(() => ({ user })) },
      '~/components/BlancText': { BlancText: Text },
      '~/components/Capsule': { Capsule },
      '~/components/FinishedPiece': {},
      '~/lib/adaptive': { adaptive: false },
      '~/components/Label': { Label: View },
      '~/components/Tally': { Tally },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/finished': { savedLine, useFinishedStore: create(() => ({ summary })) },
      '~/lib/workoutBar': { useTabBarExpand: { getState: () => ({ expand: () => undefined }) } },
      '~/lib/format': format,
      '~/theme/blanc': { space: { gutter: 16, inset: 16, section: 26 }, useBlanc: () => ({}) },
    },
    { compile: true },
  );
  await act(async () => {
    root.render(createElement(SessionDone));
  });
}

const spans = () => [...host.querySelectorAll<HTMLElement>('span')];
const spanNamed = (words: string) => spans().find((span) => span.textContent === words);
/** What VoiceOver stops on, in reading order: accessible elements, and text that stands on its own (Text is accessible). */
const voiceOver = () =>
  [...host.querySelectorAll<HTMLElement>('[data-accessible="true"], span')]
    .filter((element) => element.tagName !== 'SPAN' || (!element.parentElement?.closest('[data-accessible="true"]') && element.getAttribute('aria-hidden') !== 'true'))
    .map((element) => element.getAttribute('aria-label') ?? element.textContent);

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Session complete\'s title and line', () => {
  it('leads with the day as a 34 pt title, then one quiet line: complete, and when', async () => {
    summary = finished(9, 4);
    await open();
    const title = spanNamed('Upper A')!;
    expect(title.dataset.size).toBe('34');
    const line = spanNamed('Session complete · Friday, November 6 · 1:17 AM')!;
    expect({ variant: line.dataset.variant, tone: line.dataset.tone }).toEqual({ variant: 'secondary', tone: 'graphite' });
    // The title comes first on the screen, before the card.
    expect(spans().indexOf(title)).toBe(0);
    expect(spans().indexOf(line)).toBe(1);
  });

  it('never calls a session left short complete: it says how much was logged', async () => {
    summary = finished(5, 0);
    await open();
    expect(spanNamed('5 of 9 sets · Friday, November 6 · 1:17 AM')).toBeDefined();
    expect(host.textContent).not.toContain('complete');
  });

  it('announces the outcome first: the day, how it ended and when, as the screen\'s heading', async () => {
    summary = finished(5, 0);
    await open();
    const heading = host.querySelector<HTMLElement>('[data-role="header"]')!;
    expect(heading.getAttribute('aria-label')).toBe('Upper A. 5 of 9 sets, Friday, November 6, 1:17 AM');
    expect(voiceOver()[0]).toBe('Upper A. 5 of 9 sets, Friday, November 6, 1:17 AM');
    expect(host.querySelectorAll('[data-role="header"]')).toHaveLength(1);
  });
});

describe('Session complete\'s card', () => {
  it('leads with the beats in ink, after the tally and before the facts', async () => {
    summary = finished(9, 4);
    await open();
    const beats = spanNamed('4 sets beat last time')!;
    expect({ variant: beats.dataset.variant, tone: beats.dataset.tone }).toEqual({ variant: 'body', tone: 'ink' });
    expect(voiceOver()).toEqual([
      'Upper A. Session complete, Friday, November 6, 1:17 AM',
      '9 of 9 sets logged',
      '4 sets beat last time',
      'Volume, 12,400 pounds',
      'Time, 52 minutes',
      'Best set, 185 pounds × 6, Bench Press',
      'Saved to History',
      'Done',
    ]);
  });

  it('says one beat in the singular, and nothing when no set beat last time', async () => {
    summary = finished(9, 1);
    await open();
    expect(spanNamed('1 set beat last time')).toBeDefined();
    act(() => root.unmount());
    root = createRoot(host);
    summary = finished(9, 0);
    await open();
    expect(host.textContent).not.toContain('beat last time');
  });

  it('says how many targets were hit in place of the beats, and nothing when none was', async () => {
    summary = { ...finished(9, 4), targets: { hit: 7, total: 9 } };
    await open();
    const line = spanNamed('7 targets hit')!;
    expect({ variant: line.dataset.variant, tone: line.dataset.tone }).toEqual({ variant: 'body', tone: 'ink' });
    expect(host.textContent).not.toContain('beat last time');
    act(() => root.unmount());
    root = createRoot(host);
    summary = { ...finished(9, 4), targets: { hit: 0, total: 9 } };
    await open();
    expect(host.textContent).not.toContain('targets hit');
    expect(host.textContent).not.toContain('beat last time');
    act(() => root.unmount());
    root = createRoot(host);
    // No set had a target (every movement new): the beats, as before.
    summary = { ...finished(9, 4), targets: { hit: 0, total: 0 } };
    await open();
    expect(spanNamed('4 sets beat last time')).toBeDefined();
  });

  it('drops the Sets and Beat last time rows: the tally, the line and the lead say them', async () => {
    summary = finished(5, 2);
    await open();
    const rows = spans().filter((span) => span.dataset.tone === 'graphite' && span.dataset.variant === 'secondary').map((span) => span.textContent);
    expect(rows).toEqual(['5 of 9 sets · Friday, November 6 · 1:17 AM', 'Volume', 'Time', 'Best set']);
    expect(spanNamed('Sets')).toBeUndefined();
    expect(spanNamed('Beat last time')).toBeUndefined();
  });
});

describe('Session complete\'s records', () => {
  it('names each record after the beats, one stop each, and says a best set that is a record once', async () => {
    summary = {
      ...finished(9, 4),
      records: [
        { exerciseId: 'bench', name: 'Bench Press', kind: 'max', set: { weight: 185, reps: 6 } },
        { exerciseId: 'pullup', name: 'Pull-up', kind: 'reps', set: { weight: 0, reps: 14 } },
      ],
    };
    await open();
    const heading = spanNamed('2 new records')!;
    expect(spanNamed('Est. max · 222 lb')).toBeDefined();
    expect(spanNamed('From 185 lb × 6')).toBeDefined();
    expect({ variant: heading.dataset.variant, tone: heading.dataset.tone }).toEqual({ variant: 'body', tone: 'ink' });
    expect(voiceOver()).toEqual([
      'Upper A. Session complete, Friday, November 6, 1:17 AM',
      '9 of 9 sets logged',
      '4 sets beat last time',
      'New record, Bench Press, estimated max 222 pounds from 185 pounds × 6',
      'New record, Pull-up, most reps, 14 reps',
      'Volume, 12,400 pounds',
      'Time, 52 minutes',
      'Saved to History',
      'Done',
    ]);
  });

  it('says one record in the singular, keeps a best set that is not a record, and says nothing without one', async () => {
    summary = { ...finished(9, 0), records: [{ exerciseId: 'row', name: 'Barbell Row', kind: 'heaviest', set: { weight: 155, reps: 8 } }] };
    await open();
    expect(spanNamed('New record')).toBeDefined();
    // It says which record: the heaviest load here, beside a best set with a higher estimated max.
    expect(spanNamed('Heaviest · 155 lb × 8')).toBeDefined();
    expect(spanNamed('Best set')).toBeDefined();
    act(() => root.unmount());
    root = createRoot(host);
    summary = finished(9, 0);
    await open();
    expect(host.textContent).not.toContain('record');
  });
});

describe('Today after finishing', () => {
  it('only features a result that still matches the saved workout and its corrected sets', async () => {
    const done = { completed: true, completed_at: null };
    const bench = { ...done, id: 'b1', exercise_id: 'bench', weight: 185, reps: 6 };
    const pull = { ...done, id: 'p1', exercise_id: 'pullup', weight: 0, reps: 14 };
    const glass: { tones: number[]; lit: number[] }[] = [];
    summary = {
      ...finished(2, 1),
      records: [
        { exerciseId: 'bench', name: 'Bench Press', kind: 'max', set: { weight: 185, reps: 6 } },
        { exerciseId: 'pullup', name: 'Pull-up', kind: 'reps', set: { weight: 0, reps: 14 } },
      ],
    };
    const record = { id: summary.workoutId, title: 'Upper A', minutes: 52, marks: summary.marks, sets: 2, logged: [bench, pull] };
    const finishedStore = create(() => ({ summary: summary as FinishedSummary | null }));
    const history = create(() => ({ workouts: [{ id: record.id }], bests: {} }));
    const loadHistoryBests = vi.fn(async () => {});
    const fetchMovementSets = vi.fn(async (): Promise<object[] | null> => null);
    let press: { accessibilityHint: string } | undefined;
    const { FinishedCover } = loadNativeModule<{
      FinishedCover: (props: { record: typeof record; next: null; open: () => void }) => ReactNode;
    }>('components/DailyTraining.tsx', {
      'expo-router': {},
      'expo-symbols': { SymbolView: View },
      'react-native': { View, Pressable: View, useWindowDimensions: () => ({ width: 402, fontScale: 1 }) },
      'react-native-reanimated': { default: { View }, FadeIn: { duration: () => undefined } },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/finished': { recordWords, useFinishedStore: finishedStore },
      '../../modules/hyper-glass-field': { HyperPourView: View },
      '@/lib/movementHistory': { fetchMovementSets, recordsOnTheDay: () => new Map([[record.id, [summary.records[1]]]]) },
      '~/lib/history': { useHistoryStore: history, loadHistoryBests },
      '~/lib/historyShelves': { bestsOf },
      '~/lib/pourModel': pourModel,
      '~/lib/format': format,
      '~/lib/lineup': { useLineup: () => null },
      '~/lib/openTrain': {},
      '~/lib/rest': {},
      '~/theme/blanc': { useBlanc: () => ({}) },
      './BlancText': { BlancText: Text },
      './DailyPage': {
        ActionLine: ({ children, action }: { children: ReactNode; action: ReactNode }) => createElement(View, null, children, action),
        moveActions: () => ({}), Headline: Text, MainAction: Capsule,
      },
      './DayScene': {
        SceneTitle: Text,
        useObjectSize: () => 144,
        DayScene: ({ words, action, object, press: next }: Record<string, ReactNode> & { press: typeof press }) => {
          press = next;
          return createElement(View, null, words, action, object);
        },
      },
      './LiveClock': {},
      './WorkoutGlass': { Glass: (props: (typeof glass)[number]) => { glass.push(props); return null; } },
    }, { compile: true });
    const show = async (change: Partial<typeof record>) => {
      await act(async () => root.render(createElement(FinishedCover, { record: { ...record, ...change }, next: null, open: vi.fn() })));
    };
    await show({});
    expect(spanNamed('New est. max · 222 lb')).toBeDefined();
    expect(spanNamed('Bench Press')).toBeDefined();
    // Both records are lit in the block.
    expect(glass.at(-1)).toMatchObject({ tones: [0, 1], lit: [0, 1] });
    await show({ logged: [{ ...bench, weight: 175 }, pull] });
    expect(host.textContent).not.toContain('222');
    expect(spanNamed('Most reps yet · 14 reps')).toBeDefined();
    expect(glass.at(-1)).toMatchObject({ lit: [1] });
    for (const change of [{ id: 'another-day' }, { sets: 1, logged: [bench] }, { logged: [{ ...bench, reps: 5 }, { ...pull, reps: 13 }] }]) {
      await show(change);
      expect(host.textContent).not.toMatch(/New|yet/);
      expect(glass.at(-1)).toMatchObject({ lit: [] });
      expect(spanNamed('Done · ' + (change.sets ?? record.sets) + ' of 9 sets · 52 min')).toBeDefined();
      expect(host.textContent).not.toContain('View summary');
      expect(press?.accessibilityHint).toBe('Opens the workout');
    }
    // A cold launch has no just-finished result. History supplies the record.
    loadHistoryBests.mockImplementation(async () => {
      history.setState({ bests: { [record.id]: [summary.records[1]] } });
    });
    await act(async () => finishedStore.setState({ summary: null }));
    await show({ logged: [bench, { ...pull, weight: null, reps: '14', exercise: { name: 'Pull-up' } } as unknown as typeof pull] });
    expect(loadHistoryBests).toHaveBeenCalledWith(history.getState().workouts);
    expect(spanNamed('Most reps yet · 14 reps')).toBeDefined();
    expect(spanNamed('Pull-up')).toBeDefined();
    expect(glass.at(-1)).toMatchObject({ lit: [1] });
    await show({ logged: [bench, { ...pull, reps: 12 }] });
    expect(glass.at(-1)).toMatchObject({ lit: [] });

    // History on another month: read for itself, and again once the signal is back.
    fetchMovementSets.mockClear();
    await act(async () => history.setState({ workouts: [], bests: {} }));
    expect(fetchMovementSets).toHaveBeenCalledTimes(1);
    await show({});
    expect(glass.at(-1)).toMatchObject({ lit: [] });
    fetchMovementSets.mockClear().mockResolvedValue([{}]);
    await signalReturns();
    expect(glass.at(-1)).toMatchObject({ lit: [1] });
    await signalReturns();
    expect(fetchMovementSets).toHaveBeenCalledTimes(1);
  });
});

describe('Session complete\'s week count', () => {
  afterEach(() => {
    user = null;
    schedule = null;
    weekSessions = 0;
  });

  it('counts the week against the training days picked, as Today does', async () => {
    user = { id: 'user-1' };
    weekSessions = 2;
    // A four-day program trained Monday to Friday.
    schedule = { splitId: 'split-1', startDate: '2026-11-02', mode: 'fixed', weekdays: [1, 2, 3, 4, 5], anchorDay: 1 };
    summary = finished(9, 0);
    await open();
    expect(spanNamed('Saved to History · session 2 of 5 this week')).toBeTruthy();
  });

  it('counts it once the signal is back, when it could not without one', async () => {
    user = { id: 'user-1' };
    weekSessions = 2;
    weekFails = true;
    summary = finished(9, 0);
    await open();
    expect(host.textContent).not.toContain('this week');
    weekFails = false;
    await signalReturns({ reads: true });
    expect(spanNamed('Saved to History · session 2 of 4 this week')).toBeTruthy();
  });

  it('counts against the program’s days when there are no weekdays to go by', async () => {
    user = { id: 'user-1' };
    weekSessions = 2;
    summary = finished(9, 0);
    await open();
    expect(spanNamed('Saved to History · session 2 of 4 this week')).toBeTruthy();
  });
});
