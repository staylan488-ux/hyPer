// The Log food sheet's saving rules, on the shared helpers
// (src/lib/saveNutritionEntry, foodPersistence, manualFood, photoReview,
// saveMealComposition).
import { format, isSameDay, startOfDay } from 'date-fns';

import { toLocalTimeInput } from '@/lib/foodLoggerUtils';
import { entryWriteId, type PendingEntryId } from '@/lib/pendingEntryId';
import { buildEntryPayload, persistNutritionEntry, type NutritionEntryPayload } from '@/lib/saveNutritionEntry';
import { noSignInMessage } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { savedEntry } from '@/lib/savedEntry';
import { useAuthStore } from '@/stores/authStore';
import type { Food, NutritionGroup } from '@/types';

import { useFuelStore, type FoodLog } from './fuel';
import { usesLiveClockForDay } from './meals';

/** When an entry is logged and where it goes. */
export type When = { date: Date; time: string; groupId: string | null };

export const SAVE_FAILED = 'Could not save this entry. Your changes are still here. Please try again.';

/**
 * The logger's defaults: an edit keeps its day (read at noon) and its time;
 * a new entry on today (or yesterday during 00:00–03:59) takes the live clock,
 * and other past days start at midnight.
 * Snap a meal supplies its validated press time, even across midnight.
 */
export function initialWhen(entry: FoodLog | null, selectedKey: string, groups: NutritionGroup[], fallbackGroupId: string | null, pressedAt?: Date | null): When {
  const day = entry?.date ?? selectedKey;
  const parsed = new Date(`${day}T12:00:00`);
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const now = new Date();
  // An edit without a saved time reads its day at noon (today takes the clock);
  // a new entry takes the live clock on today or late-night yesterday, else midnight.
  const clockSource = !entry && pressedAt
    ? pressedAt
    : entry
      ? (isSameDay(date, now) ? now : date)
      : usesLiveClockForDay(date, now)
        ? now
        : startOfDay(date);
  let groupId = entry ? entry.group_id ?? null : fallbackGroupId;
  // Older entries can name a meal without an id. A null label also belongs
  // to unnamed meals and snacks, so it must never match a No meal entry.
  if (entry?.meal_type && !groupId) {
    groupId = groups.find((group) => group.label === entry.meal_type)?.id ?? null;
  }
  return { date, time: toLocalTimeInput(entry?.logged_at ?? null, clockSource), groupId };
}

/** True when the entry's day is the page's day, so that day's groups apply. */
export function usesDayGroups(when: When, selectedKey: string): boolean {
  return format(when.date, 'yyyy-MM-dd') === selectedKey;
}

/**
 * Watches the food log for the entry being saved. A read can show it before
 * its save is answered, and Close the gap can be left mid-save: from then on
 * the person may edit or delete it, which a second try would undo.
 */
function watchForEntry(id: string, payload: NutritionEntryPayload) {
  let seen = false;
  const look = ({ logs }: { logs: FoodLog[] }) => {
    // An earlier save of this entry with other values is not this one.
    seen ||= logs.some((log) => log.id === id
      && log.food_id === payload.food_id
      && Number(log.servings) === payload.servings
      && log.date === payload.date
      && (log.group_id ?? null) === payload.group_id
      && log.logged_at != null && Date.parse(log.logged_at) === Date.parse(payload.logged_at));
  };
  look(useFuelStore.getState());
  return { seen: () => seen, stop: useFuelStore.subscribe(look) };
}

/**
 * Saves one entry: an update by id when editing, else an upsert under the
 * retry-safe id (an explicit retry id wins, as for meal and photo items).
 */
export async function saveFoodEntry(input: {
  foodId: string;
  /** The food logged, so Fuel can show the entry once it is saved; without it, once the month is read again. */
  food?: Food;
  servings: number;
  source: string;
  when: When;
  groups: NutritionGroup[];
  editingId?: string;
  pending: PendingEntryId;
  retryId?: string;
}): Promise<void> {
  const group = input.groups.find((candidate) => candidate.id === input.when.groupId) ?? null;
  const userId = useAuthStore.getState().user?.id;
  // The last one built is the one that was saved.
  let payload!: ReturnType<typeof buildEntryPayload>;
  const payloadFor = (target: NutritionGroup | null) => (payload = buildEntryPayload({
    foodId: input.foodId,
    servings: input.servings,
    source: input.source,
    entryDate: input.when.date,
    time: input.when.time,
    group: target,
  }));
  const writeId = entryWriteId(Boolean(input.editingId), input.retryId, input.pending);
  let seen = false;
  const save = async (payload: NutritionEntryPayload) => {
    if (input.editingId || !writeId) return persistNutritionEntry(payload, input.editingId, writeId);
    const watch = watchForEntry(writeId, payload);
    try {
      await persistNutritionEntry(payload, undefined, writeId, undefined, watch.seen);
    } finally {
      seen = watch.seen();
      watch.stop();
    }
  };
  try {
    await save(payloadFor(group));
  } catch (failure) {
    // The meal was deleted on another device (its foreign key is gone): save
    // the entry Unassigned instead of failing on every retry.
    if (!group || (failure as { code?: string } | null)?.code !== '23503') throw failure;
    await save(payloadFor(null));
  }
  // confirmed: the next save is a new entry
  // Multi-item logging can stop after this item; its old reminder must go
  // even if a later item fails before the sheet's completion refresh.
  useFuelStore.getState().invalidateTotals();
  const savedId = input.editingId ?? writeId;
  // Not on another account's day, if that changed meanwhile; nor one seen
  // already, which may have been changed since.
  if (input.food && !seen && savedId && userId && userId === useAuthStore.getState().user?.id) {
    useFuelStore.getState().showSaved(savedEntry(userId, savedId, payload, input.food), Boolean(input.editingId));
  }
  if (!input.retryId) input.pending.clear();
}

/** Shows entries just confirmed, and drops month reads that left before them. */
export function showSavedEntries(entries: ReturnType<typeof savedEntry>[], edited: boolean, removed: readonly string[]) {
  const fuel = useFuelStore.getState();
  fuel.invalidateTotals();
  // A photo meal sent again as other foods: the ones it replaces were on the server, and may be on screen.
  if (removed.length > 0) fuel.hideRemoved(removed);
  for (const entry of entries) fuel.showSaved(entry, edited);
}

/** The session's access token for the food worker, or a message saying what to do about there being none. */
export async function workerAccessToken(): Promise<string> {
  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error(noSignInMessage(error, 'Your session expired. Please sign out and sign back in.'));
  return token;
}

/** "HH:mm" to a Date on the entry's day, for the time picker. */
export function timeAsDate(day: Date, time: string): Date {
  const [hours = 12, minutes = 0] = time.split(':').map(Number);
  const value = new Date(day);
  value.setHours(Number.isFinite(hours) ? hours : 12, Number.isFinite(minutes) ? minutes : 0, 0, 0);
  return value;
}
