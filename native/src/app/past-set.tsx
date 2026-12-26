import { adaptive } from '~/lib/adaptive';
import { screenReaderRunning } from '~/lib/accessibility';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Keyboard, ScrollView, View } from 'react-native';

import { buildPastSetUpdate, withPastSet } from '@/lib/historyMonth';
import { useAppStore } from '@/stores/appStore';
import type { WorkoutSet } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Chip } from '~/components/Chip';
import { FigureInput } from '~/components/FigureInput';
import type { TextField } from '~/components/Form';
import { SheetHeader } from '~/components/SheetHeader';
import { announce, useAnnounce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { editPastWorkout, useHistoryStore } from '~/lib/history';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { chooseRpe, effortChip, isBodyweight, setNumbers, setWeightText, useEffortScaleStore } from '~/lib/setEntry';
import { space, useBlanc } from '~/theme/blanc';

/** Text VoiceOver skips: the fields are named "Weight in pounds" and "Reps", and the × is read as part of neither. */
const spokenByField = { accessibilityElementsHidden: true, importantForAccessibility: 'no' as const };

/**
 * Adds or corrects one set of a past workout. Clearing an existing set's
 * weight or reps leaves it unlogged. A new set is only created on Save.
 */
export default function PastSetSheet() {
  const c = useBlanc();
  const large = useLargeText();
  const params = useLocalSearchParams<{ workout: string; set?: string; exercise?: string; number?: string }>();
  const workout = useHistoryStore((state) => state.workouts.find((entry) => entry.id === params.workout) ?? null);
  const set = workout?.sets.find((entry) => entry.id === params.set) ?? null;
  const adding = !params.set && Boolean(params.exercise);
  const movement = adding ? workout?.sets.find((entry) => entry.exercise_id === params.exercise) : set;
  const bodyweight = isBodyweight(movement?.exercise);
  // Offer the last logged figures for this movement. Effort is per set.
  const [initial] = useState(() => {
    const source = adding
      ? workout?.sets.filter((entry) => entry.exercise_id === params.exercise && entry.completed).sort((a, b) => b.set_number - a.set_number)[0]
      : set;
    return { weight: setWeightText(source?.weight, bodyweight), reps: String(source?.reps ?? ''), rpe: set?.rpe ?? null };
  });
  const [weight, setWeight] = useState(initial.weight);
  const [reps, setReps] = useState(initial.reps);
  const [rpe, setRpe] = useState(initial.rpe);
  // The save or the subsequent refresh can lose its reply. Keep the same
  // identity even if History hasn't seen the new row yet.
  const [additionId] = useState(() => adding ? crypto.randomUUID() : undefined);
  const created = useRef<WorkoutSet | null>(null);
  const savingNow = useRef(false);
  const effortScale = useEffortScaleStore((state) => state.scale);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const weightField = useRef<TextField>(null);
  const repsField = useRef<TextField>(null);
  const selectedOnce = useRef(false);
  const startWithReps = bodyweight && !initial.weight;
  const number = params.number ?? String(set?.set_number ?? '');
  const name = movement?.exercise?.name ?? 'Set';

  // Typed corrections hold the sheet: closing asks before they go.
  const dirty = weight.trim() !== initial.weight || reps.trim() !== initial.reps || rpe !== initial.rpe;
  const leave = useLeaveGuard(dirty || saving, { title: adding ? 'Discard this set?' : 'Discard this correction?' }, { busy: saving });
  useAnnounce(failed && 'Not saved. Your numbers are kept; try again.');

  const { weight: weightValue, reps: repsValue, issue } = setNumbers(weight, reps, bodyweight);
  const incomplete = weightValue === null || repsValue === null;
  const disabled = Boolean(issue) || (!set?.completed && incomplete);
  // Name the consequence on the action itself. Inserting a warning above
  // it would move the field as soon as the person clears a number.
  const action = failed ? 'Retry' : set && !set.completed ? 'Log set' : set?.completed && incomplete ? 'Mark as not logged' : 'Save';
  const save = async () => {
    if (!workout || !movement || savingNow.current || disabled) return;
    savingNow.current = true;
    Keyboard.dismiss();
    setSaving(true);
    setFailed(false);
    const values = { weight: weightValue, reps: repsValue === null ? null : Math.round(repsValue), rpe };
    const ok = await editPastWorkout(workout.id, async () => {
      // A logged set takes its time from the workout as it is when the save runs.
      const latest = useHistoryStore.getState().workouts.find((entry) => entry.id === workout.id) ?? workout;
      const existing = set ?? created.current ?? latest.sets.find((row) => row.id === additionId) ?? null;
      const log = buildPastSetUpdate(existing, values, latest);
      if (existing) {
        await useAppStore.getState().updateSet(existing.id, log);
        return withPastSet(existing, log);
      }
      created.current = await useAppStore.getState().addSetToWorkout(workout.id, movement.exercise_id, log, additionId);
      if (!created.current) throw new Error('Could not add that set.');
      // A simultaneous + may have created a blank row. A recovered save may
      // also have the figures from before the person edited them for Retry.
      const saved = created.current;
      const corrected = saved.id === additionId && (saved.weight !== log.weight || saved.reps !== log.reps || saved.rpe !== log.rpe);
      if (log.completed && (!saved.completed || corrected)) await useAppStore.getState().updateSet(saved.id, log);
      return withPastSet(saved, log);
    });
    if (ok) {
      haptics.success();
      announce(`Set ${number} saved`);
      leave();
    } else {
      savingNow.current = false;
      haptics.error();
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <ScrollView showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets>
      <SheetHeader title={name} subtitle={adding ? `Add set ${number}` : `Set ${number}`} accessibilityLabel={`${name}, ${adding ? 'add ' : ''}set ${number}`} />

      {movement ? (
        <View style={{ paddingHorizontal: space.inset, paddingTop: 18 }}>
          {/* At the accessibility text sizes the reps go under the weight when both do not fit. */}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, ...(large ? { flexWrap: 'wrap' } : null) }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
              <FigureInput
                ref={weightField}
                value={weight}
                fontSize={56}
                onChangeText={setWeight}
                keyboardType="decimal-pad"
                autoFocus={!startWithReps}
                selectTextOnFocus
                // iOS skips selectTextOnFocus for a field focused as the sheet
                // opens, and typed digits then landed after the old weight
                // (found in milestone 5). Selecting it once it has focus makes
                // the first digit replace the number.
                onFocus={() => {
                  if (startWithReps || selectedOnce.current) return;
                  selectedOnce.current = true;
                  if (!adaptive || screenReaderRunning()) requestAnimationFrame(() => weightField.current?.setSelection(0, weight.length));
                }}
                editable={!saving}
                maxLength={6}
                // Next goes on to the reps, as on the live set card.
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => repsField.current?.focus()}
                accessibilityLabel={bodyweight ? 'Added weight in pounds, optional' : 'Weight in pounds'}
              />
              <BlancText variant="secondary" tone="graphite" {...spokenByField}>
                {bodyweight ? 'lb added' : 'lb'}
              </BlancText>
            </View>
            <BlancText variant="figure" size={26} tone="graphite" style={{ marginBottom: 10 }} {...spokenByField}>
              ×
            </BlancText>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
              <FigureInput
                ref={repsField}
                value={reps}
                fontSize={56}
                onChangeText={setReps}
                keyboardType="number-pad"
                selectTextOnFocus
                autoFocus={startWithReps}
                onFocus={() => {
                  if (!startWithReps || selectedOnce.current) return;
                  selectedOnce.current = true;
                  if (!adaptive || screenReaderRunning()) requestAnimationFrame(() => repsField.current?.setSelection(0, reps.length));
                }}
                editable={!saving}
                maxLength={4}
                accessibilityLabel="Reps"
              />
              <BlancText variant="secondary" tone="graphite" {...spokenByField}>
                reps
              </BlancText>
            </View>
          </View>

          <Chip
            {...effortChip(rpe, effortScale)}
            disabled={saving}
            haptic={false}
            onPress={() => {
              Keyboard.dismiss();
              chooseRpe(setRpe);
            }}
            style={{ alignSelf: 'flex-start', marginTop: 14 }}
          />

          {issue || failed ? (
            <BlancText variant="footnote" tone="live" style={{ marginTop: 12 }} accessibilityRole="alert">
              {issue ?? 'Not saved. Your numbers are kept. Try again.'}
            </BlancText>
          ) : null}

          <View style={{ marginTop: 20 }}>
            <Capsule title={action} size="large" fill busy={saving} disabled={disabled} onPress={() => void save()} />
          </View>
        </View>
      ) : (
        <BlancText variant="secondary" tone="graphite" style={{ margin: 24 }}>
          This set is no longer in the workout.
        </BlancText>
      )}
    </ScrollView>
  );
}
