// Set writes belong to the workout, including corrections from its movement
// sheet. A Finish confirmation keeps their outcomes even if they settle while
// the question is on screen or notes are being saved.
const pending = new Map<string, Set<Promise<boolean>>>();

// How the app keeps running while a set saves; what it returns lets go again.
let keepRunning = (): (() => void) => () => {};
export function keepRunningWhileSetsSave(hold: () => () => void) {
  keepRunning = hold;
}

export function trackWorkoutSetSave<T>(workoutId: string, save: Promise<T>): Promise<T> {
  const saves = pending.get(workoutId) ?? new Set<Promise<boolean>>();
  pending.set(workoutId, saves);
  const outcome = save.then(() => true, () => false);
  saves.add(outcome);
  const letGo = keepRunning();
  void outcome.then(() => {
    letGo();
    saves.delete(outcome);
    if (saves.size === 0 && pending.get(workoutId) === saves) pending.delete(workoutId);
  });
  return save;
}

/** Whether any set of this workout is shown as logged before its save has landed. */
export function hasPendingSetSaves(workoutId: string): boolean {
  return pending.has(workoutId);
}

/** A movement swap or removal counts unfinished sets only after in-flight saves settle. */
export async function waitForWorkoutSetSaves(workoutId: string): Promise<boolean> {
  while (pending.get(workoutId)?.size) {
    if ((await Promise.all(pending.get(workoutId)!)).some((saved) => !saved)) return false;
  }
  return true;
}

type FinishPreparation<T> = { kind: 'ready'; session: T } | { kind: 'save-failed' } | { kind: 'changed' };

/** Call when opening the question, then await the result when confirming. */
export function prepareWorkoutFinish<T extends { workoutId: string }>(workoutId: string, readLatest: () => T | null) {
  const savingWhenOpened = [...(pending.get(workoutId) ?? [])];
  return async (): Promise<FinishPreparation<T>> => {
    const saves = new Set([...savingWhenOpened, ...(pending.get(workoutId) ?? [])]);
    if ((await Promise.all(saves)).some((saved) => !saved)) return { kind: 'save-failed' };
    const session = readLatest();
    // Never finish a replacement workout, or summarize a captured copy after
    // a set, a skip or the account changed while the question was visible.
    return session?.workoutId === workoutId ? { kind: 'ready', session } : { kind: 'changed' };
  };
}
