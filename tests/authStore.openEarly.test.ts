import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase', () => ({
  get supabase() { return backend.client; },
}));

import { fetchWorkoutsByMonth } from '@/lib/activityDb';
import { authScreen } from '@/lib/authScreen';
import { lacksSignIn } from '@/lib/missingSignIn';
import { getSessionUserId } from '@/lib/sessionUser';
import { userAwaitingRefresh } from '@/lib/storedSession';
import { timedFetch } from '@/lib/timedFetch';
import { fetchTrainingHours } from '@/lib/trainingHours';
import { initialAppData, useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { Split } from '@/types';

// A launch with the real SDK (its session loading, refresh, retries and
// background ticker) and the app's own fetch, over a pretend server. A mocked
// getSession could not show what the SDK does behind the open app.
const URL_BASE = 'https://open-early.test';
const PUBLIC_KEY = 'public-key';
const KEY = 'sb-open-early-auth-token';
const NOW = new Date('2026-12-01T07:00:00Z');
const seconds = (at: Date) => Math.floor(at.getTime() / 1000);

const person = { id: 'user-1', aud: 'authenticated', app_metadata: { provider: 'google' }, user_metadata: {}, created_at: '' };
const sessionOf = (over: Record<string, unknown> = {}) => ({
  access_token: 'old-access', refresh_token: 'old-refresh', token_type: 'bearer', expires_in: 3600,
  expires_at: seconds(NOW) - 60, user: person, ...over,
});
const program = [{ id: 'ppl', user_id: 'user-1', days: [] }] as unknown as Split[];

type Refresh = 'ok' | 'down' | 'refused';
let stored: Map<string, string>;
let server: { online: boolean; refresh: Refresh; held: Promise<void> | null; refreshes: number; reads: { path: string; bearer: string | null }[]; writes: { path: string; body: unknown }[]; mode: string };
let canOpenEarly: ReturnType<typeof vi.fn<(userId: string) => boolean>>;

async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!server.online) throw new TypeError('Network request failed');
  const { pathname, searchParams } = new URL(String(input));
  if (pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'password') {
    return Response.json(sessionOf({
      access_token: 'next-access', refresh_token: 'next-refresh', expires_at: seconds(new Date()) + 3600,
      user: { ...person, id: 'user-2', email_confirmed_at: '2026-01-01T00:00:00Z' },
    }));
  }
  if (pathname === '/auth/v1/token') {
    server.refreshes += 1;
    await server.held;
    if (!server.online) throw new TypeError('Network request failed');
    if (server.refresh === 'down') return Response.json({ message: 'unavailable' }, { status: 503 });
    if (server.refresh === 'refused') return Response.json({ code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }, { status: 400 });
    return Response.json(sessionOf({ access_token: 'new-access', refresh_token: 'new-refresh', expires_at: seconds(new Date()) + 3600 }));
  }
  if (pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
  if (pathname.startsWith('/rest/v1/')) {
    const bearer = new Headers(init?.headers).get('Authorization');
    server.reads.push({ path: pathname, bearer });
    if (init?.method === 'POST') server.writes.push({ path: pathname, body: JSON.parse(String(init.body)) });
    if (pathname === '/rest/v1/program_preferences') return Response.json([{ workout_mode: server.mode }]);
    // Row level security: a request without the person's sign-in gets no rows and no error.
    const signed = bearer === 'Bearer new-access' || bearer === 'Bearer old-access';
    return Response.json(signed ? [{ id: 'row-1' }] : []);
  }
  throw new Error(`Unexpected request ${pathname}`);
}

function phone(session: unknown, storage: Partial<Storage> = {}): SupabaseClient {
  if (session) stored.set(KEY, typeof session === 'string' ? session : JSON.stringify(session));
  const client = createClient(URL_BASE, PUBLIC_KEY, {
    auth: {
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: KEY,
      storage: {
        getItem: async (key: string) => stored.get(key) ?? null,
        setItem: async (key: string, value: string) => { stored.set(key, value); },
        removeItem: async (key: string) => { stored.delete(key); },
        ...storage,
      },
    },
    global: { fetch: timedFetch },
  });
  backend.client = client;
  return client;
}
const auth = () => useAuthStore.getState();
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const launch = () => auth().initialize({ canOpenEarly });
/** Longer than the SDK keeps trying one refresh, and than it waits after a failed one. */
const GIVES_UP_MS = 40_000;
const NOTICES_MS = 90_000;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  stored = new Map();
  server = { online: true, refresh: 'ok', held: null, refreshes: 0, reads: [], writes: [], mode: 'split' };
  canOpenEarly = vi.fn<(userId: string) => boolean>(() => true);
  vi.stubGlobal('fetch', vi.fn(answer));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAppStore.setState({ ...initialAppData, splits: program });
});
afterEach(async () => {
  await (backend.client as SupabaseClient).auth.stopAutoRefresh();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a launch whose saved sign-in has expired', () => {
  it('opens at once on a slow connection, then goes on with the refreshed sign-in', async () => {
    let release = () => {};
    server.held = new Promise((resolve) => { release = resolve; });
    phone(sessionOf());
    void launch();
    await settle();

    expect(authScreen(auth())).toBe('app');
    expect(auth().user?.id).toBe('user-1');
    expect(canOpenEarly).toHaveBeenCalledWith('user-1');
    // What a screen asks for meanwhile waits for the refresh instead of leaving without the sign-in.
    const reading = (backend.client as SupabaseClient).from('splits').select('*');
    const rows = reading.then(({ data }) => data);
    await settle(1_000);
    expect(server.reads).toEqual([]);

    release();
    await settle();
    expect(await rows).toEqual([{ id: 'row-1' }]);
    expect(server.refreshes).toBe(1);
    expect(server.reads.length).toBeGreaterThan(0);
    expect(server.reads.every(({ bearer }) => bearer === 'Bearer new-access')).toBe(true);
    expect(auth()).toMatchObject({ initialized: true, loading: false, reconnecting: false });
    expect(auth().session?.access_token).toBe('new-access');
    // The same person throughout: nothing on screen was cleared.
    expect(useAppStore.getState().splits).toBe(program);
  });

  it('waits as before when the phone has no copy to show', async () => {
    let release = () => {};
    server.held = new Promise((resolve) => { release = resolve; });
    canOpenEarly.mockReturnValue(false);
    phone(sessionOf());
    void launch();
    await settle(1_000);
    expect(authScreen(auth())).toBe('boot');
    release();
    await settle();
    expect(authScreen(auth())).toBe('app');
  });

  it('shows the offline page as before with no copy and no connection', async () => {
    server.online = false;
    canOpenEarly.mockReturnValue(false);
    phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    expect(authScreen(auth())).toBe('offline');
  });

  it('opens and stays open with no connection, and signs in by itself once there is one', async () => {
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle();
    expect(authScreen(auth())).toBe('app');

    await settle(GIVES_UP_MS);
    expect(authScreen(auth())).toBe('app');
    expect(auth().reconnecting).toBe(true);
    expect(useAppStore.getState().splits).toBe(program);
    expect(stored.has(KEY)).toBe(true);

    server.online = true;
    await settle(NOTICES_MS);
    expect(auth().reconnecting).toBe(false);
    expect(auth().user?.id).toBe('user-1');
    expect(auth().session?.access_token).toBe('new-access');
    expect(useAppStore.getState().splits).toBe(program);
  });

  it('goes to sign-in and clears the account when the server refuses the sign-in', async () => {
    let release = () => {};
    server.held = new Promise((resolve) => { release = resolve; });
    server.refresh = 'refused';
    phone(sessionOf());
    void launch();
    await settle();
    expect(authScreen(auth())).toBe('app');

    release();
    await settle();
    expect(authScreen(auth())).toBe('sign-in');
    expect(auth()).toMatchObject({ user: null, session: null, profile: null, reconnecting: false });
    expect(useAppStore.getState().splits).toEqual([]);
    expect(stored.has(KEY)).toBe(false);
  });

  it('goes to sign-in when the refusal comes after an offline start', async () => {
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    server.online = true;
    server.refresh = 'refused';
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
    expect(useAppStore.getState().splits).toEqual([]);
  });

  it('never reads the account as empty while the sign-in can’t be refreshed', async () => {
    server.refresh = 'down';
    const client = phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    expect(authScreen(auth())).toBe('app');

    const read = client.from('workouts').select('*').then((result) => result);
    const write = client.from('sets').insert({ id: 's1' }).then((result) => result);
    await settle(10_000);
    expect((await read).data).toBeNull();
    expect((await read).error).toBeTruthy();
    expect((await write).error).toBeTruthy();
    // Neither left the phone; the public switches still do.
    expect(server.reads).toEqual([]);
    await client.rpc('app_public_config');
    expect(server.reads.map(({ path }) => path)).toEqual(['/rest/v1/rpc/app_public_config']);
  });

  it('fails the app’s own reads offline instead of finding nothing', async () => {
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    // Whose account it is stays known, so nothing takes it for signed out.
    expect(await getSessionUserId()).toBe('user-1');
    const history = fetchWorkoutsByMonth(NOW).then(() => 'loaded', () => 'failed');
    const hours = fetchTrainingHours();
    const target = useAppStore.getState().updateMacroTarget({ calories: 2_000, protein: 150, carbs: 200, fat: 60, source: 'manual' } as never)
      .then(() => 'saved', (error: { message: string }) => error.message);
    await settle(GIVES_UP_MS);
    expect(await history).toBe('failed');
    expect(await hours).toBeNull();
    expect(await target).toMatch(/^(TypeError: )?Network request failed/);
  });

  it('keeps a training mode chosen before the refresh when the app is closed straight after', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => { kept.set(key, value); },
      removeItem: (key: string) => { kept.delete(key); },
    });
    server.held = new Promise(() => {});
    phone(sessionOf());
    void launch();
    await settle();
    void useAppStore.getState().setWorkoutMode('flexible').catch(() => {});
    await settle();

    // The next launch, on a server that still has the old mode.
    await (backend.client as SupabaseClient).auth.stopAutoRefresh();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAppStore.setState({ ...initialAppData, splits: program });
    server.held = null;
    phone(sessionOf());
    void launch();
    await settle();
    await useAppStore.getState().fetchWorkoutMode();
    await settle();
    expect(useAppStore.getState().workoutMode).toBe('flexible');
    expect(server.writes).toContainEqual({ path: '/rest/v1/program_preferences', body: { user_id: 'user-1', workout_mode: 'flexible' } });
  });

  it('sends a training mode chosen offline once the sign-in is back', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => { kept.set(key, value); },
      removeItem: (key: string) => { kept.delete(key); },
    });
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    const chosen = useAppStore.getState().setWorkoutMode('flexible').catch(() => {});
    await settle(GIVES_UP_MS);
    await chosen;

    server.online = true;
    await settle(NOTICES_MS);
    expect(auth().reconnecting).toBe(false);
    await useAppStore.getState().fetchWorkoutMode();
    await settle();
    expect(useAppStore.getState().workoutMode).toBe('flexible');
    expect(server.writes).toContainEqual({ path: '/rest/v1/program_preferences', body: { user_id: 'user-1', workout_mode: 'flexible' } });
  });
});

describe('signing out of an app that opened before its refresh', () => {
  it('stays signed out after the connection returns', async () => {
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle();
    // At once, not when the refresh gives up.
    void auth().signOut();
    await settle();
    expect(authScreen(auth())).toBe('sign-in');
    expect(stored.has(KEY)).toBe(false);
    expect(await userAwaitingRefresh()).toBeNull();

    server.online = true;
    await settle(NOTICES_MS);
    // The launch's own refresh was still trying; its answer is thrown away.
    expect(authScreen(auth())).toBe('sign-in');
    expect(auth().user).toBeNull();
    expect(stored.has(KEY)).toBe(false);
  });

  it('signs out once the wait for a connection has begun', async () => {
    server.online = false;
    phone(sessionOf());
    void launch();
    await settle(GIVES_UP_MS);
    expect(auth().reconnecting).toBe(true);
    await auth().signOut();
    server.online = true;
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
    expect(stored.has(KEY)).toBe(false);
  });

  it('is not undone by a launch that hears of the failed refresh later', async () => {
    server.online = false;
    const client = phone(sessionOf());
    const getSession = client.auth.getSession.bind(client.auth);
    let release = () => {};
    const late = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(client.auth, 'getSession').mockImplementationOnce(async () => {
      const result = await getSession();
      await late;
      return result;
    });
    void launch();
    await settle(GIVES_UP_MS);
    await auth().signOut();
    release();
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
  });

  it('signs out while the refresh is still running', async () => {
    let release = () => {};
    server.held = new Promise((resolve) => { release = resolve; });
    phone(sessionOf());
    void launch();
    await settle();
    await auth().signOut();
    release();
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
    expect(stored.has(KEY)).toBe(false);
  });

  it('undoes a refresh that is saving at that moment', async () => {
    let saving = false;
    let release = () => {};
    const slowDisk = new Promise<void>((resolve) => { release = resolve; });
    phone(sessionOf(), {
      setItem: async (key: string, value: string) => {
        saving = true;
        await slowDisk;
        stored.set(key, value);
      },
    } as never);
    void launch();
    await settle();
    expect(saving).toBe(true);
    void auth().signOut();
    await settle();
    release();
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
    expect(stored.has(KEY)).toBe(false);
  });

  it.each<Refresh>(['ok', 'refused'])('leaves the next person signed in when the old refresh ends (%s)', async (outcome) => {
    let release = () => {};
    server.held = new Promise((resolve) => { release = resolve; });
    server.refresh = outcome;
    phone(sessionOf());
    void launch();
    await settle();
    await auth().signOut();
    const next = auth().signIn('next@example.com', 'made-up');
    await settle(1_000);
    release();
    await settle(1_000);
    expect(await next).toEqual({ error: null });
    expect(auth().user?.id).toBe('user-2');
    expect(auth().session?.access_token).toBe('next-access');
    expect(authScreen(auth())).toBe('app');
    expect(JSON.parse(stored.get(KEY)!).user.id).toBe('user-2');
    expect(useAppStore.getState().splits).toEqual([]);
  });

  it('removes a sign-in that ran out while the app was open', async () => {
    phone(sessionOf({ expires_at: seconds(NOW) + 120 }));
    await launch();
    server.online = false;
    await settle(300_000);
    const leaving = auth().signOut();
    await settle(GIVES_UP_MS);
    await leaving;
    server.online = true;
    await settle(NOTICES_MS);
    expect(authScreen(auth())).toBe('sign-in');
    expect(stored.has(KEY)).toBe(false);
  });
});

describe('launches that do not open early', () => {
  it('leaves a sign-in that is still valid to the SDK', async () => {
    phone(sessionOf({ expires_at: seconds(NOW) + 1_800 }));
    await launch();
    expect(canOpenEarly).not.toHaveBeenCalled();
    expect(server.refreshes).toBe(0);
    expect(auth().session?.access_token).toBe('old-access');
    expect(authScreen(auth())).toBe('app');
  });

  it.each([
    ['nobody signed in', null],
    ['damaged data', '{"access_token":"old'],
    ['no refresh token', sessionOf({ refresh_token: undefined })],
    ['no person', sessionOf({ user: undefined })],
  ])('goes to sign-in with %s saved', async (_name, session) => {
    phone(session);
    void launch();
    await settle(GIVES_UP_MS);
    expect(canOpenEarly).not.toHaveBeenCalled();
    expect(auth().initialized).toBe(true);
  });

  it('waits for the server with an email that was never confirmed', async () => {
    server.online = false;
    phone(sessionOf({ user: { ...person, app_metadata: { provider: 'email' }, email_confirmed_at: undefined } }));
    void launch();
    await settle(1_000);
    expect(authScreen(auth())).toBe('boot');
    expect(canOpenEarly).not.toHaveBeenCalled();
  });

  it('does not open on a sign-in read from the phone after the server refused it', async () => {
    server.refresh = 'refused';
    let refuse = () => {};
    server.held = new Promise((resolve) => { refuse = resolve; });
    let slow = false;
    let release = () => {};
    const late = new Promise<void>((resolve) => { release = resolve; });
    phone(sessionOf(), {
      getItem: async (key: string) => {
        const value = stored.get(key) ?? null;
        if (slow) {
          slow = false;
          await late;
        }
        return value;
      },
    } as never);
    await settle();
    slow = true; // the launch's own look at the phone is the next one
    void launch();
    expect(slow).toBe(false);
    refuse();
    await settle(1_000);
    expect(authScreen(auth())).toBe('sign-in');
    release();
    await settle(1_000);
    expect(canOpenEarly).not.toHaveBeenCalled();
    expect(authScreen(auth())).toBe('sign-in');
  });

  it('opens when the SDK does if the copy is not asked for', async () => {
    phone(sessionOf());
    await auth().initialize();
    expect(auth().session?.access_token).toBe('new-access');
  });
});

describe('a database request without the person’s sign-in', () => {
  const request = (path: string, bearer: string | null) => lacksSignIn(`${URL_BASE}${path}`, {
    headers: { apikey: PUBLIC_KEY, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  });
  it.each([
    ['a table signed with the public key', '/rest/v1/splits?select=*', PUBLIC_KEY, true],
    ['a function signed with the public key', '/rest/v1/rpc/my_beta_access', PUBLIC_KEY, true],
    ['a table with the sign-in', '/rest/v1/splits', 'new-access', false],
    ['the public switches', '/rest/v1/rpc/app_public_config', PUBLIC_KEY, false],
    ['signing in', '/auth/v1/token?grant_type=password', PUBLIC_KEY, false],
    ['an edge function', '/functions/v1/delete-account', PUBLIC_KEY, false],
  ])('%s', (_name, path, bearer, expected) => {
    expect(request(path, bearer)).toBe(expected);
  });
  it('is not every plain request', () => {
    expect(lacksSignIn(`${URL_BASE}/rest/v1/splits`)).toBe(false);
    expect(lacksSignIn('not a url')).toBe(false);
  });
});
