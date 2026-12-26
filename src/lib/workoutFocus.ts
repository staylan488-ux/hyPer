import type { WorkoutSet } from '@/types';

/** Resolve the next real row, respecting paired A/B rounds and display order. */
export function nextWorkoutSet(
  sets: WorkoutSet[],
  exerciseOrder: string[],
  loggedSet?: WorkoutSet,
  partner?: { role: 'A' | 'B'; partnerExerciseId: string },
  pairings?: ReadonlyMap<string, { role: 'A' | 'B'; partnerExerciseId: string }>,
): WorkoutSet | undefined {
  const unfinished = sets.filter((set) => !set.completed && set.id !== loggedSet?.id).sort((a, b) => a.set_number - b.set_number);
  if (loggedSet && partner) {
    const paired = unfinished.find((set) =>
      set.exercise_id === partner.partnerExerciseId &&
      set.set_number === loggedSet.set_number + (partner.role === 'B' ? 1 : 0));
    if (paired) return paired;
  }
  if (loggedSet) {
    const sameMovement = unfinished.find((set) => set.exercise_id === loggedSet.exercise_id);
    if (sameMovement) return sameMovement;
  }
  const eligible = unfinished.filter((set) => {
    const flow = pairings?.get(set.exercise_id);
    if (!flow) return true;
    const precedingRound = flow.role === 'B' ? set.set_number : set.set_number - 1;
    return !unfinished.some((candidate) => candidate.exercise_id === flow.partnerExerciseId && candidate.set_number === precedingRound);
  });
  return [...eligible].sort((a, b) => {
    const rank = (id: string) => {
      const index = exerciseOrder.indexOf(id);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    return rank(a.exercise_id) - rank(b.exercise_id) || a.set_number - b.set_number;
  })[0];
}
