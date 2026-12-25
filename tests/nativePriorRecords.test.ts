// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import type { fetchPriorRecords, MovementRecords } from '@/lib/movementHistory';
import type { SessionModel } from '../native/src/lib/sessionModel';
import { loadNativeModule } from './helpers/loadNativeModule';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const empty: MovementRecords = { estMax: null, heaviest: null, mostReps: null };
let app = create(() => ({ historyRevision: 0 }));
const read = vi.fn<typeof fetchPriorRecords>();
type Prior = Record<string, MovementRecords>;
let records: {
  usePriorRecordsLookup: (session: SessionModel) => void;
  usePriorRecordsStore: { setState: (state: { workoutId: string; records: Prior }) => void };
  ensurePriorRecords: (workoutId: string, ids: string[], userId: string) => Promise<Prior>;
  priorRecordsFor: (workoutId: string) => Prior;
};

describe('prior records for a live workout', () => {
  beforeEach(() => {
    read.mockReset();
    app = create(() => ({ historyRevision: 0 }));
    records = loadNativeModule('lib/records.ts', {
      'expo-router': {},
      zustand: { create },
      '@/lib/accountScope': { captureAccountScope },
      '@/lib/exerciseSearch': {},
      '@/lib/movementHistory': { fetchPriorRecords: read },
      '@/stores/appStore': { useAppStore: app },
      '@/stores/authStore': { useAuthStore: () => 'owner' },
      './accountData': {},
      './history': { onPastMovementRemoved: vi.fn() },
    });
  });

  afterEach(() => { vi.useRealTimers(); });

  it('accepts known first lifts, fetches only missing ids and ignores other workouts', async () => {
    const cached = { row: empty };
    records.usePriorRecordsStore.setState({ workoutId: 'w', records: cached });
    expect(await records.ensurePriorRecords('w', ['row'], 'owner')).toBe(cached);
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ curl: empty }).mockResolvedValueOnce({ row: empty });
    expect(await records.ensurePriorRecords('w', ['row', 'curl', 'curl'], 'owner')).toEqual({ ...cached, curl: empty });
    expect(read).toHaveBeenCalledWith(['curl'], 'w', 'owner');
    expect(await records.ensurePriorRecords('next', ['row'], 'owner')).toEqual(cached);
    expect(read).toHaveBeenLastCalledWith(['row'], 'next', 'owner');
  });

  it('uses partial results on failure or timeout and lets another attempt recover', async () => {
    vi.useFakeTimers();
    const cached = { row: empty };
    records.usePriorRecordsStore.setState({ workoutId: 'w', records: cached });
    read.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ curl: empty })
      .mockReturnValueOnce(new Promise(() => {}));
    expect(await records.ensurePriorRecords('w', ['curl'], 'owner')).toEqual(cached);
    expect(await records.ensurePriorRecords('w', ['curl'], 'owner')).toEqual({ ...cached, curl: empty });
    const pending = records.ensurePriorRecords('w', ['press'], 'owner');
    await vi.advanceTimersByTimeAsync(2500);
    expect(await pending).toEqual({ ...cached, curl: empty });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares pending movements with Finish and merges additions in either arrival order', async () => {
    const root = createRoot(document.createElement('div'));
    function Probe({ ids, done }: { ids: string[]; done: number }) {
      records.usePriorRecordsLookup({
        workoutId: 'w', movements: ids.map((exerciseId) => ({ exerciseId })), doneCount: done,
      } as SessionModel);
      return null;
    }
    const render = (ids: string[], done: number) => act(async () => root.render(createElement(Probe, { ids, done })));
    try {
      read.mockResolvedValue(null);
      await render(['row', 'press'], 0);
      expect(records.priorRecordsFor('w')).toEqual({});
      let resolve!: (value: Prior) => void;
      read.mockClear().mockReturnValueOnce(new Promise((yes) => { resolve = yes; })).mockResolvedValueOnce({ curl: empty });
      await render(['row', 'press'], 1);
      await render(['row', 'press', 'curl'], 1);
      expect(records.priorRecordsFor('w')).toEqual({ curl: empty });
      const finishing = records.ensurePriorRecords('w', ['row', 'curl'], 'owner');
      expect(read.mock.calls).toEqual([[['press', 'row'], 'w', 'owner'], [['curl'], 'w', 'owner']]);
      await act(async () => resolve({ row: empty, press: empty }));
      expect(await finishing).toEqual({ row: empty, press: empty, curl: empty });
    } finally {
      act(() => root.unmount());
    }
  });

  it('reads what failed again once the signal is back, without waiting for the next set', async () => {
    const root = createRoot(document.createElement('div'));
    const Probe = () => {
      records.usePriorRecordsLookup({ workoutId: 'w', movements: [{ exerciseId: 'row' }], doneCount: 2 } as SessionModel);
      return null;
    };
    try {
      read.mockResolvedValue(null);
      await act(async () => root.render(createElement(Probe)));
      expect(records.priorRecordsFor('w')).toEqual({});
      read.mockClear().mockResolvedValue({ row: empty });
      await signalReturns({ reads: true });
      expect(records.priorRecordsFor('w')).toEqual({ row: empty });
      await signalReturns({ reads: true });
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
    }
  });

  it('invalidates cached and in-flight bests on a history edit before Finish', async () => {
    records.usePriorRecordsStore.setState({ workoutId: 'w', records: { row: empty } });
    let resolve!: (value: Prior) => void;
    read.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const before = records.ensurePriorRecords('w', ['curl'], 'owner');
    app.setState({ historyRevision: 1 });
    resolve({ curl: empty });
    expect(await before).toEqual({});
    const fresh = { row: { ...empty, heaviest: { weight: 225, reps: 4, day: '2026-11-01', workoutId: 'prior' } }, curl: empty };
    read.mockResolvedValueOnce(fresh);
    expect(await records.ensurePriorRecords('w', ['row', 'curl'], 'owner')).toEqual(fresh);
    expect(read).toHaveBeenLastCalledWith(['row', 'curl'], 'w', 'owner');
  });

  it('drops results from an invalidated account', async () => {
    read.mockResolvedValue({ row: empty });
    const pending = records.ensurePriorRecords('w', ['row'], 'owner');
    invalidateAccountScope();
    expect(await pending).toEqual({});
    expect(records.priorRecordsFor('w')).toEqual({});
  });
});
