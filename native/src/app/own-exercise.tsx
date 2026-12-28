import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, View } from 'react-native';

import {
  detailsOf, EQUIPMENT_LABELS, equipmentLabel, EXERCISE_NAME_LIMIT, exerciseChanges, exerciseNameProblem, pastEffect, saveExerciseDetails, secondMuscles, withMainMuscle,
  type ExerciseDetails,
} from '@/lib/ownExercises';
import { MUSCLE_GROUP_LABELS, type Exercise, type MuscleGroup } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldRow, FormNote, MenuRow } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { SheetHeader } from '~/components/SheetHeader';
import { announce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { errorMessage } from '~/lib/movement';
import { hideOwnExercise, isOwnExercise, showEditedExercise, useExerciseLibrary } from '~/lib/ownExercises';
import { useBlanc } from '~/theme/blanc';

const NONE = 'none';
const muscleOption = (muscle: MuscleGroup) => ({ value: muscle as string, label: MUSCLE_GROUP_LABELS[muscle] });
const MUSCLES = (Object.keys(MUSCLE_GROUP_LABELS) as MuscleGroup[]).map(muscleOption);
const NO_CHOICE = { value: NONE, label: 'None' };

/** Saves and puts the edit on every screen; the reason it failed, or null. */
async function saveEdit(id: string, changes: Partial<ExerciseDetails>): Promise<unknown> {
  try {
    showEditedExercise(await saveExerciseDetails(id, changes));
    return null;
  } catch (error) {
    return error ?? new Error('Try again.');
  }
}

/**
 * Edits an exercise the person made: its name, the muscles its sets count
 * toward and its equipment. Hiding takes it out of the lists; workouts and
 * programs that use it keep it.
 */
export default function OwnExerciseSheet() {
  const c = useBlanc();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { library, failed, load } = useExerciseLibrary();
  const exercise = library?.find((entry) => entry.id === id && isOwnExercise(entry));
  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets>
      <SheetHeader title="Edit exercise" />
      {exercise && library ? <ExerciseForm saved={exercise} library={library} /> : library ? (
        <BlancText variant="secondary" tone="graphite" style={{ margin: 24 }}>
          This exercise isn’t in your list.
        </BlancText>
      ) : failed ? (
        <View style={{ alignItems: 'center', gap: 12, marginTop: 32 }}>
          <BlancText variant="secondary" tone="graphite">Couldn’t load this exercise.</BlancText>
          <Capsule title="Retry" variant="quiet" onPress={() => void load()} />
        </View>
      ) : <ActivityIndicator style={{ marginTop: 32 }} />}
    </ScrollView>
  );
}

function ExerciseForm({ saved, library }: { saved: Exercise; library: readonly Exercise[] }) {
  const large = useLargeText();
  // Kept as it was opened: the form must not change under the person as a read or the save lands.
  const [exercise] = useState(saved);
  const [draft, setDraft] = useState(() => detailsOf(exercise));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changes = exerciseChanges(exercise, draft);
  const changed = Object.keys(changes).length > 0;
  const problem = exerciseNameProblem(exercise, draft.name, library);
  const leave = useLeaveGuard(changed || saving, undefined, { busy: saving });
  const hidden = Boolean(exercise.retired_at);

  const edit = (next: Partial<ExerciseDetails>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...next }));
  };
  const second = [NO_CHOICE, ...secondMuscles(draft.muscle_group).map(muscleOption)];
  // One saved with other equipment keeps it among the choices.
  const known = Object.entries(EQUIPMENT_LABELS).map(([value, label]) => ({ value, label }));
  const equipment = [
    NO_CHOICE, ...known,
    ...(exercise.equipment && !known.some((option) => option.value === detailsOf(exercise).equipment) ? [{ value: exercise.equipment, label: equipmentLabel(exercise.equipment) ?? exercise.equipment }] : []),
  ];

  const save = async () => {
    if (saving || !changed || problem) return;
    Keyboard.dismiss();
    setSaving(true);
    setError(null);
    const failure = await saveEdit(exercise.id, changes);
    if (failure) {
      haptics.error();
      setError(`Not saved. ${errorMessage(failure, 'Check your connection and try again.')}`);
      setSaving(false);
      return;
    }
    haptics.success();
    announce(`${draft.name.trim()} saved`);
    leave();
  };

  const toggleHidden = async () => {
    if (saving || changed) return;
    setSaving(true);
    const done = await hideOwnExercise(exercise, !hidden);
    if (done) leave();
    else setSaving(false);
  };

  return (
    <>
      <Label style={{ marginTop: 12 }}>
        <FieldRow
          label="Name"
          wide
          grows
          autoCorrect={false}
          maxLength={EXERCISE_NAME_LIMIT}
          value={draft.name}
          invalid={problem !== null}
          editable={!saving}
          onChangeText={(name) => edit({ name })}
        />
      </Label>
      <Label style={{ marginTop: 8 }}>
        <MenuRow
          label="Main muscle"
          value={draft.muscle_group as string}
          options={MUSCLES}
          onChange={(muscle) => edit(withMainMuscle(draft, muscle as MuscleGroup))}
        />
        <Hairline />
        <MenuRow
          label="Also works"
          value={(draft.muscle_group_secondary as string | null) ?? NONE}
          options={second}
          onChange={(muscle) => edit({ muscle_group_secondary: muscle === NONE ? null : (muscle as MuscleGroup) })}
        />
        <Hairline />
        <MenuRow
          label="Equipment"
          value={draft.equipment ?? NONE}
          options={equipment}
          onChange={(value) => edit({ equipment: value === NONE ? null : value })}
        />
      </Label>
      <FormNote alert={Boolean(problem || error)}>
        {problem ?? error ?? pastEffect(changes)}
      </FormNote>
      <View style={{ marginHorizontal: 16, marginTop: 14 }}>
        <Capsule title="Save" size="large" fill busy={saving && changed} disabled={!changed || problem !== null} onPress={() => void save()} />
      </View>
      <Label style={{ marginTop: large ? 28 : 22 }}>
        <Row
          title={hidden ? 'Show in lists' : 'Hide from lists'}
          detail={hidden ? 'Offer it again when you add a movement' : 'Past workouts and programs keep it'}
          disabled={saving || changed}
          onPress={() => void toggleHidden()}
        />
      </Label>
    </>
  );
}
