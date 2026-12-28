/**
 * The exercise library, kept in memory for the session.
 *
 * The table is a shared seeded list that rarely changes, so the picker can show
 * the last good copy straight away (including offline) and refresh it in the
 * background. Failures are never cached: the next call simply tries again.
 */
import { learnExerciseNames } from '@/lib/exerciseNames';
import { supabase } from '@/lib/supabase';
import type { Exercise } from '@/types';

let cached: Exercise[] | null = null;
let cachedAt = 0;
let inflight: Promise<Exercise[]> | null = null;
// Bumped on invalidate so a request that started earlier cannot refill the cache.
let generation = 0;

/** Last good rows, or null when nothing has loaded yet. */
export function peekExerciseLibrary(): Exercise[] | null {
  return cached;
}

/**
 * Resolves the library ordered by name. Uses the cached rows unless `force`
 * is set or they are older than `maxAgeMs`; concurrent calls share one request.
 */
export function getExerciseLibrary(
  { force = false, maxAgeMs = Infinity }: { force?: boolean; maxAgeMs?: number } = {}
): Promise<Exercise[]> {
  if (!force && cached && Date.now() - cachedAt < maxAgeMs) return Promise.resolve(cached);
  if (inflight) return inflight;

  const requestGeneration = generation;
  const request = (async () => {
    const { data, error } = await supabase.from('exercises').select('*').order('name');
    if (error) throw error;
    if (!data) throw new Error('No exercises returned');

    const rows = data as Exercise[];
    if (requestGeneration === generation) learnExerciseNames(rows);
    // an empty answer is not worth keeping over a real list
    if (rows.length > 0 && requestGeneration === generation) {
      cached = rows;
      cachedAt = Date.now();
    }
    return rows;
  })();

  inflight = request;
  const clear = () => {
    if (inflight === request) inflight = null;
  };
  request.then(clear, clear);
  return request;
}

const listeners = new Set<() => void>();

/** Told when a row of the cached library is changed here, so a list already on screen can follow. */
export function onExerciseLibraryEdit(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Puts a saved edit into the cached library. A read already on its way holds the row as it was, so it is not kept. */
export function replaceInExerciseLibrary(row: Exercise): void {
  learnExerciseNames([row]);
  inflight = null;
  generation += 1;
  if (!cached) return;
  cached = cached.map((entry) => (entry.id === row.id ? row : entry));
  listeners.forEach((listener) => listener());
}

/** Drops the cached rows, e.g. after exercises were added or on sign-out. */
export function invalidateExerciseLibrary(): void {
  cached = null;
  inflight = null;
  generation += 1;
}
