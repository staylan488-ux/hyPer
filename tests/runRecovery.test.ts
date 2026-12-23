import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discardIncompleteRun, fetchActivitySessionsByMonth, fetchLastRunDistance, IncompleteRunSave, saveTrackedRun } from '@/lib/activityDb';
import { restoreFinishedRun, serializeFinishedRun, type FinishedRun } from '@/lib/runTracker';
import { invalidateAccountScope } from '@/lib/accountScope';
import { supabase } from '@/lib/supabase';
import { PREVIEW_USER_ID, previewTables } from '@/preview/previewData';

vi.mock('@/lib/supabase', async () => {
  const { createMockClient } = await import('@/preview/mockSupabase');
  return { supabase: createMockClient() };
});

// Exercise the real History and Last run reads against the same in-memory
// database that receives the insert, split upsert, attachment and delete.
const startedAtMs = new Date(2026, 11, 8, 9).getTime();
const run: FinishedRun = {
  // Lock-screen Finish supplies fractional milliseconds, while ISO storage uses whole milliseconds.
  ownerId: PREVIEW_USER_ID, runId: 'test-gps', mode: 'intervals', startedAtMs, endedAtMs: startedAtMs + 120_000.5,
  elapsedS: 120, totalDistanceM: 800, reps: [], saveAttempted: true,
  laps: [1, 2].map((index) => ({
    index, startedAtMs: startedAtMs + (index - 1) * 60_000, endedAtMs: startedAtMs + index * 60_000,
    distanceM: 400, pausedMs: 0, trigger: 'auto', kind: 'work',
  })),
};
const month = new Date(startedAtMs);
const from = supabase.from.bind(supabase);

beforeEach(() => {
  previewTables.activity_sessions = [];
  previewTables.activity_segments = [];
});
afterEach(() => { vi.restoreAllMocks(); });

function interrupt(table: string, action: 'upsert' | 'update' | 'delete', empty = false) {
  const fault = vi.spyOn(supabase, 'from').mockImplementation((name: string) => {
    const query = from(name);
    if (name === table) {
      Object.assign(query, { [action]: () => {
        fault.mockRestore();
        if (!empty) throw new Error('Connection interrupted');
        const filtered = {
          eq: () => filtered, in: () => filtered,
          select: () => ({ data: [], error: null, single: async () => ({ data: null, error: null }) }),
        };
        return filtered;
      } });
    }
    return query;
  });
}

async function partial(step: 'upsert' | 'update', empty = false) {
  interrupt('activity_segments', step, empty);
  const failure = await saveTrackedRun(run).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(IncompleteRunSave);
  const pendingActivityId = (failure as IncompleteRunSave).activityId;
  expect(previewTables.activity_sessions).toHaveLength(1);
  expect(previewTables.activity_sessions[0].id).toBe(pendingActivityId);
  expect(await fetchLastRunDistance()).toBeNull();
  expect(await fetchActivitySessionsByMonth(month)).toEqual([]);
  return restoreFinishedRun(serializeFinishedRun({ ...run, pendingActivityId }, Date.now()), Date.now())!;
}

describe('tracked runs stay hidden until every split is attached', () => {
  it.each(['upsert', 'update'] as const)('resumes the exact activity after a failed %s and a restart', async (step) => {
    const pending = await partial(step);
    expect((await saveTrackedRun(pending))?.id).toBe(pending.pendingActivityId);
    expect(previewTables.activity_sessions).toHaveLength(1);
    expect(previewTables.activity_segments.map((row) => row.session_id)).toEqual([pending.pendingActivityId, pending.pendingActivityId]);
    expect(await fetchLastRunDistance()).toBe(800);
    expect(await fetchActivitySessionsByMonth(month)).toHaveLength(1);
    await expect(discardIncompleteRun(pending)).rejects.toThrow('already saved');
    expect(previewTables.activity_segments).toHaveLength(2);
  });

  it('does not publish when the server silently linked no rows', async () => {
    const pending = await partial('update', true);
    await discardIncompleteRun(pending);
    expect(previewTables.activity_sessions).toEqual([]);
    expect(previewTables.activity_segments).toEqual([]);
    expect(await fetchLastRunDistance()).toBeNull();
    expect(await fetchActivitySessionsByMonth(month)).toEqual([]);
  });

  it('can discard after losing the insert response, even without an ID', async () => {
    await partial('upsert');
    await discardIncompleteRun(run);
    expect(previewTables.activity_sessions).toEqual([]);
    await expect(discardIncompleteRun(run)).resolves.toBeUndefined();
  });

  it('never falls back to another insert when a known activity ID cannot be found', async () => {
    const pending = await partial('upsert');
    await expect(saveTrackedRun({ ...pending, pendingActivityId: 'unrelated' })).rejects.toThrow('Could not find');
    expect(previewTables.activity_sessions).toHaveLength(1);
    expect(await fetchLastRunDistance()).toBeNull();
  });

  it('requires confirmation of deletion and keeps the hidden activity retryable on failure', async () => {
    const pending = await partial('update');
    interrupt('activity_sessions', 'delete', true);
    await expect(discardIncompleteRun(pending)).rejects.toThrow('Could not remove');
    expect(previewTables.activity_sessions).toHaveLength(1);
    expect(await fetchLastRunDistance()).toBeNull();
    await discardIncompleteRun(pending);
    expect(previewTables.activity_sessions).toEqual([]);
  });

  it('refuses a foreign or ownerless save or discard before querying the activity', async () => {
    const pending = await partial('update');
    const query = vi.spyOn(supabase, 'from');
    for (const ownerId of ['other', undefined]) {
      await expect(saveTrackedRun({ ...pending, ownerId })).rejects.toThrow('account');
      await expect(discardIncompleteRun({ ...pending, ownerId })).rejects.toThrow('account');
    }
    expect(query).not.toHaveBeenCalled();
    expect(previewTables.activity_sessions).toHaveLength(1);
  });

  it('rejects a save if sign-out interrupts the session check', async () => {
    const saving = saveTrackedRun(run);
    invalidateAccountScope();
    await expect(saving).rejects.toThrow('account');
    expect(previewTables.activity_sessions).toHaveLength(0);
  });
});
