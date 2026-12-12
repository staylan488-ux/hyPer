import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';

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
  return format(start, 'yyyy-MM-dd');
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
   * still a training day. Omit for a new start to put the first session
   * on the first selected weekday on or after the chosen date.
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
  let startDate = choices.startDate;
  let first = choices.firstWeekday;
  if (choices.mode === 'fixed' && first === undefined && choices.weekdays.length) {
    // Save the actual first training date. An earlier rest day would move
    // the anchor into the previous week for multi-week rotations.
    const start = parseISO(startDate);
    const offset = Math.min(...choices.weekdays.map((day) => normalizeBySize(day - start.getDay(), 7)));
    const firstDate = addDays(start, offset);
    startDate = format(firstDate, 'yyyy-MM-dd');
    first = firstDate.getDay();
  }
  const weekdays = choices.mode === 'fixed' ? orderTrainingWeekdays(choices.weekdays, first) : [];
  return {
    splitId: split.id,
    startDate,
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

/** Stored alongside a schedule whose cloud save failed; never passed to the UI. */
type LocalEntry = { schedule: PlanSchedule; pendingSync: boolean };

function loadLocalEntry(userId: string, splitId: string): LocalEntry | null {
  const raw = globalThis.localStorage?.getItem(keyFor(userId, splitId));
  if (!raw) return null;

  try {
    const { pendingSync, ...parsed } = JSON.parse(raw) as PlanSchedule & { pendingSync?: boolean };
    const schedule = normalizeParsed(parsed);
    return schedule ? { schedule, pendingSync: pendingSync === true } : null;
  } catch {
    return null;
  }
}

function loadLocalCache(userId: string, splitId: string): PlanSchedule | null {
  return loadLocalEntry(userId, splitId)?.schedule ?? null;
}

function saveLocalCache(userId: string, schedule: PlanSchedule, pendingSync = false): void {
  const entry = pendingSync ? { ...schedule, pendingSync: true } : schedule;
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
      if (import.meta.env.DEV) console.warn('Plan schedule cannot be saved to the cloud', error);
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
export function savePlanSchedule(userId: string, schedule: PlanSchedule): PlanSchedule {
  const previousTime = Date.parse(loadLocalCache(userId, schedule.splitId)?.updatedAt ?? '');
  const timestamp = Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0);
  const stamped = { ...schedule, updatedAt: new Date(timestamp).toISOString() };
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

/**
 * Load with background sync: returns cached schedule instantly for fast UI,
 * then checks DB in the background. If remote is newer (by updated_at),
 * updates local cache and calls onRemoteUpdate so the component can re-render.
 *
 * Returns { cached, cancel, done } where cancel aborts the background fetch
 * and done resolves when the background fetch settles.
 */
export function loadWithBackgroundSync(
  userId: string,
  splitId: string,
  onRemoteUpdate: (schedule: PlanSchedule) => void,
): { cached: PlanSchedule | null; cancel: () => void; done: Promise<void> } {
  const cached = loadLocalCache(userId, splitId);
  let cancelled = false;

  const done = loadFromDB(userId, splitId).then((result) => {
    if (cancelled || !result.ok) return;
    const remote = result.schedule;

    // A schedule may have been edited while this request was in flight.
    const current = loadLocalEntry(userId, splitId);
    const currentCache = current?.schedule ?? null;

    // Re-send a schedule whose earlier cloud save failed, keeping its original
    // updatedAt, unless the cloud already holds a strictly newer copy. A failed
    // read never authorizes a write; a successful read supplies a CAS version.
    // The retry never changes what is shown, so done does not wait for it.
    if (current?.pendingSync && (!remote || timeOf(current.schedule) >= timeOf(remote))) {
      const pending = current.schedule;
      void saveToDB(userId, pending, remote).then((outcome) => {
        if (outcome !== 'failed') setPendingSync(userId, pending, false);
      });
      return;
    }

    if (!remote) return;
    if (!currentCache) {
      saveLocalCache(userId, remote);
      onRemoteUpdate(remote);
      return;
    }

    // Compare timestamps — only update if remote is strictly newer
    if (timeOf(remote) > timeOf(currentCache)) {
      saveLocalCache(userId, remote);
      onRemoteUpdate(remote);
    }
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

export function plannedDayForDate(
  date: Date,
  splitDays: SplitDay[],
  schedule: PlanSchedule,
  completedWorkoutsSinceStart: number,
  history: ScheduleWorkout[] = [],
  adaptiveEnabled = true,
): SplitDay | null {
  if (splitDays.length === 0) return null;
  const dateKey = format(date, 'yyyy-MM-dd');
  if (dateKey < schedule.startDate) return null;

  const relevant = history.filter((workout) => (
    workout.completed && workout.date >= schedule.startDate && workout.date <= dateKey
    && splitDays.some((day) => day.id === workout.split_day_id)
    // An explicit schedule edit takes precedence over sessions already started.
    && (!schedule.updatedAt || Date.parse(workout.created_at) >= Date.parse(schedule.updatedAt))
  )).sort((a, b) => a.date.localeCompare(b.date)
    || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));

  if (schedule.mode === 'flex') {
    const last = relevant.at(-1);
    if (adaptiveEnabled && last) {
      const index = splitDays.findIndex((day) => day.id === last.split_day_id);
      // Flexible schedules have no saved rest rhythm and still wait for completion.
      return splitDays[(index + (last.date < dateKey ? 1 : 0)) % splitDays.length];
    }
    // Existing flex saves compensated anchorDay by the completed-session count.
    // Preserve that representation until the user explicitly edits the schedule.
    const legacyCount = history.length ? history.filter((workout) => (
      workout.completed && workout.date >= schedule.startDate && workout.date < dateKey
      && (!schedule.updatedAt || Date.parse(workout.created_at) < Date.parse(schedule.updatedAt))
    )).length : completedWorkoutsSinceStart;
    // With adaptation off, each completion advances the saved order by one;
    // the identity of a manually chosen day does not move the sequence.
    const usesUnboundedLegacyCount = schedule.flexAnchorIndex === undefined && !schedule.updatedAt;
    const completedOffset = adaptiveEnabled || usesUnboundedLegacyCount
      ? 0 : relevant.filter((workout) => workout.date < dateKey).length;
    const index = normalizeBySize((schedule.flexAnchorIndex ?? ((schedule.anchorDay ?? 0) + legacyCount)) + completedOffset, splitDays.length);
    return splitDays[index];
  }

  const cycle = buildScheduleCycle(splitDays, schedule);
  if (!cycle.length) return null;
  const start = parseISO(schedule.startDate);
  // Day 1 is the first saved weekday on/before the plan's start date.
  let anchorDate = addDays(start, -normalizeBySize(start.getDay() - schedule.weekdays[0], 7));
  let anchorIndex = 0;
  for (const workout of adaptiveEnabled ? relevant : []) {
    const performedDate = parseISO(workout.date);
    const expectedIndex = normalizeBySize(anchorIndex + differenceInCalendarDays(performedDate, anchorDate), cycle.length);
    const candidates = cycle.flatMap((day, index) => day?.id === workout.split_day_id ? [index] : []);
    // A split day can occur more than once in a multiweek cycle. Choose the
    // nearest occurrence; prefer forward on ties, without reordering the split.
    const distance = (index: number) => Math.min(
      normalizeBySize(index - expectedIndex, cycle.length),
      normalizeBySize(expectedIndex - index, cycle.length),
    );
    candidates.sort((a, b) => distance(a) - distance(b)
      || normalizeBySize(a - expectedIndex, cycle.length) - normalizeBySize(b - expectedIndex, cycle.length));
    anchorIndex = candidates[0];
    anchorDate = performedDate;
  }
  return cycle[normalizeBySize(anchorIndex + differenceInCalendarDays(date, anchorDate), cycle.length)];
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
