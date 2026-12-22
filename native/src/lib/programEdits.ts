// Changing a program in place: a change shows at once and saves itself a moment
// later, with no Save to press. It is the editor's own draft (splitEditStore),
// so the exercise picker and the reorder sheet work on it too, and it keeps the
// same copy on this device until the save lands.
import { useEffect, useMemo, useState } from 'react';

import { useSplitDraftAutosave } from '@/hooks/useSplitDraftAutosave';
import { onAppHidden, onAppVisible } from '@/lib/appVisibility';
import { splitToDraft, type DraftSplit } from '@/lib/splitDraft';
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
const content = (draft: DraftSplit) => JSON.stringify([draft.name, draft.description, draft.days.map((day) => [
  day.day_name,
  day.exercises.map((row) => [
    row.exercise_id, row.target_sets, row.target_sets_min, row.target_sets_max, row.target_reps_min, row.target_reps_max, row.notes,
    // Which one it is paired with, not the pair's own id.
    row.superset_group_id ? day.exercises.findIndex((other) => other.superset_group_id === row.superset_group_id) : -1,
  ]),
])]);

const savedSplit = (id: string) => useAppStore.getState().splits.find((split) => split.id === id) ?? null;

/** Opens the program's draft if it isn't open yet, for the change about to be made. */
export function editInPlace(split: Split) {
  const { draft, live, startEdit } = useSplitEditStore.getState();
  if (!live || draft?.id !== split.id) startEdit(split, { userId: useAuthStore.getState().user?.id ?? null, live: true });
  return useSplitEditStore.getState();
}

/** The program as it was before the last save, until it has been read again. */
let stale: Split | null = null;

/** A saved edit, or one nothing came of, gives way to the program itself. */
export function closeIfSaved() {
  const { draft, live, isDirty, saving, undo, cancelEdit } = useSplitEditStore.getState();
  if (!live || !draft || isDirty || saving || undo) return;
  const now = savedSplit(draft.id);
  // A failed read leaves the old one, which must not come back over what was just saved.
  if (now && now === stale && content(splitToDraft(now)) !== content(draft)) return;
  stale = null;
  cancelEdit();
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<boolean> | null = null;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

async function save(): Promise<boolean> {
  const { draft, storageScope, saveEdit } = useSplitEditStore.getState();
  // Signed out, or someone else signed in: the copy on this device waits for its own account.
  if (!draft || storageScope !== (useAuthStore.getState().user?.id ?? null)) return false;
  const before = savedSplit(draft.id);
  if (!(await saveEdit())) return false;
  stale = before;
  await useAppStore.getState().fetchSplits({ force: true }).catch(() => {});
  closeIfSaved();
  return true;
}

/** Saves what has changed so far. Resolves false when it could not. */
export async function saveProgramEdits(): Promise<boolean> {
  stopTimer();
  while (running) await running;
  const { live, isDirty } = useSplitEditStore.getState();
  if (!live || !isDirty) return true;
  running = save();
  const saved = await running.catch(() => false);
  running = null;
  // Something else changed while that one ran.
  return saved ? saveProgramEdits() : false;
}

/** Saves shortly after the last change. A removal waits for its Undo bar, and a failed save for the next change or a retry. */
function saveSoon() {
  const { live, isDirty, saving, undo, error } = useSplitEditStore.getState();
  if (!live || !isDirty || undo) stopTimer();
  else if (!saving && !error) {
    stopTimer();
    timer = setTimeout(() => void saveProgramEdits(), SAVE_AFTER_MS);
  }
}

/** Each removal's Undo stays a few seconds; a newer one starts the time again. */
export function useUndoTime() {
  const undo = useSplitEditStore((state) => state.undo);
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
export function useProgramInPlace(split: Split | null): { program: DraftSplit | null; failed: string | null } {
  const editing = useSplitEditStore((state) => (state.live && split && state.draft?.id === split.id ? state.draft : null));
  const failed = useSplitEditStore((state) => (state.live && state.isDirty ? state.error : null));
  const saved = useMemo(() => (split ? splitToDraft(split) : null), [split]);
  useSplitDraftAutosave();
  useUndoTime();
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
      useSplitEditStore.getState().dismissUndo();
      void saveProgramEdits();
    };
  }, []);
  const undo = useSplitEditStore((state) => state.undo);
  // The list may have been read again since a save whose own read failed.
  useEffect(() => closeIfSaved(), [split, undo]);
  return { program: editing ?? saved, failed };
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
  const editing = useSplitEditStore((state) => state.draft !== null && state.isDirty);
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
