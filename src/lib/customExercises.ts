/**
 * Exercises typed in by hand while a program is edited. They live in the draft
 * with a placeholder id and reach the person's library only when the program is
 * saved, all in one insert.
 */
import type { DraftSplit } from '@/lib/splitDraft';
import type { Exercise, MuscleGroup } from '@/types';

const PENDING_PREFIX = 'pending-exercise-';

export function normalizeExerciseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPendingExerciseId(id: string): boolean {
  return id.startsWith(PENDING_PREFIX);
}

/** A library match for the name when there is one, otherwise a placeholder to insert on save. */
export function customExercise(name: string, muscleGroup: MuscleGroup, library: readonly Exercise[]): Exercise {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  const key = normalizeExerciseName(trimmed);
  // A typed name should still pick the person's own exercise in either row order.
  const matches = library.filter(row => normalizeExerciseName(row.name) === key);
  const existing = matches.find(row => row.user_id && row.name === trimmed)
    ?? matches.find(row => row.user_id) ?? matches[0];
  if (existing) return existing;
  return {
    id: `${PENDING_PREFIX}${key.replace(/ /g, '-')}`,
    name: trimmed,
    muscle_group: muscleGroup,
    muscle_group_secondary: null,
    equipment: null,
    is_compound: false,
  };
}

export function pendingExercises(draft: DraftSplit): Exercise[] {
  const byId = new Map<string, Exercise>();
  for (const day of draft.days) {
    for (const entry of day.exercises) {
      if (isPendingExerciseId(entry.exercise_id) && !byId.has(entry.exercise_id)) byId.set(entry.exercise_id, entry.exercise);
    }
  }
  return Array.from(byId.values());
}

type InsertError = { code?: string; message: string } | null;

/** The slice of the Supabase client this needs; tests pass a fake. */
export interface ExerciseInsertClient {
  from(table: 'exercises'): {
    insert(rows: Array<Omit<Exercise, 'id'>>): {
      select(columns: string): PromiseLike<{ data: Array<{ id: string; name: string }> | null; error: InsertError }>;
    };
  };
}

/**
 * A placeholder means the person already chose to create a private exercise.
 * A new shared row with that name must not take its place. Only a prior
 * private save (possibly from another phone) can satisfy the draft.
 */
export async function insertPendingExercises(
  pending: readonly Exercise[],
  { client, loadLibrary }: { client: ExerciseInsertClient; loadLibrary: () => Promise<Exercise[]> },
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  if (pending.length === 0) return resolved;

  const privateIds = async () => {
    const mine = (await loadLibrary()).filter(row => row.user_id);
    const ids = new Map<string, string>();
    for (const exercise of pending) {
      const key = normalizeExerciseName(exercise.name);
      // Case and punctuation can differ between two *private* rows. On
      // retry, prefer the precise spelling saved for this draft.
      const matches = mine.filter(row => normalizeExerciseName(row.name) === key);
      const exact = matches.find(row => row.name === exercise.name);
      if (!exact && matches.length > 1) {
        throw new Error('Several custom exercises have similar names. Choose the one you meant or give this exercise a new name.');
      }
      const existing = exact ?? matches[0];
      if (!existing) continue;
      if (existing.muscle_group !== exercise.muscle_group) {
        throw new Error(`Your exercise “${existing.name}” uses a different muscle. Choose it or give this movement another name.`);
      }
      ids.set(key, existing.id);
    }
    return ids;
  };
  let known = await privateIds();

  const missing = () => {
    const seen = new Set<string>();
    return pending.filter((exercise) => {
      const key = normalizeExerciseName(exercise.name);
      if (known.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const insert = async (rows: Exercise[]) => {
    const { data, error } = await client
      .from('exercises')
      .insert(rows.map(({ name, muscle_group, muscle_group_secondary, equipment, is_compound }) => ({
        name, muscle_group, muscle_group_secondary, equipment, is_compound,
      })))
      .select('id, name');
    if (!error && data) {
      for (const row of data) known.set(normalizeExerciseName(row.name), row.id);
    }
    return error;
  };

  let toInsert = missing();
  if (toInsert.length > 0) {
    const error = await insert(toInsert);
    if (error?.code === '23505') {
      known = await privateIds();
      toInsert = missing();
      if (toInsert.length > 0 && await insert(toInsert)) {
        throw new Error(`Could not create exercise: ${toInsert[0].name}`);
      }
    } else if (error) {
      throw new Error(`Could not create exercise: ${toInsert[0].name}`);
    }
  }

  for (const exercise of pending) {
    const id = known.get(normalizeExerciseName(exercise.name));
    if (!id) throw new Error(`Could not create exercise: ${exercise.name}`);
    resolved.set(exercise.id, id);
  }
  return resolved;
}

/** The draft with placeholder exercise ids replaced by the saved ones. */
export function applyExerciseIds(draft: DraftSplit, ids: ReadonlyMap<string, string>): DraftSplit {
  if (ids.size === 0) return draft;
  return {
    ...draft,
    days: draft.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((entry) => {
        const id = ids.get(entry.exercise_id);
        return id ? { ...entry, exercise_id: id, exercise: { ...entry.exercise, id } } : entry;
      }),
    })),
  };
}
