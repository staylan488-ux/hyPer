import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockClient } from '@/preview/mockSupabase';
import { previewTables } from '@/preview/previewData';
import { readWhoopReconciliation } from '@/lib/whoopReconciliation';
import { runWhoopSyncForCurrentUser } from '@/lib/whoopSyncRunner';

const client = createMockClient();
const confirmations: string[] = [];
let failure: 'short' | 'lost' | null = null;
let laps = 1;
const lap = (index: number) => ({
  id: `lap-${index}`, sport_name: 'running', timezone_offset: '-04:00',
  start: new Date(Date.parse('2026-07-07T01:00Z') + index * 180_000).toISOString(),
  end: new Date(Date.parse('2026-07-07T01:02Z') + index * 180_000).toISOString(),
  score_state: 'SCORED', score: { distance_meter: 500 },
});

vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => 'runner' }));
vi.mock('@/preview/flag', () => ({ isPreviewActive: () => false }));
vi.mock('@/lib/whoopClient', () => ({
  fetchWhoopBatchRemote: async () => ({ records: Array.from({ length: laps }, (_, i) => lap(i)) }),
}));
vi.mock('@/lib/supabase', () => ({ supabase: {
  from: (table: string) => {
    const query = client.from(table);
    const select = query.select.bind(query);
    return Object.assign(query, {
      select: (columns: string) => {
        if (columns !== 'id') return select(columns);
        const selected = select(columns);
        // Preview normally returns every field, even when the phone asked for just the id.
        confirmations.push(table);
        if (table === 'activity_sessions') return {
          single: async () => {
            const { data, error } = await selected.single();
            return { data: failure === 'lost' ? null : data && { id: data.id }, error };
          },
        };
        return selected.then(({ data, error }) => ({
          data: (failure === 'short' ? data?.slice(1) : data)?.map(({ id }) => ({ id })), error,
        }));
      },
    });
  },
} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-07-08T12:00Z'));
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  previewTables.activity_segments = [];
  previewTables.activity_sessions = [];
  confirmations.length = 0;
  failure = null;
  laps = 1;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('WHOOP save confirmations', () => {
  it('only needs ids back to create a run, replay it and attach a late lap on its original local date', async () => {
    expect(await runWhoopSyncForCurrentUser()).toMatchObject({ created: 1 });
    const id = previewTables.activity_sessions[0].id;
    expect(id).toBeTruthy();
    expect(await runWhoopSyncForCurrentUser()).toMatchObject({ created: 0, updated: 0 });
    laps++;
    expect(await runWhoopSyncForCurrentUser()).toMatchObject({ created: 0, updated: 1 });
    expect(confirmations).toEqual([
      'activity_segments', 'activity_sessions', 'activity_segments', 'activity_segments', 'activity_sessions',
    ]);
    expect(previewTables.activity_sessions).toEqual([
      expect.objectContaining({ id, date: '2026-07-06', distance_m: 1_000 }),
    ]);
    expect(previewTables.activity_segments.map((row) => row.session_id)).toEqual([id, id]);
    expect(readWhoopReconciliation('runner').pendingFromIso).toBeNull();
  });

  it.each([1, 2])('keeps the import pending if one of %i lap confirmations is missing', async (count) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    laps = count;
    failure = 'short';
    expect(await runWhoopSyncForCurrentUser()).toBeNull();
    expect(previewTables.activity_sessions).toEqual([]);
    expect(readWhoopReconciliation('runner').pendingFromIso).toBeTruthy();
    failure = null;
    expect(await runWhoopSyncForCurrentUser()).toMatchObject({ created: 1 });
    expect(readWhoopReconciliation('runner').pendingFromIso).toBeNull();
  });

  it('repairs an activity whose confirmation was lost without making a second run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failure = 'lost';
    expect(await runWhoopSyncForCurrentUser()).toBeNull();
    expect(readWhoopReconciliation('runner').pendingFromIso).toBeTruthy();
    expect(previewTables.activity_sessions).toHaveLength(1);
    failure = null;
    expect(await runWhoopSyncForCurrentUser()).not.toBeNull();
    expect(previewTables.activity_sessions).toHaveLength(1);
    expect(previewTables.activity_segments[0].session_id).toBe(previewTables.activity_sessions[0].id);
    expect(readWhoopReconciliation('runner').pendingFromIso).toBeNull();
  });
});
