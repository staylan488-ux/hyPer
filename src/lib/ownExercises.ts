/**
 * Changing the exercises a person made: name, muscles, equipment, and whether
 * the lists offer it. Hiding is the only way to take one away. Its sets,
 * programs and saved workout plans keep pointing at it, so nothing in the
 * past loses its name or its place in the weekly counts.
 */
import { normalizeExerciseName } from '@/lib/customExercises';
import { exerciseName, gearName } from '@/lib/exerciseNames';
import { muscleLabel, volumeMuscle } from '@/lib/muscleVolume';
import { supabase } from '@/lib/supabase';
import { MUSCLE_GROUP_LABELS, type Exercise, type MuscleGroup } from '@/types';

/** As for a new one typed into the picker. */
export const EXERCISE_NAME_LIMIT = 80;

export type ExerciseDetails = Pick<Exercise, 'name' | 'muscle_group' | 'muscle_group_secondary' | 'equipment'>;

/** Equipment as the shared library spells it: swaps, warm-ups and plate maths read these words. */
export const EQUIPMENT_LABELS: Readonly<Record<string, string>> = {
  barbell: 'Barbell',
  dumbbells: 'Dumbbells',
  cable: 'Cable',
  machine: 'Machine',
  'smith machine': 'Smith machine',
  kettlebell: 'Kettlebell',
  bodyweight: 'Bodyweight',
};

const equipmentKey = (equipment: string) => Object.keys(EQUIPMENT_LABELS).find((key) => gearName(key) === gearName(equipment));

export function equipmentLabel(equipment: string | null | undefined): string | null {
  if (!equipment?.trim()) return null;
  const key = equipmentKey(equipment);
  return key ? EQUIPMENT_LABELS[key] : equipment.trim();
}

export function detailsOf(exercise: Exercise): ExerciseDetails {
  return {
    name: exercise.name,
    muscle_group: exercise.muscle_group,
    muscle_group_secondary: exercise.muscle_group_secondary ?? null,
    equipment: exercise.equipment ? equipmentKey(exercise.equipment) ?? exercise.equipment : null,
  };
}

/** "Quadriceps · Also glutes · Machine" */
export function exerciseDetailLine(exercise: Pick<Exercise, 'muscle_group' | 'muscle_group_secondary' | 'equipment'>): string {
  const second = exercise.muscle_group_secondary;
  return [muscleLabel(exercise.muscle_group), second ? `Also ${muscleLabel(second).toLowerCase()}` : null, equipmentLabel(exercise.equipment)]
    .filter(Boolean).join(' · ');
}

/** The person's own exercises by name: those the lists offer, and those they hid. */
export function ownExercises(library: readonly Exercise[]): { current: Exercise[]; hidden: Exercise[] } {
  const own = library.filter((exercise) => exercise.user_id).sort((a, b) => a.name.localeCompare(b.name));
  return { current: own.filter((exercise) => !exercise.retired_at), hidden: own.filter((exercise) => exercise.retired_at) };
}

/** Muscles that can come second: not the main one, nor one its sets are already counted with. */
export function secondMuscles(main: MuscleGroup): MuscleGroup[] {
  return (Object.keys(MUSCLE_GROUP_LABELS) as MuscleGroup[]).filter((muscle) => volumeMuscle(muscle) !== volumeMuscle(main));
}

/** The details with a new main muscle; a second muscle that would now count twice is dropped. */
export function withMainMuscle(details: ExerciseDetails, main: MuscleGroup): ExerciseDetails {
  const second = details.muscle_group_secondary;
  return { ...details, muscle_group: main, muscle_group_secondary: second && secondMuscles(main).includes(second) ? second : null };
}

const tidyName = (name: string) => name.trim().replace(/\s+/g, ' ');

/** What the edit changes, ready to save. */
export function exerciseChanges(exercise: Exercise, details: ExerciseDetails): Partial<ExerciseDetails> {
  const before = detailsOf(exercise);
  const after = { ...details, name: tidyName(details.name) };
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key as keyof ExerciseDetails]));
}

/** Why a name cannot be used, or null. A name the exercise already has is always fine. */
export function exerciseNameProblem(exercise: Exercise, name: string, library: readonly Exercise[]): string | null {
  const typed = tidyName(name);
  const key = normalizeExerciseName(typed);
  if (!key) return 'Give the exercise a name.';
  if (typed === exercise.name || key === normalizeExerciseName(exercise.name)) return null;
  const others = library.filter((row) => row.id !== exercise.id);
  const mine = others.find((row) => row.user_id && normalizeExerciseName(row.name) === key);
  if (mine) return mine.retired_at ? `You already have “${mine.name}”, hidden. Show that one again, or choose another name.` : `You already have “${mine.name}”. Choose another name.`;
  const shared = others.find((row) => !row.user_id && [row.name, exerciseName(row)].some((known) => normalizeExerciseName(known) === key));
  return shared ? `“${exerciseName(shared)}” is already in the list. Choose another name.` : null;
}

/** What the change does to workouts already logged. */
export function pastEffect(changes: Partial<ExerciseDetails>): string {
  return 'muscle_group' in changes || 'muscle_group_secondary' in changes
    ? 'Weeks you already trained it are counted again with these muscles. Your logged sets stay as they are.'
    : 'Past workouts and programs keep it and show these details.';
}

async function update(id: string, changes: Partial<ExerciseDetails> & { retired_at?: string | null }): Promise<Exercise> {
  const { data, error } = await supabase.from('exercises').update(changes).eq('id', id).select('*').maybeSingle();
  if (error?.code === '23505') throw new Error('You already have an exercise with that name. Choose another name.');
  // Refused, or no row it may change: trying again soon gives the same answer.
  if (error?.code === '42501' || (!error && !data)) throw new Error('This exercise can’t be changed right now. Try again later.');
  if (error) throw new Error('Check your connection and try again.');
  return data as Exercise;
}

/** Saves an edit and resolves to the exercise as it is now; rejects with words for the person. */
export function saveExerciseDetails(id: string, changes: Partial<ExerciseDetails>): Promise<Exercise> {
  return update(id, changes);
}

/** Takes an exercise out of the lists, or puts it back. */
export function setExerciseHidden(id: string, hidden: boolean): Promise<Exercise> {
  return update(id, { retired_at: hidden ? new Date().toISOString() : null });
}
