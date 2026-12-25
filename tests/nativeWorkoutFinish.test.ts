// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import * as finishRules from '@/lib/workoutFinish';
import type { SessionModel } from '../native/src/lib/sessionModel';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Button = { text: string; onPress?: () => void };
const session = (workoutId: string) => ({
  workoutId, flexible: true, dayName: 'Pull', doneCount: 1, sets: [{ completed: true, exercise_id: 'row' }],
  movements: [{ exerciseId: 'row', skipped: false, sets: [] }],
}) as unknown as SessionModel;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => { resolve = yes; });
  return { promise, resolve };
}

let auth: ReturnType<typeof account>;
const account = () => create(() => ({ user: { id: 'owner' } as { id: string } | null }));
let resetLeaving: () => void;
let root: Root;
let host: HTMLDivElement;
let buttons: Button[];
let question: string;
let currentSession: SessionModel | null;
let useFinishWorkout: (value: SessionModel | null) => { finish: () => void; closing: boolean };
let leaving: () => { session: SessionModel; rest: unknown } | null;
let rest: { workoutId: string; status: string } | null = null;
const keepGlassPlace = vi.fn();
const ensurePriorRecords = vi.fn<() => Promise<object>>();
const summarize = vi.fn((value: SessionModel) => ({ workoutId: value.workoutId }));
const push = vi.fn();
const showSummary = vi.fn();
const deletePastWorkout = vi.fn<(id: string) => Promise<boolean>>().mockResolvedValue(true);
const flushNotes = vi.fn<() => Promise<boolean>>();
const store = {
  historyRevision: 0,
  currentWorkout: { id: 'workout-A' } as { id: string; user_id?: string } | null,
  currentWorkoutDayPlan: { day_label: 'Pull' },
  unsavedSets: {} as Record<string, { failed: boolean }>,
  flexTemplates: [],
  saveFlexibleTemplateFromCurrentWorkout: vi.fn<() => Promise<void>>(),
  completeWorkout: vi.fn<() => Promise<void>>(),
  fetchFlexTemplates: vi.fn<() => Promise<void>>(),
  removeUnloggedSets: vi.fn<() => Promise<void>>(),
};
function Probe() {
  const { finish, closing } = useFinishWorkout(currentSession);
  return createElement('button', { onClick: finish, disabled: closing }, 'Finish');
}
async function confirm(saveTemplate = true) {
  await act(async () => { host.querySelector('button')!.click(); });
  await act(async () => {
    buttons.find((button) => button.text === (saveTemplate ? 'Finish and save as quick start' : 'Finish'))?.onPress?.();
  });
}

describe('Finish keeps the confirmed workout and account', () => {
  beforeEach(async () => {
    invalidateAccountScope();
    auth = account();
    currentSession = session('workout-A');
    store.currentWorkout = { id: 'workout-A', user_id: 'owner' };
    ensurePriorRecords.mockReset().mockResolvedValue({});
    summarize.mockClear();
    push.mockReset();
    showSummary.mockReset();
    deletePastWorkout.mockClear();
    flushNotes.mockReset().mockResolvedValue(true);
    store.saveFlexibleTemplateFromCurrentWorkout.mockReset().mockResolvedValue();
    store.completeWorkout.mockReset().mockImplementation(async () => { store.currentWorkout = null; currentSession = null; });
    store.fetchFlexTemplates.mockReset().mockResolvedValue();
    store.removeUnloggedSets.mockReset().mockResolvedValue();
    rest = null;
    keepGlassPlace.mockClear();
    const module = loadNativeModule<{ resetLeaving: () => void; useFinishWorkout: typeof useFinishWorkout; useLeaving: { getState: () => { page: ReturnType<typeof leaving> } } }>('lib/finishWorkout.ts', {
      'expo-router': { router: { push } },
      'react-native': { Keyboard: { dismiss: vi.fn() }, Alert: { alert: (_title: string, message: string, next: Button[]) => { question = message; buttons = next; } } },
      zustand: { create },
      '@/lib/accountScope': { captureAccountScope },
      '@/stores/authStore': { useAuthStore: auth },
      '@/stores/appStore': { useAppStore: { getState: () => store } },
      '@/lib/workoutFinish': finishRules,
      './finished': { summarize, useFinishedStore: { getState: () => ({ set: showSummary }) } },
      './haptics': { haptics: { error: vi.fn(), success: vi.fn() } },
      './history': { deletePastWorkout },
      './notes': { flushNotes },
      './rest': { stopRest: vi.fn(), useRestStore: { getState: () => ({ session: rest }) } },
      './adaptive': { adaptive: true },
      './workoutGlass': { keepGlassPlace, layersSeen: () => undefined },
      './session': { liveSessionModel: () => currentSession, previousHistoryFor: () => ({}), previousStartsFor: () => ({}), previousTargetsFor: () => ({}) },
      './records': { ensurePriorRecords },
      './sessionModel': { skippedLine: () => '' },
    }, { compile: true });
    resetLeaving = module.resetLeaving;
    useFinishWorkout = module.useFinishWorkout;
    leaving = () => module.useLeaving.getState().page;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(createElement(Probe)); });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it.each(['account', 'workout'])('stops before summarizing if the %s changes during the history read', async (change) => {
    const read = deferred();
    ensurePriorRecords.mockReturnValueOnce(read.promise.then(() => ({})));
    await confirm();
    expect(ensurePriorRecords).toHaveBeenCalledWith('workout-A', ['row'], 'owner');
    if (change === 'account') invalidateAccountScope();
    else store.currentWorkout = { id: 'workout-B' };
    await act(async () => read.resolve());
    expect(summarize).not.toHaveBeenCalled();
    expect(store.saveFlexibleTemplateFromCurrentWorkout).not.toHaveBeenCalled();
    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(host.querySelector('button')!.disabled).toBe(false);
  });

  it('passes recovered records for completed movements into the summary', async () => {
    const prior = { row: { heaviest: { weight: 100 } } };
    ensurePriorRecords.mockResolvedValueOnce(prior);
    currentSession = { ...session('workout-A'), sets: [...session('workout-A').sets, { exercise_id: 'curl', completed: false }] } as SessionModel;
    await confirm(false);
    expect(ensurePriorRecords).toHaveBeenCalledWith('workout-A', ['row'], 'owner');
    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ workoutId: 'workout-A' }), {}, expect.any(Date), prior, {}, {}, undefined);
    expect(store.completeWorkout).toHaveBeenCalledOnce();
  });

  it('does not claim a record invalidated while the workout closes', async () => {
    ensurePriorRecords.mockResolvedValueOnce({ row: { heaviest: { weight: 80 } } });
    store.completeWorkout.mockImplementationOnce(async () => { store.historyRevision++; store.currentWorkout = null; });
    await confirm(false);
    expect(summarize).toHaveBeenCalledWith(expect.anything(), {}, expect.any(Date), {}, {}, {}, undefined);
    expect(push).toHaveBeenCalledWith('/session-done');
  });

  it('still completes the confirmed session and shows its summary after the template saves', async () => {
    await confirm();
    expect(store.completeWorkout).toHaveBeenCalledTimes(1);
    expect(showSummary).toHaveBeenCalledWith({ workoutId: 'workout-A', savedQuickStart: true });
    expect(push).toHaveBeenCalledWith('/session-done');
  });

  it('leaves the workout’s page up, rest and all, until the finished block is over it', async () => {
    rest = { workoutId: 'workout-A', status: 'running' };
    // Read as the summary opens: the workout is already closed by then.
    let during: ReturnType<typeof leaving> = null;
    push.mockImplementation(() => { during = leaving(); });
    vi.useFakeTimers();
    try {
      await confirm(false);
      expect(during).toMatchObject({ session: { workoutId: 'workout-A' }, rest });
      expect(keepGlassPlace).toHaveBeenCalledWith('workout-A', rest);
      vi.advanceTimersByTime(2000);
      expect(leaving()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets go of the page when the workout could not be saved', async () => {
    store.completeWorkout.mockRejectedValue(new Error('offline'));
    vi.useFakeTimers();
    try {
      await confirm(false);
      vi.advanceTimersByTime(2000);
      expect(leaving()).toBeNull();
      expect(push).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers a way out of a mistaken start without counting a workout', async () => {
    await act(async () => host.querySelector('button')!.click());
    expect(buttons.some((button) => button.text === 'Discard workout')).toBe(false);
    currentSession = { ...session('workout-A'), doneCount: 0, sets: [], movements: [] };
    await act(async () => root.render(createElement(Probe)));
    await act(async () => host.querySelector('button')!.click());
    const discard = buttons.find((button) => button.text === 'Discard workout')!;
    expect(deletePastWorkout).not.toHaveBeenCalled();
    await act(async () => discard.onPress?.());
    expect(deletePastWorkout).toHaveBeenCalledWith('workout-A');
    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(showSummary).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('says which logged sets would be left out, and offers no discard over them', async () => {
    const unsaved = { id: 'row-2', completed: false, exercise_id: 'row' };
    store.unsavedSets = { 'row-2': { failed: true }, 'another-workout': { failed: true } };
    try {
      currentSession = { ...session('workout-A'), sets: [unsaved], doneCount: 0, movements: [{ exerciseId: 'row', skipped: true, sets: [unsaved] }] } as unknown as SessionModel;
      await act(async () => root.render(createElement(Probe)));
      await act(async () => host.querySelector('button')!.click());
      expect(question).toBe('0 of 1 sets logged. 1 set is not saved and would be left out.');
      expect(buttons.some((button) => button.text === 'Discard workout')).toBe(false);
    } finally {
      store.unsavedSets = {};
    }
  });

  it('will not discard when the first set lands while the question is up', async () => {
    currentSession = { ...session('workout-A'), doneCount: 0 };
    await act(async () => root.render(createElement(Probe)));
    const saving = deferred();
    void finishRules.trackWorkoutSetSave('workout-A', saving.promise);
    await act(async () => host.querySelector('button')!.click());
    await act(async () => buttons.find((button) => button.text === 'Discard workout')!.onPress?.());
    expect(deletePastWorkout).not.toHaveBeenCalled();
    currentSession = session('workout-A');
    await act(async () => saving.resolve());
    expect(deletePastWorkout).not.toHaveBeenCalled();
    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(host.querySelector('button')!.disabled).toBe(false);
  });

  it('takes out the skipped movements’ unlogged sets before closing, and stays open to try again when that fails', async () => {
    currentSession = { ...session('workout-A'), movements: [{ exerciseId: 'row', skipped: false, sets: [] }, { exerciseId: 'curl', skipped: true, sets: [] }] } as unknown as SessionModel;
    store.removeUnloggedSets.mockRejectedValueOnce(new Error('Could not save that change.'));
    await confirm(false);
    expect(store.removeUnloggedSets).toHaveBeenCalledWith('workout-A', ['curl']);
    // Nothing says it finished while the saved workout would still hold the skipped sets.
    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(showSummary).not.toHaveBeenCalled();

    await confirm(false);
    expect(store.removeUnloggedSets).toHaveBeenCalledTimes(2);
    expect(store.completeWorkout).toHaveBeenCalledTimes(1);
    expect(store.removeUnloggedSets.mock.invocationCallOrder[1]).toBeLessThan(store.completeWorkout.mock.invocationCallOrder[0]);
    expect(push).toHaveBeenCalledWith('/session-done');
  });

  it('does not finish a replacement workout while the quick start is saving', async () => {
    const saved = deferred();
    store.saveFlexibleTemplateFromCurrentWorkout.mockReturnValue(saved.promise);
    await confirm();
    expect(store.saveFlexibleTemplateFromCurrentWorkout).toHaveBeenCalledTimes(1);
    currentSession = session('workout-B');
    store.currentWorkout = { id: 'workout-B' };
    await act(async () => { saved.resolve(); });

    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(showSummary).not.toHaveBeenCalled();
  });

  it('does not reuse an old confirmation after signing out and back into the same workout', async () => {
    await act(async () => { host.querySelector('button')!.click(); });
    invalidateAccountScope();
    await act(async () => { buttons.find((button) => button.text === 'Finish')?.onPress?.(); });

    expect(flushNotes).not.toHaveBeenCalled();
    expect(store.completeWorkout).not.toHaveBeenCalled();
  });

  it('does not navigate or publish the previous account’s summary after completion returns', async () => {
    const completed = deferred();
    store.completeWorkout.mockReturnValue(completed.promise);
    await confirm(false);
    expect(store.completeWorkout).toHaveBeenCalledTimes(1);
    invalidateAccountScope();
    currentSession = session('workout-B');
    store.currentWorkout = { id: 'workout-B' };
    await act(async () => { completed.resolve(); });

    expect(showSummary).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps editing disabled through the quick-start and completion saves', async () => {
    const template = deferred();
    const completed = deferred();
    store.saveFlexibleTemplateFromCurrentWorkout.mockReturnValue(template.promise);
    store.completeWorkout.mockReturnValue(completed.promise);
    await confirm();
    expect(host.querySelector('button')!.disabled).toBe(true);
    await act(async () => { template.resolve(); });
    expect(store.completeWorkout).toHaveBeenCalledTimes(1);
    expect(host.querySelector('button')!.disabled).toBe(true);
    await act(async () => { completed.resolve(); });
    expect(host.querySelector('button')!.disabled).toBe(false);
  });

  it('finishes a fully logged program session without asking', async () => {
    buttons = [];
    currentSession = { ...session('workout-A'), flexible: false } as SessionModel;
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { host.querySelector('button')!.click(); });
    expect(buttons).toEqual([]);
    expect(store.completeWorkout).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith('/session-done');
  });

  it('still asks before finishing a program session with sets left', async () => {
    buttons = [];
    currentSession = { ...session('workout-A'), flexible: false, doneCount: 1, sets: [{}, {}] } as unknown as SessionModel;
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { host.querySelector('button')!.click(); });
    expect(buttons.map((button) => button.text)).toEqual(['Finish', 'Keep going']);
    expect(store.completeWorkout).not.toHaveBeenCalled();
  });

  it('clears the outgoing page immediately on failure and releases the lock', async () => {
    store.completeWorkout.mockRejectedValueOnce(new Error('offline'));
    await confirm(false);
    expect(leaving()).toBeNull();
    expect(host.querySelector('button')!.disabled).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it('clears the prior account synchronously even if completion stalls and a new account starts finishing', async () => {
    const first = deferred(), second = deferred();
    store.completeWorkout.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await confirm(false);
    expect(leaving()).toMatchObject({ userId: 'owner' });
    await act(async () => auth.setState({ user: null }));
    expect(leaving()).toBeNull();
    currentSession = session('workout-B');
    store.currentWorkout = { id: 'workout-B', user_id: 'other' };
    await act(async () => auth.setState({ user: { id: 'other' } }));
    await confirm(false);
    expect(leaving()).toMatchObject({ userId: 'other' });
    await act(async () => first.resolve());
    expect(host.querySelector('button')!.disabled).toBe(true);
    expect(leaving()).toMatchObject({ userId: 'other' });
    await act(async () => resetLeaving());
    expect(leaving()).toBeNull();
    expect(host.querySelector('button')!.disabled).toBe(false);
    await act(async () => second.resolve());
    expect(push).not.toHaveBeenCalled();
  });

  it('never clears a newer workout when the previous handover timeout fires', async () => {
    vi.useFakeTimers();
    try {
      await confirm(false);
      vi.advanceTimersByTime(300);
      currentSession = session('workout-B');
      store.currentWorkout = { id: 'workout-B', user_id: 'owner' };
      await act(async () => root.render(createElement(Probe)));
      await confirm(false);
      vi.advanceTimersByTime(400);
      expect(leaving()?.session.workoutId).toBe('workout-B');
      vi.advanceTimersByTime(300);
      expect(leaving()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reenables editing when Finish cannot save', async () => {
    store.saveFlexibleTemplateFromCurrentWorkout.mockRejectedValue(new Error('offline'));
    await confirm();
    expect(store.completeWorkout).not.toHaveBeenCalled();
    expect(host.querySelector('button')!.disabled).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
