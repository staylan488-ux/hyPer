import { addDays, differenceInCalendarDays, parseISO } from 'date-fns';

import { localDateKey } from '@/lib/dates';
import { isLocalDev } from '@/lib/env';
import type { SplitDay } from '@/types';
import { supabase } from '@/lib/supabase';

export type PlanMode = 'fixed' | 'flex';

export interface PlanSchedule {
  splitId: string;
  startDate: string;
  mode: PlanMode;
  weekdays: number[];
  anchorDay?: number;
  /** Explicit flex split index; absent on legacy completion-offset schedules. */
  flexAnchorIndex?: number;
  updatedAt?: string;
}

function normalizeBySize(value: number, size: number): number {
  return ((value % size) + size) % size;
}

function keyFor(userId: string, splitId: string): string {
  return `plan-schedule:${userId}:${splitId}`;
}

export function defaultStartDate(): string {
  const now = new Date();
  const start = now.getHours() >= 20 ? addDays(now, 1) : now;
  return localDateKey(start);
}

export function defaultWeekdays(daysPerWeek: number): number[] {
  if (daysPerWeek <= 3) return [1, 3, 5];
  if (daysPerWeek === 4) return [1, 2, 4, 5];
  if (daysPerWeek === 5) return [1, 2, 3, 5, 6];
  return [1, 2, 3, 4, 5, 6];
}

/** The schedule editor's choices, before they become a saved schedule. */
export interface PlanScheduleChoices {
  startDate: string;
  mode: PlanMode;
  /** Fixed: the days of the week to train on (0 = Sunday), in any order. */
  weekdays: readonly number[];
  /**
   * Fixed: the weekday that carries the program's first day, kept when it is
   * still a training day (a saved schedule's first weekday). Otherwise the
   * first training day of the Monday-first week does.
   */
  firstWeekday?: number;
  /** Flexible: the split day that is up next. */
  flexDayIndex: number;
}

/** Turns the editor's choices into the schedule to save. */
export function buildPlanSchedule(
  split: { id: string; days: readonly unknown[] },
  choices: PlanScheduleChoices,
): PlanSchedule {
  const dayCount = split.days.length;
  const flexIndex = dayCount > 0 ? normalizeBySize(choices.flexDayIndex, dayCount) : undefined;
  const weekdays = choices.mode === 'fixed' ? orderTrainingWeekdays(choices.weekdays, choices.firstWeekday) : [];
  return {
    splitId: split.id,
    startDate: choices.startDate,
    mode: choices.mode,
    weekdays,
    anchorDay: choices.mode === 'fixed' ? weekdays[0] ?? 1 : 0,
    flexAnchorIndex: choices.mode === 'flex' ? flexIndex : undefined,
  };
}

/**
 * The chosen training days in the order the program's days fall on them:
 * Monday first, as every week in the app runs, starting from `first` when it
 * is one of them. The first entry carries the program's first day.
 */
export function orderTrainingWeekdays(weekdays: readonly number[], first?: number): number[] {
  const mondayFirst = (day: number) => (day + 6) % 7;
  const days = normalizeWeekdayOrder([...weekdays]).sort((a, b) => mondayFirst(a) - mondayFirst(b));
  const start = first === undefined ? -1 : days.indexOf(normalizeBySize(first, 7));
  return start > 0 ? [...days.slice(start), ...days.slice(0, start)] : days;
}

export function buildFixedWeekdays(anchorDay: number, daysPerWeek: number): number[] {
  const offsetsByFrequency: Record<number, number[]> = {
    2: [0, 3],
    3: [0, 2, 4],
    4: [0, 1, 3, 4],
    5: [0, 1, 2, 4, 5],
    6: [0, 1, 2, 3, 4, 5],
    7: [0, 1, 2, 3, 4, 5, 6],
  };

  const normalizedAnchor = normalizeBySize(anchorDay, 7);
  const offsets = offsetsByFrequency[Math.max(2, Math.min(7, daysPerWeek))] || offsetsByFrequency[4];

  return offsets.map((offset) => (normalizedAnchor + offset) % 7);
}

function normalizeWeekdayOrder(weekdays: number[]): number[] {
  const seen = new Set<number>();
  const ordered: number[] = [];

  for (const day of weekdays) {
    const normalized = normalizeBySize(day, 7);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    ordered.push(normalized);
  }

  return ordered;
}

/** Validate and normalize a raw PlanSchedule-shaped object. */
function normalizeParsed(parsed: PlanSchedule): PlanSchedule | null {
  if (!parsed.startDate || !parsed.mode || !Array.isArray(parsed.weekdays)) return null;

  const normalizedWeekdays = normalizeWeekdayOrder(parsed.weekdays);
  if (parsed.mode === 'fixed' && normalizedWeekdays.length === 0) return null;

  const fallbackAnchorDay =
    parsed.mode === 'fixed'
      ? normalizedWeekdays[0] ?? 1
      : 0;

  return {
    ...parsed,
    weekdays: normalizedWeekdays,
    anchorDay:
      typeof parsed.anchorDay === 'number'
        ? parsed.mode === 'fixed' ? normalizeBySize(parsed.anchorDay, 7) : parsed.anchorDay
        : fallbackAnchorDay,
  };
}

// ── Local cache helpers ──

/** Retry information stays on this phone and out of the displayed schedule. */
type OfflineEdit = {
  /** The original copy the person edited without a successful account read. */
  offlineBaseTime?: number;
  /** A previous edit this phone sent while the person kept editing. */
  offlineUpload?: string;
};
type LocalEntry = OfflineEdit & { schedule: PlanSchedule; pendingSync: boolean };

function loadLocalEntry(userId: string, splitId: string): LocalEntry | null {
  const raw = globalThis.localStorage?.getItem(keyFor(userId, splitId));
  if (!raw) return null;

  try {
    const { pendingSync, offlineBaseTime, offlineUpload, ...parsed } = JSON.parse(raw) as PlanSchedule & OfflineEdit & { pendingSync?: boolean };
    const schedule = normalizeParsed(parsed);
    return schedule ? { schedule, pendingSync: pendingSync === true, offlineBaseTime, offlineUpload } : null;
  } catch {
    return null;
  }
}

function loadLocalCache(userId: string, splitId: string): PlanSchedule | null {
  return loadLocalEntry(userId, splitId)?.schedule ?? null;
}

function saveLocalCache(userId: string, schedule: PlanSchedule, pendingSync = false, offline?: OfflineEdit): void {
  const entry = pendingSync ? { ...schedule, pendingSync: true, ...offline } : schedule;
  globalThis.localStorage?.setItem(keyFor(userId, schedule.splitId), JSON.stringify(entry));
}

/**
 * Flag or clear a failed cloud save, but only while the cached copy is still
 * the one that was sent; a newer local edit keeps its own state.
 */
function setPendingSync(userId: string, sent: PlanSchedule, pendingSync: boolean): void {
  const current = loadLocalEntry(userId, sent.splitId);
  if (!current || current.schedule.updatedAt !== sent.updatedAt || current.pendingSync === pendingSync) return;
  saveLocalCache(userId, current.schedule, pendingSync);
}

// ── DB helpers ──

function rowToSchedule(row: {
  split_id: string;
  start_date: string;
  mode: string;
  weekdays: number[];
  anchor_day: number | null;
  updated_at?: string;
}): PlanSchedule | null {
  return normalizeParsed({
    splitId: row.split_id,
    startDate: row.start_date,
    mode: row.mode as PlanMode,
    weekdays: row.weekdays ?? [],
    anchorDay: row.anchor_day ?? undefined,
    updatedAt: row.updated_at ?? undefined,
    // Flex has no weekdays: a one-element array stores the explicit split index
    // without the legacy anchor_day column's 0..6 constraint. No schema change.
    flexAnchorIndex: row.mode === 'flex' && row.weekdays?.length === 1 ? row.weekdays[0] : undefined,
  });
}

type ScheduleRead = { ok: true; schedule: PlanSchedule | null } | { ok: false };

async function loadFromDB(userId: string, splitId: string): Promise<ScheduleRead> {
  try {
    const { data, error } = await supabase
      .from('plan_schedules')
      .select('split_id, start_date, mode, weekdays, anchor_day, updated_at')
      .eq('user_id', userId)
      .eq('split_id', splitId)
      .maybeSingle();

    if (error) return { ok: false };
    if (!data) return { ok: true, schedule: null };
    const schedule = rowToSchedule(data);
    return schedule ? { ok: true, schedule } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** 'rejected' is an error a retry cannot fix (deleted program, invalid row). */
type SaveOutcome = 'saved' | 'failed' | 'rejected';
const PERMANENT_SAVE_ERRORS = new Set(['23503', '23514']);

// A delayed retry must finish before a newer local edit writes. Different
// devices are protected separately by the conditional update/insert below.
const scheduleWrites = new Map<string, Promise<SaveOutcome>>();

function saveToDB(userId: string, schedule: PlanSchedule, observed?: PlanSchedule | null): Promise<SaveOutcome> {
  const key = keyFor(userId, schedule.splitId);
  const previous = scheduleWrites.get(key);
  const write = () => {
    if (loadLocalCache(userId, schedule.splitId)?.updatedAt !== schedule.updatedAt) {
      return Promise.resolve<SaveOutcome>('failed');
    }
    return writeToDB(userId, schedule, observed);
  };
  const pending = previous ? previous.then(write) : write();
  scheduleWrites.set(key, pending);
  void pending.then(() => {
    if (scheduleWrites.get(key) === pending) scheduleWrites.delete(key);
  });
  return pending;
}

async function writeToDB(userId: string, schedule: PlanSchedule, observed?: PlanSchedule | null): Promise<SaveOutcome> {
  try {
    const row = {
      user_id: userId,
      split_id: schedule.splitId,
      start_date: schedule.startDate,
      mode: schedule.mode,
      weekdays: schedule.mode === 'flex' && schedule.flexAnchorIndex !== undefined
        ? [schedule.flexAnchorIndex] : schedule.weekdays,
      anchor_day: schedule.mode === 'flex' && schedule.flexAnchorIndex !== undefined
        ? null : schedule.anchorDay ?? null,
      updated_at: schedule.updatedAt ?? new Date().toISOString(),
    };
    let result;
    if (observed === undefined) {
      result = await supabase.from('plan_schedules').upsert(row, { onConflict: 'user_id,split_id' });
    } else if (observed === null) {
      // A concurrent insert wins; a retry must never turn into an overwrite.
      result = await supabase.from('plan_schedules').insert(row).select('updated_at').maybeSingle();
    } else {
      if (!observed.updatedAt) return 'failed';
      result = await supabase.from('plan_schedules').update(row)
        .eq('user_id', userId).eq('split_id', schedule.splitId)
        .eq('updated_at', observed.updatedAt).select('updated_at').maybeSingle();
    }
    const { error } = result;
    if (!error && observed !== undefined && !result.data) return 'failed';
    if (!error) return 'saved';
    if (PERMANENT_SAVE_ERRORS.has((error as { code?: string }).code ?? '')) {
      if (isLocalDev()) console.warn('Plan schedule cannot be saved to the cloud', error);
      return 'rejected';
    }
    return 'failed';
  } catch {
    // localStorage still has the data; the next background sync retries.
    return 'failed';
  }
}

// ── Public API ──

/**
 * Load plan schedule: instant from localStorage, then background-sync from DB.
 * Returns the cached value immediately; if DB has newer data, calls onRemoteUpdate.
 */
export function loadPlanSchedule(userId: string, splitId: string): PlanSchedule | null {
  return loadLocalCache(userId, splitId);
}

/**
 * Async load that checks DB when localStorage misses.
 * Use this on page mount for cross-device persistence.
 */
export async function loadPlanScheduleAsync(userId: string, splitId: string): Promise<PlanSchedule | null> {
  const cached = loadLocalCache(userId, splitId);
  if (cached) return cached;

  const result = await loadFromDB(userId, splitId);
  // A local edit created while the cache-miss read ran owns the cache now.
  const editedWhileLoading = loadLocalCache(userId, splitId);
  if (editedWhileLoading) return editedWhileLoading;
  const remote = result.ok ? result.schedule : null;
  if (remote) {
    saveLocalCache(userId, remote);
  }
  return remote;
}

/**
 * Save plan schedule to both localStorage (instant) and DB (async). A failed
 * cloud save is flagged locally and retried by the next loadWithBackgroundSync.
 */
export function savePlanSchedule(userId: string, schedule: PlanSchedule, phoneCopy?: PlanSchedule): PlanSchedule {
  const previous = loadLocalEntry(userId, schedule.splitId);
  const previousTime = Date.parse(previous?.schedule.updatedAt ?? '');
  const timestamp = Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0);
  const stamped = { ...schedule, updatedAt: new Date(timestamp).toISOString() };
  // With only the phone copy, queue the edit until a read can confirm that
  // nobody changed the account meanwhile. Keep the original version through
  // repeated offline edits, even if the app closes between them.
  if (phoneCopy) {
    saveLocalCache(userId, stamped, true, {
      offlineBaseTime: previous?.offlineBaseTime ?? (timeOf(phoneCopy) || 0),
      offlineUpload: previous?.offlineUpload,
    });
    return stamped;
  }
  // Persist the retry intent before launching a request, including app exits.
  saveLocalCache(userId, stamped, true);
  void saveToDB(userId, stamped).then((outcome) => {
    if (outcome !== 'failed') setPendingSync(userId, stamped, false);
  });
  return stamped;
}

function timeOf(schedule: PlanSchedule): number {
  return schedule.updatedAt ? new Date(schedule.updatedAt).getTime() : 0;
}

// Compare the saved choices as well as the timestamp. Another phone can
// save a different schedule at the same time. Flex stores its index in weekdays.
function uploadVersion(schedule: PlanSchedule): string {
  const { startDate, mode, weekdays, anchorDay, flexAnchorIndex } = schedule;
  const choices = mode === 'flex' && flexAnchorIndex !== undefined ? [flexAnchorIndex] : [weekdays, anchorDay];
  return JSON.stringify([timeOf(schedule), startDate, mode, choices]);
}

/**
 * Load with background sync: returns cached schedule instantly for fast UI,
 * then checks DB in the background. If remote is newer (by updated_at),
 * updates local cache and calls onRemoteUpdate so the component can re-render.
 *
 * The editor needs to distinguish a successful read with no schedule from
 * a failed one. done resolves true only after a successful, uncancelled read.
 */
export function loadWithBackgroundSync(
  userId: string,
  splitId: string,
  onRemoteUpdate: (schedule: PlanSchedule) => void,
): { cached: PlanSchedule | null; cancel: () => void; done: Promise<boolean> } {
  const cached = loadLocalCache(userId, splitId);
  let cancelled = false;

  const done = loadFromDB(userId, splitId).then((result) => {
    if (cancelled || !result.ok) return false;
    const remote = result.schedule;

    // A schedule may have been edited while this request was in flight.
    const current = loadLocalEntry(userId, splitId);
    const currentCache = current?.schedule ?? null;

    // Compare an offline edit with the account version the person saw,
    // even if they edited several times before the phone could reconnect.
    const knownTime = remote && current?.offlineUpload && current.offlineUpload === uploadVersion(remote)
      ? timeOf(remote)
      : current?.offlineBaseTime ?? (currentCache ? timeOf(currentCache) : 0);

    // Re-send a schedule whose earlier cloud save failed, keeping its original
    // updatedAt, unless the cloud already holds a strictly newer copy. A failed
    // read never authorizes a write; a successful read supplies a CAS version.
    // The retry never changes what is shown, so done does not wait for it.
    if (current?.pendingSync && (!remote || knownTime >= timeOf(remote))) {
      const pending = current.schedule;
      if (current.offlineBaseTime !== undefined) {
        // Keep the earlier upload identifiable across further edits and even
        // a restart before its reply. Only replace it when a new retry starts.
        if (scheduleWrites.has(keyFor(userId, splitId))) return true;
        saveLocalCache(userId, pending, true, { offlineBaseTime: knownTime, offlineUpload: uploadVersion(pending) });
      }
      void saveToDB(userId, pending, remote).then((outcome) => {
        if (outcome !== 'failed') setPendingSync(userId, pending, false);
      });
      return true;
    }

    if (remote && (!currentCache || timeOf(remote) > knownTime)) {
      saveLocalCache(userId, remote);
      onRemoteUpdate(remote);
    }
    return true;
  });

  return {
    cached,
    cancel: () => {
      cancelled = true;
    },
    done,
  };
}

/** Persisted completion is the scheduling event; selecting/starting a day is not. */
export interface ScheduleWorkout {
  id: string;
  date: string;
  split_day_id: string | null;
  completed: boolean;
  created_at: string;
  completed_at?: string | null;
}

/**
 * Combine the saved workout order with the saved rest gaps. The full cycle may
 * span multiple weeks: repeat until both the split and weekday slots wrap.
 */
export function buildScheduleCycle(splitDays: SplitDay[], schedule: PlanSchedule): (SplitDay | null)[] {
  if (!splitDays.length) return [];
  if (schedule.mode === 'flex') return [...splitDays];
  const weekdays = normalizeWeekdayOrder(schedule.weekdays);
  if (!weekdays.length) return [];
  const cycle: (SplitDay | null)[] = [];
  let index = 0;
  do {
    cycle.push(splitDays[index % splitDays.length]);
    const slot = index % weekdays.length;
    const gap = normalizeBySize(weekdays[(slot + 1) % weekdays.length] - weekdays[slot], 7) || 7;
    for (let rest = 1; rest < gap; rest++) cycle.push(null);
    index++;
  } while (index % splitDays.length !== 0 || index % weekdays.length !== 0);
  return cycle;
}

/** A saved day (yyyy-MM-dd) as a count of days, so two subtract to the days between them. */
function dayNumber(day: string): number {
  const midnight = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8)));
  // parseISO is far slower and there is a day per past workout, so it reads only what is not a real day.
  return midnight.toJSON()?.slice(0, 10) === day
    ? midnight.getTime() / 86_400_000
    : differenceInCalendarDays(parseISO(day), new Date(1970, 0, 1));
}

/** Index of the last sorted item with `date <= dateKey`, or -1 if none. */
function lastIndexOnOrBefore<T extends { date: string }>(items: readonly T[], dateKey: string): number {
  let low = 0;
  let high = items.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (items[mid].date <= dateKey) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** Count of sorted ISO date strings strictly before `dateKey`. */
function countBefore(sortedDates: readonly string[], dateKey: string): number {
  let low = 0;
  let high = sortedDates.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sortedDates[mid] < dateKey) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Precomputes split-day lookup maps, sorted completion history, and fixed-cycle
 * anchor checkpoints so resolving multiple calendar dates does not re-filter,
 * re-sort, or rebuild the cycle on every date.
 */
export function createScheduleResolver(
  splitDays: SplitDay[],
  schedule: PlanSchedule,
  completedWorkoutsSinceStart: number,
  history: ScheduleWorkout[] = [],
  adaptiveEnabled = true,
): (date: Date) => SplitDay | null {
  if (splitDays.length === 0) return () => null;

  const splitDayIndexById = new Map<string, number>();
  for (let index = 0; index < splitDays.length; index += 1) {
    if (!splitDayIndexById.has(splitDays[index].id)) {
      splitDayIndexById.set(splitDays[index].id, index);
    }
  }

  const updatedAtMs = schedule.updatedAt ? Date.parse(schedule.updatedAt) : null;
  const relevant: Array<{ workout: ScheduleWorkout; date: string; createdAtMs: number }> = [];
  const legacyDates: string[] = [];

  for (const workout of history) {
    if (!workout.completed || workout.date < schedule.startDate) continue;
    const createdAtMs = Date.parse(workout.created_at);
    if (updatedAtMs === null || createdAtMs < updatedAtMs) {
      legacyDates.push(workout.date);
    }
    if (
      workout.split_day_id != null
      && splitDayIndexById.has(workout.split_day_id)
      // An explicit schedule edit takes precedence over sessions already started.
      && (updatedAtMs === null || createdAtMs >= updatedAtMs)
    ) {
      relevant.push({ workout, date: workout.date, createdAtMs });
    }
  }

  relevant.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
    || (a.createdAtMs - b.createdAtMs)
    || a.workout.id.localeCompare(b.workout.id));

  if (schedule.mode === 'flex') {
    legacyDates.sort();
    const relevantDates = relevant.map((entry) => entry.date);
    const usesUnboundedLegacyCount = schedule.flexAnchorIndex === undefined && !schedule.updatedAt;
    const hasHistory = history.length > 0;

    return (date: Date): SplitDay | null => {
      const dateKey = localDateKey(date);
      if (dateKey < schedule.startDate) return null;

      if (adaptiveEnabled) {
        const lastIndex = lastIndexOnOrBefore(relevant, dateKey);
        if (lastIndex >= 0) {
          const last = relevant[lastIndex];
          const index = splitDayIndexById.get(last.workout.split_day_id!)!;
          // Flexible schedules have no saved rest rhythm and still wait for completion.
          return splitDays[(index + (last.date < dateKey ? 1 : 0)) % splitDays.length];
        }
      }

      // Existing flex saves compensated anchorDay by the completed-session count.
      // Preserve that representation until the user explicitly edits the schedule.
      const legacyCount = hasHistory ? countBefore(legacyDates, dateKey) : completedWorkoutsSinceStart;
      // With adaptation off, each completion advances the saved order by one;
      // the identity of a manually chosen day does not move the sequence.
      const completedOffset = adaptiveEnabled || usesUnboundedLegacyCount
        ? 0
        : countBefore(relevantDates, dateKey);
      const index = normalizeBySize(
        (schedule.flexAnchorIndex ?? ((schedule.anchorDay ?? 0) + legacyCount)) + completedOffset,
        splitDays.length,
      );
      return splitDays[index];
    };
  }

  const cycle = buildScheduleCycle(splitDays, schedule);
  if (!cycle.length) return () => null;

  const cycleIndicesByDayId = new Map<string, number[]>();
  for (let index = 0; index < cycle.length; index += 1) {
    const day = cycle[index];
    if (!day) continue;
    const indices = cycleIndicesByDayId.get(day.id);
    if (indices) indices.push(index);
    else cycleIndicesByDayId.set(day.id, [index]);
  }

  const start = parseISO(schedule.startDate);
  // Day 1 is the first saved weekday on/before the plan's start date.
  const baseAnchorDay = dayNumber(schedule.startDate) - normalizeBySize(start.getDay() - schedule.weekdays[0], 7);
  const anchors: Array<{ date: string; anchorDay: number; anchorIndex: number }> = [];

  if (adaptiveEnabled && relevant.length > 0) {
    let anchorDay = baseAnchorDay;
    let anchorIndex = 0;
    for (const { workout } of relevant) {
      const performedDay = dayNumber(workout.date);
      const expectedIndex = normalizeBySize(anchorIndex + performedDay - anchorDay, cycle.length);
      const candidates = cycleIndicesByDayId.get(workout.split_day_id!) ?? [];
      // A split day can occur more than once in a multiweek cycle. Choose the
      // nearest occurrence; prefer forward on ties, without reordering the split.
      let bestIndex = candidates[0];
      let bestDist = Infinity;
      let bestForward = Infinity;
      for (const candidate of candidates) {
        const forward = normalizeBySize(candidate - expectedIndex, cycle.length);
        const backward = normalizeBySize(expectedIndex - candidate, cycle.length);
        const dist = Math.min(forward, backward);
        if (dist < bestDist || (dist === bestDist && forward < bestForward)) {
          bestDist = dist;
          bestForward = forward;
          bestIndex = candidate;
        }
      }
      anchorIndex = bestIndex;
      anchorDay = performedDay;
      anchors.push({ date: workout.date, anchorDay, anchorIndex });
    }
  }

  return (date: Date): SplitDay | null => {
    const dateKey = localDateKey(date);
    if (dateKey < schedule.startDate) return null;
    const checkpointIndex = anchors.length > 0 ? lastIndexOnOrBefore(anchors, dateKey) : -1;
    const anchor = checkpointIndex >= 0 ? anchors[checkpointIndex] : null;
    const anchorDay = anchor ? anchor.anchorDay : baseAnchorDay;
    const anchorIndex = anchor ? anchor.anchorIndex : 0;
    return cycle[normalizeBySize(anchorIndex + dayNumber(dateKey) - anchorDay, cycle.length)];
  };
}

export function plannedDayForDate(
  date: Date,
  splitDays: SplitDay[],
  schedule: PlanSchedule,
  completedWorkoutsSinceStart: number,
  history: ScheduleWorkout[] = [],
  adaptiveEnabled = true,
): SplitDay | null {
  return createScheduleResolver(splitDays, schedule, completedWorkoutsSinceStart, history, adaptiveEnabled)(date);
}

/** Read all matching completions, including anchors before the visible week. */
export async function loadScheduleWorkouts(userId: string, splitDays: SplitDay[], schedule: PlanSchedule): Promise<ScheduleWorkout[]> {
  if (!splitDays.length) return [];
  const workouts: ScheduleWorkout[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase.from('workouts')
      .select('id, date, split_day_id, completed, created_at, completed_at')
      .eq('user_id', userId)
      .eq('completed', true)
      .gte('date', schedule.startDate)
      .order('date')
      .order('created_at')
      .order('id')
      .range(offset, offset + pageSize - 1);
    // Old flex offsets counted all sessions, including other programs.
    if (schedule.mode !== 'flex' || schedule.flexAnchorIndex !== undefined) {
      query = query.in('split_day_id', splitDays.map((day) => day.id));
    }
    const { data, error } = await query;
    if (error) throw error;
    workouts.push(...(data || []) as ScheduleWorkout[]);
    if (!data || data.length < pageSize) return workouts;
  }
}

// ── Plan-start prompt ──────────────────────────────────────────────
// After a program is created or set active, Program offers to set Day 1 and
// the rhythm, unless the program already has a schedule (here or in the
// cloud) or the person chose Later for it on this device.

function planStartPromptKey(userId: string, splitId: string): string {
  return `plan-start-prompt:dismissed:${userId}:${splitId}`;
}

export function dismissPlanStartPrompt(userId: string, splitId: string): void {
  try {
    globalThis.localStorage?.setItem(planStartPromptKey(userId, splitId), '1');
  } catch {
    // Storage unavailable: the prompt may show again next time.
  }
}

/** True when the program has no schedule and Later was not chosen for it. A failed cloud read counts as no schedule. */
export async function shouldPromptPlanStart(userId: string, splitId: string): Promise<boolean> {
  const schedule = await loadPlanScheduleAsync(userId, splitId).catch(() => null);
  if (schedule) return false;
  try {
    return globalThis.localStorage?.getItem(planStartPromptKey(userId, splitId)) !== '1';
  } catch {
    return true;
  }
}
