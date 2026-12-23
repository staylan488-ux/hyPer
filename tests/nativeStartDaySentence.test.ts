// @vitest-environment happy-dom
import { act, createElement, type PropsWithChildren, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import * as lineup from '../native/src/lib/lineupModel';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('makes identical names independent and keeps equipment in the pre-workout sentence when needed', async () => {
  const Wrap = ({ children }: PropsWithChildren) => createElement('div', null, children);
  const Empty = () => null;
  const movements = ['Press', 'Row (Cable)', 'Row (Barbell)', 'Curl', 'Curl'].map((name, index) => ({ name, exerciseId: String(index), sets: [{}] }));
  const session = { movements, current: { movement: movements[0], set: {} } };
  const { StartDay } = loadNativeModule<{ StartDay: (props: { day: object }) => ReactNode }>('components/StartDay.tsx', {
    '@expo/ui/swift-ui': {}, '@expo/ui/swift-ui/modifiers': {}, 'expo-router': {}, 'expo-symbols': {},
    'react-native': { View: Wrap, Text: Wrap, Pressable: Wrap }, 'react-native-reanimated': { default: { View: Wrap }, LinearTransition: { duration: Empty } },
    '@/lib/movementOrder': {}, '@/lib/setTargets': {}, '~/lib/accessibility': silentAccessibility, '~/lib/choices': {}, '~/lib/haptics': {},
    '~/lib/lineup': { useLineup: () => ({ session }) }, '~/lib/lineupModel': lineup, '~/lib/motion': {},
    '~/lib/session': { useStartSession: () => ({}), useUpcomingTraining: () => ({ read: [] }) },
    '~/lib/setDraft': { suggestedDraft: () => ({}) }, '~/lib/setEntry': { useEffortScaleStore: Empty, isBodyweight: Empty },
    '~/lib/setTargets': { sessionTargets: Empty, setTargetFor: Empty, firstTimeHint: Empty },
    '~/lib/workoutBar': {}, '~/theme/blanc': { useBlanc: () => ({}) }, './BlancText': { BlancText: Wrap },
    './DailyTraining': {}, './DailyPage': { DisclosureTitle: Empty, MainAction: Empty, Rule: Empty, TextAction: Empty },
    './DragList': {}, './RunRow': { repRange: Empty }, './WorkoutStage': {},
  }, { compile: true });
  const host = document.createElement('div'), root = createRoot(host);
  const errors = vi.spyOn(console, 'error');
  try {
    await act(async () => root.render(createElement(StartDay, { day: { id: 'day' } })));
    expect(host.textContent?.replaceAll('\u00a0', ' ')).toContain('Then Row (Cable), Row (Barbell), Curl and Curl.');
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
  } finally {
    act(() => root.unmount());
    errors.mockRestore();
  }
});
