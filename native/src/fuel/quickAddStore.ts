// Scoped session state for Log food's quick-add rows and in-flight sheet claims.
// Kept in Zustand rather than LoggerContext so tapping + on one row re-renders
// only that row — never sibling rows, the header, the picker, or hidden tabs.
import { create } from 'zustand';

import type { PendingEntryId } from '@/lib/pendingEntryId';
import type { NutritionGroup } from '@/types';
import type { When } from '~/lib/foodLogger';

/** `error` may be in the log; `unsent` is not: the day's meals could not be read, so nothing was sent. */
export type QuickAddState = 'saving' | 'done' | 'error' | 'unsent';
const isFailed = (state: QuickAddState) => state === 'error' || state === 'unsent';

/**
 * A quick add not confirmed yet: its retry-safe id, and the time, meal and
 * day groups it was first sent with, so a retry writes that same entry.
 */
export type PendingQuickAdd = { pending: PendingEntryId; when: When; groups: NutritionGroup[]; inFlight: boolean };

/** A confirmed quick add: the entry it wrote, for its tick to take back out, and whether that removal is running. */
export type AddedQuickAdd = { id: string; name: string; removing: boolean };

/** `unread`: the day's meals could not be read, so nothing is sent and the next try asks for them again. */
export type QuickAddDestination = { when: When; groups: NutritionGroup[]; unread?: boolean };

/** Destination prefix for a quick add's day and meal (`YYYY-M-D:groupId|`). */
export function quickAddDestinationPrefix(when: When): string {
  const day = when.date;
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}:${when.groupId ?? ''}|`;
}

/** A quick add's key: where it lands (the entry's day and meal), then the food's own key. */
export function quickAddKey(when: When, foodKey: string): string {
  return `${quickAddDestinationPrefix(when)}${foodKey}`;
}

type QuickAddStoreState = {
  /** Monotonic generation for the active Log food session; guards against stale async writes. */
  sessionId: number;
  /** List quick-add states keyed by `${destinationPrefix}${foodKey}`. */
  states: Record<string, QuickAddState>;
  /** Food keys currently awaiting day-group resolution before their destination key is known. */
  resolving: Record<string, true>;
  /** True while at least one quick add in this session is unconfirmed or unsent. */
  hasError: boolean;
};

type LoggerClaimsState = {
  sessionId: number;
  busyClaims: number;
  readClaims: number;
  saveClaims: number;
};

const EMPTY_STATES: Record<string, QuickAddState> = {};
const EMPTY_RESOLVING: Record<string, true> = {};

let sessionSequence = 0;

// Non-reactive retry/removal registries for the active Log food session.
const pendingQuickAdds = new Map<string, PendingQuickAdd>();
const addedQuickAdds = new Map<string, AddedQuickAdd>();
const resolvingFoodKeys = new Set<string>();

export const useQuickAddStore = create<QuickAddStoreState>(() => ({
  sessionId: 0,
  states: EMPTY_STATES,
  resolving: EMPTY_RESOLVING,
  hasError: false,
}));

export const useLoggerClaimsStore = create<LoggerClaimsState>(() => ({
  sessionId: 0,
  busyClaims: 0,
  readClaims: 0,
  saveClaims: 0,
}));

/** Starts a fresh Log food session, clearing any previous session's quick-add and claim state. */
export function beginLoggerSession(): number {
  const next = ++sessionSequence;
  pendingQuickAdds.clear();
  addedQuickAdds.clear();
  resolvingFoodKeys.clear();
  useQuickAddStore.setState({ sessionId: next, states: EMPTY_STATES, resolving: EMPTY_RESOLVING, hasError: false });
  useLoggerClaimsStore.setState({ sessionId: next, busyClaims: 0, readClaims: 0, saveClaims: 0 });
  return next;
}

/** Cleans up the session on unmount, ignoring stale unmounts after a newer session has started. */
export function endLoggerSession(sessionId: number): void {
  if (useQuickAddStore.getState().sessionId !== sessionId) return;
  pendingQuickAdds.clear();
  addedQuickAdds.clear();
  resolvingFoodKeys.clear();
  useQuickAddStore.setState({ sessionId, states: EMPTY_STATES, resolving: EMPTY_RESOLVING, hasError: false });
  useLoggerClaimsStore.setState({ sessionId, busyClaims: 0, readClaims: 0, saveClaims: 0 });
}

export function setQuickAddState(key: string, next: QuickAddState | null, expectedSessionId?: number): void {
  useQuickAddStore.setState((current) => {
    if (expectedSessionId !== undefined && current.sessionId !== expectedSessionId) return current;
    if (next === null) {
      if (!(key in current.states)) return current;
      const states = { ...current.states };
      delete states[key];
      const hasError = current.hasError ? Object.values(states).some(isFailed) : false;
      return { ...current, states, hasError };
    }
    if (current.states[key] === next) return current;
    const states = { ...current.states, [key]: next };
    const hasError = isFailed(next) ? true : current.hasError ? Object.values(states).some(isFailed) : false;
    return { ...current, states, hasError };
  });
}

/** The day's meals are known now, and the food goes to `to`: what a + could not send for want of them waits there. */
export function moveUnsentQuickAdds(from: When, to: When): void {
  const [before, after] = [quickAddDestinationPrefix(from), quickAddDestinationPrefix(to)];
  if (before === after) return;
  const { states } = useQuickAddStore.getState();
  for (const [key, state] of Object.entries(states)) {
    if (state !== 'unsent' || !key.startsWith(before)) continue;
    const there = after + key.slice(before.length);
    if (!states[there]) setQuickAddState(there, 'unsent');
    setQuickAddState(key, null);
  }
}

export function startQuickAddResolving(foodKey: string, expectedSessionId?: number): boolean {
  if (expectedSessionId !== undefined && useQuickAddStore.getState().sessionId !== expectedSessionId) return false;
  if (resolvingFoodKeys.has(foodKey)) return false;
  resolvingFoodKeys.add(foodKey);
  useQuickAddStore.setState((current) => {
    if (expectedSessionId !== undefined && current.sessionId !== expectedSessionId) return current;
    if (current.resolving[foodKey]) return current;
    return { ...current, resolving: { ...current.resolving, [foodKey]: true } };
  });
  return true;
}

export function stopQuickAddResolving(foodKey: string, expectedSessionId?: number): void {
  if (expectedSessionId !== undefined && useQuickAddStore.getState().sessionId !== expectedSessionId) return;
  resolvingFoodKeys.delete(foodKey);
  useQuickAddStore.setState((current) => {
    if (expectedSessionId !== undefined && current.sessionId !== expectedSessionId) return current;
    if (!(foodKey in current.resolving)) return current;
    const resolving = { ...current.resolving };
    delete resolving[foodKey];
    return { ...current, resolving };
  });
}

/** Session-scoped access to the imperative quick-add maps, ignoring writes after session change. */
export function getSessionQuickAddHandles() {
  const sid = useQuickAddStore.getState().sessionId;
  const active = () => useQuickAddStore.getState().sessionId === sid;
  return {
    getPending: (key: string) => (active() ? pendingQuickAdds.get(key) : undefined),
    setPending: (key: string, attempt: PendingQuickAdd) => {
      if (active()) pendingQuickAdds.set(key, attempt);
    },
    deletePending: (key: string) => {
      if (active()) pendingQuickAdds.delete(key);
    },
    getAdded: (key: string) => (active() ? addedQuickAdds.get(key) : undefined),
    setAdded: (key: string, entry: AddedQuickAdd) => {
      if (active()) addedQuickAdds.set(key, entry);
    },
    deleteAdded: (key: string) => {
      if (active()) addedQuickAdds.delete(key);
    },
    setState: (key: string, next: QuickAddState | null) => setQuickAddState(key, next, sid),
    startResolving: (foodKey: string) => startQuickAddResolving(foodKey, sid),
    stopResolving: (foodKey: string) => stopQuickAddResolving(foodKey, sid),
  };
}

/** Subscribes a single list row to its own quick-add state only (sibling rows never re-render). */
export function useQuickAddRowState(
  purpose: 'log' | 'ingredients',
  destinationPrefix: string,
  foodKey: string,
): QuickAddState | undefined {
  return useQuickAddStore((state) => {
    if (purpose !== 'log') return undefined;
    const known = state.states[`${destinationPrefix}${foodKey}`];
    return state.resolving[foodKey] && known !== 'done' ? 'saving' : known;
  });
}

export function useQuickAddHasError(): boolean {
  return useQuickAddStore((state) => state.hasError);
}

/** Whether every failed quick add is one that was never sent. */
export function useQuickAddOnlyUnsent(): boolean {
  return useQuickAddStore((state) => state.hasError && !Object.values(state.states).includes('error'));
}

export function hasQuickAddError(): boolean {
  return useQuickAddStore.getState().hasError;
}

function claim(field: 'busyClaims' | 'readClaims' | 'saveClaims'): () => void {
  const sid = useLoggerClaimsStore.getState().sessionId;
  useLoggerClaimsStore.setState((current) =>
    current.sessionId === sid ? { ...current, [field]: current[field] + 1 } : current,
  );
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    useLoggerClaimsStore.setState((current) =>
      current.sessionId === sid ? { ...current, [field]: Math.max(0, current[field] - 1) } : current,
    );
  };
}

export const beginBusyClaim = (): (() => void) => claim('busyClaims');
export const beginReadClaim = (): (() => void) => claim('readClaims');
export const beginSaveClaim = (): (() => void) => claim('saveClaims');

export function useLoggerSaving(): boolean {
  return useLoggerClaimsStore((state) => state.saveClaims > 0);
}

export function useLoggerBusy(): boolean {
  return useLoggerClaimsStore((state) => state.busyClaims > 0);
}

export function isLoggerSaving(): boolean {
  return useLoggerClaimsStore.getState().saveClaims > 0;
}

export function getLoggerClaims(): Readonly<LoggerClaimsState> {
  return useLoggerClaimsStore.getState();
}
