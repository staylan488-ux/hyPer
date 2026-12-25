import { recordAuthDiagnostic } from '@/lib/authDiagnostics';
import { pendingAuthRecovery, recoverAuthSession } from '@/lib/authResume';
import { supabase } from '@/lib/supabase';
import { markRepeatable } from '@/lib/twoLanes';
import type { WorkoutSet } from '@/types';

export const SET_SAVE_TIMEOUT_MS = 8_000;
const MAX_ATTEMPTS = 2;
// A phone with no signal refuses at once. Trying again in the same instant
// would spend both attempts before a short gap could close.
export const SET_SAVE_RETRY_PAUSE_MS = 1_000;
const RETRYABLE_STATUSES = new Set([0, 408, 429, 500, 502, 503, 504]);

class SetSaveTimeoutError extends Error {
  constructor() {
    super('The set save timed out.');
  }
}

const retryPause = () => new Promise<void>((resolve) => { setTimeout(resolve, SET_SAVE_RETRY_PAUSE_MS); });

// Bound the whole operation, including the SDK's wait before fetch starts.
// Aborting fetch alone cannot release a caller waiting on that earlier work.
async function saveAttempt<T>(request: (signal: AbortSignal) => PromiseLike<T>, alreadySaved?: () => boolean): Promise<T> {
  const controller = new AbortController();
  // The same payload on both attempts, so a silent connection can be left early.
  markRepeatable(controller.signal, alreadySaved);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new SetSaveTimeoutError());
      controller.abort();
    }, SET_SAVE_TIMEOUT_MS);
  });

  try {
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Run one idempotent write under the save timeout, retrying once after a
// timeout, a network failure or a transient server status. The caller must
// send the same payload on both attempts: a lost response may mean the first
// write already succeeded.
//
// A timeout can include a wait behind token refresh. Recovery restarts its
// ticker and requests a refresh; it does not cancel the SDK's in-flight
// refresh. timedFetch must settle stalled refresh transports so this recovery
// and the retry can make progress. Later manual retries share that recovery.
//
// `alreadySaved`: the write was seen saved meanwhile, so an attempt that is
// still waiting is not sent again over a second connection.
export async function runSaveWithRetry<R extends { error: unknown; status: number }>(
  request: (signal: AbortSignal) => PromiseLike<R>,
  alreadySaved?: () => boolean,
): Promise<R> {
  for (let attempt = 1; ; attempt += 1) {
    await pendingAuthRecovery();
    let result: R;
    try {
      result = await saveAttempt(request, alreadySaved);
    } catch (error) {
      if (error instanceof SetSaveTimeoutError) {
        recordAuthDiagnostic('set-save:timeout', { detail: `attempt ${attempt}` });
        void recoverAuthSession(supabase.auth);
      }
      if (attempt < MAX_ATTEMPTS && (error instanceof SetSaveTimeoutError || error instanceof TypeError)) {
        if (error instanceof TypeError) await retryPause();
        continue;
      }
      throw error;
    }

    if (result.error && attempt < MAX_ATTEMPTS && RETRYABLE_STATUSES.has(result.status)) {
      await retryPause();
      continue;
    }
    return result;
  }
}

export async function saveWorkoutSet(
  target: Pick<WorkoutSet, 'id' | 'workout_id'> & Partial<Pick<WorkoutSet, 'completed' | 'completed_at'>>,
  values: Pick<WorkoutSet, 'weight' | 'reps' | 'rpe'>,
): Promise<WorkoutSet> {
  // Retry the same existing row with the same payload and completion time.
  const completedAt = target.completed && target.completed_at ? target.completed_at : new Date().toISOString();
  const updates = { ...values, completed: true, completed_at: completedAt };

  const result = await runSaveWithRetry((signal) => supabase
    .from('sets')
    .update(updates)
    .eq('workout_id', target.workout_id)
    .eq('id', target.id)
    .select()
    .abortSignal(signal)
    .single());

  if (result.error) {
    // Distinguish a rejected/missing row from an auth/transport stall on the
    // device. Never persist server messages, payloads, row ids or credentials.
    const code: unknown = result.error.code;
    recordAuthDiagnostic('set-save:error', {
      outcome: `http:${result.status}`,
      detail: typeof code === 'string' && /^(PGRST[0-9]{3}|[0-9A-Z]{5})$/.test(code) ? code : 'unclassified',
    });
    throw result.error;
  }
  if (!result.data) {
    recordAuthDiagnostic('set-save:error', { outcome: 'missing-response-row' });
    throw new Error('The saved set was not returned.');
  }
  return result.data as WorkoutSet;
}
