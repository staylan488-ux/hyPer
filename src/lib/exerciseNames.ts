/**
 * What an exercise is called on screen.
 *
 * Fifteen shared rows carry a short name from before the list had several of
 * a kind: "Calf Raise" is the standing machine, "Lateral Raise" the dumbbell
 * one. Every screen says the clearer name, so the movement picked is the
 * movement seen in the workout, the program and History.
 *
 * The stored name never changes. Programs, history, swap matching and guided
 * plans all find rows by it, so those read `exercise.name` and only words a
 * person reads go through here.
 */
import type { Exercise } from '@/types';

/** The stored name, then the equipment the row must have for the clearer name to be true. */
const CLEARER_NAMES = new Map<string, [equipment: string, shown: string]>([
  ['Pec Deck / Machine Fly', ['machine', 'Pec Deck']],
  ['One-Arm Chest-Supported Machine Row', ['machine', 'One-Arm Machine Row']],
  ['Lateral Raise', ['dumbbell', 'Dumbbell Lateral Raise']],
  ['Front Raise', ['dumbbell', 'Dumbbell Front Raise']],
  ['Rear Delt Fly', ['dumbbell', 'Dumbbell Rear Delt Fly']],
  ['Preacher Curl', ['barbell', 'Barbell Preacher Curl']],
  ['Tricep Pushdown', ['cable', 'Straight-Bar Triceps Pushdown']],
  ['Rope Pushdown', ['cable', 'Rope Triceps Pushdown']],
  ['Tricep Kickback', ['dumbbell', 'Dumbbell Triceps Kickback']],
  ['Overhead Tricep Extension', ['dumbbell', 'Overhead Dumbbell Triceps Extension']],
  ['Cable Overhead Tricep Extension', ['cable', 'Overhead Cable Triceps Extension']],
  ['Skull Crushers', ['barbell', 'Barbell Skull Crushers']],
  ['Hip Thrust', ['barbell', 'Barbell Hip Thrust']],
  ['Calf Raise', ['machine', 'Standing Machine Calf Raise']],
  ['Standing Calf Raise', ['dumbbell', 'Standing Dumbbell Calf Raise']],
]);

/** The parts of a row its shown name depends on. */
export type NamedExercise = {
  name: string;
  /** Null on shared rows. Without it the row may be the person's own, which keeps the name they gave it. */
  user_id?: string | null;
  equipment?: string | null;
};

/** One spelling for equipment the library writes two ways. */
export const gearName = (equipment?: string | null) => equipment?.trim().toLowerCase().replace(/^dumbbells$/, 'dumbbell');

/** An exercise's name on screen. */
export function exerciseName(exercise: NamedExercise): string {
  const clearer = exercise.user_id === null ? CLEARER_NAMES.get(exercise.name) : undefined;
  return clearer && gearName(exercise.equipment) === clearer[0] ? clearer[1] : exercise.name;
}

/** The same for a row that may be missing or nameless, as joined reads can be. */
export function shownName(exercise: { name?: string | null; user_id?: string | null; equipment?: string | null } | null | undefined): string | null {
  return exercise?.name?.trim() ? exerciseName({ ...exercise, name: exercise.name.trim() }) : null;
}

// ── Names kept in saved plans ───────────────────────────────────────

/**
 * A workout's plan and a quick start keep each movement's id with the name it
 * had when they were saved, and nothing else about it. Once the library is on
 * the phone its row says what the movement is called now.
 */
export type SavedMovementName = { exercise_id: string; exercise_name?: string | null };
export type KnownNames = ReadonlyMap<string, string>;

let known: KnownNames = new Map();
const listeners = new Set<() => void>();

/** Called with each library read. Names already known stay: a movement only leaves the list, never the past. */
export function learnExerciseNames(rows: readonly Pick<Exercise, 'id' | 'name' | 'user_id' | 'equipment'>[]): void {
  const next = new Map(known);
  let changed = false;
  for (const row of rows) {
    const name = exerciseName(row);
    if (next.get(row.id) === name) continue;
    next.set(row.id, name);
    changed = true;
  }
  if (!changed) return;
  known = next;
  listeners.forEach((listener) => listener());
}

export function knownExerciseNames(): KnownNames {
  return known;
}

export function onExerciseNames(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What a movement in a saved plan is called: its library row's name, else the one saved with it. */
export function savedMovementName(saved: SavedMovementName, names: KnownNames = known): string | null {
  return names.get(saved.exercise_id) ?? (saved.exercise_name?.trim() || null);
}
