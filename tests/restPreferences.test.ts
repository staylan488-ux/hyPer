import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Mock supabase before importing the lib (it imports supabase).
const supabaseMock = vi.hoisted(() => {
  type SelectResult = { data: unknown[] | null; error: { message: string } | null };
  const okSelect = () => ({
    eq: vi.fn(() => Promise.resolve<SelectResult>({ data: [], error: null })),
  });
  return {
    from: vi.fn(() => ({
      upsert: vi.fn(() => Promise.resolve({ error: null })),
      select: vi.fn(okSelect),
    })),
    auth: { getUser: vi.fn() },
  };
});

vi.mock('@/lib/supabase', () => ({ supabase: supabaseMock }));

import {
  COMPOUND_REST_SECONDS,
  DEFAULT_REST_SECONDS,
  defaultRestSeconds,
  getLastUsedRestSeconds,
  loadRestPreferences,
  loadRestPreferencesAsync,
  resolveRestSeconds,
  saveRestPreference,
  type RestPreferences,
} from '../src/lib/restPreferences';

// Mock localStorage on globalThis.
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => { store[key] = value; }),
    removeItem: vi.fn((key: string) => { delete store[key]; }),
    clear: vi.fn(() => { store = {}; }),
  };
})();

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('restPreferences', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolveRestSeconds', () => {
    it('uses the saved preference for a known movement', () => {
      const prefs: RestPreferences = {
        'ex-pullups': { restSeconds: 240, updatedAt: '2026-06-17T10:00:00.000Z' },
      };
      expect(resolveRestSeconds(prefs, 'ex-pullups')).toBe(240);
    });

    it('falls back to the last-used duration for an unknown movement', () => {
      const prefs: RestPreferences = {
        'ex-pullups': { restSeconds: 240, updatedAt: '2026-06-17T10:00:00.000Z' },
        'ex-rows': { restSeconds: 120, updatedAt: '2026-06-17T11:00:00.000Z' },
      };
      // ex-rows is newest -> last used is 120
      expect(resolveRestSeconds(prefs, 'ex-curls')).toBe(120);
    });

    it('falls back to the default when there are no preferences', () => {
      expect(resolveRestSeconds({}, 'ex-anything')).toBe(DEFAULT_REST_SECONDS);
    });

    it('honours an explicit fallback argument', () => {
      expect(resolveRestSeconds({}, 'ex-anything', 60)).toBe(60);
    });

    describe('with each movement’s kind known', () => {
      const compound = new Set(['ex-squat', 'ex-bench', 'ex-rows']);
      const single = new Set(['ex-curls', 'ex-raises']);
      const kind = (id: string) => (compound.has(id) ? true : single.has(id) ? false : null);

      it('starts a multi-joint lift at 2 min 30 and a single-joint movement at 90 s', () => {
        expect(COMPOUND_REST_SECONDS).toBe(150);
        expect(resolveRestSeconds({}, 'ex-squat', DEFAULT_REST_SECONDS, kind)).toBe(150);
        expect(resolveRestSeconds({}, 'ex-curls', DEFAULT_REST_SECONDS, kind)).toBe(90);
        expect(defaultRestSeconds(true)).toBe(150);
        expect(defaultRestSeconds(false)).toBe(90);
        expect(defaultRestSeconds(null)).toBe(90);
      });

      it('keeps a movement’s own length over everything', () => {
        const prefs: RestPreferences = { 'ex-squat': { restSeconds: 200, updatedAt: '2026-06-17T10:00:00.000Z' } };
        expect(resolveRestSeconds(prefs, 'ex-squat', DEFAULT_REST_SECONDS, kind)).toBe(200);
      });

      it('spreads a chosen length among movements of the same kind, never across', () => {
        const prefs: RestPreferences = {
          'ex-curls': { restSeconds: 60, updatedAt: '2026-06-17T12:00:00.000Z' },
          'ex-rows': { restSeconds: 180, updatedAt: '2026-06-17T10:00:00.000Z' },
          'ex-bench': { restSeconds: 210, updatedAt: '2026-06-17T11:00:00.000Z' },
        };
        // A curl's 60 s, though chosen last, never lands on a squat: the newest big lift's length does.
        expect(resolveRestSeconds(prefs, 'ex-squat', DEFAULT_REST_SECONDS, kind)).toBe(210);
        expect(resolveRestSeconds(prefs, 'ex-raises', DEFAULT_REST_SECONDS, kind)).toBe(60);
        expect(resolveRestSeconds({ 'ex-curls': prefs['ex-curls'] }, 'ex-squat', DEFAULT_REST_SECONDS, kind)).toBe(150);
      });

      it('falls back to the last length set anywhere for a movement whose kind is not known', () => {
        const prefs: RestPreferences = { 'ex-curls': { restSeconds: 60, updatedAt: '2026-06-17T12:00:00.000Z' } };
        expect(resolveRestSeconds(prefs, 'ex-mystery', DEFAULT_REST_SECONDS, kind)).toBe(60);
        expect(resolveRestSeconds({}, 'ex-mystery', DEFAULT_REST_SECONDS, kind)).toBe(90);
      });
    });
  });

  describe('getLastUsedRestSeconds', () => {
    it('returns the rest_seconds of the entry with the newest updatedAt', () => {
      const prefs: RestPreferences = {
        a: { restSeconds: 90, updatedAt: '2026-06-17T10:00:00.000Z' },
        b: { restSeconds: 300, updatedAt: '2026-06-17T12:00:00.000Z' },
        c: { restSeconds: 150, updatedAt: '2026-06-17T11:00:00.000Z' },
      };
      expect(getLastUsedRestSeconds(prefs)).toBe(300);
    });

    it('returns null for an empty map', () => {
      expect(getLastUsedRestSeconds({})).toBeNull();
    });
  });

  describe('saveRestPreference + loadRestPreferences (cache round-trip)', () => {
    it('writes a preference to the cache and reads it back', () => {
      saveRestPreference('user1', 'ex-pullups', 240);
      const prefs = loadRestPreferences('user1');
      expect(prefs['ex-pullups']?.restSeconds).toBe(240);
      expect(typeof prefs['ex-pullups']?.updatedAt).toBe('string');
    });

    it('clamps out-of-range durations', () => {
      saveRestPreference('user1', 'ex-a', 1);      // below min
      saveRestPreference('user1', 'ex-b', 99999);  // above max
      const prefs = loadRestPreferences('user1');
      expect(prefs['ex-a']?.restSeconds).toBe(5);
      expect(prefs['ex-b']?.restSeconds).toBe(3600);
    });

    it('isolates preferences per user', () => {
      saveRestPreference('user1', 'ex-a', 120);
      expect(loadRestPreferences('user2')).toEqual({});
    });

    it('returns an empty map for malformed cache JSON', () => {
      localStorageMock.setItem('hyper:rest-preferences:user1', 'not json');
      expect(loadRestPreferences('user1')).toEqual({});
    });
  });

  describe('loadRestPreferencesAsync', () => {
    it('maps DB rows into the cache', async () => {
      supabaseMock.from.mockReturnValueOnce({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({
            data: [
              { exercise_id: 'ex-pullups', rest_seconds: 240, updated_at: '2026-06-17T10:00:00.000Z' },
            ],
            error: null,
          })),
        })),
      });

      const prefs = await loadRestPreferencesAsync('user1');
      expect(prefs['ex-pullups']?.restSeconds).toBe(240);
      // cache is populated too
      expect(loadRestPreferences('user1')['ex-pullups']?.restSeconds).toBe(240);
    });

    it('keeps the newer of local vs remote per movement', async () => {
      // Local has a NEWER value for ex-a; remote is older.
      saveRestPreference('user1', 'ex-a', 200); // stamped "now" (newest)
      supabaseMock.from.mockReturnValueOnce({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({
            data: [
              { exercise_id: 'ex-a', rest_seconds: 999, updated_at: '2000-01-01T00:00:00.000Z' },
              { exercise_id: 'ex-b', rest_seconds: 120, updated_at: '2026-06-17T09:00:00.000Z' },
            ],
            error: null,
          })),
        })),
      });

      const prefs = await loadRestPreferencesAsync('user1');
      expect(prefs['ex-a']?.restSeconds).toBe(200); // local newer wins
      expect(prefs['ex-b']?.restSeconds).toBe(120); // remote-only added
    });

    it('keeps a rest length saved while the DB read is still out', async () => {
      let answer: (result: { data: unknown[]; error: null }) => void = () => {};
      supabaseMock.from.mockReturnValueOnce({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        select: vi.fn(() => ({
          eq: vi.fn(() => new Promise<{ data: unknown[] | null; error: { message: string } | null }>((resolve) => { answer = resolve; })),
        })),
      });

      const loading = loadRestPreferencesAsync('user1');
      saveRestPreference('user1', 'ex-a', 200);
      answer({
        data: [{ exercise_id: 'ex-b', rest_seconds: 120, updated_at: '2026-06-17T09:00:00.000Z' }],
        error: null,
      });

      const prefs = await loading;
      expect(prefs['ex-a']?.restSeconds).toBe(200);
      expect(prefs['ex-b']?.restSeconds).toBe(120);
      expect(loadRestPreferences('user1')['ex-a']?.restSeconds).toBe(200);
    });

    it('keeps a rest length saved while a DB read that fails is still out', async () => {
      saveRestPreference('user1', 'ex-a', 60);
      let answer: (result: { data: null; error: { message: string } }) => void = () => {};
      supabaseMock.from.mockReturnValueOnce({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        select: vi.fn(() => ({
          eq: vi.fn(() => new Promise<{ data: unknown[] | null; error: { message: string } | null }>((resolve) => { answer = resolve; })),
        })),
      });

      const loading = loadRestPreferencesAsync('user1');
      saveRestPreference('user1', 'ex-a', 240);
      answer({ data: null, error: { message: 'offline' } });
      expect((await loading)['ex-a']?.restSeconds).toBe(240);
    });

    it('falls back to cache when the DB errors', async () => {
      saveRestPreference('user1', 'ex-a', 150);
      supabaseMock.from.mockReturnValueOnce({
        upsert: vi.fn(() => Promise.resolve({ error: null })),
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({ data: null, error: { message: 'boom' } })),
        })),
      });

      const prefs = await loadRestPreferencesAsync('user1');
      expect(prefs['ex-a']?.restSeconds).toBe(150);
    });
  });
});
