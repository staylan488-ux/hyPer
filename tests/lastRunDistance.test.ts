// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// How far your last run went, beside the path on the Run page: read from your
// own runs (src/lib/activityDb.ts) and kept to the account it belongs to
// (native/src/lib/lastRun.ts).

const query = vi.hoisted(() => ({ steps: [] as [string, ...unknown[]][], answer: { data: null, error: null } as { data: { distance_m: unknown } | null; error: Error | null }, userId: 'user-1' as string | null }));
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, (...args: unknown[]) => unknown> = {};
  for (const step of ['select', 'eq', 'in', 'is', 'gt', 'order', 'limit']) chain[step] = (...args) => { query.steps.push([step, ...args]); return chain; };
  chain.maybeSingle = async () => query.answer;
  const user = () => (query.userId ? { id: query.userId } : null);
  return {
    getSessionUserId: async () => query.userId,
    supabase: { from: (table: string) => { query.steps.push(['from', table]); return chain; }, auth: { getSession: async () => ({ data: { session: user() ? { user: user() } : null }, error: null }), getUser: async () => ({ data: { user: user() }, error: null }) } },
  };
});

describe('fetchLastRunDistance', () => {
  beforeEach(() => { query.steps = []; query.userId = 'user-1'; query.answer = { data: null, error: null }; });

  it('is the latest of your own runs that has a distance', async () => {
    const { fetchLastRunDistance } = await import('@/lib/activityDb');
    query.answer = { data: { distance_m: '4023.36' }, error: null };
    expect(await fetchLastRunDistance()).toBe(4023.36);
    expect(query.steps).toEqual([
      ['from', 'activity_sessions'], ['select', 'distance_m'], ['eq', 'user_id', 'user-1'],
      ['in', 'activity_type', ['run', 'interval_run', 'sprint_session']], ['is', 'dismissed_at', null], ['gt', 'distance_m', 0],
      ['order', 'date', { ascending: false }], ['order', 'started_at', { ascending: false, nullsFirst: false }], ['limit', 1],
    ]);
  });

  it('is nothing without a run or anyone signed in, and says when it can’t be read', async () => {
    const { fetchLastRunDistance } = await import('@/lib/activityDb');
    expect(await fetchLastRunDistance()).toBeNull();
    query.answer = { data: null, error: new Error('offline') };
    await expect(fetchLastRunDistance()).rejects.toThrow('offline');
    query.userId = null;
    query.steps = [];
    expect(await fetchLastRunDistance()).toBeNull();
    expect(query.steps).toEqual([]);
  });
});

describe('beside the path', () => {
  const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: 'user-1' } }));
  const fetchLastRunDistance = vi.fn<() => Promise<number | null>>();
  const seen: (number | null)[] = [];
  let root: Root;
  beforeEach(() => {
    seen.length = 0;
    auth.setState({ user: { id: 'user-1' } });
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => act(async () => root.unmount()));
  const open = () => {
    const { useLastRunDistance } = loadNativeModule<{ useLastRunDistance: () => number | null }>('lib/lastRun.ts', {
      zustand: { create }, '@/lib/activityDb': { fetchLastRunDistance }, '@/stores/authStore': { useAuthStore: auth },
    }, { compile: true });
    function Page() { seen.push(useLastRunDistance()); return null; }
    return act(async () => root.render(createElement(Page)));
  };

  it('appears once it is read', async () => {
    fetchLastRunDistance.mockResolvedValue(5000);
    await open();
    expect(seen[0]).toBeNull();
    expect(seen.at(-1)).toBe(5000);
  });

  it('never shows one account’s run to another', async () => {
    fetchLastRunDistance.mockResolvedValue(5000);
    await open();
    fetchLastRunDistance.mockRejectedValue(new Error('offline'));
    seen.length = 0;
    await act(async () => auth.setState({ user: { id: 'user-2' } }));
    expect(new Set(seen)).toEqual(new Set([null]));
  });

  it('stays away when it can’t be read', async () => {
    fetchLastRunDistance.mockRejectedValue(new Error('offline'));
    await open();
    expect(seen.at(-1)).toBeNull();
  });
});
