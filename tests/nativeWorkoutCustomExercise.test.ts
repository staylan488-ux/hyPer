// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react';
import { testPage } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import * as addSuggestions from '@/lib/addSuggestions';
import * as customExercises from '@/lib/customExercises';
import * as muscleVolume from '@/lib/muscleVolume';
import * as splitDraft from '@/lib/splitDraft';
import type { Exercise } from '@/types';
import { loadNativeModule } from './helpers/loadNativeModule';
import { seededLibrary } from './helpers/seededLibrary';
import { silentAccessibility } from './helpers/silentAccessibility';

type PickerProps = {
  extras?: Exercise[];
  action?: { onPress: () => void };
  title: string;
  subtitle?: string | null;
  initialMuscle?: string;
  replacing?: Exercise | null;
  lead?: { title: string; pick: (offered: Exercise[]) => Array<{ exercise: Exercise; line: string }> } | null;
  busyId?: string | null;
  accessory?: ReactNode;
  onPick: (exercise: Exercise) => void;
};
type ToggleProps = { label: string; value: boolean; onChange: (value: boolean) => void };

let params: Record<string, string> = {};
const program = create(() => ({
  draft: null as splitDraft.DraftSplit | null, addExercises: vi.fn(), swapExercise: vi.fn(), addSupersetExercise: vi.fn(),
}));
const haptics = { success: vi.fn(), error: vi.fn() };
const alert = vi.fn();
let pickerProps: PickerProps | null = null;
let keptLibrary: Exercise[] | null = null;
let keepToggle: ToggleProps | null = null;
const addExerciseToProgramDay = vi.fn(async () => {});
const addMovement = vi.fn(async () => {});
const invalidateExerciseLibrary = vi.fn();
const back = vi.fn();
const inserted: Array<Omit<Exercise, 'id'>> = [];

const supabase = {
  from: (table: string) => {
    expect(table).toBe('exercises');
    return {
      insert: (rows: Array<Omit<Exercise, 'id'>>) => {
        inserted.push(...rows);
        return {
          select: async () => ({
            data: rows.map((row, index) => ({ id: `lib-custom-${index + 1}`, name: row.name })),
            error: null,
          }),
        };
      },
    };
  },
};

const { default: PickExerciseSheet } = loadNativeModule<{ default: () => ReactNode }>(
  'app/swap.tsx',
  {
    'expo-router': {
      router: { back, dismiss: vi.fn() },
      useLocalSearchParams: () => params,
    },
    'react-native': { Alert: { alert } },
    '@/lib/addSuggestions': { ...addSuggestions, suggestAdds: () => [] },
    '@/lib/customExercises': customExercises,
    '@/lib/exerciseLibrary': {
      getExerciseLibrary: async () => [],
      invalidateExerciseLibrary,
      peekExerciseLibrary: () => keptLibrary,
    },
    '@/lib/muscleVolume': muscleVolume,
    '@/lib/splitDraft': splitDraft,
    '@/lib/supabase': { supabase },
    '@/stores/appStore': { useAppStore: create(() => ({ currentWorkout: { split_day_id: 'day-1' }, addExerciseToProgramDay })) },
    '@/stores/splitEditStore': { useSplitEditStore: program },
    '~/components/ExercisePicker': {
      ExercisePicker: (props: PickerProps) => {
        pickerProps = props;
        return props.accessory ?? null;
      },
    },
    '~/components/Form': {
      ToggleRow: (props: ToggleProps) => {
        keepToggle = props;
        return null;
      },
    },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics },
    '~/lib/lineup': { changeLineup: vi.fn(), lineupOf: () => null, programDay: () => null },
    '~/lib/lineupModel': {},
    '~/lib/leaveGuard': { useLeaveGuard: () => (run: () => void = back) => run() },
    '~/lib/history': { editPastWorkout: vi.fn(), useHistoryStore: create(() => ({ workouts: [] })) },
    '~/lib/movement': {
      addMovement,
      addSupersetPartner: vi.fn(),
      errorMessage: (_error: unknown, fallback: string) => fallback,
      swapMovement: vi.fn(),
    },
    '~/lib/weekFit': { programExerciseIds: () => new Set(), sessionMovementSets: () => [], weekFitFor: () => null },
    '~/lib/session': {
      useSessionModel: () => ({
        workoutId: 'workout-1',
        dayName: 'Lower B',
        flexible: false,
        movements: [],
        current: null,
      }),
    },
  },
  { compile: true },
);

const root = testPage();

beforeEach(() => {
  params = { mode: 'add' };
  vi.clearAllMocks();
  pickerProps = null;
  keptLibrary = null;
  keepToggle = null;
  inserted.length = 0;
  addMovement.mockClear();
  addExerciseToProgramDay.mockClear();
  invalidateExerciseLibrary.mockClear();
  back.mockClear();
  root.mount();
});

afterEach(root.unmount);

describe('Workout exercise picker custom exercises', () => {
  it('saves a custom exercise to the library before adding it to a live workout', async () => {
    await act(async () => {
      root.render(createElement(PickExerciseSheet));
    });

    const pending = customExercises.customExercise('Pendulum Squat', 'quads', []);
    expect(customExercises.isPendingExerciseId(pending.id)).toBe(true);

    await act(async () => {
      pickerProps!.onPick(pending);
    });

    expect(inserted).toEqual([
      expect.objectContaining({ name: 'Pendulum Squat', muscle_group: 'quads' }),
    ]);
    expect(invalidateExerciseLibrary).toHaveBeenCalledOnce();
    expect(addMovement).toHaveBeenCalledWith(
      'workout-1',
      expect.objectContaining({ id: 'lib-custom-1', name: 'Pendulum Squat', muscle_group: 'quads' }),
    );
    expect(back).toHaveBeenCalledOnce();
    // Keep was left off: the program day is not touched.
    expect(addExerciseToProgramDay).not.toHaveBeenCalled();
  });

  it('keeps a custom exercise on the program day by its saved library id, never its pending one', async () => {
    await act(async () => {
      root.render(createElement(PickExerciseSheet));
    });
    expect(keepToggle?.label).toBe('Keep in Lower B');
    await act(async () => {
      keepToggle!.onChange(true);
    });

    const pending = customExercises.customExercise('Pendulum Squat', 'quads', []);
    await act(async () => {
      pickerProps!.onPick(pending);
    });

    expect(addMovement).toHaveBeenCalledWith('workout-1', expect.objectContaining({ id: 'lib-custom-1' }));
    expect(addExerciseToProgramDay).toHaveBeenCalledExactlyOnceWith('day-1', 'lib-custom-1');
    expect(back).toHaveBeenCalledOnce();
  });
});


describe('Program picker confirmation', () => {
  it.each(['add', 'swap', 'superset'])('keeps %s open without success when the draft is gone or unchanged', async (mode) => {
    params = { program: mode, day: 'day', id: 'source' };
    const source = customExercises.customExercise('Squat', 'quads', []);
    const exercise = { ...source, id: 'other', name: 'Split Squat' };
    const day = { id: 'day', day_name: 'Legs', day_order: 0, exercises: [{ ...splitDraft.newDraftExercise(source, 0), id: 'source' }] };
    program.setState({ draft: { id: 'p', name: 'Plan', description: null, days_per_week: 1, days: [day] } });
    await act(async () => root.render(createElement(PickExerciseSheet)));
    if (mode === 'add') await act(async () => pickerProps!.onPick(exercise));
    const submit = () => mode === 'add' ? pickerProps!.action!.onPress() : pickerProps!.onPick(exercise);
    await act(async () => submit());
    await act(async () => program.setState({ draft: null }));
    await act(async () => submit());
    expect(back).not.toHaveBeenCalled();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(2);
    expect(haptics.error).toHaveBeenCalledTimes(2);
  });

  it('adds a ticked exercise as it is after an edit made in the picker', async () => {
    params = { program: 'add', day: 'day' };
    const addExercises = vi.fn();
    program.setState({ draft: { id: 'p', name: 'Plan', description: null, days_per_week: 1, days: [{ id: 'day', day_name: 'Legs', day_order: 0, exercises: [] }] }, addExercises });
    const mine: Exercise = { ...customExercises.customExercise('Pendulum', 'quads', []), id: 'mine', user_id: 'me' };
    const shared: Exercise = { ...mine, id: 'shared', name: 'Leg Press', user_id: null };
    await act(async () => root.render(createElement(PickExerciseSheet)));
    await act(async () => pickerProps!.onPick(mine));
    await act(async () => pickerProps!.onPick(shared));
    const edited = { ...mine, name: 'Pendulum Squat', muscle_group: 'glutes' as const };
    keptLibrary = [edited];
    await act(async () => pickerProps!.action!.onPress());
    expect(addExercises).toHaveBeenCalledTimes(1);
    expect(addExercises.mock.calls[0]).toEqual(['day', [edited, shared]]);
  });
});

describe('What the program picker opens on', () => {
  const library = seededLibrary();
  const named = (name: string) => library.find((exercise) => exercise.name === name)!;
  const open = async (mode: string, id = 'source') => {
    params = { program: mode, day: 'day', id };
    const bench = { ...splitDraft.newDraftExercise(named('Flat Barbell Bench Press'), 0), id: 'source' };
    const calf = { ...splitDraft.newDraftExercise(named('Calf Raise'), 1), id: 'calf' };
    const pull = splitDraft.newDraftExercise(named('Lat Pulldown'), 0);
    program.setState({ draft: { id: 'p', name: 'Plan', description: null, days_per_week: 2, days: [
      { id: 'day', day_name: 'Push', day_order: 0, exercises: [bench, calf] },
      { id: 'other', day_name: 'Pull', day_order: 1, exercises: [pull] },
    ] } });
    await act(async () => root.render(createElement(PickExerciseSheet)));
    return pickerProps!;
  };

  it('is what pairs well with the movement for a superset, on every muscle', async () => {
    const props = await open('superset');
    expect(props.initialMuscle).toBeUndefined();
    expect(props.replacing).toBeNull();
    expect(props.lead?.title).toBe('Pairs well');
    // The other day's pulldown already gives the back its sets, so it comes last, with the person's own movement.
    expect(props.lead!.pick(library).map((row) => `${row.exercise.name} | ${row.line}`)).toEqual([
      'Lateral Raise | Side delts · none in this program yet',
      'Dumbbell Curl | Biceps · 1.5 sets a week in this program',
      'Lat Pulldown | Back · 3 sets a week in this program',
    ]);
  });

  it('stays the closest matches for a swap, named as the picker names them', async () => {
    const swap = await open('swap', 'calf');
    expect(swap.lead).toBeNull();
    expect(swap.initialMuscle).toBe('calves');
    expect(swap.replacing?.name).toBe('Calf Raise');
    expect(swap.subtitle).toBe('Replacing Standing Machine Calf Raise');
  });

  it('stays the plain list for an add', async () => {
    const add = await open('add');
    expect(add.lead).toBeNull();
    expect(add.initialMuscle).toBeUndefined();
  });
});
