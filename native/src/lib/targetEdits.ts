// Changing the day's targets in place: a change shows at once and saves itself
// a moment later, as a program's does (programEdits), with no Save to press. A
// change by hand stops the weekly update, so each one can be taken back while
// its page is up, along with how the target was kept before it. Until it is
// saved it is also on this phone (targetDraftStorage), under its own account.
//
// Everything that sets the targets writes them through here, one at a time, so
// the last one set is the one that stays.
import { useEffect } from 'react';
import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { onAppHidden, onAppVisible } from '@/lib/appVisibility';
import { baseTargets, macroTargetColumns, targetsChanged, type TargetDraft } from '@/lib/settingsUx';
import { supabase } from '@/lib/supabase';
import { macroTargetSaves, useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { clearTargetDraft, readTargetDraft, writeTargetDraft } from './targetDraftStorage';
import { sameNumbers } from './targetGlass';

/** Steps made one after another go in one save. */
const SAVE_AFTER_MS = 700;

/**
 * Why a change is still only on this phone: it could not be sent (or an
 * earlier launch left it here), or the saved targets are no longer the ones it
 * was made from, and which to keep is the person's to say.
 */
export type Held = 'failed' | 'conflict';

type TargetEdits = {
  /** The targets with the changes made here, until they are saved. */
  draft: TargetDraft | null;
  /** The saved targets they were made from; null when there were none. */
  base: TargetDraft | null;
  /** What was sent without an answer. Finding one of these saved is no one else's change. */
  sent: TargetDraft[];
  /** When they were last changed. */
  changedAt: number;
  /** Whose they are. */
  userId: string | null;
  held: Held | null;
  /** What each change replaced, the oldest first. */
  undo: TargetDraft[];
};

const none: TargetEdits = { draft: null, base: null, sent: [], changedAt: 0, userId: null, held: null, undo: [] };
export const useTargetEdits = create<TargetEdits>(() => none);

const edits = () => useTargetEdits.getState();
const signedIn = () => useAuthStore.getState().user?.id ?? null;
/** The account's saved targets, or null when it has none. */
function savedTargets(): TargetDraft | null {
  const target = useAppStore.getState().macroTarget;
  return target ? baseTargets(target) : null;
}
const saved = () => savedTargets() ?? baseTargets(null);

let timer: ReturnType<typeof setTimeout> | null = null;
/** The next step begins a change of its own, with an Undo of its own. */
let fresh = true;
/** Counts what the person has set, so slower work can tell it has been overtaken. */
let changes = 0;
/** The save going on for this account, which goes on until the newest change is saved. */
let saving: Promise<boolean> | null = null;

function stopTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Notes what is unsaved, here and in this phone's copy. */
function keep(next: Partial<TargetEdits>) {
  useTargetEdits.setState(next);
  const { draft, base, sent, changedAt, userId } = edits();
  if (!userId) return;
  if (draft) writeTargetDraft(userId, { draft, base, sent, savedAt: changedAt });
  else clearTargetDraft(userId);
}

/** This account's change that is not saved yet, or null. */
export function pendingTargets(): TargetDraft | null {
  const { draft, userId } = edits();
  return draft && userId === signedIn() ? draft : null;
}

/** The targets as this account's pages show them, changed or not. */
export function currentTargets(): TargetDraft {
  return pendingTargets() ?? saved();
}

/** Leaves nothing of an account in memory (sign-out). This phone's copy of an unsaved change waits for that account. */
export function resetTargetEdits() {
  stopTimer();
  fresh = true;
  changes += 1;
  saving = null;
  useTargetEdits.setState(none);
}

/** Lets go of an unsaved change for good: the saved targets stay. */
export function discardTargetEdits() {
  const userId = signedIn();
  if (userId) clearTargetDraft(userId);
  resetTargetEdits();
}

/** Says, when asked, whether the same person has set nothing since. */
export function watchTargetChanges(): () => boolean {
  const userId = signedIn(), at = changes;
  return () => at === changes && userId === signedIn();
}

/** The targets were just worked out anew in place of these: a change of its own, which can be taken back too. */
export function replacedTargets(before: TargetDraft) {
  stopTimer();
  fresh = true;
  keep({ ...none, userId: signedIn(), undo: [before] });
}

// ── Saving ────────────────────────────────────────────────────

let turn: Promise<unknown> = Promise.resolve();
/** How many are writing or waiting to. */
let writing = 0;

/** One write of the targets at a time, in the order they were asked for. */
function inTurn<T>(write: () => Promise<T>): Promise<T> {
  writing += 1;
  const mine = turn.then(write).finally(() => { writing -= 1; });
  turn = mine.catch(() => {});
  return mine;
}

/** What is unsaved is newer than what was just saved, and goes on top of it. */
const rebase = () => keep({ base: savedTargets(), sent: [], held: null });

/** Other work that writes the targets, in its turn. A change made while it ran is the newer one. */
export function writeTargets<T>(write: () => Promise<T>): Promise<T> {
  const isAccountCurrent = captureAccountScope();
  return inTurn(async () => {
    try {
      return await write();
    } finally {
      if (isAccountCurrent() && pendingTargets()) rebase();
    }
  });
}

/** Reads the account's targets as they are now. Throws when it could not. */
async function readSaved(userId: string) {
  const isAccountCurrent = captureAccountScope(), beforeSaves = macroTargetSaves.begin();
  const { data, error } = await supabase.from('macro_targets').select('*').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (isAccountCurrent() && beforeSaves()) {
    useAppStore.setState({ macroTarget: data ?? null, macroTargetLoadedForUserId: userId, macroTargetLoadFailed: false });
  }
}

const matchesBaseOrSent = (now: TargetDraft | null, base: TargetDraft | null, sent: TargetDraft[]) =>
  now ? [base, ...sent].some((each) => each && !targetsChanged(each, now)) : base === null;

/** Sends what is unsaved. False when it stays on this phone. */
async function send(): Promise<boolean> {
  const { userId } = edits();
  if (!edits().draft) return true;
  // Signed out, or someone else signed in: these were never theirs to save.
  if (!userId || userId !== signedIn()) {
    resetTargetEdits();
    return true;
  }
  const isAccountCurrent = captureAccountScope(), mine = () => isAccountCurrent() && userId === signedIn();
  try {
    // Check both local store (e.g. a weekly update that already landed) and the server
    // (another device or assistant) so newer targets are never overwritten unnoticed.
    if (useAppStore.getState().macroTargetLoadedForUserId === userId) {
      const { draft: currentDraft, base: currentBase, sent: currentSent } = edits(), cached = savedTargets();
      if (currentDraft && (!cached || targetsChanged(cached, currentDraft)) && !matchesBaseOrSent(cached, currentBase, currentSent)) {
        useTargetEdits.setState({ held: 'conflict' });
        return false;
      }
    }
    await readSaved(userId);
    if (!mine()) return false;
    const { draft, base, sent } = edits(), now = savedTargets();
    if (!draft) return true;
    // Unless they are saved already, and only the answer was lost.
    if (!now || targetsChanged(now, draft)) {
      if (!matchesBaseOrSent(now, base, sent)) {
        useTargetEdits.setState({ held: 'conflict' });
        return false;
      }
      keep({ sent: [...sent.filter((each) => each !== draft), draft] });
      await useAppStore.getState().updateMacroTarget(macroTargetColumns(draft));
      // Nothing may have been written for an account that was left meanwhile: its copy on this phone stays.
      if (!mine()) return false;
    }
    if (edits().draft === draft) keep({ draft: null, base: null, sent: [], held: null });
    else if (edits().draft) rebase();
    return true;
  } catch {
    if (mine() && edits().draft) useTargetEdits.setState({ held: 'failed' });
    return false;
  }
}

async function untilSaved(): Promise<boolean> {
  while (await inTurn(send)) if (!edits().draft) return true;
  return false;
}

/** Saves what has changed so far, the newest last. Resolves false when it could not. */
export function saveTargetEdits(): Promise<boolean> {
  stopTimer();
  if (saving) return saving;
  const run = untilSaved().finally(() => { if (saving === run) saving = null; });
  saving = run;
  return run;
}

/**
 * Saves targets set on another page: typed, worked out or suggested. They
 * replace anything changed on Targets itself, with its Undo. Rejects when they
 * could not be saved; the change they would have replaced is still kept.
 */
export async function saveTargets(next: TargetDraft): Promise<void> {
  stopTimer();
  changes += 1;
  const replaced = pendingTargets(), isAccountCurrent = captureAccountScope();
  try {
    await inTurn(async () => {
      if (!isAccountCurrent()) return;
      await useAppStore.getState().updateMacroTarget(macroTargetColumns(next));
      if (!isAccountCurrent()) return;
      const now = pendingTargets();
      if (now && now !== replaced) rebase();
      else discardTargetEdits();
    });
  } catch (error) {
    if (isAccountCurrent() && pendingTargets() && !edits().held) useTargetEdits.setState({ held: 'failed' });
    throw error;
  }
}

/** The saved targets changed after this change was made, and the change is wanted: it goes on top, and can be taken back. */
export function saveOverNewerTargets(): Promise<boolean> {
  if (pendingTargets()) {
    const now = savedTargets();
    fresh = true;
    changes += 1;
    keep({ base: now, sent: [], held: null, undo: now ? [now] : [] });
  }
  return saveTargetEdits();
}

// ── Changing ──────────────────────────────────────────────────

function put(draft: TargetDraft, undo: TargetDraft[]) {
  stopTimer();
  changes += 1;
  const userId = signedIn(), earlier = pendingTargets() ? edits() : null;
  // Back to what is saved, with nothing on its way or sent without an answer: there is nothing to send.
  if (writing === 0 && !earlier?.sent.length && !targetsChanged(draft, saved())) {
    keep({ ...none, userId, undo });
    return;
  }
  // One that is held back stays so until it has been saved.
  keep({ draft, base: earlier ? earlier.base : savedTargets(), sent: earlier?.sent ?? [], changedAt: Date.now(), userId, held: earlier?.held ?? null, undo });
  timer = setTimeout(() => void saveTargetEdits(), SAVE_AFTER_MS);
}

/** What is changed from here on has its own Undo. */
export function beginTargetChange() {
  fresh = true;
}

export function changeTargets(next: TargetDraft) {
  const { undo } = edits(), now = currentTargets();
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
  const { undo } = edits(), before = undo[undo.length - 1];
  if (!before) return null;
  fresh = true;
  put(before, undo.slice(0, -1));
  void saveTargetEdits();
  return before;
}

// ── On the screens ────────────────────────────────────────────

/** Picks up this account's unsaved change from an earlier launch, and lets go of anyone else's. */
function restoreTargetEdits() {
  const { userId: owner } = edits(), userId = signedIn();
  if (owner && owner !== userId) resetTargetEdits();
  if (!userId || pendingTargets()) return;
  const stored = readTargetDraft(userId);
  if (!stored) return;
  const { draft, base, sent, savedAt } = stored;
  useTargetEdits.setState({ draft, base, sent, changedAt: savedAt, userId, held: 'failed' });
}

/**
 * Keeps a change that could not be saved from being forgotten: it is picked up
 * when the app opens and tried again each time it comes back to the front, on
 * whichever page. One is enough for the app; another does no harm.
 */
export function useTargetEditSync() {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  useEffect(() => {
    restoreTargetEdits();
    void saveTargetEdits();
    const stops = [onAppHidden(() => void saveTargetEdits()), onAppVisible(() => void saveTargetEdits())];
    return () => stops.forEach((stop) => stop());
  }, [userId]);
}

/** The targets with what is not saved yet, whether there is any, and why it is still here. */
export function useCurrentTargets(): { targets: TargetDraft; pending: boolean; held: Held | null } {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const target = useAppStore((state) => state.macroTarget);
  const { draft, userId: owner, held } = useTargetEdits();
  const mine = owner === userId ? draft : null;
  return { targets: mine ?? baseTargets(target), pending: mine !== null, held: mine ? held : null };
}

/**
 * The page these are changed on: it saves at once when it is left. Undo is for
 * what was done on this visit, so it starts empty and goes with the page.
 */
export function useTargetsInPlace() {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const current = useCurrentTargets();
  const undo = useTargetEdits((state) => state.userId === userId && state.undo.length > 0);
  useTargetEditSync();
  useEffect(() => {
    const forget = () => {
      fresh = true;
      useTargetEdits.setState({ undo: [] });
    };
    forget();
    return () => {
      forget();
      void saveTargetEdits();
    };
  }, [userId]);
  return { ...current, undo };
}
