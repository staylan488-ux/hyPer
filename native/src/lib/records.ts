// Movement history on native: the records the live workout's movements had
// before it (so Session complete can call out new ones), and one movement's
// history for its page. The rules are shared (src/lib/movementHistory).
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { buildMovementHistory, fetchMovementSets, fetchPriorRecords, type MovementHistory, type MovementRecords } from '@/lib/movementHistory';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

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
 * workout is live. A failed read tries again on the next logged set.
 */
export function usePriorRecordsLookup(session: SessionModel | null) {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [failed, setFailed] = useState(false);
  const exerciseKey = session ? session.movements.map((movement) => movement.exerciseId).sort().join(',') : '';
  const workoutId = session?.workoutId ?? null;
  const retry = failed ? (session?.doneCount ?? 0) : -1;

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
  const [history, setHistory] = useState<MovementHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // Only the latest read may write.
  const request = useRef(0);

  const read = useCallback(async () => {
    if (!exerciseId) {
      setLoading(false);
      return;
    }
    const id = ++request.current;
    const isCurrentAccount = captureAccountScope();
    const rows = await fetchMovementSets([exerciseId]);
    if (id !== request.current || !isCurrentAccount()) return;
    if (rows) setHistory(buildMovementHistory(rows));
    setFailed(!rows);
    setLoading(false);
  }, [exerciseId]);

  // On the first focus and every return.
  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await read().finally(() => setRefreshing(false));
  }, [read]);

  return { history, loading, failed, refreshing, refresh };
}
