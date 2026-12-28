// Changes made to a day before it starts, kept on this phone per account until
// that workout starts. The rules are in lineupModel; starting the workout
// (useStartSession) saves them with it.
import { create } from 'zustand';

import { todayKey } from '@/lib/todayRefresh';
import type { Exercise, FlexiblePlanItem, SplitDay } from '@/types';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { useCurrentDayKey } from './accountData';
import { dayBase, dayItems, differsFromDay, heldLineup, lineupSession, type Lineup } from './lineupModel';
import type { SessionModel } from './sessionModel';

const lineupKey = (userId: string) => `hyper:lineup:${userId}`;
const NONE: Lineup[] = [];

const isLineup = (value: unknown): value is Lineup => {
  const entry = value as Partial<Lineup> | null;
  return Boolean(entry) && typeof entry?.dayId === 'string' && typeof entry.savedOn === 'string' && typeof entry.base === 'string'
    && Array.isArray(entry.items) && entry.items.every((item) => typeof item?.exercise_id === 'string') && Array.isArray(entry.exercises);
};

/** What this phone keeps for an account, read once a launch. */
const kept = new Map<string, Lineup[]>();
function keptLineups(userId: string): Lineup[] {
  let lineups = kept.get(userId);
  if (!lineups) {
    try {
      const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(lineupKey(userId)) ?? '[]');
      lineups = Array.isArray(saved) ? saved.filter(isLineup) : NONE;
    } catch {
      lineups = NONE;
    }
    kept.set(userId, lineups);
  }
  return lineups;
}

/** Each account's changes as made this launch. */
const useLineups = create<{ lineups: Record<string, Lineup[]> }>(() => ({ lineups: {} }));
const lineupsOf = (userId: string | null) => (userId ? useLineups.getState().lineups[userId] ?? keptLineups(userId) : NONE);

function save(userId: string, lineups: Lineup[]) {
  useLineups.setState((state) => ({ lineups: { ...state.lineups, [userId]: lineups } }));
  try {
    if (lineups.length > 0) globalThis.localStorage?.setItem(lineupKey(userId), JSON.stringify(lineups));
    else globalThis.localStorage?.removeItem(lineupKey(userId));
  } catch {
    // holds until the app closes
  }
}

/** A day as it will start, with whether it was changed; null with no day. */
export function useLineup(day: SplitDay | null | undefined): { session: SessionModel; changed: boolean } | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const today = useCurrentDayKey();
  const lineups = useLineups((state) => (userId ? state.lineups[userId] ?? keptLineups(userId) : NONE));
  if (!day) return null;
  const lineup = heldLineup(lineups, day, today);
  return { session: lineupSession(day, lineup, today), changed: lineup !== null };
}

/** The same, outside a component. */
export function lineupOf(day: SplitDay): SessionModel {
  const today = todayKey(new Date());
  return lineupSession(day, heldLineup(lineupsOf(useAuthStore.getState().user?.id ?? null), day, today), today);
}

/**
 * Changes a day for the next time it is trained. `brought` is an exercise the
 * day does not carry (a swap's, an added one's). Changed back to the day as
 * planned, nothing is kept.
 */
export function changeLineup(day: SplitDay, change: (items: FlexiblePlanItem[]) => FlexiblePlanItem[], brought?: Exercise) {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) return;
  const today = todayKey(new Date());
  const all = lineupsOf(userId);
  const held = heldLineup(all, day, today);
  const items = change(held?.items ?? dayItems(day));
  const others = all.filter((entry) => entry.dayId !== day.id);
  if (!differsFromDay(items, day)) return save(userId, others);
  const used = new Set(items.map((item) => item.exercise_id));
  const exercises = [...(held?.exercises ?? []).filter((exercise) => exercise.id !== brought?.id), ...(brought ? [brought] : [])]
    .filter((exercise) => used.has(exercise.id));
  save(userId, [...others, { dayId: day.id, savedOn: today, base: dayBase(day), items, exercises }]);
}

/** An exercise brought into a changed day, renewed after its maker edited it. */
export function renewInLineups(row: Exercise) {
  const userId = useAuthStore.getState().user?.id;
  if (!userId || !lineupsOf(userId).some((entry) => entry.exercises.some((exercise) => exercise.id === row.id))) return;
  save(userId, lineupsOf(userId).map((entry) => ({ ...entry, exercises: entry.exercises.map((exercise) => (exercise.id === row.id ? row : exercise)) })));
}

/** Back to the day as planned. */
export function resetLineup(dayId: string) {
  const userId = useAuthStore.getState().user?.id;
  if (userId) save(userId, lineupsOf(userId).filter((entry) => entry.dayId !== dayId));
}

/** A loaded program's day, by id. */
export function programDay(dayId: string): SplitDay | null {
  const { activeSplit, splits } = useAppStore.getState();
  return [activeSplit, ...splits].flatMap((split) => split?.days ?? []).find((day) => day.id === dayId) ?? null;
}

/** What Start saves with the workout: the day's changes, or nothing when it is as planned. */
export function startingItems(dayId: string): FlexiblePlanItem[] | undefined {
  const day = programDay(dayId);
  return day ? heldLineup(lineupsOf(useAuthStore.getState().user?.id ?? null), day, todayKey(new Date()))?.items : undefined;
}
