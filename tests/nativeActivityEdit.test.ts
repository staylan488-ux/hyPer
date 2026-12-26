// @vitest-environment happy-dom
import * as dates from 'date-fns';
import { act, createElement, Fragment, type PropsWithChildren, type ReactNode } from 'react';
import { testPage } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as activitySessions from '@/lib/activitySessions';
import * as types from '@/types';
import type { ActivitySession, ActivitySessionInput } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

// The activity sheet (native/src/app/activity.tsx). Its form holds whole
// minutes and HH:mm, so an edit must keep the stored times it did not touch.

const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};

type FieldProps = { value: string; onChangeText: (text: string) => void; selectTextOnFocus?: boolean; invalid?: boolean };
type PickerProps = { value: Date; max?: Date; onChange: (value: Date) => void };
let fields: Record<string, FieldProps>;
let pickers: Record<string, PickerProps>;
let saveButton: { onPress: () => void; disabled?: boolean };
let params: { id?: string; day?: string };
const saveActivity = vi.fn<(editing: ActivitySession | null, input: ActivitySessionInput, newId?: string) => Promise<boolean>>(async () => true);

// A GPS run: 27:34 of running inside 29:03 on the clock (a pause), started at 14:05:17.
const run = {
  id: 'run-1', user_id: 'user-1', activity_type: 'run', custom_type: null, title: null, date: '2026-11-02',
  started_at: '2026-11-02T14:05:17.400Z', ended_at: '2026-11-02T14:34:20.400Z', duration_seconds: 1654,
  source: 'gps', notes: null, distance_m: 5000,
} as ActivitySession;

const root = testPage();

async function open() {
  const { default: ActivitySheet } = loadNativeModule<{ default: () => ReactNode }>('app/activity.tsx', {
    'date-fns': dates,
    'expo-router': { router: { back: noop }, useLocalSearchParams: () => params },
    'react-native': {
      ActionSheetIOS: { showActionSheetWithOptions: noop },
      Pressable: ({ children }: { children: ReactNode | ((state: { pressed: boolean }) => ReactNode) }) =>
        createElement(Fragment, null, typeof children === 'function' ? children({ pressed: false }) : children),
      View: Wrap,
    },
    'react-native-keyboard-controller': { KeyboardAwareScrollView: Wrap },
    '@/lib/activitySessions': activitySessions,
    '@/types': types,
    '~/components/BlancText': { BlancText: Wrap },
    '~/components/Capsule': {
      Capsule: (props: { title: string; onPress: () => void }) => {
        if (props.title === 'Save') saveButton = props;
        return null;
      },
    },
    '~/components/Form': {
      FieldRow: (props: FieldProps & { label: string }) => {
        fields[props.label] = props;
        return null;
      },
      FormNote: Wrap,
      MenuRow: Empty,
      ToggleRow: Empty,
      PickerRow: (props: PickerProps & { label: string }) => {
        pickers[props.label] = props;
        return null;
      },
    },
    '~/components/Label': { Label: Wrap },
    '~/components/Row': { Hairline: Empty, Row: Empty },
    '~/components/SheetHeader': { SheetHeader: Empty },
    '~/lib/accountData': { useCurrentDayKey: () => dates.format(new Date(), 'yyyy-MM-dd') },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics: { tap: noop, select: noop, success: noop, error: noop } },
    '~/lib/history': {
      confirmDeleteActivity: async () => false,
      saveActivity,
      useHistoryStore: create(() => ({ activities: [run] })),
    },
    '~/lib/leaveGuard': { useLeaveGuard: () => (run: () => void = noop) => run() },
    '~/theme/blanc': { space: { section: 28 }, useBlanc: () => ({}) },
  });
  await act(async () => { root.render(createElement(ActivitySheet)); });
}

const save = async () => {
  await act(async () => { saveButton.onPress(); });
  expect(saveActivity).toHaveBeenCalledTimes(1);
  return saveActivity.mock.calls[0][1];
};

beforeEach(() => {
  fields = {};
  pickers = {};
  params = { id: 'run-1' };
  saveActivity.mockClear();
  root.mount();
});

afterEach(root.unmount);

describe('editing an activity', () => {
  it('reuses the new activity through a lost reply and gives a separate entry a fresh identity', async () => {
    params = {};
    saveActivity.mockResolvedValueOnce(false);
    await open();
    await save();
    const id = saveActivity.mock.calls[0][2];
    expect(id).toBeTruthy();
    await act(async () => fields.Title.onChangeText('Morning ride'));
    await act(async () => saveButton.onPress());
    expect(saveActivity.mock.calls[1]).toEqual([null, expect.objectContaining({ title: 'Morning ride' }), id]);
    await open();
    await act(async () => saveButton.onPress());
    expect(saveActivity.mock.calls[2][2]).toBeTruthy();
    expect(saveActivity.mock.calls[2][2]).not.toBe(id);
  });

  it('keeps a run’s start, end and duration to the second when only its title changes', async () => {
    await open();
    expect(fields.Duration.value).toBe('28');
    await act(async () => { fields.Title.onChangeText('Tempo'); });

    const input = await save();
    expect(input).toMatchObject({
      title: 'Tempo',
      started_at: run.started_at,
      ended_at: run.ended_at,
      duration_seconds: 1654,
    });
  });

  it('keeps the start’s seconds when only the duration changes, and ends the run from there', async () => {
    await open();
    expect(fields.Duration.selectTextOnFocus).toBe(true);
    await act(async () => { fields.Duration.onChangeText('30'); });

    const input = await save();
    expect(input).toMatchObject({ started_at: run.started_at, duration_seconds: 1800, ended_at: '2026-11-02T14:35:17.400Z' });
  });

  it.each(['0', '4535', '35.5', '1:30', '-20'])('catches %s before it becomes a different duration and allows clearing it', async (value) => {
    await open();
    await act(async () => { fields.Duration.onChangeText(value); });
    expect(fields.Duration.invalid).toBe(true);
    expect(saveButton.disabled).toBe(true);
    await act(async () => { saveButton.onPress(); });
    expect(saveActivity).not.toHaveBeenCalled();
    await act(async () => { fields.Duration.onChangeText(''); });
    expect(saveButton.disabled).toBe(false);
    expect((await save()).duration_seconds).toBeNull();
  });

  it('keeps the duration to the second when the run moves to another day', async () => {
    await open();
    await act(async () => { pickers.Date.onChange(new Date(2026, 10, 1)); });

    const input = await save();
    expect(input.date).toBe('2026-11-01');
    expect(input.duration_seconds).toBe(1654);
    expect(new Date(input.ended_at!).getTime() - new Date(input.started_at!).getTime()).toBe(1654 * 1000);
    expect(dates.format(new Date(input.started_at!), 'yyyy-MM-dd')).toBe('2026-11-01');
  });
});

describe('adding an activity', () => {
  it('starts a future day from History on today, where the date picker ends', async () => {
    params = { day: '2999-01-01' };
    await open();
    const today = dates.format(new Date(), 'yyyy-MM-dd');
    expect(dates.format(pickers.Date.value, 'yyyy-MM-dd')).toBe(today);
    expect(pickers.Date.value.getTime()).toBeLessThanOrEqual(pickers.Date.max!.getTime());

    await act(async () => { fields.Duration.onChangeText('45'); });
    expect((await save()).date).toBe(today);
  });

  it('starts on a past day from History as chosen', async () => {
    params = { day: '2026-10-12' };
    await open();
    expect(dates.format(pickers.Date.value, 'yyyy-MM-dd')).toBe('2026-10-12');
  });
});
