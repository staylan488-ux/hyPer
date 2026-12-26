// The food log behind Fuel and Today, read and written through the shared
// nutrition helpers.
//
// Fuel shows one month at a time: the selected day's entries and meal groups
// come from the loaded month. Today's totals are kept apart so Today stays
// right while Fuel looks at another month.
import { addDays, endOfMonth, format, parseISO, startOfMonth, startOfWeek } from 'date-fns';
import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { fetchNutritionLogsWithFoods } from '@/lib/nutritionLogQueries';
import {
  createNutritionGroup,
  deleteNutritionEntry,
  restoreNutritionEntry,
  deleteNutritionGroup,
  ensureDefaultGroups,
  mergeGroups,
  moveEntryToGroup,
  moveEntryToPreviousDay,
  reorderNutritionGroup,
} from '@/lib/nutritionDay';
import { sortNutritionGroups } from '@/lib/nutritionGroups';
import { sumMacros, type MacroTotals } from '@/lib/nutritionMacros';
import { buildRepeatedEntries, entriesInMeal, matchingGroup, saveRepeatedEntries } from '@/lib/repeatEntries';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import type { Food, NutritionGroup, NutritionLog } from '@/types';

import { createKeptMonths } from './keptMonths';
import { mealForTime } from './meals';

export type FoodLog = NutritionLog & { created_at?: string | null; food: Food | null };

const FOOD_COLUMNS = 'id, user_id, name, description, calories, protein, carbs, fat, serving_size, serving_unit, source, fdc_id';

export const dayKey = (date: Date) => format(date, 'yyyy-MM-dd');
export const today = () => dayKey(new Date());

/** Refresh the destination label even if a sheet stays untouched at midnight. */
export function useTodayKey(): string {
  return useFuelStore(today);
}
const monthOf = (key: string) => key.slice(0, 7);

export { isLateNightTime, LATE_NIGHT_END_HOUR, mealForTime, usesLiveClockForDay } from './meals';

const emptyTotals: MacroTotals = { calories: 0, protein: 0, carbs: 0, fat: 0 };

type FuelState = {
  /** The day Fuel shows. */
  selected: string;
  /** The month whose entries are loaded (yyyy-MM), or null before the first load. */
  loadedMonth: string | null;
  logs: FoodLog[];
  groups: NutritionGroup[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  todayKey: string;
  todayTotals: MacroTotals;
  /** The account and day whose totals have actually loaded, including an empty day. */
  todayLoadedForUserId: string | null;
  todayLoadedKey: string | null;
  /** A confirmed write changed the log; reminders wait for a new read. */
  totalsNeedRefresh: boolean;
  /** Monotonic counter bumped on nutrition writes (used by recent-foods cache refresh). */
  writeRevision: number;
  /** The day whose totals are the phone's copy (launchCache.ts) until a read for it lands; no loaded marker. */
  todayCopyKey: string | null;
  /** Shows a day, loading its month when needed. */
  select: (key: string) => void;
  /** Reloads the shown month (and today's totals when today is in another month). */
  refresh: () => Promise<void>;
  invalidateTotals: () => void;
  /** Invalidate totals after a confirmed nutrition write, then reconcile them. */
  refreshAfterWrite: () => Promise<void>;
  /** Shows an entry whose save (or, with `edited`, whose edit) the server has confirmed, until the month is read again. */
  showSaved: (entry: FoodLog, edited?: boolean) => void;
  /** Takes entries the server has removed off the screen, until the month is read again. */
  hideRemoved: (ids: readonly string[]) => void;
  /** The account load: today's totals; Fuel left on the old today moves on. */
  loadToday: (key?: string) => Promise<void>;
  /** Creates a day's missing Breakfast, Lunch and Dinner (a failed day is not retried this session). */
  ensureDayGroups: (key: string) => Promise<void>;
  changePortion: (entry: FoodLog, servings: number) => Promise<boolean>;
  deleteEntry: (id: string) => Promise<boolean>;
  /** Undo for a delete: puts the entry back as it was, once its delete has finished. */
  restoreEntry: (log: FoodLog) => Promise<boolean>;
  moveEntry: (id: string, groupId: string | null) => Promise<boolean>;
  moveEntryToYesterday: (id: string) => Promise<boolean>;
  /** Logs a past day's entries again today, in the matching meal, then shows today. */
  copyToToday: (entries: FoodLog[], group: NutritionGroup | null) => Promise<boolean>;
  /** Makes a meal or snack on the day shown: the group made, or null when it was not. */
  addGroup: (kind: 'meal' | 'snack') => Promise<NutritionGroup | null>;
  reorderGroup: (groupId: string, direction: -1 | 1, visible?: ReadonlySet<string>) => Promise<boolean>;
  deleteGroup: (group: NutritionGroup) => Promise<boolean>;
};

/** A cached or fetched zero is meaningful. An empty store has no figure yet. */
export const hasTodayTotals = (state: Pick<FuelState, 'todayKey' | 'todayLoadedKey'> & { todayCopyKey?: string | null }): boolean =>
  state.todayLoadedKey === state.todayKey || state.todayCopyKey === state.todayKey;

/**
 * Today's totals as Today shows them: nothing eaten until they have loaded for
 * the current today, or the phone's copy of the current today stands in
 * (restoreFuelCopy). A new day whose read failed keeps the old day's totals in
 * the store (still right for that day); they are never shown as today's.
 */
export const todayTotalsShown = (state: Pick<FuelState, 'todayKey' | 'todayLoadedKey' | 'todayTotals'> & { todayCopyKey?: string | null }): MacroTotals =>
  hasTodayTotals(state) ? state.todayTotals : emptyTotals;

// The latest month request wins; an older answer is dropped.
let monthRequest = 0;
let todayRequest = 0;
// Entries moved to another meal here: a month read that left before a move would put its entry back.
let entryMoves = 0;
// Days whose meals could not be made: tried again once the month can be read, or Log food asks for them.
const defaultsFailed = new Set<string>();
// A second caller waits for the same creation instead of reading before it lands.
const defaultsInFlight = new Map<string, Promise<void>>();
// A copy's row ids until it is confirmed, so a retry after a lost answer rewrites the same rows.
const copyIds = new Map<string, string[]>();
// The month on screen as a copy, until a real read replaces it: today's from
// the phone (launchCache.ts), or one read earlier this launch and kept.
let monthFromCopy: false | 'phone' | 'kept' = false;
// Months read earlier, good until this app changes the food log or its meals.
let edits = 0;
const kept = createKeptMonths<{ logs: FoodLog[]; groups: NutritionGroup[] }>(() => String(edits));
// When the read of the month on screen began; null while it is a copy.
let shownSince: string | null = null;
const deletedEntries = new Map<string, Promise<boolean>>();
// Undo's writes on their way, so a second Undo waits for the first instead of writing again.
const restoringEntries = new Map<string, Promise<boolean>>();

/** The same entries with the same amounts and figures, in any order. */
function sameEntries(a: readonly FoodLog[], b: readonly FoodLog[]): boolean {
  const written = (logs: readonly FoodLog[]) => logs
    .map(({ id, food_id, servings, food }) => JSON.stringify([id, food_id, servings, food?.calories, food?.protein, food?.carbs, food?.fat]))
    .sort().join();
  return written(a) === written(b);
}

/** A month's entries and meal groups, or null when either could not be read. */
async function readMonth(userId: string, month: string, expectedFoodIds?: string[]): Promise<{ logs: FoodLog[]; groups: NutritionGroup[] } | null> {
  const start = parseISO(`${month}-01`);
  const from = dayKey(startOfMonth(start));
  const to = dayKey(endOfMonth(start));
  const [logs, groups] = await Promise.all([
    fetchNutritionLogsWithFoods<NutritionLog, Food>(userId, { from, to }, '*', FOOD_COLUMNS, expectedFoodIds),
    supabase
      .from('nutrition_groups')
      .select('*')
      .eq('user_id', userId)
      .gte('date', from)
      .lte('date', to)
      .order('sort_order', { ascending: true }),
  ]);
  if (logs.error || !logs.data || groups.error) return null;
  return { logs: logs.data as FoodLog[], groups: (groups.data ?? []) as NutritionGroup[] };
}

export const useFuelStore = create<FuelState>((set, get) => {
  /** Leaves the month on screen for `month`, shown at once when it was read before. */
  const turnTo = (month: string, request: number) => {
    const { loadedMonth, logs, groups } = get();
    if (loadedMonth) kept.keep(loadedMonth, { logs, groups }, shownSince);
    const show = (copy: { logs: FoodLog[]; groups: NutritionGroup[] } | null) => {
      if (!copy || request !== monthRequest || get().loadedMonth === month) return;
      monthFromCopy = 'kept';
      shownSince = null;
      set({ loadedMonth: month, logs: copy.logs.filter((log) => !deletedEntries.has(log.id)), groups: copy.groups, status: 'ready' });
    };
    show(kept.get(month));
    // From here, so coming straight back is noticed even while the sign-in is being renewed.
    if (loadedMonth && get().loadedMonth !== month) set({ status: 'loading' });
    void kept.coming(month)?.then(show);
  };

  const loadMonth = async (month: string): Promise<void> => {
    const isCurrent = captureAccountScope();
    const request = ++monthRequest;
    const movesBefore = entryMoves;
    const since = kept.now();
    // A month already on screen keeps what it shows.
    const notRead = () => set({ status: get().loadedMonth === month ? 'ready' : 'error' });
    if (get().loadedMonth !== month) turnTo(month, request);
    const userId = await getSessionUserId();
    if (request !== monthRequest || !isCurrent()) return;
    if (!userId) {
      if (get().status === 'loading') notRead();
      return;
    }
    const { loadedMonth, logs: shown } = get();
    // A reload of the month on screen reads its foods alongside its logs.
    const expectedFoodIds = loadedMonth === month ? shown.map((log) => log.food_id) : undefined;
    set({ status: loadedMonth === month ? 'ready' : 'loading' });
    const read = await readMonth(userId, month, expectedFoodIds);
    if (request !== monthRequest || !isCurrent()) return;
    if (movesBefore !== entryMoves) return loadMonth(month);
    if (!read) return notRead();
    const logs = read.logs.filter((log) => !deletedEntries.has(log.id));
    const { todayKey } = get();
    monthFromCopy = false;
    shownSince = since;
    set({
      loadedMonth: month,
      logs,
      groups: read.groups,
      status: 'ready',
      ...(monthOf(todayKey) === month ? {
        todayTotals: sumMacros(logs.filter((log) => log.date === todayKey)),
        todayLoadedForUserId: userId,
        todayLoadedKey: todayKey,
        todayCopyKey: null,
        totalsNeedRefresh: false,
      } : {}),
    });
    defaultsFailed.clear();
    void get().ensureDayGroups(get().selected);
  };

  const dayGroups = (key = get().selected) => sortNutritionGroups(get().groups.filter((group) => group.date === key));
  const dayLogs = (key = get().selected) => get().logs.filter((log) => log.date === key);
  const syncTodayTotals = () => {
    const { todayKey, loadedMonth, logs } = get();
    if (loadedMonth === monthOf(todayKey)) set({ todayTotals: sumMacros(logs.filter((log) => log.date === todayKey)) });
  };
  // An edit while the month on screen is the phone's copy: the account load's
  // first read may have left before it and would bring the old rows back, so
  // that read is dropped and the month is read again once the edit settles.
  // Every edit also ends what is kept of other months.
  const editsCopy = <A extends unknown[], R>(edit: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    const copy = monthFromCopy !== false;
    if (copy) monthRequest += 1;
    try {
      return await edit(...args);
    } finally {
      edits += 1;
      if (copy) void loadMonth(monthOf(get().selected));
    }
  };

  /** Saves a portion and shows it. The month is read again by changePortion, once the change is counted. */
  const savePortion = editsCopy(async (entry: FoodLog, servings: number) => {
    if (!Number.isFinite(servings) || servings <= 0) return false;
    const current = captureAccountScope();
    const userId = await getSessionUserId();
    if (!current() || !userId || userId !== entry.user_id) return false;
    // Only the amount changes. A concurrent food substitution or portion
    // edit should never silently apply yesterday's draft to a new serving.
    const { data, error } = await supabase.from('nutrition_logs')
      .update({ servings })
      .eq('user_id', userId).eq('id', entry.id).eq('food_id', entry.food_id)
      .eq('date', entry.date).eq('servings', entry.servings)
      .select('id').maybeSingle();
    if (!current() || error || !data) return false;
    get().invalidateTotals();
    set({ logs: get().logs.map((item) =>
      item.id === entry.id && item.food_id === entry.food_id ? { ...item, servings } : item) });
    syncTodayTotals();
    return true;
  });

  return {
    selected: today(),
    loadedMonth: null,
    logs: [],
    groups: [],
    status: 'idle',
    todayKey: today(),
    todayTotals: emptyTotals,
    todayLoadedForUserId: null,
    todayLoadedKey: null,
    todayCopyKey: null,
    totalsNeedRefresh: false,
    writeRevision: 0,

    select: (key) => {
      set({ selected: key });
      // Also back before another month arrived, whose read would replace this one.
      if (monthOf(key) !== get().loadedMonth || get().status === 'loading') void loadMonth(monthOf(key));
      else void get().ensureDayGroups(key);
    },

    refresh: async () => {
      const { selected, todayKey } = get();
      await Promise.all([
        loadMonth(monthOf(selected)),
        monthOf(todayKey) !== monthOf(selected) ? get().loadToday(todayKey) : undefined,
      ]);
    },

    invalidateTotals: () => {
      // A read started before the write must not mark the old totals current.
      monthRequest += 1;
      todayRequest += 1;
      edits += 1;
      set((state) => ({ totalsNeedRefresh: true, writeRevision: state.writeRevision + 1 }));
    },

    refreshAfterWrite: async () => {
      get().invalidateTotals();
      // The write is already confirmed. A read failure must not turn it into
      // a failed save (and invite a duplicate); the next refresh retries it.
      await get().refresh().catch(() => {});
    },

    showSaved: (entry, edited = false) => {
      const { loadedMonth, logs, groups } = get();
      const shown = logs.find((log) => log.id === entry.id);
      const inMonth = loadedMonth === monthOf(entry.date);
      // The read behind the save decides instead for a new entry a read has
      // already brought (it may have been changed since), an edited one no
      // longer here, and one whose meal or month is not loaded.
      if (edited !== Boolean(shown) || deletedEntries.has(entry.id) || (!inMonth && !shown)) return;
      if (inMonth && entry.group_id && !groups.some((group) => group.id === entry.group_id)) return;
      // Entries of the same minute show newest first, by when they were made.
      const row: FoodLog = { created_at: new Date().toISOString(), ...shown, ...entry };
      set({
        logs: !shown ? [...logs, row]
          : inMonth ? logs.map((log) => (log.id === entry.id ? row : log))
          : logs.filter((log) => log.id !== entry.id),
      });
      syncTodayTotals();
    },

    hideRemoved: (ids) => {
      set({ logs: get().logs.filter((log) => !ids.includes(log.id)) });
      syncTodayTotals();
    },

    loadToday: async (key = today()) => {
      const isCurrent = captureAccountScope();
      const request = ++todayRequest;
      const previous = get().todayKey;
      if (previous !== key && get().selected === previous) set({ selected: key });
      set({ todayKey: key });
      if (monthOf(key) === monthOf(get().selected)) {
        await loadMonth(monthOf(key));
        return;
      }
      const userId = await getSessionUserId();
      if (!userId || !isCurrent() || request !== todayRequest) return;
      const { data, error } = await fetchNutritionLogsWithFoods<NutritionLog, Food>(
        userId,
        { from: key, to: key },
        '*',
        FOOD_COLUMNS,
      );
      if (!error && data && get().todayKey === key && isCurrent() && request === todayRequest) {
        // Today changed elsewhere since its month was kept: an edit on that older
        // list would count today without the change, so the month is read first.
        const before = kept.get(monthOf(key))?.logs.filter((log) => log.date === key);
        if (before && !sameEntries(before, data)) kept.drop(monthOf(key));
        set({ todayTotals: sumMacros(data.filter((log) => !deletedEntries.has(log.id))), todayLoadedForUserId: userId, todayLoadedKey: key, todayCopyKey: null, totalsNeedRefresh: false });
      }
    },

    ensureDayGroups: (key) => {
      if (monthFromCopy || get().loadedMonth !== monthOf(key) || defaultsFailed.has(key)) return Promise.resolve();
      const running = defaultsInFlight.get(key);
      if (running) return running;
      const groups = dayGroups(key);
      const task = (async () => {
        const userId = await getSessionUserId();
        if (!userId) return;
        const result = await ensureDefaultGroups(userId, key, groups);
        if (!result) return;
        if (!result.ok) {
          if (!result.inserted) defaultsFailed.add(key);
          // Only while it is still the month to show: this would bring it back over the one chosen since.
          if (monthOf(get().selected) === monthOf(key)) await loadMonth(monthOf(key));
          return;
        }
        if (get().loadedMonth === monthOf(key)) set({ groups: mergeGroups(get().groups, result.groups) });
      })().finally(() => {
        defaultsInFlight.delete(key);
      });
      defaultsInFlight.set(key, task);
      return task;
    },

    deleteEntry: editsCopy(async (id: string) => {
      const existing = deletedEntries.get(id);
      if (existing) return existing;
      const isCurrent = captureAccountScope();
      const removed = get().logs.find((log) => log.id === id);
      const deletion = deleteNutritionEntry(id).catch(() => false);
      deletedEntries.set(id, deletion);
      // gone at once, back if the delete fails (no confirm);
      // Today and the widgets follow at once too
      set((state) => ({ logs: state.logs.filter((log) => log.id !== id), writeRevision: state.writeRevision + 1 }));
      syncTodayTotals();
      const ok = await deletion;
      if (!isCurrent() || deletedEntries.get(id) !== deletion) return ok;
      if (!ok) {
        // A failed answer may have come after the row went. It shows again
        // meanwhile; older reads are dropped and the shown month and today's
        // totals read again, so the server decides.
        deletedEntries.delete(id);
        if (removed && get().loadedMonth === monthOf(removed.date) && !get().logs.some((log) => log.id === id)) {
          set({ logs: [...get().logs, removed] });
          syncTodayTotals();
        }
        void get().refreshAfterWrite();
      }
      return ok;
    }),

    restoreEntry: editsCopy((log: FoodLog) => {
      const running = restoringEntries.get(log.id);
      if (running) return running;
      const restoring = (async () => {
        const isCurrent = captureAccountScope();
        // The delete lands first, so the entry is never written and then removed.
        await deletedEntries.get(log.id);
        if (!isCurrent()) return false;
        // restoreNutritionEntry writes only the row's own columns, never the joined food.
        const ok = await restoreNutritionEntry(log).catch(() => false);
        if (!isCurrent()) return ok;
        // Put back, or perhaps put back (a lost answer): from here the server's
        // own reads decide whether it shows. Reads that left before this are
        // dropped (they may predate the delete or the write), and the shown
        // month and today's totals, wherever Fuel is, read again.
        deletedEntries.delete(log.id);
        if (ok && get().loadedMonth === monthOf(log.date) && !get().logs.some((candidate) => candidate.id === log.id)) {
          set({ logs: [...get().logs, log] });
        }
        if (ok) syncTodayTotals();
        void get().refreshAfterWrite();
        return ok;
      })().finally(() => restoringEntries.delete(log.id));
      restoringEntries.set(log.id, restoring);
      return restoring;
    }),

    changePortion: async (entry, servings) => {
      const changed = await savePortion(entry, servings);
      if (changed) void get().refresh().catch(() => {});
      return changed;
    },

    moveEntry: editsCopy(async (id: string, groupId: string | null) => {
      // a dropped connection reports a failure instead of nothing at all
      const patch = await moveEntryToGroup(id, groupId, dayGroups(), dayLogs()).catch(() => null);
      if (!patch) return false;
      entryMoves += 1;
      set({ logs: get().logs.map((log) => (log.id === id ? { ...log, ...patch } : log)) });
      return true;
    }),

    moveEntryToYesterday: async (id) => {
      const find = () => get().logs.find((candidate) => candidate.id === id);
      const log = find();
      const moved = log && await moveEntryToPreviousDay(log).catch(() => null);
      if (!moved) return false;
      const read = get().refreshAfterWrite();
      get().showSaved({ ...log, ...find(), ...moved }, true);
      // Still on its old day here: the read moves it.
      if (find()?.date === log.date) await read;
      return true;
    },

    copyToToday: async (entries, group) => {
      const isCurrent = captureAccountScope();
      const copied = entries.filter((log) => log.food);
      const userId = await getSessionUserId();
      if (!userId || copied.length === 0) return false;
      const key = today();
      // Today's meals, with Breakfast, Lunch and Dinner made if missing (read
      // directly, not from the month, while Fuel shows another month or the
      // phone's copy of this one).
      const targetGroups = await loadDayGroups(key);
      // Copied without knowing them, a meal would land in Unassigned.
      if (!targetGroups && group) return false;
      const sourceGroups = group ? sortNutritionGroups(get().groups.filter((candidate) => candidate.date === group.date)) : [];
      const target = matchingGroup(group, sourceGroups, targetGroups ?? []);
      const retryKey = `${key}:${target?.id ?? ''}:${copied.map((log) => log.id).join(',')}`;
      const ids = copyIds.get(retryKey) ?? copied.map(() => crypto.randomUUID());
      copyIds.set(retryKey, ids);
      let rows = buildRepeatedEntries(copied, key, target);
      let saved = await saveRepeatedEntries(userId, rows, ids).catch(() => ({ ok: false as const, code: null }));
      // Today's meal was deleted on another device: log the copy Unassigned, as a single entry does.
      if (!saved.ok && saved.code === '23503' && target) {
        rows = buildRepeatedEntries(copied, key, null);
        saved = await saveRepeatedEntries(userId, rows, ids).catch(() => ({ ok: false as const, code: null }));
      }
      if (!saved.ok) return false;
      // Counted before today shows, or a month kept from before the copy would show without it.
      edits += 1;
      copyIds.delete(retryKey);
      if (!isCurrent()) return true;
      get().select(key);
      const read = get().refreshAfterWrite();
      rows.forEach((row, index) => get().showSaved({
        ...row, source: row.source as FoodLog['source'], id: ids[index], user_id: userId, food: copied[index].food,
      }));
      // Today's month is not on screen yet: the read brings them.
      if (!ids.every((id) => get().logs.some((log) => log.id === id))) await read;
      return true;
    },

    addGroup: editsCopy(async (kind: 'meal' | 'snack') => {
      const userId = await getSessionUserId();
      if (!userId) return null;
      const result = await createNutritionGroup(userId, get().selected, kind, dayGroups());
      if (!result.ok) {
        if (result.inserted) await get().refresh();
        return null;
      }
      set({ groups: mergeGroups(get().groups, result.groups) });
      return result.created;
    }),

    reorderGroup: editsCopy(async (groupId: string, direction: -1 | 1, visible?: ReadonlySet<string>) => {
      const result = await reorderNutritionGroup(dayGroups(), groupId, direction, visible).catch(() => null);
      if (!result) return false;
      if (!result.ok) {
        await get().refresh();
        return false;
      }
      set({ groups: mergeGroups(get().groups, result.groups) });
      return true;
    }),

    deleteGroup: editsCopy(async (group: NutritionGroup) => {
      if (!(await deleteNutritionGroup(group).catch(() => false))) {
        // As a failed entry delete: either step may have landed before its
        // answer was lost, so older reads are dropped and the shown month and
        // today's totals read again, and the server decides the grouping.
        void get().refreshAfterWrite();
        return false;
      }
      set({
        groups: get().groups.filter((candidate) => candidate.id !== group.id),
        logs: get().logs.map((log) => (log.group_id === group.id ? { ...log, group_id: null, meal_type: null } : log)),
      });
      return true;
    }),
  };
});

/** The selected day's entries and groups, from the loaded month. */
export function useFuelDay() {
  const selected = useFuelStore((state) => state.selected);
  const logs = useFuelStore((state) => state.logs);
  const groups = useFuelStore((state) => state.groups);
  const loadedMonth = useFuelStore((state) => state.loadedMonth);
  const status = useFuelStore((state) => state.status);
  const loaded = loadedMonth === monthOf(selected);
  return {
    selected,
    loaded,
    status,
    logs: loaded ? logs.filter((log) => log.date === selected) : [],
    groups: loaded ? sortNutritionGroups(groups.filter((group) => group.date === selected)) : [],
  };
}

/**
 * The entries already in the meal today that a copy of `group` would go into,
 * or null when today's month is not loaded (not known here).
 */
export function todayLogsInMatchingMeal(group: NutritionGroup | null): FoodLog[] | null {
  const { loadedMonth, logs } = useFuelStore.getState();
  const key = today();
  if (loadedMonth !== monthOf(key) || monthFromCopy) return null;
  const todayGroups = groupsForDay(key);
  const target = matchingGroup(group, group ? groupsForDay(group.date) : [], todayGroups);
  return entriesInMeal(logs.filter((log) => log.date === key), todayGroups, target);
}

/** Groups of any day in the loaded month (the logger's "Add to" for an entry's own day). */
export function groupsForDay(key: string): NutritionGroup[] {
  return sortNutritionGroups(useFuelStore.getState().groups.filter((group) => group.date === key));
}

async function readDayGroups(userId: string, key: string): Promise<NutritionGroup[] | null> {
  const { data, error } = await supabase.from('nutrition_groups').select('*').eq('user_id', userId).eq('date', key);
  return error ? null : sortNutritionGroups((data ?? []) as NutritionGroup[]);
}

/**
 * A day's meal groups for the Log food sheet and Copy to today, with the day's
 * Breakfast, Lunch and Dinner made if missing: from the loaded month, else
 * read directly (Log food from Today while Fuel shows another month). When they
 * can't be read or made, the phone's copy of them, or null without one: every
 * day has its meals, so none means they are not known.
 */
export async function loadDayGroups(key: string): Promise<NutritionGroup[] | null> {
  const store = useFuelStore.getState();
  if (store.loadedMonth === monthOf(key) && !monthFromCopy) {
    defaultsFailed.delete(key);
    await store.ensureDayGroups(key);
    return orUnknown(groupsForDay(key));
  }
  const userId = await getSessionUserId();
  const groups = userId ? await readDayGroups(userId, key) : null;
  if (!userId || !groups) return orUnknown(groupsForDay(key));
  const made = await ensureDefaultGroups(userId, key, groups).catch(() => null);
  if (made?.ok) return sortNutritionGroups(made.groups);
  // made by another save meanwhile (one Breakfast a day), or made but not put in order
  return orUnknown(made ? (await readDayGroups(userId, key)) ?? groups : groups);
}

const orUnknown = (groups: NutritionGroup[]) => (groups.some((group) => group.label) ? groups : null);

/** The day's named meal that fits the time (breakfast, lunch or dinner), or null in small hours / if missing. */
export function suggestedGroup(groups: NutritionGroup[], at = new Date()): NutritionGroup | null {
  const meal = mealForTime(at);
  return meal ? groups.find((group) => group.label === meal) ?? null : null;
}

export const isFuelMonthFromCopy = () => monthFromCopy !== false;
/** The month on screen is still what the phone kept from another launch. */
export const isFuelMonthFromPhone = () => monthFromCopy === 'phone';

/** The food read earlier for a month Fuel is not showing, or null. */
export const keptFuelLogs = (month: string): FoodLog[] | null => kept.get(month)?.logs ?? null;

/** Reads a month quietly, so choosing a day in it shows that day at once. */
export async function prepareFuelMonth(month: string, visible = false) {
  if (useFuelStore.getState().loadedMonth === month) return null;
  kept.prepare(month, async () => {
    const userId = await getSessionUserId();
    return userId ? readMonth(userId, month) : null;
  }, visible);
  await kept.coming(month);
  return keptFuelLogs(month);
}

/** Read ahead by one swipe. When the strip shows, cover all three Monday–Sunday pages. */
export function fuelMonthBeside(key: string, strip = false): string | null {
  const day = parseISO(key);
  const start = strip ? startOfWeek(day, { weekStartsOn: 1 }) : day;
  return [-7, strip ? 13 : 7].map((days) => monthOf(dayKey(addDays(start, days)))).find((month) => month !== monthOf(key) && month <= monthOf(today())) ?? null;
}

/**
 * Launch: today's figures (and its month, when known) from the phone's copy.
 * No markers: widgets and the copy's own writer still wait for a real read.
 */
export function restoreFuelCopy(copy: {
  todayKey: string;
  totals: MacroTotals;
  month: { month: string; logs: FoodLog[]; groups: NutritionGroup[] } | null;
}): boolean {
  const state = useFuelStore.getState();
  if (state.loadedMonth !== null || state.status !== 'idle' || state.todayLoadedForUserId !== null || copy.todayKey !== today()) return false;
  const month = copy.month?.month === monthOf(copy.todayKey) ? copy.month : null;
  monthFromCopy = month ? 'phone' : false;
  useFuelStore.setState({
    selected: copy.todayKey,
    todayKey: copy.todayKey,
    todayTotals: copy.totals,
    // Today shows these figures (todayTotalsShown), with no loaded marker.
    todayCopyKey: copy.todayKey,
    ...(month ? { loadedMonth: month.month, logs: month.logs, groups: month.groups, status: 'ready' as const } : {}),
  });
  return true;
}

/** Sign-out: nothing of this account's food stays on screen or reaches the next account's widget. */
export function resetFuel() {
  monthFromCopy = false;
  shownSince = null;
  kept.clear();
  monthRequest += 1;
  todayRequest += 1;
  defaultsFailed.clear();
  defaultsInFlight.clear();
  copyIds.clear();
  deletedEntries.clear();
  restoringEntries.clear();
  const key = today();
  useFuelStore.setState({
    selected: key, loadedMonth: null, logs: [], groups: [], status: 'idle', todayKey: key,
    todayTotals: emptyTotals, todayLoadedForUserId: null, todayLoadedKey: null, todayCopyKey: null,
    totalsNeedRefresh: false, writeRevision: 0,
  });
}
