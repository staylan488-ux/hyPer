// Logged sets the server has not confirmed, kept on the phone per account so
// closing the app cannot lose them. One workout's at a time: only the live one
// can have any. Read again when that workout is next opened
// (native/src/lib/resumeSets), where the server's row wins if it is logged.

/** `failed`: the person was told it did not save. */
export type KeptSet = { weight: number; reps: number; rpe: number | null; completed_at: string; failed: boolean };
type KeptSets = { workoutId: string; sets: Record<string, KeptSet> };

const key = (userId: string) => `hyper:unsaved-sets:${userId}`;

const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value);

function isKept(value: unknown): value is KeptSet {
  const set = value as Partial<KeptSet> | null;
  return isNumber(set?.weight) && isNumber(set?.reps) && (set?.rpe === null || isNumber(set?.rpe))
    && typeof set?.completed_at === 'string' && !Number.isNaN(Date.parse(set.completed_at))
    && typeof set.failed === 'boolean';
}

/** The workout's unconfirmed sets, by set id. */
export function readKeptSets(userId: string, workoutId: string): Record<string, KeptSet> {
  try {
    const kept = JSON.parse(globalThis.localStorage?.getItem(key(userId)) ?? 'null') as Partial<KeptSets> | null;
    if (kept?.workoutId !== workoutId || !kept.sets) return {};
    return Object.fromEntries(Object.entries(kept.sets).filter(([, set]) => isKept(set)));
  } catch {
    return {};
  }
}

function write(userId: string, workoutId: string, sets: Record<string, KeptSet>): void {
  try {
    if (Object.keys(sets).length === 0) globalThis.localStorage?.removeItem(key(userId));
    else globalThis.localStorage?.setItem(key(userId), JSON.stringify({ workoutId, sets } satisfies KeptSets));
  } catch {
    // Storage is full: the set still saves, and only closing the app first would lose it.
  }
}

export function keepSet(userId: string, workoutId: string, setId: string, set: KeptSet): void {
  write(userId, workoutId, { ...readKeptSets(userId, workoutId), [setId]: set });
}

export function forgetSet(userId: string, workoutId: string, setId: string): void {
  const { [setId]: gone, ...others } = readKeptSets(userId, workoutId);
  if (gone) write(userId, workoutId, others);
}
