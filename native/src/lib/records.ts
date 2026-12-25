// Movement history on native: the records the live workout's movements had
// before it (so Session complete can call out new ones), and one movement's
// history for its page. The rules are shared (src/lib/movementHistory).
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';

import { useRetryWhenBack, useSignalReturns } from '@/hooks/useRetryWhenBack';
import { captureAccountScope, getAccountScopeGeneration } from '@/lib/accountScope';
import { searchExercises } from '@/lib/exerciseSearch';
import {
  buildLiftSummaries, buildMovementHistory, fetchAllMovementSets, fetchMovementSets, fetchPriorRecords, forgetMovementSets, getMovementCacheVersion, lastMovementSets,
  type AllMovementSetRow, type LiftSummary, type MovementHistory, type MovementRecords, type MovementSetRow,
} from '@/lib/movementHistory';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { useCurrentDayKey } from './accountData';
import { onPastMovementRemoved } from './history';
import type { SessionModel } from './sessionModel';

/**
 * Each live movement's records before this workout, by exercise id. A
 * movement missing (the read hasn't landed, or it was added since) breaks no
 * record at Finish: a record is never called out on a guess.
 */
export const usePriorRecordsStore = create<{ workoutId: string | null; records: Record<string, MovementRecords> }>(() => ({
  workoutId: null,
  records: {},
}));

const NO_RECORDS: Record<string, MovementRecords> = {};

// A batch can cover more movements than Finish needs. Track it by movement
// so a late addition can load alongside it without re-reading the rest.
type Lookup = {
  workoutId: string;
  userId?: string;
  current: () => boolean;
  pending: Map<string, Promise<void>>;
};
let lookup: Lookup | undefined;

// A deleted workout may no longer be in memory. Drop the whole small batch,
// including pending requests, so Finish can only use a post-edit answer.
useAppStore.subscribe((state, previous) => {
  if (state.historyRevision === previous.historyRevision) return;
  lookup = undefined;
  usePriorRecordsStore.setState({ workoutId: null, records: {} });
});

function loadMissing(workoutId: string, exerciseIds: string[], userId?: string) {
  if (!lookup || !lookup.current() || lookup.workoutId !== workoutId || lookup.userId !== userId) {
    lookup = { workoutId, userId, current: captureAccountScope(), pending: new Map() };
  }
  const active = lookup;
  const records = priorRecordsFor(workoutId);
  const missing = [...new Set(exerciseIds)].filter((id) => !records[id] && !active.pending.has(id));
  if (missing.length) {
    const request = fetchPriorRecords(missing, workoutId, userId).then((found) => {
      if (found && active === lookup && active.current()) {
        usePriorRecordsStore.setState({ workoutId, records: { ...priorRecordsFor(workoutId), ...found } });
      }
    }).catch(() => {
      // Leave these movements missing for the next logged set or Finish.
    }).finally(() => {
      for (const id of missing) active.pending.delete(id);
    });
    for (const id of missing) active.pending.set(id, request);
  }
  return Promise.all(new Set(exerciseIds.map((id) => active.pending.get(id))));
}

/** Finish can use partial history, even if a read stalls offline. */
export async function ensurePriorRecords(workoutId: string, exerciseIds: string[], userId?: string) {
  const records = priorRecordsFor(workoutId);
  if (exerciseIds.every((id) => records[id])) return records;
  const current = captureAccountScope();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      loadMissing(workoutId, exerciseIds, userId),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 2500); }),
    ]);
    return current() ? priorRecordsFor(workoutId) : NO_RECORDS;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Mounted once (tab layout): reads the live movements' records while a
 * workout is live. A failed read tries again on the next logged set, or once
 * the signal is back.
 */
export function usePriorRecordsLookup(session: SessionModel | null) {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [failed, setFailed] = useState(false);
  const exerciseKey = session ? session.movements.map((movement) => movement.exerciseId).sort().join(',') : '';
  const workoutId = session?.workoutId ?? null;
  const returns = useSignalReturns();
  const retry = failed ? `${session?.doneCount ?? 0}:${returns}` : '';

  useEffect(() => {
    if (!userId || !workoutId || !exerciseKey) return;
    let cancelled = false;
    const isCurrentAccount = captureAccountScope();
    const ids = exerciseKey.split(',');
    void loadMissing(workoutId, ids, userId).then(() => {
      if (cancelled || !isCurrentAccount()) return;
      const records = priorRecordsFor(workoutId);
      setFailed(ids.some((id) => !records[id]));
    });
    return () => {
      cancelled = true;
    };
  }, [userId, workoutId, exerciseKey, retry]);
}

/** The records before this workout ({} until the read lands), outside a component (Finish). */
export function priorRecordsFor(workoutId: string): Record<string, MovementRecords> {
  const state = usePriorRecordsStore.getState();
  return state.workoutId === workoutId ? state.records : NO_RECORDS;
}

/** Search keeps the browser's original order for ties and returns the same list when blank. */
export function filterLifts(lifts: readonly LiftSummary[], query: string): LiftSummary[] {
  return searchExercises(lifts as LiftSummary[], query);
}

type LiftsCache = {
  loadedAccountKey: string | null;
  loadedRevision: number | null;
  /** The movement cache's version and the time of the last read, to know when another is needed. */
  loadedVersion: number | null;
  loadedAt: number;
  rows: AllMovementSetRow[] | null;
  loading: boolean;
  failed: boolean;
  refreshing: boolean;
};

const EMPTY_LIFTS: LiftsCache = {
  loadedAccountKey: null, loadedRevision: null, loadedVersion: null, loadedAt: 0, rows: null, loading: false, failed: false, refreshing: false,
};
export const useLiftsStore = create<LiftsCache>(() => EMPTY_LIFTS);
/**
 * The Lifts list holds every set ever logged, so it is read again only when a
 * set was written on this phone since, or after this long (a set corrected from
 * another device or an assistant). A pull to refresh always reads.
 */
const LIFTS_FRESH_MS = 10 * 60_000;
let liftsRequest = 0;
let activeLiftsFetch: { account: string; revision: number; promise: Promise<void> } | null = null;

export function resetLiftsSummary() {
  liftsRequest += 1;
  activeLiftsFetch = null;
  useLiftsStore.setState(EMPTY_LIFTS);
}

onPastMovementRemoved((workoutId, exerciseId) => {
  forgetMovementSets(exerciseId);
  const { rows } = useLiftsStore.getState();
  if (rows) useLiftsStore.setState({ rows: rows.filter((row) => row.workout_id !== workoutId || row.exercise_id !== exerciseId) });
});

function historyAccountKey({ user }: { user: { id: string } | null }) {
  return user ? `${getAccountScopeGeneration()}:${user.id}` : null;
}

/** Bind the query itself to the same owner as the view, including during a switch. */
function historyOwner(account: string | null, revision: number) {
  const auth = useAuthStore.getState();
  if (historyAccountKey(auth) !== account || useAppStore.getState().historyRevision !== revision) return null;
  return auth.user?.id ?? null;
}

async function loadLifts(account: string | null, revision: number, force = false): Promise<void> {
  const userId = historyOwner(account, revision);
  if (!userId || !account) return;
  // Toggling back to Lifts while a read or pull-to-refresh is already running joins it instead of cancelling it.
  if (!force && activeLiftsFetch && activeLiftsFetch.account === account && activeLiftsFetch.revision === revision) {
    return activeLiftsFetch.promise;
  }
  const kept = useLiftsStore.getState();
  if (
    !force && kept.rows && !kept.failed && kept.loadedAccountKey === account && kept.loadedRevision === revision
    && kept.loadedVersion === getMovementCacheVersion() && Date.now() - kept.loadedAt < LIFTS_FRESH_MS
  ) return;
  const id = ++liftsRequest;
  const isCurrent = captureAccountScope();
  useLiftsStore.setState((state) => {
    const previous = state.loadedAccountKey === account ? state : EMPTY_LIFTS;
    return { ...previous, loadedAccountKey: account, loading: !previous.rows, refreshing: force, failed: false };
  });
  const readOnce = async (attemptForce: boolean): Promise<AllMovementSetRow[] | null> => {
    const versionBefore = getMovementCacheVersion();
    const found = await fetchAllMovementSets({ userId, force: attemptForce }).catch(() => null);
    // A concurrent live-workout write invalidates the cache without changing historyRevision; retry once cleanly.
    if (!found && getMovementCacheVersion() !== versionBefore && id === liftsRequest && isCurrent() && historyOwner(account, revision) === userId) {
      return fetchAllMovementSets({ userId, force: attemptForce }).catch(() => null);
    }
    return found;
  };
  const promise = readOnce(force).then((found) => {
    if (id !== liftsRequest || !isCurrent() || historyOwner(account, revision) !== userId) return;
    useLiftsStore.setState({
      ...(found && { rows: found, loadedRevision: revision, loadedVersion: getMovementCacheVersion(), loadedAt: Date.now() }),
      failed: !found, loading: false, refreshing: false,
    });
  }).finally(() => {
    if (activeLiftsFetch?.promise === promise) activeLiftsFetch = null;
  });
  activeLiftsFetch = { account, revision, promise };
  return promise;
}

export type LiftsSummaryState = {
  lifts: LiftSummary[];
  loaded: boolean;
  loading: boolean;
  failed: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
};

/**
 * Keep the last successful read through refreshes. The local day can change independently of the sets.
 * `on`: whether the lifts are what the page is showing; until they are, nothing is read.
 */
export function useLiftsSummary(on = true): LiftsSummaryState {
  const account = useAuthStore(historyAccountKey);
  const revision = useAppStore((state) => state.historyRevision);
  const todayKey = useCurrentDayKey();
  const cache = useLiftsStore();
  const { rows, failed, refreshing } = cache.loadedAccountKey === account ? cache : EMPTY_LIFTS;
  const lifts = useMemo(() => rows && on ? buildLiftSummaries(rows, { todayKey }) : [], [rows, todayKey, on]);

  // A revision changes the callback while focused. Returning after Finish
  // reads again too: live workout writes raise the movement cache's version.
  useFocusEffect(useCallback(() => { if (on) void loadLifts(account, revision); }, [account, revision, on]));
  const refresh = useCallback(() => loadLifts(account, revision, true), [account, revision]);
  useRetryWhenBack(on && failed, () => loadLifts(account, revision));
  return { lifts, loaded: rows !== null, loading: Boolean(account && !rows && !failed), failed, refreshing, refresh };
}

/** A movement's sets as last read here or for Lifts, to show while its page reads them again. */
function keptMovementRows(account: string, exerciseId: string): MovementSetRow[] | null {
  const last = lastMovementSets(exerciseId);
  if (last) return last;
  const lifts = useLiftsStore.getState();
  const rows = lifts.loadedAccountKey === account ? lifts.rows?.filter((row) => row.exercise_id === exerciseId) : null;
  // None yet is not "No sessions": the read may find its first.
  return rows?.length ? rows : null;
}

export type MovementHistoryState = {
  history: MovementHistory | null;
  /** True until the first read lands or fails. */
  loading: boolean;
  /** The last read failed (an earlier history stays on screen). */
  failed: boolean;
  refreshing: boolean;
  /** Reads again: a pull to refresh, or Retry. */
  refresh: () => Promise<void>;
};

/**
 * One movement's finished sessions, records and trend, read when the page
 * opens and again each time it comes back into view (a past workout edited
 * from it), keeping what it shows while it reads.
 */
export function useMovementHistory(exerciseId: string | undefined): MovementHistoryState {
  const account = useAuthStore(historyAccountKey);
  const revision = useAppStore((state) => state.historyRevision);
  const key = account && exerciseId ? `${account}:${exerciseId}` : null;
  const [result, setResult] = useState<{ key: string; rows: MovementSetRow[] | null; failed: boolean; refreshing: boolean } | null>(null);
  const shown = result?.key === key ? result : null;
  // Opened again, or known from the workout or Lifts: shown at once, until the read below lands.
  const kept = useMemo(() => (account && exerciseId ? keptMovementRows(account, exerciseId) : null), [account, exerciseId]);
  const rows = shown?.rows ?? kept;
  const history = useMemo(() => rows ? buildMovementHistory(rows) : null, [rows]);
  const request = useRef(0);

  useEffect(() => onPastMovementRemoved((workoutId, removed) => {
    if (removed !== exerciseId) return;
    setResult((state) => {
      const same = state?.key === key ? state : null;
      const before = same?.rows ?? kept;
      return key && before
        ? { key, failed: false, refreshing: false, ...same, rows: before.filter((row) => row.workout_id !== workoutId) }
        : state;
    });
  }), [key, exerciseId, kept]);

  const read = useCallback(async (force = false) => {
    const userId = historyOwner(account, revision);
    if (!key || !exerciseId || !userId) return;
    const id = ++request.current;
    const isCurrentAccount = captureAccountScope();
    if (force) setResult((state) => ({ key, rows: state?.key === key ? state.rows : null, failed: false, refreshing: true }));
    const found = await fetchMovementSets([exerciseId], { userId, force }).catch(() => null);
    if (id !== request.current || !isCurrentAccount() || historyOwner(account, revision) !== userId) return;
    setResult((state) => ({
      key, rows: found ?? (state?.key === key ? state.rows : null), failed: !found, refreshing: false,
    }));
  }, [account, key, exerciseId, revision]);

  useFocusEffect(useCallback(() => { void read(); }, [read]));
  const refresh = useCallback(() => read(true), [read]);
  const failed = shown?.failed ?? false;
  useRetryWhenBack(failed, () => read());
  return { history, loading: Boolean(key && !history && !failed), failed, refreshing: shown?.refreshing ?? false, refresh };
}
