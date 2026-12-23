// Changing a program in place: a change shows at once and saves itself a moment
// later, with no Save to press. It is the editor's own draft (splitEditStore),
// so the exercise picker and the reorder sheet work on it too, and it keeps the
// same copy on this device until the save lands.
import { useEffect, useMemo, useState } from 'react';

import { useSplitDraftAutosave } from '@/hooks/useSplitDraftAutosave';
import { onAppHidden, onAppVisible } from '@/lib/appVisibility';
import { dayLabel, splitToDraft, type DraftSplit } from '@/lib/splitDraft';
import { clearSplitDraft, readSplitDraft, splitSignature } from '@/lib/splitDraftStorage';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { useSplitEditStore } from '@/stores/splitEditStore';
import type { Split } from '@/types';

import { screenReaderRunning } from './accessibility';
import { refuseSavingWithoutLiveDay } from './program';

/** Steps made one after another (three taps on plus) go in one save. */
const SAVE_AFTER_MS = 700;
/** How long the Undo bar stays after a removal, as iOS's own undo toasts do. */
const UNDO_SECONDS = 5;
/** With VoiceOver: time to hear the bar's announcement and move to Undo. */
const UNDO_SECONDS_SPOKEN = 15;

/** What a saved row holds, without the ids the server gives a new one. */
const content = (draft: DraftSplit) => JSON.stringify([draft.name.trim(), draft.description?.trim() || null, draft.days.map((day, index) => [
  dayLabel(day, index),
  day.exercises.map((row) => [
    row.exercise_id, row.target_sets, row.target_sets_min, row.target_sets_max, row.target_reps_min, row.target_reps_max, row.notes,
    // Which one it is paired with, not the pair's own id.
    row.superset_group_id ? day.exercises.findIndex((other) => other.superset_group_id === row.superset_group_id) : -1,
  ]),
])]);

const savedSplit = (id: string) => useAppStore.getState().splits.find((split) => split.id === id) ?? null;

const store = useSplitEditStore.getState;

/** Never replace unsaved work from another screen, or a recovery offer. */
export function editInPlace(split: Split) {
  const userId = useAuthStore.getState().user?.id;
  if (!userId || split.user_id !== userId) return null;
  if (store().storageScope && store().storageScope !== userId) store().cancelEdit();
  const { draft, live, startEdit, isDirty, awaitingRefresh, child } = store();
  if (live && draft?.id === split.id) return store();
  if (isDirty || awaitingRefresh || child || readSplitDraft(userId, split.id)) return null;
  startEdit(split, { userId, live: true });
  return store();
}

/**
 * A snapshot returns no ids. Only match by position after verifying the entire
 * saved order and prescription. Edits made during the write (including Undo)
 * keep their order and values. A picker must keep its original ids until back.
 */
export function closeIfSaved() {
  const { draft, live, isDirty, saving, undo, child, awaitingRefresh, cancelEdit } = store();
  if (!live || !draft || saving || child) return;
  if (awaitingRefresh) {
    const split = savedSplit(draft.id);
    if (!split) return;
    const fresh = splitToDraft(split);
    if (content(fresh) !== content(awaitingRefresh)) return;
    if (isDirty || undo) {
      const ids = new Map<string, string>();
      awaitingRefresh.days.forEach((day, i) => {
        ids.set(day.id, fresh.days[i].id);
        day.exercises.forEach((row, j) => ids.set(row.id, fresh.days[i].exercises[j].id));
      });
      const savedId = <T extends { id: string; _isNew?: boolean }>(row: T) =>
        ids.has(row.id) ? { ...row, id: ids.get(row.id)!, _isNew: false } : row;
      const reconcile = (edit: DraftSplit) => ({
        ...edit, days: edit.days.map((day) => ({ ...savedId(day), exercises: day.exercises.map(savedId) })),
      });
      useSplitEditStore.setState({
        draft: reconcile(draft), undo: undo && { ...undo, draft: reconcile(undo.draft) },
        baseSignature: splitSignature(split), awaitingRefresh: null, refreshFailed: false,
      });
      return;
    }
  }
  if (!isDirty && !undo) cancelEdit();
}

export function returnToProgram(id: string) {
  if (store().draft?.id !== id) return;
  if (store().child === 'route') useSplitEditStore.setState({ child: null });
  closeIfSaved();
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<boolean> | null = null;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function canSave(draft: DraftSplit) {
  const { storageScope } = store();
  if (!storageScope || storageScope !== useAuthStore.getState().user?.id) return false;
  if (!refuseSavingWithoutLiveDay(draft)) return true;
  useSplitEditStore.setState({ error: 'Check the workout in progress before saving.' });
  return false;
}

async function save(): Promise<boolean> {
  const { draft, storageScope, saveEdit, awaitingRefresh } = store();
  if (!draft || !storageScope || storageScope !== useAuthStore.getState().user?.id) return false;
  // After an accepted write, retry only the read. Repeating the write with
  // temporary ids would replace newly created days, even a day now in use.
  if (!awaitingRefresh && !(await saveEdit({ canSave }))) return false;
  if (useAuthStore.getState().user?.id !== storageScope) return false;
  const beforeSplits = useAppStore.getState().splits;
  await useAppStore.getState().fetchSplits({ force: true }).catch(() => {});
  if (useAuthStore.getState().user?.id !== storageScope || (store().draft && store().draft?.id !== draft.id)) return false;
  closeIfSaved();
  const pending = store().awaitingRefresh;
  if (pending) {
    // A child may still need temporary ids even after a successful read.
    const fresh = savedSplit(pending.id);
    const readSucceeded = useAppStore.getState().splits !== beforeSplits;
    if (readSucceeded && fresh && content(splitToDraft(fresh)) !== content(pending)) {
      // Another device changed this program after our write landed: clear the stale refresh expectation so edits never wedge.
      if (!store().isDirty && !store().undo && !store().child) store().cancelEdit();
      else useSplitEditStore.setState({ awaitingRefresh: null, refreshFailed: false, baseSignature: splitSignature(fresh) });
    } else {
      useSplitEditStore.setState({ refreshFailed: !fresh || content(splitToDraft(fresh)) !== content(pending) });
    }
  }
  return !store().awaitingRefresh && !store().child;
}

/** Every entry point, including foreground and follow-up saves, respects Undo. */
export async function saveProgramEdits(): Promise<boolean> {
  stopTimer();
  while (running) if (!(await running)) return false;
  const { live, isDirty, child, undo, awaitingRefresh } = store();
  if (!live) return true;
  if (store().storageScope !== useAuthStore.getState().user?.id) {
    store().cancelEdit();
    return false;
  }
  if (child || undo) return false;
  if (!isDirty && !awaitingRefresh) return true;
  running = save().catch(() => false);
  const saved = await running;
  running = null;
  return saved ? saveProgramEdits() : false;
}

function saveSoon() {
  const { live, child, isDirty, saving, undo, error, refreshFailed } = store();
  stopTimer();
  if (live && isDirty && !child && !undo && !saving && !error && !refreshFailed) {
    timer = setTimeout(() => void saveProgramEdits(), SAVE_AFTER_MS);
  }
}

/** Each removal's Undo stays a few seconds; a newer one starts the time again. */
export function useUndoTime(splitId?: string) {
  const undo = useSplitEditStore((state) => (!splitId || state.draft?.id === splitId ? state.undo : null));
  useEffect(() => {
    if (!undo) return;
    const seconds = screenReaderRunning() ? UNDO_SECONDS_SPOKEN : UNDO_SECONDS;
    const wait = setTimeout(() => useSplitEditStore.getState().dismissUndo(), seconds * 1000);
    return () => clearTimeout(wait);
  }, [undo]);
}

/**
 * The program as the page shows it: with the changes made on it, saved or on
 * their way. The page that calls this keeps them saving; leaving it, or the
 * app, saves at once.
 */
export function useProgramInPlace(split: Split | null) {
  const splitId = split?.id;
  const editing = useSplitEditStore((state) => (state.live && split && state.draft?.id === split.id ? state.draft : null));
  const failed = useSplitEditStore((state) => (state.live && state.draft?.id === splitId && state.isDirty ? state.error : null));
  const refreshFailed = useSplitEditStore((state) => state.live && state.draft?.id === splitId && state.refreshFailed);
  const saved = useMemo(() => (split ? splitToDraft(split) : null), [split]);
  useSplitDraftAutosave();
  useUndoTime(splitId);
  useEffect(() => {
    saveSoon();
    const stops = [
      useSplitEditStore.subscribe(saveSoon),
      onAppHidden(() => void saveProgramEdits()),
      // Back in the app, perhaps with a connection again.
      onAppVisible(() => void saveProgramEdits()),
    ];
    return () => {
      stops.forEach((stop) => stop());
      // Leaving the page (or switching away from this program) closes its Undo bar
      // so the removal saves right away instead of stranding an invisible Undo.
      // Backgrounding keeps the page mounted and still waits out the Undo timer.
      if (store().live && store().undo) {
        useSplitEditStore.getState().dismissUndo();
      }
      void saveProgramEdits();
    };
  }, [splitId]);
  const undo = useSplitEditStore((state) => state.draft?.id === splitId ? state.undo : null);
  const child = useSplitEditStore((state) => state.child);
  // The list may have been read again since a save whose own read failed.
  useEffect(() => { if (store().draft?.id === split?.id) closeIfSaved(); }, [split, undo, child]);
  return { program: editing ?? saved, failed, refreshFailed };
}

export type Leftover = {
  savedAt: number;
  /** The program was changed somewhere else since. */
  changedSince: boolean;
  save: () => void;
  discard: () => void;
};

/** Changes to this program that never reached the account: the app was closed on them, or had no connection. */
export function useLeftoverEdits(split: Split | null, program: DraftSplit | null): Leftover | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const splitId = split?.id;
  const editing = useSplitEditStore((state) => state.draft?.id === splitId && state.isDirty);
  // The copy itself is out of React's sight: this is what says it is gone.
  const [discarded, setDiscarded] = useState<number | null>(null);
  return useMemo(() => {
    const stored = userId && split && program && !editing ? readSplitDraft(userId, split.id) : null;
    if (!userId || !split || !stored || stored.savedAt === discarded) return null;
    return {
      savedAt: stored.savedAt,
      changedSince: stored.baseSignature !== null && stored.baseSignature !== splitSignature(split),
      save: () => {
        if (!refuseSavingWithoutLiveDay(stored.draft)) useSplitEditStore.getState().restoreDraft(stored, { userId, live: true });
      },
      discard: () => {
        clearSplitDraft(userId, split.id);
        setDiscarded(stored.savedAt);
      },
    };
  }, [userId, split, program, editing, discarded]);
}
