import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivitySession, ActivitySessionInput } from '@/types';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn<typeof fetch>() }));
vi.mock('@/lib/sessionUser', () => ({ getSessionUserId: async () => 'user-1' }));
vi.mock('@/lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return {
    supabase: createClient('https://activity-save.test', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fetchMock },
    }),
  };
});

import { createActivitySession, mergeActivitySessions } from '@/lib/activityDb';

beforeEach(() => {
  fetchMock.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it('retries a manual activity after a lost reply without duplicating it or clearing newly synced metrics', async () => {
  const saved = new Map<string, ActivitySession>();
  fetchMock.mockImplementation(async (input, init) => {
    const body = JSON.parse(String(init?.body));
    const id = body.id ?? `from-server-${saved.size}`;
    if (saved.has(id) && new URL(String(input)).searchParams.get('on_conflict') !== 'id') {
      return Response.json({ code: '23505' }, { status: 409 });
    }
    const row = { ...saved.get(id), ...body, id };
    saved.set(id, row);
    if (fetchMock.mock.calls.length === 1) {
      row.energy_kcal = 300; // WHOOP has already filled this in when the person retries.
      throw new TypeError('Lost reply');
    }
    return Response.json(row);
  });
  const activity = { id: 'draft', activity_type: 'run', date: '2026-07-08', source: 'manual' } as const;
  expect(await createActivitySession(activity)).toBeNull();
  const retried = await createActivitySession({ ...activity, notes: 'Hill' });
  expect(saved.size).toBe(1);
  expect(retried).toMatchObject({ id: activity.id, notes: 'Hill', energy_kcal: 300 });
  await createActivitySession({ ...activity, id: 'next' });
  expect(saved.size).toBe(2);
});

describe('joining a WHOOP piece to a recording with WHOOP data', () => {
  const first = {
    started_at: '2026-07-08T14:00:00Z', ended_at: '2026-07-08T14:30:00Z',
    duration_seconds: 1800, energy_kcal: 300, avg_hr: 140, max_hr: 168, strain: 9, distance_m: 4200,
  };
  const last = {
    started_at: first.ended_at, ended_at: '2026-07-08T14:50:00Z',
    duration_seconds: 1200, energy_kcal: 280, avg_hr: 160, max_hr: 179, strain: 8, distance_m: 3000,
  };
  const own: ActivitySession = {
    ...first, id: 'own', user_id: 'user-1', date: '2026-07-08', source: 'gps', activity_type: 'run',
    ended_at: last.ended_at, duration_seconds: 3000, distance_m: 7500,
    custom_type: null, notes: null, title: 'Evening run', auto_grouped: false, user_edited: false,
    dismissed_at: null, created_at: last.ended_at, updated_at: last.ended_at,
  };
  const other: ActivitySession = { ...own, ...last, id: 'other', source: 'whoop', title: null };

  const updateActivitySession = vi.fn(async (id: string, patch: Partial<ActivitySessionInput>) => ({ ...own, id, ...patch }));
  const merge = () => mergeActivitySessions([other, own], { updateActivitySession });

  it('keeps the calories and duration-weighted pulse of both pieces without doubling the run', async () => {
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'GET'
      ? Response.json([first, last]) : new Response(null, { status: 204 }));
    expect(await merge()).toMatchObject({
      id: 'own', distance_m: 7500, duration_seconds: 3000, title: 'Evening run',
      energy_kcal: 580, avg_hr: 148, max_hr: 179, strain: 9,
    });
    const read = new URL(String(fetchMock.mock.calls[0][0]));
    expect(read.searchParams.get('user_id')).toBe('eq.user-1');
    expect(read.searchParams.get('session_id')).toBe('in.(own,other)');
    expect(read.searchParams.get('source')).toBe('eq.whoop');
  });

  it('does not add two overlapping WHOOP measurements of the same period', async () => {
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'GET'
      ? Response.json([last, last]) : new Response(null, { status: 204 }));
    expect(await merge()).toMatchObject({ energy_kcal: 280, avg_hr: 160, distance_m: 7500 });
  });

  it('stops before moving any pieces when their measurements could not be read', async () => {
    fetchMock.mockImplementation(async () => Response.json({ message: 'offline' }, { status: 400 }));
    await expect(merge()).rejects.toMatchObject({ message: 'offline' });
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
  });
});
