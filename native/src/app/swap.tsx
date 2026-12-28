import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { suggestAdds, suggestPartners } from '@/lib/addSuggestions';
import { insertPendingExercises, isPendingExerciseId, type ExerciseInsertClient } from '@/lib/customExercises';
import { getExerciseLibrary, invalidateExerciseLibrary, peekExerciseLibrary } from '@/lib/exerciseLibrary';
import { exerciseName, shownName } from '@/lib/exerciseNames';
import { programVolume } from '@/lib/muscleVolume';
import { PROGRAM_PICKER_TITLES, pickerTargetFor, type ProgramPickMode } from '@/lib/splitDraft';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/appStore';
import { useSplitEditStore } from '@/stores/splitEditStore';
import type { Exercise, SplitDay } from '@/types';
import { ExercisePicker } from '~/components/ExercisePicker';
import { ToggleRow } from '~/components/Form';
import { announce } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { editPastWorkout, useHistoryStore } from '~/lib/history';
import { changeLineup, lineupOf, programDay } from '~/lib/lineup';
import { withAdded, withSwap } from '~/lib/lineupModel';
import { addMovement, addSupersetPartner, errorMessage, swapMovement } from '~/lib/movement';
import { useSessionModel, type Movement, type SessionModel } from '~/lib/session';
import { programExerciseIds, sessionMovementSets, weekFitFor } from '~/lib/weekFit';

type PickMode = 'swap' | 'add' | 'superset';

/** `done`: what VoiceOver hears once the pick saves and the sheet closes. */
const COPY: Record<PickMode, { title: string; verb: string; done: string; failed: string; fallback: string }> = {
  swap: { title: 'Swap for this workout', verb: 'Swap to', done: 'Swapped to', failed: 'Not swapped', fallback: 'Could not swap the exercise. Try again.' },
  add: { title: 'Add a movement', verb: 'Add', done: 'Added', failed: 'Not added', fallback: 'Could not add the exercise. Try again.' },
  superset: { title: 'Add a superset', verb: 'Pair with', done: 'Paired with', failed: 'Not added', fallback: 'Could not add the superset. Try again.' },
};

/** Adds the pick to the program day too; resolves to whether it saved. */
async function keepInProgram(splitDayId: string, exercise: Exercise): Promise<boolean> {
  try {
    await useAppStore.getState().addExerciseToProgramDay(splitDayId, exercise.id);
    return true;
  } catch {
    return false;
  }
}

/**
 * Saves an exercise typed in by hand to the shared library before adding it to
 * a workout, reusing an existing row when the name already exists.
 */
async function ensureLibraryExercise(exercise: Exercise): Promise<Exercise> {
  if (!isPendingExerciseId(exercise.id)) return exercise;
  const ids = await insertPendingExercises([exercise], {
    client: supabase as unknown as ExerciseInsertClient,
    loadLibrary: () => getExerciseLibrary({ force: true }),
  });
  invalidateExerciseLibrary();
  const id = ids.get(exercise.id);
  if (!id) throw new Error(`Could not create exercise: ${exercise.name}`);
  return { ...exercise, id };
}

/**
 * Adds the pick to the live workout, pairs it with the movement as a
 * superset, or swaps the movement for it; rejects when the save fails.
 * Resolves to the exercise as the library holds it (one typed in by hand has
 * its saved id by then). Out here because the React Compiler can't yet
 * compile a component whose own code branches inside a try.
 */
async function pickInWorkout(session: SessionModel, mode: PickMode, movement: Movement | null, exercise: Exercise): Promise<Exercise> {
  const ready = await ensureLibraryExercise(exercise);
  if (mode === 'add') {
    await addMovement(session.workoutId, ready);
  } else if (movement && mode === 'superset') {
    await addSupersetPartner(session.workoutId, movement.exerciseId, ready);
  } else if (movement) {
    await swapMovement(session.workoutId, movement.exerciseId, ready, session.current?.movement.exerciseId === movement.exerciseId);
  }
  return ready;
}

/**
 * Picks an exercise to swap a movement for this workout only, to add to the
 * live workout (a planned session's program stays the same), or to pair with
 * a movement as a superset. Leaves out
 * exercises already in the workout; a swap opens on the movement's muscle,
 * and an add or a superset on what fits the session and the week.
 * With a past workout (`workout`), it adds a movement or a superset to that
 * workout instead, as History does.
 */
export default function PickExerciseSheet() {
  const params = useLocalSearchParams<{ id?: string; mode?: string; workout?: string; program?: string; day?: string; from?: string; lineup?: string }>();
  if (params.program && params.day) {
    const mode: ProgramPickMode = params.program === 'swap' || params.program === 'superset' ? params.program : 'add';
    return <ProgramPick mode={mode} dayId={params.day} exerciseId={params.id} />;
  }
  if (params.lineup) return <LineupPick dayId={params.lineup} exerciseId={params.mode === 'add' ? undefined : params.id} />;
  return <WorkoutPick params={params} />;
}

/** Saves an exercise typed in by hand, then makes the change to the day; the reason it failed, or null. */
async function pickForLineup(day: SplitDay, exerciseId: string | undefined, exercise: Exercise): Promise<unknown> {
  try {
    const ready = await ensureLibraryExercise(exercise);
    changeLineup(day, (items) => (exerciseId ? withSwap(items, day, exerciseId, ready) : withAdded(items, ready)), ready);
    return null;
  } catch (error) {
    return error ?? new Error('Try again.');
  }
}

/**
 * A swap or an addition to a day before it starts, for that workout only. It
 * is kept on this phone and saved with the workout when it starts.
 */
function LineupPick({ dayId, exerciseId }: { dayId: string; exerciseId?: string }) {
  const copy = COPY[exerciseId ? 'swap' : 'add'];
  // Read once: the list must not change under the finger as the pick lands.
  const [target] = useState(() => {
    const day = programDay(dayId);
    if (!day) return null;
    const { movements } = lineupOf(day);
    const movement = movements.find((entry) => entry.exerciseId === exerciseId) ?? null;
    const exclude = new Set(movements.map((entry) => entry.exerciseId));
    for (const entry of movements) {
      if (entry !== movement && entry.substitutesFor) exclude.add(entry.substitutesFor.exercise_id);
    }
    return { day, movement, exclude };
  });
  const [created, setCreated] = useState<Exercise[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const leave = useLeaveGuard(busy !== null, undefined, { busy: true });
  if (!target || (exerciseId && !target.movement)) return null;
  const { day, movement, exclude } = target;
  const source = movement?.sets[0]?.exercise ?? null;

  const choose = async (exercise: Exercise) => {
    if (busy) return;
    if (isPendingExerciseId(exercise.id)) {
      setCreated((current) => (current.some((entry) => entry.id === exercise.id) ? current : [exercise, ...current]));
    }
    setBusy(exercise.id);
    const failure = await pickForLineup(day, exerciseId, exercise);
    if (failure) {
      haptics.error();
      setBusy(null);
      Alert.alert(copy.failed, errorMessage(failure, copy.fallback));
      return;
    }
    haptics.success();
    announce(`${copy.done} ${exerciseName(exercise)}`);
    leave();
  };

  return (
    <ExercisePicker
      title={copy.title}
      subtitle={movement ? `Replacing ${movement.name}` : 'For this workout only'}
      initialMuscle={source?.muscle_group}
      replacing={source}
      exclude={exclude}
      extras={created}
      busyId={busy}
      onPick={(exercise) => void choose(exercise)}
    />
  );
}

function WorkoutPick({ params }: { params: { id?: string; mode?: string; workout?: string; from?: string } }) {
  const pastId = params.workout ?? null;
  const mode: PickMode = params.mode === 'add' || params.mode === 'superset' ? params.mode : pastId ? 'add' : 'swap';
  const copy = COPY[mode];
  const live = useSessionModel();
  const session = pastId ? null : live;
  const past = useHistoryStore((state) => (pastId ? state.workouts.find((entry) => entry.id === pastId) ?? null : null));
  const pastBase = past?.sets.find((set) => set.exercise_id === params.id);
  // Saving updates the workout before the picker slides away. Keep the
  // tapped row and its neighbours in place through that transition.
  const [swapping, setSwapping] = useState<{ id: string; exclude: Set<string>; movement: Movement | null } | null>(null);
  const movement = swapping?.movement ?? session?.movements.find((entry) => entry.exerciseId === params.id) ?? null;
  const baseName = movement?.name ?? shownName(pastBase?.exercise);
  const sourceMuscle = mode === 'swap' ? movement?.sets[0]?.exercise?.muscle_group : undefined;

  // Adding to a planned session: also keep the movement on its program day.
  const splitDayId = useAppStore((state) => state.currentWorkout?.split_day_id ?? null);
  const programDayId = mode === 'add' && session && !session.flexible ? splitDayId : null;
  const [keep, setKeep] = useState(false);

  // Adding to the live workout opens on what fits: worked out once as the
  // sheet opens, from the week Train kept ready, so the rows never move.
  // Without that week (a read failed or has not landed) the list is as before.
  const [lead] = useState(() => {
    const pairWith = mode === 'superset' ? movement?.sets.find((set) => set.exercise)?.exercise ?? null : null;
    if (!session || mode === 'swap' || (mode === 'superset' && !pairWith)) return null;
    const week = weekFitFor(session.workoutId);
    if (!week) return null;
    const today = sessionMovementSets(session);
    const inProgram = programExerciseIds();
    const flexible = session.flexible;
    return {
      title: mode === 'superset' ? 'Pairs well' : 'Fits today',
      pick: (offered: Exercise[]) =>
        suggestAdds({ library: offered, session: today, flexible, elsewhere: week.elsewhere, planned: week.planned, programExerciseIds: inProgram, pairWith }),
    };
  });

  const [created, setCreated] = useState<Exercise[]>([]);
  // While a pick saves, the sheet holds still: closing it then would leave the
  // save to close whatever screen is showing. After the save it steps aside.
  const leave = useLeaveGuard(swapping !== null, undefined, { busy: true });

  const inWorkout = useMemo(
    () => new Set(past ? past.sets.map((set) => set.exercise_id) : session?.movements.map((entry) => entry.exerciseId)),
    [past, session?.movements],
  );

  const rememberCustom = (exercise: Exercise) => {
    if (isPendingExerciseId(exercise.id)) {
      setCreated((current) => (current.some((entry) => entry.id === exercise.id) ? current : [exercise, ...current]));
    }
  };

  const choosePast = async (exercise: Exercise) => {
    if (!past || swapping || (mode === 'superset' && !params.id)) return;
    rememberCustom(exercise);
    setSwapping({ id: exercise.id, exclude: inWorkout, movement });
    const store = useAppStore.getState();
    const saved = await editPastWorkout(past.id, async () => {
      const ready = await ensureLibraryExercise(exercise);
      if (mode === 'superset' && params.id) {
        await store.addSupersetToWorkout(past.id, params.id, ready);
      } else {
        const added = await store.addExerciseToWorkout(past.id, ready);
        if (!added) throw new Error('Could not add that exercise.');
      }
    });
    if (saved) {
      haptics.success();
      announce(`${copy.done} ${exerciseName(exercise)}`);
      leave();
    } else {
      haptics.error();
      setSwapping(null);
      Alert.alert(copy.failed, copy.fallback);
    }
  };

  const choose = async (exercise: Exercise) => {
    if (pastId) return choosePast(exercise);
    if (!session || swapping || (mode !== 'add' && !movement)) return;
    rememberCustom(exercise);
    setSwapping({ id: exercise.id, exclude: inWorkout, movement });
    // Back to the workout, past the movement sheet a swap or superset opened
    // from (a swipe on Train's row opens this sheet straight from Train).
    const exitTo = mode === 'add' || params.from === 'train' ? 'back' : 'dismiss';
    const picked = await pickInWorkout(session, mode, movement, exercise).then(
      (ready) => ({ ready, failure: null }),
      (error: unknown) => ({ ready: null, failure: error ?? new Error(copy.fallback) }),
    );
    if (!picked.ready) {
      haptics.error();
      setSwapping(null);
      Alert.alert(copy.failed, errorMessage(picked.failure, copy.fallback));
      return;
    }
    // In this workout now; the program day is a second save that can fail alone.
    // It takes the saved exercise: one typed in by hand has no library id until then.
    const kept = keep && programDayId ? await keepInProgram(programDayId, picked.ready) : null;
    if (kept === false) {
      haptics.error();
      Alert.alert(`${exerciseName(exercise)} added to this workout only`, `Couldn't add it to ${session.dayName}. You can add it in Program.`);
    } else {
      haptics.success();
      announce(`${copy.done} ${exerciseName(exercise)}${kept ? `, and to ${session.dayName}` : ''}`);
    }
    leave(exitTo === 'dismiss' ? () => router.dismiss(2) : undefined);
  };

  return (
    <ExercisePicker
      title={copy.title}
      subtitle={
        baseName && mode !== 'add'
          ? mode === 'swap' ? `Replacing ${baseName}` : `With ${baseName}`
          : programDayId ? (keep ? `This workout and ${session?.dayName ?? 'your program'}` : 'For this workout only') : null
      }
      initialMuscle={sourceMuscle}
      replacing={mode === 'swap' ? movement?.sets[0]?.exercise ?? null : null}
      lead={lead}
      exclude={swapping?.exclude ?? inWorkout}
      extras={created}
      busyId={swapping?.id ?? null}
      onPick={(exercise) => void choose(exercise)}
      accessory={
        programDayId && session ? (
          <ToggleRow
            list
            label={`Keep in ${session.dayName}`}
            detail="Add it to your program for next time too"
            value={keep}
            disabled={swapping !== null}
            onChange={setKeep}
          />
        ) : null
      }
    />
  );
}

/**
 * The program editor's picker: add several exercises to a day at once, or
 * swap one, or pair one as a superset. Exercises typed in by hand are kept in
 * the draft and join the library when the program saves.
 */
function ProgramPick({ mode, dayId, exerciseId }: { mode: ProgramPickMode; dayId: string; exerciseId?: string }) {
  // Read once: the day's exclusions must not change while picking.
  const [target] = useState(() => {
    const draft = useSplitEditStore.getState().draft;
    return draft ? { ...pickerTargetFor(draft, dayId, mode, exerciseId), splitId: draft.id } : null;
  });
  const source = useSplitEditStore((state) =>
    exerciseId ? state.draft?.days.find((day) => day.id === dayId)?.exercises.find((entry) => entry.id === exerciseId) ?? null : null,
  );
  // A superset opens on what alternates well with the movement, as on a live
  // workout. Worked out once, so the rows never move.
  const [lead] = useState(() => {
    const draft = useSplitEditStore.getState().draft;
    const day = draft?.days.find((entry) => entry.id === dayId);
    if (mode !== 'superset' || !draft || !day || !source) return null;
    const week = programVolume(draft);
    const programExerciseIds = new Set(draft.days.flatMap((entry) => entry.exercises.map((row) => row.exercise_id)));
    return {
      title: 'Pairs well',
      pick: (offered: Exercise[]) =>
        suggestPartners({ library: offered, pairWith: source.exercise, day: day.exercises.map((entry) => entry.exercise), week, programExerciseIds }),
    };
  });
  const [picked, setPicked] = useState<Exercise[]>([]);
  const [created, setCreated] = useState<Exercise[]>([]);
  // One pick closes the sheet once; ticked picks are kept from a stray swipe down.
  const done = useRef(false);
  const leave = useLeaveGuard(picked.length > 0, { title: 'Discard your picks?' });
  const exclude = useMemo(() => new Set(target?.excludeExerciseIds ?? []), [target]);
  const selected = useMemo(() => new Set(picked.map((exercise) => exercise.id)), [picked]);
  const extras = useMemo(() => [...created, ...(target?.extraExercises ?? [])], [created, target]);
  if (!target) return null;

  const apply = (exercises: Exercise[]) => {
    const store = useSplitEditStore.getState();
    const day = store.draft?.id === target.splitId && store.draft.days.find((entry) => entry.id === dayId);
    if (day && exercises.every((exercise) => !day.exercises.some((entry) => entry.exercise_id === exercise.id))) {
      if (mode === 'add') store.addExercises(dayId, exercises);
      else if (exerciseId && mode === 'swap') store.swapExercise(dayId, exerciseId, exercises[0]);
      else if (exerciseId) store.addSupersetExercise(dayId, exerciseId, exercises[0]);
      const changed = useSplitEditStore.getState().draft?.days.find((entry) => entry.id === dayId);
      if (changed && changed !== day && exercises.every((exercise) => changed.exercises.some((entry) => entry.exercise_id === exercise.id))) {
        done.current = true;
        haptics.success();
        if (mode === 'add') leave();
        else router.back();
        return;
      }
    }
    haptics.error();
    Alert.alert(COPY[mode].failed, 'Open the program day again and retry your change.');
  };

  const pick = (exercise: Exercise) => {
    if (mode === 'add') {
      if (isPendingExerciseId(exercise.id) && !extras.some((entry) => entry.id === exercise.id)) {
        // A new custom exercise: keep it listed so its tick shows.
        setCreated((current) => [exercise, ...current]);
      }
      setPicked((current) => (current.some((entry) => entry.id === exercise.id) ? current.filter((entry) => entry.id !== exercise.id) : [...current, exercise]));
      return;
    }
    if (!exerciseId || done.current) return;
    apply([exercise]);
  };

  const add = () => {
    if (picked.length === 0 || done.current) return;
    // One ticked and then edited here goes in as it is now.
    const library = peekExerciseLibrary() ?? [];
    apply(picked.map((exercise) => library.find((entry) => entry.id === exercise.id) ?? exercise));
  };

  return (
    <ExercisePicker
      title={PROGRAM_PICKER_TITLES[mode]}
      subtitle={source ? (mode === 'swap' ? `Replacing ${exerciseName(source.exercise)}` : `With ${exerciseName(source.exercise)}`) : null}
      initialMuscle={target.initialMuscleGroup}
      replacing={mode === 'swap' ? source?.exercise ?? null : null}
      lead={lead}
      exclude={exclude}
      extras={extras}
      selected={mode === 'add' ? selected : undefined}
      onPick={pick}
      action={
        mode === 'add' && picked.length > 0
          ? { title: `Add ${picked.length}`, accessibilityLabel: `Add ${picked.length} ${picked.length === 1 ? 'exercise' : 'exercises'}`, onPress: add }
          : null
      }
    />
  );
}
