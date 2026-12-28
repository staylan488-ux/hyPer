// One movement's history across every workout that is over: its sessions, its
// records and the line that says whether it is going up. Also the records a
// finished session broke. Pure rules plus one paged read; the native app
// draws them (Train's movement page and Session complete).
import { getAccountScopeGeneration } from '@/lib/accountScope';
import { getExerciseLibrary } from '@/lib/exerciseLibrary';
import { shownName } from '@/lib/exerciseNames';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { calculateE1RM, toFiniteNumber } from '@/lib/workoutProgress';
import { canResumeWorkout, getWorkoutStartDateKey } from '@/lib/workoutSessions';
import type { Exercise, MuscleGroup } from '@/types';

/** A logged set as the read returns it, with the workout it belongs to. */
export interface MovementSetRow {
  workout_id: string;
  exercise_id: string;
  set_number: number;
  weight: number | string | null;
  reps: number | string | null;
  completed?: boolean | null;
  workout?: { date: string; created_at?: string | null; completed?: boolean | null } | null;
}

/** The browser also needs the exercise's name and search terms. */
export interface AllMovementSetRow extends MovementSetRow {
  exercise?: {
    id?: string;
    user_id?: string | null;
    name?: string | null;
    muscle_group?: MuscleGroup | null;
    muscle_group_secondary?: MuscleGroup | null;
    equipment?: string | null;
  } | null;
}

/** A set's numbers. Weight 0 is bodyweight. */
export interface SetFigures {
  weight: number;
  reps: number;
}

/** A set on the day it was done (yyyy-MM-dd, the day the workout started). */
export interface DatedSet extends SetFigures {
  day: string;
  workoutId: string;
}

export interface MovementSession {
  workoutId: string;
  day: string;
  /** When the workout started, for ordering two on one day. */
  startedAt: string | null;
  /** Every logged set, in set order, zeros included. */
  sets: SetFigures[];
  /** The session's best loaded set by estimated max, if it had one. */
  topLoad: SetFigures | null;
  /** Its estimated max, in the logged unit. */
  estMax: number | null;
  /** The session's most reps in one bodyweight set. */
  topReps: SetFigures | null;
}

export interface MovementRecords {
  /** The highest estimated max, and the set that made it. */
  estMax: (DatedSet & { value: number }) | null;
  /** The heaviest load lifted for at least one rep (more reps on a tie). */
  heaviest: DatedSet | null;
  /** The most reps in one bodyweight set. */
  mostReps: DatedSet | null;
}

/**
 * What the movement is measured by: `load` when most sessions moved a load,
 * `reps` for bodyweight work (Alex's calisthenics), which has no load to
 * estimate a max from.
 */
export type MovementMode = 'load' | 'reps';

export interface TrendPoint {
  day: string;
  workoutId: string;
  value: number;
  set: SetFigures;
}

export interface MovementHistory {
  /** Newest first. */
  sessions: MovementSession[];
  records: MovementRecords;
  mode: MovementMode;
  /** Oldest first: each session's estimated max (load) or most reps (reps), sessions without one left out. */
  trend: TrendPoint[];
}

export interface LiftSummary {
  exerciseId: string;
  /** Its name on screen (src/lib/exerciseNames.ts). */
  name: string;
  /** The library's stored name, which search knows its nicknames by. */
  libraryName: string | null;
  muscleGroup: MuscleGroup | null;
  muscleGroupSecondary: MuscleGroup | null;
  equipment: string | null;
  sessionCount: number;
  lastDay: string;
  lastStartedAt: string | null;
  trainedToday: boolean;
  mode: MovementMode;
  latestTopLoad: SetFigures | null;
  latestEstMax: number | null;
  latestTopReps: SetFigures | null;
  records: MovementRecords;
  /** True only when the newest session broke a prior all-time record. */
  hitBestInLatest: boolean;
  /** Oldest first, as on the movement's page. */
  trend: TrendPoint[];
}

const WEIGHT_TOLERANCE = 0.01;
// Rounding in the estimate is not a record.
const MAX_TOLERANCE = 0.25;

/** A set that moved a load: some weight, at least one rep. */
export const isLoadSet = (set: SetFigures) => set.weight > 0 && set.reps >= 1;
/** A bodyweight set with at least one rep. A 0 × 0 set (a hold, a miss) counts for neither. */
export const isBodyweightSet = (set: SetFigures) => set.weight === 0 && set.reps >= 1;

/**
 * The estimated one-rep max: the shared estimate, except that a single rep
 * is its own weight (225 × 1 reads 225, not 232).
 */
export function estimatedMax(set: SetFigures): number | null {
  if (!isLoadSet(set)) return null;
  if (set.reps === 1) return set.weight;
  return calculateE1RM(set.weight, set.reps);
}

/** A row's numbers, or null when its reps were never entered. A missing weight is bodyweight. */
export function setFigures(row: Pick<MovementSetRow, 'weight' | 'reps'>): SetFigures | null {
  const reps = toFiniteNumber(row.reps);
  if (reps === null || reps < 0) return null;
  const weight = toFiniteNumber(row.weight) ?? 0;
  if (weight < 0) return null;
  return { weight, reps };
}

/** The better of two loaded sets: the higher estimated max, then the heavier. */
export function betterLoad(a: SetFigures, b: SetFigures): boolean {
  const difference = (estimatedMax(a) ?? 0) - (estimatedMax(b) ?? 0);
  if (Math.abs(difference) > 1e-9) return difference > 0;
  return a.weight !== b.weight ? a.weight > b.weight : a.reps > b.reps;
}

/** The best set of a session's sets: its top load, its most bodyweight reps, and the estimated max. */
export function sessionBests(sets: SetFigures[]): Pick<MovementSession, 'topLoad' | 'estMax' | 'topReps'> {
  let topLoad: SetFigures | null = null;
  let topReps: SetFigures | null = null;
  for (const set of sets) {
    if (isLoadSet(set) && (!topLoad || betterLoad(set, topLoad))) topLoad = set;
    if (isBodyweightSet(set) && (!topReps || set.reps > topReps.reps)) topReps = set;
  }
  return { topLoad, estMax: topLoad ? estimatedMax(topLoad) : null, topReps };
}

/** The heaviest loaded set (more reps on a tie). */
function heaviestOf(sets: SetFigures[]): SetFigures | null {
  let best: SetFigures | null = null;
  for (const set of sets) {
    if (!isLoadSet(set)) continue;
    if (!best || set.weight > best.weight + WEIGHT_TOLERANCE || (Math.abs(set.weight - best.weight) <= WEIGHT_TOLERANCE && set.reps > best.reps)) best = set;
  }
  return best;
}

/**
 * Whether a workout's logged sets count as a session: it was finished, or it
 * was left unfinished and can no longer be resumed. History, "last time" and
 * the week's volume count those sets too, so a record is never called out
 * over a heavier set the person did log. One that can still be resumed is the
 * session under way, not a past one.
 */
export function countsAsSession(workout: { date: string; created_at?: string | null; completed?: boolean | null }, now: Date = new Date()): boolean {
  if (workout.completed === true) return true;
  return !canResumeWorkout({ completed: false, created_at: workout.created_at ?? '', date: workout.date }, now);
}

/** One movement's logged sets as sessions, newest first (see `buildMovementHistory`). */
function sessionsOf(rows: readonly MovementSetRow[], options: { excludeWorkoutId?: string | null; now?: Date }): MovementSession[] {
  const now = options.now ?? new Date();
  const byWorkout = new Map<string, { row: MovementSetRow; sets: Array<{ number: number; figures: SetFigures }> }>();
  for (const row of rows) {
    if (!row.workout || !countsAsSession(row.workout, now)) continue;
    if (row.completed === false) continue;
    if (options.excludeWorkoutId && row.workout_id === options.excludeWorkoutId) continue;
    const figures = setFigures(row);
    if (!figures) continue;
    const entry = byWorkout.get(row.workout_id) ?? { row, sets: [] };
    entry.sets.push({ number: Number(row.set_number) || 0, figures });
    byWorkout.set(row.workout_id, entry);
  }

  const sessions: MovementSession[] = [...byWorkout.entries()].map(([workoutId, { row, sets }]) => {
    const ordered = sets.sort((a, b) => a.number - b.number).map((set) => set.figures);
    const workout = row.workout!;
    return {
      workoutId,
      day: getWorkoutStartDateKey({ created_at: workout.created_at ?? undefined, date: workout.date }) || workout.date,
      startedAt: workout.created_at ?? null,
      sets: ordered,
      ...sessionBests(ordered),
    };
  });
  // Newest first: by day, then by start within a day.
  sessions.sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : (b.startedAt ?? '').localeCompare(a.startedAt ?? '')));
  return sessions;
}

const noRecords = (): MovementRecords => ({ estMax: null, heaviest: null, mostReps: null });

/** Takes the next session in time into the records. A tie stays with the first to reach it. */
function keepRecords(records: MovementRecords, session: MovementSession): void {
  const dated = (set: SetFigures): DatedSet => ({ ...set, day: session.day, workoutId: session.workoutId });
  if (session.topLoad && session.estMax !== null && (!records.estMax || session.estMax > records.estMax.value + MAX_TOLERANCE)) {
    records.estMax = { ...dated(session.topLoad), value: session.estMax };
  }
  const heaviest = heaviestOf(session.sets);
  if (
    heaviest &&
    (!records.heaviest ||
      heaviest.weight > records.heaviest.weight + WEIGHT_TOLERANCE ||
      (Math.abs(heaviest.weight - records.heaviest.weight) <= WEIGHT_TOLERANCE && heaviest.reps > records.heaviest.reps))
  ) {
    records.heaviest = dated(heaviest);
  }
  if (session.topReps && (!records.mostReps || session.topReps.reps > records.mostReps.reps)) records.mostReps = dated(session.topReps);
}

/**
 * Groups one movement's logged sets into sessions (workouts that are over,
 * see `countsAsSession`, leaving out `excludeWorkoutId`), newest first, with
 * its records and trend. A record belongs to the first session that reached it.
 */
export function buildMovementHistory(rows: MovementSetRow[], options: { excludeWorkoutId?: string | null; now?: Date } = {}): MovementHistory {
  const sessions = sessionsOf(rows, options);
  const records = noRecords();
  for (const session of [...sessions].reverse()) keepRecords(records, session);

  const loadSessions = sessions.filter((session) => session.topLoad).length;
  const repSessions = sessions.filter((session) => !session.topLoad && session.topReps).length;
  const mode: MovementMode = loadSessions > 0 && loadSessions >= repSessions ? 'load' : 'reps';

  const trend: TrendPoint[] = [...sessions].reverse().flatMap((session) => {
    if (mode === 'load') {
      return session.topLoad && session.estMax !== null
        ? [{ day: session.day, workoutId: session.workoutId, value: session.estMax, set: session.topLoad }]
        : [];
    }
    return session.topReps ? [{ day: session.day, workoutId: session.workoutId, value: session.topReps.reps, set: session.topReps }] : [];
  });

  return { sessions, records, mode, trend };
}

export type RecordKind = 'max' | 'heaviest' | 'reps';

export interface NewRecord {
  exerciseId: string;
  name: string;
  kind: RecordKind;
  set: SetFigures;
}

/**
 * The records a session broke, one per movement at most, in session order:
 * a higher estimated max first, else a heavier load, else more bodyweight
 * reps. A movement counts only against history it has: its first session
 * (or its first bodyweight session) breaks nothing. `prior` holds each
 * movement's records before this session; a movement missing from it (not
 * read yet) breaks nothing.
 */
export function findNewRecords(
  sets: ReadonlyArray<{ exercise_id: string; weight: number | string | null; reps: number | string | null; completed?: boolean | null; exercise?: Parameters<typeof shownName>[0] }>,
  prior: Readonly<Record<string, MovementRecords | undefined>>,
): NewRecord[] {
  const order: string[] = [];
  const byExercise = new Map<string, { name: string; sets: SetFigures[] }>();
  for (const set of sets) {
    if (!set.completed) continue;
    const figures = setFigures(set);
    if (!figures) continue;
    if (!byExercise.has(set.exercise_id)) {
      order.push(set.exercise_id);
      byExercise.set(set.exercise_id, { name: shownName(set.exercise) ?? 'Movement', sets: [] });
    }
    byExercise.get(set.exercise_id)!.sets.push(figures);
  }

  return order.flatMap((exerciseId): NewRecord[] => {
    const before = prior[exerciseId];
    if (!before) return [];
    const { name, sets: done } = byExercise.get(exerciseId)!;
    const broke = brokenRecord(done, before);
    return broke ? [{ exerciseId, name, ...broke }] : [];
  });
}

/** The one record a movement's sets broke, against its records before them. */
function brokenRecord(done: SetFigures[], before: MovementRecords): Pick<NewRecord, 'kind' | 'set'> | null {
  const bests = sessionBests(done);
  if (bests.topLoad && bests.estMax !== null && before.estMax && bests.estMax > before.estMax.value + MAX_TOLERANCE) {
    return { kind: 'max', set: bests.topLoad };
  }
  const heaviest = heaviestOf(done);
  if (heaviest && before.heaviest && heaviest.weight > before.heaviest.weight + WEIGHT_TOLERANCE) return { kind: 'heaviest', set: heaviest };
  if (bests.topReps && before.mostReps && bests.topReps.reps > before.mostReps.reps) return { kind: 'reps', set: bests.topReps };
  return null;
}

function rowsByExercise<T extends MovementSetRow>(rows: readonly T[]): Map<string, T[]> {
  const byExercise = new Map<string, T[]>();
  for (const row of rows) {
    const own = byExercise.get(row.exercise_id);
    if (own) own.push(row);
    else byExercise.set(row.exercise_id, [row]);
  }
  return byExercise;
}

/** Today's lifts by start time, then the rest by frequency and recency. */
function compareLifts(a: LiftSummary, b: LiftSummary): number {
  if (a.trainedToday !== b.trainedToday) return a.trainedToday ? -1 : 1;
  const byStart = (b.lastStartedAt ?? '').localeCompare(a.lastStartedAt ?? '');
  const byCount = b.sessionCount - a.sessionCount;
  const order = a.trainedToday ? byStart || byCount : byCount || b.lastDay.localeCompare(a.lastDay) || byStart;
  return order || a.name.localeCompare(b.name) || a.exerciseId.localeCompare(b.exerciseId);
}

/** One entry per movement with logged history, using the same sessions and records as its page. */
export function buildLiftSummaries(
  rows: readonly AllMovementSetRow[],
  { todayKey, now = new Date() }: { todayKey?: string; now?: Date } = {},
): LiftSummary[] {
  const lifts: LiftSummary[] = [];
  for (const [exerciseId, own] of rowsByExercise(rows)) {
    const { sessions, records, mode, trend } = buildMovementHistory(own, { now });
    const latest = sessions[0];
    if (!latest) continue;
    const exercise = own.find((row) => row.exercise?.name?.trim())?.exercise ?? own.find((row) => row.exercise)?.exercise;
    // Holding a record is different from breaking one, especially when a
    // movement has just switched between bodyweight and loaded sets.
    const prior = noRecords();
    for (let i = sessions.length - 1; i > 0; i--) keepRecords(prior, sessions[i]);
    lifts.push({
      exerciseId,
      name: shownName(exercise) ?? 'Movement',
      libraryName: exercise?.name?.trim() || null,
      muscleGroup: exercise?.muscle_group ?? null,
      muscleGroupSecondary: exercise?.muscle_group_secondary ?? null,
      equipment: exercise?.equipment ?? null,
      sessionCount: sessions.length,
      lastDay: latest.day,
      lastStartedAt: latest.startedAt,
      trainedToday: Boolean(todayKey && latest.day === todayKey),
      mode,
      latestTopLoad: latest.topLoad,
      latestEstMax: latest.estMax,
      latestTopReps: latest.topReps,
      records,
      hitBestInLatest: Boolean(brokenRecord(latest.sets, prior)),
      trend,
    });
  }
  return lifts.sort(compareLifts);
}

/**
 * The records each past workout broke on its day, by workout: every session is
 * held only against the ones before it, so a best that was beaten since is
 * still that day's best. `rows` are every logged set of the movements.
 */
export function recordsOnTheDay(rows: readonly MovementSetRow[], now: Date = new Date()): Map<string, Array<Omit<NewRecord, 'name'>>> {
  const broken = new Map<string, Array<Omit<NewRecord, 'name'>>>();
  for (const [exerciseId, own] of rowsByExercise(rows)) {
    const records = noRecords();
    for (const session of sessionsOf(own, { now }).reverse()) {
      const broke = brokenRecord(session.sets, records);
      if (broke) broken.set(session.workoutId, [...(broken.get(session.workoutId) ?? []), { exerciseId, ...broke }]);
      keepRecords(records, session);
    }
  }
  return broken;
}

/** Workouts per request: the API's own cap. */
const PAGE_SIZE = 1_000;

/**
 * Asking for more movements than this reads every set instead and picks them
 * out here: a long list costs the database more than no list, and that one
 * answer then serves History, Lifts and each movement's page.
 */
const MAX_LISTED_MOVEMENTS = 12;

/**
 * Read by workout, its sets inside, so Postgres starts from the user's own
 * workouts and one page holds 1,000 of them. Asked as sets with their
 * workout, the API's row cap on the embed makes Postgres walk every account's
 * sets, and a page holds only 1,000 sets.
 */
const SELECT = 'id, date, created_at, completed, sets!inner(exercise_id, set_number, weight, reps)';

type WorkoutPageRow = NonNullable<MovementSetRow['workout']> & {
  id: string;
  sets: Array<Pick<MovementSetRow, 'exercise_id' | 'set_number' | 'weight' | 'reps'>>;
};

const MOVEMENT_CACHE_TTL_MS = 60_000;
const MOVEMENT_CACHE_MAX_ENTRIES = 250;

type MovementCacheEntry = { rows: MovementSetRow[]; at: number };
let movementCacheVersion = 0;
const movementCache = new Map<string, MovementCacheEntry>();
const allMovementCache = new Map<string, { rows: AllMovementSetRow[]; at: number }>();
const movementInFlight = new Map<string, Promise<MovementSetRow[] | null>>();

/** What this account's reads are kept under until the next sign-in or invalidation. */
const cachePrefixOf = (userId: string) => `${getAccountScopeGeneration()}:${movementCacheVersion}:${userId}:`;

/** Clears cached movement history (called after workout/set mutations and account resets). */
export function invalidateMovementHistoryCache(): void {
  movementCacheVersion += 1;
  movementCache.clear();
  allMovementCache.clear();
  movementInFlight.clear();
}

/** Monotonic version incremented on every movement-history cache invalidation. */
export function getMovementCacheVersion(): number {
  return movementCacheVersion;
}

function cacheMovements(prefix: string, byExercise: Map<string, MovementSetRow[]>, at: number) {
  for (const [exerciseId, rows] of byExercise) {
    const key = prefix + exerciseId;
    movementCache.delete(key);
    movementCache.set(key, { rows, at });
    if (movementCache.size > MOVEMENT_CACHE_MAX_ENTRIES) movementCache.delete(movementCache.keys().next().value!);
  }
}

export interface FetchMovementSetsOptions {
  /** Known owner id; avoids an extra session read when the caller already has it. */
  userId?: string;
  /** Optional exclusive upper bound on workout.date (yyyy-MM-dd), e.g. for prior-week checks. */
  beforeDate?: string;
  /** Bypass the in-memory session cache and read fresh rows from the server. */
  force?: boolean;
}

async function resolveMovementUserId(explicitUserId?: string): Promise<string | null | undefined> {
  if (explicitUserId) return explicitUserId;
  // Support minimal test mocks that stub only supabase.from without supabase.auth.
  if (!supabase.auth?.getSession) return undefined;
  return getSessionUserId();
}

/**
 * The logged sets of these movements (of all, without a list), a page of
 * workouts at a time: after the last workout read, so one added or deleted
 * mid-read never shifts another past a page. In workout order, then set
 * order, both by id. Null when any page fails.
 */
async function queryMovementSetsPages(
  exerciseIds: string[] | undefined,
  userId: string | undefined,
  beforeDate: string | undefined,
): Promise<MovementSetRow[] | null> {
  const rows: MovementSetRow[] = [];
  let after: string | null = null;
  for (;;) {
    let query = supabase.from('workouts').select(SELECT).eq('sets.completed', true);
    if (exerciseIds) query = query.in('sets.exercise_id', exerciseIds);
    if (userId) query = query.eq('user_id', userId);
    if (beforeDate) query = query.lt('date', beforeDate);
    if (after !== null) query = query.gt('id', after);
    const { data, error } = await query
      .order('id', { ascending: true })
      .order('id', { ascending: true, referencedTable: 'sets' })
      .limit(PAGE_SIZE);
    if (error) {
      console.error('Error loading movement history:', error);
      return null;
    }
    const page = (data || []) as unknown as WorkoutPageRow[];
    for (const { id, sets, ...workout } of page) {
      for (const set of sets) rows.push({ ...set, workout_id: id, completed: true, workout });
    }
    if (page.length < PAGE_SIZE) return rows;
    after = page[page.length - 1].id;
  }
}

/** Every logged set, one read shared by its callers. Kept only if no edit or account change overtook it. */
function readAllSets(userId: string, prefix: string, force = false): Promise<AllMovementSetRow[] | null> {
  const cached = allMovementCache.get(prefix);
  if (!force && cached && Date.now() - cached.at < MOVEMENT_CACHE_TTL_MS) return Promise.resolve(cached.rows);

  const pending = force ? undefined : movementInFlight.get(prefix);
  if (pending) return pending;
  const request = queryMovementSetsPages(undefined, userId, undefined).catch(() => null).then((rows) => {
    if (rows && prefix === cachePrefixOf(userId)) {
      const at = Date.now();
      allMovementCache.set(prefix, { rows, at });
      // A refresh can also remove the last set of a movement.
      for (const key of movementCache.keys()) if (key.startsWith(prefix)) movementCache.delete(key);
      cacheMovements(prefix, rowsByExercise(rows), at);
    }
    return rows;
  }).finally(() => {
    if (movementInFlight.get(prefix) === request) movementInFlight.delete(prefix);
  });
  movementInFlight.set(prefix, request);
  return request;
}

/** Gives each set its movement's name and search terms. False when the library can't be read. */
async function nameMovements(rows: AllMovementSetRow[], reading: Promise<Exercise[] | null>): Promise<boolean> {
  const unnamed = rows.filter((row) => row.exercise === undefined);
  if (unnamed.length === 0) return true;
  let library = await reading;
  let byId = new Map(library?.map((exercise) => [exercise.id, exercise]));
  // The library in memory can be older than a movement added on another device.
  if (library && unnamed.some((row) => !byId.has(row.exercise_id))) {
    library = await getExerciseLibrary({ force: true }).catch(() => null);
    byId = new Map(library?.map((exercise) => [exercise.id, exercise]));
  }
  if (!library) return false;
  for (const row of unnamed) row.exercise = byId.get(row.exercise_id) ?? null;
  return true;
}

/** All logged sets for the Lifts browser, including the details needed for search. */
export async function fetchAllMovementSets(
  options: { userId?: string; force?: boolean } = {},
): Promise<AllMovementSetRow[] | null> {
  const scope = getAccountScopeGeneration();
  const version = movementCacheVersion;
  const current = () => scope === getAccountScopeGeneration() && version === movementCacheVersion;
  let userId: string | null | undefined;
  try {
    userId = await resolveMovementUserId(options.userId);
  } catch {
    return null;
  }
  if (userId === null) return [];
  if (!current()) return null;
  // Beside the sets, not after them. It holds retired and custom movements too.
  const library = getExerciseLibrary().catch(() => null);
  const rows = await (userId
    ? readAllSets(userId, cachePrefixOf(userId), options.force)
    : queryMovementSetsPages(undefined, undefined, undefined).catch(() => null));
  if (!rows || !current()) return null;
  const named = await nameMovements(rows, library);
  return named && current() ? rows : null;
}

// The sets last read of a few movements (a workout's, or the pages opened),
// kept through later changes: a movement's page shows them while it reads again.
const KEPT_MOVEMENTS = 24;
let keptSets = { scope: 0, byMovement: new Map<string, MovementSetRow[]>() };

function keepMovementSets(exerciseIds: string[], rows: MovementSetRow[]) {
  const scope = getAccountScopeGeneration();
  if (keptSets.scope !== scope) keptSets = { scope, byMovement: new Map() };
  const { byMovement } = keptSets;
  const read = rowsByExercise(rows);
  for (const id of exerciseIds) {
    const sets = read.get(id);
    byMovement.delete(id);
    // None is nothing to show: its page waits for the read, which may find a first session.
    if (sets) byMovement.set(id, sets);
    if (byMovement.size > KEPT_MOVEMENTS) byMovement.delete(byMovement.keys().next().value!);
  }
}

/** This account's last read of a movement's sets, however old, or null. Never the answer: read again behind it. */
export function lastMovementSets(exerciseId: string): MovementSetRow[] | null {
  return keptSets.scope === getAccountScopeGeneration() ? keptSets.byMovement.get(exerciseId) ?? null : null;
}

/** Drops what is kept of a movement, after its sets were taken out of a workout. */
export function forgetMovementSets(exerciseId: string) {
  keptSets.byMovement.delete(exerciseId);
}

/**
 * Every logged set of these movements, with its workout's day and whether it
 * finished. Null when a read fails.
 */
export async function fetchMovementSets(
  exerciseIds: string[],
  options: FetchMovementSetsOptions = {},
): Promise<MovementSetRow[] | null> {
  const scope = getAccountScopeGeneration();
  const version = movementCacheVersion;
  const rows = await readMovementSets(exerciseIds, options);
  const current = scope === getAccountScopeGeneration() && version === movementCacheVersion;
  // Nothing at all, without the account named, can also mean the sign-in ran out: the sets kept stay.
  const answered = rows && (rows.length > 0 || options.userId);
  if (answered && current && !options.beforeDate && exerciseIds.length <= MAX_LISTED_MOVEMENTS) keepMovementSets(exerciseIds, rows);
  return rows;
}

async function readMovementSets(exerciseIds: string[], options: FetchMovementSetsOptions): Promise<MovementSetRow[] | null> {
  const uniqueIds = [...new Set(exerciseIds)];
  if (uniqueIds.length === 0) return [];

  const scopeGen = getAccountScopeGeneration();
  const cacheVersion = movementCacheVersion;
  let userId: string | null | undefined;
  try {
    userId = await resolveMovementUserId(options.userId);
  } catch {
    return null;
  }
  if (userId === null) return [];
  if (getAccountScopeGeneration() !== scopeGen) return null;

  const cachePrefix = userId ? `${scopeGen}:${cacheVersion}:${userId}:` : null;
  const before = options.beforeDate;
  const inRange = (row: MovementSetRow) => !before || Boolean(row.workout && row.workout.date < before);
  const now = Date.now();

  const cachedRows: MovementSetRow[] = [];
  const missingIds: string[] = [];

  if (cachePrefix && !options.force) {
    for (const exerciseId of uniqueIds) {
      const entry = movementCache.get(`${cachePrefix}${exerciseId}`);
      if (entry && now - entry.at < MOVEMENT_CACHE_TTL_MS) {
        for (const row of entry.rows) if (inRange(row)) cachedRows.push(row);
      } else {
        missingIds.push(exerciseId);
      }
    }
  } else {
    missingIds.push(...uniqueIds);
  }

  if (missingIds.length === 0) return cachedRows;

  // A long list reads every set. A short one uses that read too while it is
  // fresh: a large library can outgrow the per-movement cache.
  const lastAll = cachePrefix && !options.force ? allMovementCache.get(cachePrefix) : undefined;
  const allFresh = lastAll !== undefined && now - lastAll.at < MOVEMENT_CACHE_TTL_MS;
  if (userId && cachePrefix && (allFresh || missingIds.length > MAX_LISTED_MOVEMENTS)) {
    const all = await readAllSets(userId, cachePrefix, options.force);
    if (!all) return null;
    const missing = new Set(missingIds);
    for (const row of all) if (missing.has(row.exercise_id) && inRange(row)) cachedRows.push(row);
    return cachedRows;
  }

  const flightKey = cachePrefix && !options.force
    ? `${cachePrefix}${options.beforeDate ?? ''}:${[...missingIds].sort().join(',')}`
    : null;

  const existingFlight = flightKey ? movementInFlight.get(flightKey) : undefined;
  if (existingFlight) {
    const fetched = await existingFlight;
    return fetched ? [...cachedRows, ...fetched] : null;
  }

  const request = queryMovementSetsPages(missingIds, userId, options.beforeDate).catch(() => null);
  if (flightKey) {
    movementInFlight.set(flightKey, request);
    void request.finally(() => {
      if (movementInFlight.get(flightKey) === request) movementInFlight.delete(flightKey);
    });
  }

  const fetched = await request;
  if (!fetched) return null;

  if (cachePrefix && !options.beforeDate && getAccountScopeGeneration() === scopeGen && movementCacheVersion === cacheVersion) {
    // A pull on the detail page may have found a change made elsewhere.
    if (options.force) allMovementCache.delete(cachePrefix);
    const byExercise = new Map<string, MovementSetRow[]>(missingIds.map((id) => [id, []]));
    for (const row of fetched) byExercise.get(row.exercise_id)?.push(row);
    cacheMovements(cachePrefix, byExercise, Date.now());
  }

  return cachedRows.length > 0 ? [...cachedRows, ...fetched] : fetched;
}

/** Each movement's records before `workoutId`, from one read of all their sets. Null when the read fails. */
export async function fetchPriorRecords(exerciseIds: string[], workoutId: string, userId?: string): Promise<Record<string, MovementRecords> | null> {
  if (!exerciseIds.length) return {};
  // Signed-out history reads return [], but a missing session cannot establish a first lift.
  let owner: string | null | undefined;
  try {
    owner = await resolveMovementUserId(userId);
  } catch {
    return null;
  }
  if (owner === null) return null;
  const rows = await fetchMovementSets(exerciseIds, { userId: owner });
  if (!rows) return null;
  const byExercise = new Map<string, MovementSetRow[]>(exerciseIds.map((id) => [id, []]));
  for (const row of rows) byExercise.get(row.exercise_id)?.push(row);
  return Object.fromEntries(
    [...byExercise.entries()].map(([exerciseId, sets]) => [exerciseId, buildMovementHistory(sets, { excludeWorkoutId: workoutId }).records]),
  );
}
