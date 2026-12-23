// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { invalidateAccountScope } from '@/lib/accountScope';
import * as settingsUx from '@/lib/settingsUx';
import type { TargetDraft } from '@/lib/settingsUx';
import { readTargetDraft, targetDraftKey } from '../native/src/lib/targetDraftStorage';
import { loadNativeModule } from './helpers/loadNativeModule';
import { loadTargetEdits, type TargetEditsModule } from './helpers/targetEdits';
import { memoryStorage } from './memoryStorage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// How a change to the daily targets reaches the account (native/src/lib/
// targetEdits.ts, targetResume.ts): kept on the phone until it does, never over
// something newer, never in another account, and the last one set is the one that stays.

const USER = 'user-1', OTHER = 'user-2';
type Row = TargetDraft & { user_id: string };
const row = (numbers: Partial<Row> = {}): Row => ({ user_id: USER, calories: 2600, protein: 160, carbs: 325, fat: 73, source: 'adaptive', ...numbers });
const typed = (protein: number): TargetDraft => ({ calories: 2600, protein, carbs: 320, fat: 72, source: 'manual' });

/** The account's rows, as the server has them, and whether the phone can reach it. */
let server: Record<string, Row | null>, online: boolean, lostAnswers: number;
const sent: number[] = [];
const signedIn = () => auth.getState().user?.id ?? '';
const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: USER } }));
const updateMacroTarget = vi.fn<(next: Partial<Row>) => Promise<void>>();
const refreshAdaptiveTargets = vi.fn<() => Promise<string>>();
const app = create(() => ({
  macroTarget: null as Row | null, macroTargetLoadedForUserId: null as string | null, macroTargetLoadFailed: false,
  nutritionProfile: { adaptive_enabled: true }, nutritionProfileLoadedForUserId: USER as string | null,
  updateMacroTarget, refreshAdaptiveTargets,
}));
const read = vi.fn(async () => (online ? { data: server[signedIn()] ?? null, error: null } : { data: null, error: new Error('offline') }));

let hidden: Set<() => void>, visible: Set<() => void>, root: Root | null;
const listen = (to: () => Set<() => void>) => (run: () => void) => { to().add(run); return () => { to().delete(run); }; };
let edits: TargetEditsModule;
/** The app opens: nothing is left in memory, only what this phone keeps. */
const openApp = () => { edits = loadTargetEdits({ app, auth, read, onHidden: listen(() => hidden), onVisible: listen(() => visible) }); };
/** This launch's own read of the targets has landed. */
const load = () => app.setState({ macroTarget: server[signedIn()] ?? null, macroTargetLoadedForUserId: signedIn() });
const later = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const comeBack = async () => { await act(async () => { [...visible].forEach((run) => run()); }); await later(); };
/** The part of the app that keeps unsaved targets from being forgotten, mounted with the tabs. */
async function mountSync() {
  const Sync = () => { edits.useTargetEditSync(); return null; };
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(createElement(Sync)));
  await later();
}
const change = (next: TargetDraft) => { edits.beginTargetChange(); edits.changeTargets(next); };
const held = () => edits.useTargetEdits.getState().held;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  server = { [USER]: row(), [OTHER]: row({ user_id: OTHER, calories: 1900, protein: 120 }) };
  online = true;
  lostAnswers = 0;
  sent.length = 0;
  hidden = new Set();
  visible = new Set();
  root = null;
  auth.setState({ user: { id: USER } });
  read.mockClear();
  refreshAdaptiveTargets.mockReset().mockResolvedValue('updated');
  updateMacroTarget.mockReset().mockImplementation(async (next) => {
    if (!online) throw new Error('offline');
    const user = signedIn();
    sent.push(next.protein!);
    server[user] = { ...server[user]!, ...next };
    if (lostAnswers > 0) { lostAnswers -= 1; throw new Error('timed out'); }
    app.setState({ macroTarget: server[user], macroTargetLoadedForUserId: user });
  });
  openApp();
  load();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a change that could not be saved', () => {
  it('is on the phone from the first step, with the targets it was made from, and goes once it is saved', async () => {
    change(typed(165));
    expect(readTargetDraft(USER)).toMatchObject({ draft: typed(165), base: { protein: 160, source: 'adaptive' }, savedAt: Date.now() });
    await later(700);
    expect(server[USER]).toMatchObject({ protein: 165, source: 'manual' });
    expect(localStorage.getItem(targetDraftKey(USER))).toBeNull();
    expect(edits.pendingTargets()).toBeNull();
  });

  it('is still there when the app was closed on it, and is sent once there is a connection', async () => {
    online = false;
    change(typed(165));
    await later(700);
    expect(held()).toBe('failed');

    openApp();
    app.setState({ macroTargetLoadedForUserId: null });
    await mountSync();
    expect(edits.currentTargets()).toEqual(typed(165));
    expect(held()).toBe('failed');

    // No page of Targets is open: coming back to the app is enough.
    online = true;
    await comeBack();
    expect(server[USER]).toMatchObject({ protein: 165, source: 'manual' });
    expect(edits.pendingTargets()).toBeNull();
    expect(readTargetDraft(USER)).toBeNull();
  });

  it('is let go of when it is taken back before it was ever sent', async () => {
    change(typed(165));
    edits.undoTargetEdit();
    expect(readTargetDraft(USER)).toBeNull();
    await later(700);
    expect(sent).toEqual([]);
  });

  it('is not taken for someone else’s when only the answer to it was lost', async () => {
    lostAnswers = 1;
    change(typed(165));
    await later(700);
    expect(held()).toBe('failed');
    await edits.saveTargetEdits();
    // It was saved the first time.
    expect(sent).toEqual([165]);
    expect(edits.pendingTargets()).toBeNull();

    lostAnswers = 1;
    change(typed(170));
    await later(700);
    change(typed(175));
    await later(700);
    expect(held()).toBeNull();
    expect(server[USER]!.protein).toBe(175);
  });

  it('is still taken back on the account when its answer was lost', async () => {
    lostAnswers = 1;
    change(typed(165));
    await later(700);
    expect(server[USER]!.protein).toBe(165);
    edits.undoTargetEdit();
    await later();
    expect(server[USER]).toMatchObject({ protein: 160, source: 'adaptive' });
  });

  it('survives a damaged copy', async () => {
    localStorage.setItem(targetDraftKey(USER), JSON.stringify({ version: 1, draft: { calories: 'x' }, base: null, savedAt: 1 }));
    await mountSync();
    expect(edits.pendingTargets()).toBeNull();
    expect(localStorage.getItem(targetDraftKey(USER))).toBeNull();
  });
});

describe('targets that changed somewhere else meanwhile', () => {
  const newer = row({ calories: 2450, protein: 170 });
  /** Changed here without a connection, then by the weekly update or another device. */
  async function leftBehind() {
    online = false;
    change(typed(165));
    await later(700);
    server[USER] = newer;
    online = true;
    openApp();
    await mountSync();
  }

  it('are never replaced without asking, however often it is tried again', async () => {
    await leftBehind();
    await comeBack();
    expect(held()).toBe('conflict');
    expect(updateMacroTarget).not.toHaveBeenCalled();
    expect(server[USER]).toEqual(newer);
    // Both are at hand to choose from.
    expect(app.getState().macroTarget).toEqual(newer);
    expect(edits.currentTargets()).toEqual(typed(165));
    // More steps do not answer the question.
    change(typed(180));
    await later(700);
    expect(held()).toBe('conflict');
    expect(server[USER]).toEqual(newer);
  });

  it('can be kept, which lets the change go for good', async () => {
    await leftBehind();
    edits.discardTargetEdits();
    expect(edits.currentTargets()).toMatchObject({ calories: 2450, protein: 170, source: 'adaptive' });
    expect(readTargetDraft(USER)).toBeNull();
    await comeBack();
    expect(server[USER]).toEqual(newer);
  });

  it('can be replaced, and taken back to', async () => {
    await leftBehind();
    await edits.saveOverNewerTargets();
    expect(server[USER]).toMatchObject({ protein: 165, source: 'manual' });
    edits.undoTargetEdit();
    await later();
    expect(server[USER]).toMatchObject({ calories: 2450, protein: 170, source: 'adaptive' });
  });

  it('are noticed on a first save too, when they moved between the change and its save', async () => {
    change(typed(165));
    app.setState({ macroTarget: newer });
    await later(700);
    expect(held()).toBe('conflict');
    expect(sent).toEqual([]);
  });

  it('are noticed on an ordinary online save when another device changed the server first', async () => {
    change(typed(165));
    // Another device updates the server while this phone still shows the older cached row.
    server[USER] = newer;
    await later(700);
    expect(held()).toBe('conflict');
    expect(sent).toEqual([]);
    expect(server[USER]).toEqual(newer);
  });
});

describe('one account and the next', () => {
  it('skips a queued exact-number save if another account signs in before its turn', async () => {
    let releaseFirst = () => {};
    updateMacroTarget.mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve; }));
    change(typed(165));
    await later(700);
    const queued = edits.saveTargets(typed(190));
    invalidateAccountScope();
    edits.resetTargetEdits();
    auth.setState({ user: { id: OTHER } });
    load();
    releaseFirst();
    await queued;
    expect(server[OTHER]!.protein).toBe(120);
  });

  it('never lets an old account’s queued writeTargets rebase the next account’s restored draft', async () => {
    // Account B already has an unsaved local draft from an older base, and the server moved on.
    const otherBase = row({ user_id: OTHER, calories: 1900, protein: 120 });
    const otherServerNewer = row({ user_id: OTHER, calories: 2050, protein: 130 });
    localStorage.setItem(targetDraftKey(OTHER), JSON.stringify({
      version: 1, draft: typed(125), base: { calories: otherBase.calories, protein: otherBase.protein, carbs: otherBase.carbs, fat: otherBase.fat, source: otherBase.source }, sent: [], savedAt: Date.now(),
    }));
    let releaseA = () => {};
    const slowA = edits.writeTargets(() => new Promise<void>((resolve) => { releaseA = resolve; }));
    invalidateAccountScope();
    edits.resetTargetEdits();
    server[OTHER] = otherServerNewer;
    auth.setState({ user: { id: OTHER } });
    load();
    online = false;
    await mountSync();
    expect(edits.currentTargets().protein).toBe(125);
    releaseA();
    await slowA;
    // Account B's conflict protection against its original base must still be intact.
    online = true;
    await comeBack();
    expect(held()).toBe('conflict');
    expect(server[OTHER]).toEqual(otherServerNewer);
  });
  it('never see each other’s change, and each finds its own again', async () => {
    online = false;
    await mountSync();
    change(typed(165));
    await later(700);
    edits.resetTargetEdits();
    online = true;
    await act(async () => { auth.setState({ user: { id: OTHER } }); load(); });
    await later();
    expect(edits.pendingTargets()).toBeNull();
    expect(server[OTHER]!.protein).toBe(120);
    expect(readTargetDraft(USER)?.draft).toEqual(typed(165));

    await act(async () => { auth.setState({ user: { id: USER } }); load(); });
    await later();
    expect(server[USER]!.protein).toBe(165);
    expect(server[OTHER]!.protein).toBe(120);
  });

  it('keeps the phone’s copy when the account was left while its save was on its way', async () => {
    let answer = () => {};
    updateMacroTarget.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    change(typed(165));
    await later(700);
    invalidateAccountScope();
    // The save gives up quietly, as the store's does for an account no longer signed in.
    answer();
    await later();
    expect(readTargetDraft(USER)?.draft).toEqual(typed(165));
  });
});

describe('one save at a time', () => {
  it('has numbers typed on another page land after a step still on its way, which cannot come back over them', async () => {
    let answer = () => {};
    const write = updateMacroTarget.getMockImplementation()!;
    updateMacroTarget.mockImplementationOnce((next) => new Promise((resolve, reject) => { answer = () => { write(next).then(resolve, reject); }; }));
    change(typed(165));
    await later(700);
    change(typed(170));
    void edits.saveTargetEdits();
    // The editor opened on 170 and was saved at 190 while 165 was still going out.
    expect(edits.currentTargets().protein).toBe(170);
    const saving = edits.saveTargets(typed(190));
    await later();
    expect(updateMacroTarget).toHaveBeenCalledTimes(1);
    answer();
    await saving;
    await later(1000);
    expect(sent).toEqual([165, 190]);
    expect(server[USER]!.protein).toBe(190);
    expect(edits.pendingTargets()).toBeNull();
    expect(readTargetDraft(USER)).toBeNull();
  });

  it('replaces a change that failed, and keeps it when the other page’s save fails too', async () => {
    online = false;
    change(typed(165));
    await later(700);
    await expect(edits.saveTargets(typed(190))).rejects.toThrow('offline');
    expect(edits.currentTargets()).toEqual(typed(165));
    expect(held()).toBe('failed');
    online = true;
    await edits.saveTargets(typed(190));
    await comeBack();
    expect(sent).toEqual([190]);
    expect(edits.useTargetEdits.getState()).toMatchObject({ draft: null, undo: [] });
  });
});

describe('letting them adapt', () => {
  const status = create<{ message: { text: string; alert?: boolean } | null }>(() => ({ message: null }));
  const haptics = { success: vi.fn(), error: vi.fn() };
  const undo = () => edits.useTargetEdits.getState().undo;
  let resume: () => Promise<void>, finish: (numbers?: Partial<Row>) => void;
  beforeEach(() => {
    vi.clearAllMocks();
    status.setState({ message: null });
    server[USER] = row({ source: 'manual' });
    load();
    app.setState({ nutritionProfileLoadedForUserId: USER });
    refreshAdaptiveTargets.mockImplementation(() => new Promise((resolve) => {
      finish = (numbers = { protein: 140, source: 'adaptive' }) => {
        const user = signedIn();
        // The weekly update never writes over targets set by hand, or into an account that was left.
        if (user === USER && server[USER]!.source !== 'manual') { server[USER] = { ...server[USER]!, ...numbers }; app.setState({ macroTarget: server[USER] }); }
        resolve('updated');
      };
    }));
    resume = loadNativeModule<{ resumeAdaptiveTargets: () => Promise<void> }>('lib/targetResume.ts', {
      '@/lib/settingsUx': settingsUx, '@/stores/appStore': { useAppStore: app }, '@/stores/authStore': { useAuthStore: auth },
      './haptics': { haptics }, './targetEdits': edits, './you': { loadTargets: vi.fn(), useTargetsStore: status },
    }).resumeAdaptiveTargets;
  });

  it('can be taken back once it is done', async () => {
    const done = resume();
    await later();
    finish();
    await done;
    expect(undo()).toEqual([expect.objectContaining({ protein: 160, source: 'manual' })]);
    expect(status.getState().message?.text).toContain('Adaptive targets are on');
  });

  it('says and changes nothing in the account that came next', async () => {
    const done = resume();
    await later();
    edits.resetTargetEdits();
    auth.setState({ user: { id: OTHER } });
    load();
    online = false;
    change(typed(125));
    finish();
    await done;
    expect(edits.currentTargets()).toEqual(typed(125));
    expect(undo()).toEqual([expect.objectContaining({ protein: 120 })]);
    expect(status.getState().message).toBeNull();
    expect(haptics.success).not.toHaveBeenCalled();
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it('gives way to a change made while it was working them out, which is saved on top without a question', async () => {
    const done = resume();
    await later();
    change(typed(165));
    await later(700);
    finish();
    await done;
    await later();
    expect(server[USER]).toMatchObject({ protein: 165, source: 'manual' });
    expect(held()).toBeNull();
    expect(edits.pendingTargets()).toBeNull();
    expect(status.getState().message).toBeNull();
    // What can be taken back is that change, not the calculation it overtook.
    expect(undo()).toEqual([expect.objectContaining({ protein: 160 })]);
  });

  it('keeps quiet about failing once it has been overtaken', async () => {
    let fail = () => {};
    updateMacroTarget.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = () => reject(new Error('offline')); }));
    const done = resume();
    await later();
    change(typed(165));
    fail();
    await done;
    expect(status.getState().message).toBeNull();
    expect(haptics.error).not.toHaveBeenCalled();
  });
});
