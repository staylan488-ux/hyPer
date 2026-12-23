// Pure: how a planned movement's sets and reps are written.
import { parseSetRangeNotes } from '@/lib/setRangeNotes';
import type { DraftExercise } from '@/lib/splitDraft';

import { formatTarget } from './format';

/** "3 × 8–12", "5 × 5", or "2–4 × 8–12" with a set range. */
export function targetsLine(exercise: DraftExercise): string {
  return formatTarget(exercise.target_sets, exercise.target_reps_min, exercise.target_reps_max, {
    min: exercise.target_sets_min,
    max: exercise.target_sets_max,
  });
}

/**
 * A saved program exercise or planned movement written the same way, its set
 * range read from its notes; null when it names no set count.
 */
export function planTarget(item: {
  notes?: string | null;
  target_sets?: number | null;
  target_reps_min?: number | null;
  target_reps_max?: number | null;
}): string | null {
  if (typeof item.target_sets !== 'number' || item.target_sets < 1) return null;
  const range = parseSetRangeNotes(item.notes, item.target_sets);
  // Without a range the count stays as saved (a session may hold up to 12).
  if (range.minSets === range.maxSets) return formatTarget(item.target_sets, item.target_reps_min, item.target_reps_max);
  return formatTarget(range.targetSets, item.target_reps_min, item.target_reps_max, { min: range.minSets, max: range.maxSets });
}

/** "4 × 6–8" as "4 sets of 6–8", optionally naming the reps for VoiceOver. */
export function targetWords(target: string, withReps = false) {
  return target.replace(/^(\S+)(?: sets)? × (\S+)$/, (_match, sets: string, reps: string) =>
    `${sets} ${sets === '1' ? 'set' : 'sets'} of ${reps}${withReps ? (reps === '1' ? ' rep' : ' reps') : ''}`);
}
