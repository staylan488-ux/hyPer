// Changing the day's targets in place: a change shows at once and saves itself
// a moment later, as a program's does (programEdits), with no Save to press. A
// change by hand stops the weekly update, so each one can be taken back while
// its page is up, along with how the target was kept before it.
import { useEffect } from 'react';
import { create } from 'zustand';

import { onAppHidden, onAppVisible } from '@/lib/appVisibility';
import { baseTargets, macroTargetColumns, type TargetDraft } from '@/lib/settingsUx';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { sameNumbers } from './targetGlass';

/** Steps made one after another go in one save. */
const SAVE_AFTER_MS = 700;

type TargetEdits = {
  /** The targets with the changes made here, until they are saved. */
  draft: TargetDraft | null;
  /** Whose they are. */
  userId: string | null;
  failed: boolean;
  /** What each change replaced, the oldest first. */
  undo: TargetDraft[];
};

const none: TargetEdits = { draft: null, userId: null, failed: false, undo: [] };
export const useTargetEdits = create<TargetEdits>(() => none);

const signedIn = () => useAuthStore.getState().user?.id ?? null;
const saved = () => baseTargets(useAppStore.getState().macroTarget);

let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
/** The next step begins a change of its own, with an Undo of its own. */
let fresh = true;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** The targets as this account's page shows them, changed or not. */
export function currentTargets(): TargetDraft {
  const { draft, userId } = useTargetEdits.getState();
  return draft && userId === signedIn() ? draft : saved();
}

/** Forgets every change here: the targets were set somewhere else, or the account changed. */
export function dropTargetEdits() {
  stopTimer();
  fresh = true;
  useTargetEdits.setState(none);
}

/** The targets were just worked out anew in place of these: a change of its own, which can be taken back too. */
export function replacedTargets(before: TargetDraft) {
  dropTargetEdits();
  useTargetEdits.setState({ userId: signedIn(), undo: [before] });
}

async function save(draft: TargetDraft) {
  try {
    await useAppStore.getState().updateMacroTarget(macroTargetColumns(draft));
    // Something newer may have been changed while this one was on its way.
    if (useTargetEdits.getState().draft === draft) useTargetEdits.setState({ draft: null, failed: false });
  } catch {
    if (useTargetEdits.getState().draft === draft) useTargetEdits.setState({ failed: true });
  }
}

/** Saves what has changed so far. Resolves false when it could not. */
export async function saveTargetEdits(): Promise<boolean> {
  stopTimer();
  while (running) await running;
  const { draft, userId } = useTargetEdits.getState();
  if (!draft) return true;
  // Signed out, or someone else signed in: these were never theirs to save.
  if (userId !== signedIn()) {
    dropTargetEdits();
    return true;
  }
  running = save(draft);
  await running;
  running = null;
  const now = useTargetEdits.getState();
  // Changed again while that one ran.
  return now.draft && now.draft !== draft ? saveTargetEdits() : !now.failed;
}

function put(draft: TargetDraft, undo: TargetDraft[]) {
  stopTimer();
  // Back to what is saved, with nothing on its way: there is nothing to send.
  if (!running && sameNumbers(draft, saved()) && draft.source === saved().source) {
    useTargetEdits.setState({ draft: null, userId: signedIn(), undo, failed: false });
    return;
  }
  useTargetEdits.setState({ draft, userId: signedIn(), undo, failed: false });
  timer = setTimeout(() => void saveTargetEdits(), SAVE_AFTER_MS);
}

/** What is changed from here on has its own Undo. */
export function beginTargetChange() {
  fresh = true;
}

export function changeTargets(next: TargetDraft) {
  const { undo } = useTargetEdits.getState(), now = currentTargets();
  if (sameNumbers(next, now)) return;
  if (fresh) {
    fresh = false;
    put(next, [...undo, now]);
    return;
  }
  // Back where this change began: nothing changed after all, and they are kept as they were.
  const before = undo[undo.length - 1];
  if (before && sameNumbers(next, before)) {
    fresh = true;
    put(before, undo.slice(0, -1));
  } else put(next, undo);
}

/** Takes back the last change, and with the first of them how the target was kept. */
export function undoTargetEdit(): TargetDraft | null {
  const { undo } = useTargetEdits.getState(), before = undo[undo.length - 1];
  if (!before) return null;
  fresh = true;
  put(before, undo.slice(0, -1));
  void saveTargetEdits();
  return before;
}

/**
 * The page these are changed on: it keeps them saving, and saves at once when
 * it, or the app, is left. Undo lasts as long as the page does.
 */
export function useTargetsInPlace(): { targets: TargetDraft; failed: boolean; undo: boolean } {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const target = useAppStore((state) => state.macroTarget);
  const { draft, userId: owner, failed, undo } = useTargetEdits();
  const mine = owner === userId;
  useEffect(() => {
    // One that could not be saved on an earlier visit, or without a connection.
    const retry = () => { if (useTargetEdits.getState().failed) void saveTargetEdits(); };
    retry();
    const stops = [onAppHidden(() => void saveTargetEdits()), onAppVisible(retry)];
    return () => {
      stops.forEach((stop) => stop());
      fresh = true;
      useTargetEdits.setState({ undo: [] });
      void saveTargetEdits();
    };
  }, []);
  return { targets: mine && draft ? draft : baseTargets(target), failed: mine && failed, undo: mine && undo.length > 0 };
}
