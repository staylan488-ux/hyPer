export interface RestTimerSession {
  workoutId: string;
  durationSeconds: number;
  startedAt: string;
  endsAt: string;
  remainingSeconds: number;
  status: 'running' | 'paused' | 'completed';
  completedAt: string | null;
  /** Upcoming set named in the "Rest over" notification. Optional so older
   *  stored payloads stay readable; stored so it survives leaving Train. */
  nextUpLabel?: string | null;
  /** Movement whose rest preference a preset change saves. */
  exerciseId?: string | null;
  /** Stable across pause, resume and duration changes. Manual rests have no set. */
  loggedSetId?: string;
}

export interface RestTimerContext {
  loggedSetId?: string;
  nextUpLabel?: string | null;
  exerciseId?: string | null;
}

type TimerStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const REST_TIMER_STORAGE_KEY = 'hyper:rest-timer';

function getStorage(storage?: TimerStorage | null): TimerStorage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  return window.localStorage;
}

function toDate(value: string): Date | null {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function createRestTimerSession(
  workoutId: string,
  durationSeconds: number,
  now: Date = new Date(),
  context: RestTimerContext = {},
): RestTimerSession {
  const normalizedDuration = Math.max(1, Math.round(durationSeconds));
  const startedAt = now.toISOString();
  const endsAt = new Date(now.getTime() + normalizedDuration * 1000).toISOString();

  return {
    workoutId,
    durationSeconds: normalizedDuration,
    startedAt,
    endsAt,
    remainingSeconds: normalizedDuration,
    status: 'running',
    completedAt: null,
    nextUpLabel: context.nextUpLabel ?? null,
    exerciseId: context.exerciseId ?? null,
    ...(context.loggedSetId ? { loggedSetId: context.loggedSetId } : {}),
  };
}

export function getRestTimerRemainingSeconds(
  session: RestTimerSession,
  now: Date = new Date(),
): number {
  if (session.status === 'paused') return Math.max(0, Math.round(session.remainingSeconds));
  if (session.status === 'completed') return 0;

  const endsAt = toDate(session.endsAt);
  if (!endsAt) return 0;

  return Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / 1000));
}

export function syncRestTimerSession(
  session: RestTimerSession,
  now: Date = new Date(),
): RestTimerSession {
  if (session.status === 'paused' || session.status === 'completed') return session;

  const remainingSeconds = getRestTimerRemainingSeconds(session, now);
  if (remainingSeconds > 0) {
    if (session.remainingSeconds === remainingSeconds) return session;
    return {
      ...session,
      remainingSeconds,
    };
  }

  return {
    ...session,
    remainingSeconds: 0,
    status: 'completed',
    completedAt: now.toISOString(),
  };
}

export function readRestTimerSession(storage?: TimerStorage | null): RestTimerSession | null {
  const targetStorage = getStorage(storage);
  if (!targetStorage) return null;

  try {
    const raw = targetStorage.getItem(REST_TIMER_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<RestTimerSession>;
    if (
      typeof parsed?.workoutId !== 'string'
      || typeof parsed?.durationSeconds !== 'number'
      || typeof parsed?.remainingSeconds !== 'number'
      || typeof parsed?.startedAt !== 'string'
      || typeof parsed?.endsAt !== 'string'
      || (parsed?.status !== 'running' && parsed?.status !== 'paused' && parsed?.status !== 'completed')
    ) {
      return null;
    }

    return {
      workoutId: parsed.workoutId,
      durationSeconds: parsed.durationSeconds,
      startedAt: parsed.startedAt,
      endsAt: parsed.endsAt,
      remainingSeconds: parsed.remainingSeconds,
      status: parsed.status,
      completedAt: typeof parsed.completedAt === 'string' ? parsed.completedAt : null,
      nextUpLabel: typeof parsed.nextUpLabel === 'string' ? parsed.nextUpLabel : null,
      exerciseId: typeof parsed.exerciseId === 'string' ? parsed.exerciseId : null,
      ...(typeof parsed.loggedSetId === 'string' ? { loggedSetId: parsed.loggedSetId } : {}),
    };
  } catch {
    return null;
  }
}

export function saveRestTimerSession(
  session: RestTimerSession,
  storage?: TimerStorage | null,
): RestTimerSession {
  const targetStorage = getStorage(storage);
  if (targetStorage) {
    targetStorage.setItem(REST_TIMER_STORAGE_KEY, JSON.stringify(session));
  }

  return session;
}

export function clearRestTimerSession(storage?: TimerStorage | null): void {
  const targetStorage = getStorage(storage);
  targetStorage?.removeItem(REST_TIMER_STORAGE_KEY);
}

export function isRestTimerForWorkout(
  session: RestTimerSession | null,
  workoutId: string | null | undefined,
): boolean {
  if (!session || !workoutId) return false;
  return session.workoutId === workoutId;
}

/**
 * Whether the rest pill may unmount without cancelling the "Rest over"
 * notification and lock-screen countdown: only while the stored timer is still
 * running for a workout that is still the active one. Leaving Train keeps
 * them; skip, pause, completion and a finished workout do not.
 */
export function shouldKeepRestAlertsOnUnmount(
  storedSession: RestTimerSession | null,
  workoutId: string,
  activeWorkoutId: string | null | undefined,
): boolean {
  return storedSession?.status === 'running'
    && isRestTimerForWorkout(storedSession, workoutId)
    && activeWorkoutId === workoutId;
}

export function pauseRestTimerSession(
  session: RestTimerSession,
  now: Date = new Date(),
): RestTimerSession {
  if (session.status !== 'running') return session;

  return {
    ...session,
    remainingSeconds: getRestTimerRemainingSeconds(session, now),
    status: 'paused',
  };
}

export function resumeRestTimerSession(
  session: RestTimerSession,
  now: Date = new Date(),
): RestTimerSession {
  if (session.status !== 'paused') return session;

  return {
    ...session,
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + session.remainingSeconds * 1000).toISOString(),
    status: 'running',
  };
}

/** Change the total without losing elapsed time or resuming a paused rest.
 * A newly chosen length already covered by the elapsed time ends the rest.
 * Keep the original millisecond boundary through repeated adjustments.
 */
export function setRestTimerDuration(
  session: RestTimerSession,
  duration: number,
  now: Date = new Date(),
): RestTimerSession | null {
  const durationSeconds = Math.round(duration);
  const delta = durationSeconds - session.durationSeconds;
  if (!Number.isFinite(delta) || delta === 0 || session.status === 'completed') return session;
  const left = getRestTimerRemainingSeconds(session, now);
  if (left === 0) return session;
  const remainingSeconds = left + delta;
  if (durationSeconds <= 0 || remainingSeconds <= 0) return null;
  return {
    ...session,
    durationSeconds,
    remainingSeconds,
    endsAt: session.status === 'paused'
      ? session.endsAt
      : new Date(Date.parse(session.endsAt) + delta * 1000).toISOString(),
  };
}

/** The lock screen and the original timer only ever add time. */
export function extendRestTimerSession(
  session: RestTimerSession,
  seconds: number,
  now: Date = new Date(),
): RestTimerSession {
  const extra = Math.round(seconds);
  return extra > 0 ? setRestTimerDuration(session, session.durationSeconds + extra, now) ?? session : session;
}

export const MIN_REST_INPUT_SECONDS = 5;
export const MAX_REST_INPUT_SECONDS = 3600;

/**
 * Parse a user-typed rest time: "m:ss" / "mm:ss" (e.g. "4:30") or bare minutes
 * (e.g. "4" → 4:00). Returns whole seconds, or null if unparseable or outside
 * the 5s–60min range.
 */
export function parseRestInput(raw: string): number | null {
  const trimmed = raw.trim();

  const clock = trimmed.match(/^(\d{1,2}):(\d{1,2})$/);
  if (clock) {
    const seconds = Number(clock[2]);
    if (seconds > 59) return null;
    const total = Number(clock[1]) * 60 + seconds;
    return total >= MIN_REST_INPUT_SECONDS && total <= MAX_REST_INPUT_SECONDS ? total : null;
  }

  const minutes = trimmed.match(/^\d{1,2}$/);
  if (minutes) {
    const total = Number(minutes[0]) * 60;
    return total >= MIN_REST_INPUT_SECONDS && total <= MAX_REST_INPUT_SECONDS ? total : null;
  }

  return null;
}
