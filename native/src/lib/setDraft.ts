// The numbers a set opens with. One rule for the page before a workout and
// the set card during it, so Start never changes the figures already shown.
import { getSetAutofillValues, type PreviousWorkoutSetMap } from '@/lib/setAutofill';
import type { UnsavedSet } from '@/stores/workoutSlice';

import type { SessionModel } from './sessionModel';
import { setWeightText } from './setEntry';
import { setTargetFor, type SessionTargets } from './setTargets';

export type SetDraft = { weight: string; reps: string; rpe: number | null };

/** The numbers a set was logged with, back in its fields after the save failed. */
export function unsavedDraft({ weight, reps, rpe }: UnsavedSet, bodyweight: boolean): SetDraft {
  return { weight: setWeightText(weight, bodyweight), reps: reps === null ? '' : String(reps), rpe };
}

/**
 * The set's target when it has one (src/lib/setTargets). Otherwise the shared
 * src/lib/setAutofill rule: set 1 starts from last workout's set 1, later
 * sets from the latest set logged in this workout. Numbers already saved on
 * the set always win, and those of a save that failed (`unsaved`).
 */
export function suggestedDraft(
  current: Pick<NonNullable<SessionModel['current']>, 'movement' | 'set'>,
  previous: PreviousWorkoutSetMap,
  targets: SessionTargets,
  bodyweight: boolean,
  unsaved?: UnsavedSet,
): SetDraft {
  if (unsaved?.failed) return unsavedDraft(unsaved, bodyweight);
  const autofill = getSetAutofillValues({
    exerciseId: current.movement.exerciseId,
    setNumber: current.set.set_number,
    currentExerciseSets: current.movement.sets,
    previousWorkoutSetsByExercise: previous,
  });
  const target = setTargetFor(current.set, current.movement.sets, targets);
  // RPE is never carried from last time or the set before: a carried value
  // saved as if the person rated the set, and the targets read RPE.
  const rpe = current.set.rpe;
  return {
    weight: setWeightText(current.set.weight ?? target?.weight ?? autofill?.weight, bodyweight),
    reps: current.set.reps !== null ? String(current.set.reps) : target ? String(target.reps) : (autofill?.reps ?? ''),
    rpe: rpe !== null && rpe !== undefined && Number.isFinite(rpe) ? rpe : null,
  };
}
