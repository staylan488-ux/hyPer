// Run the real HTTP handler with an offline Supabase transport. The database's
// ownership, expiry and replay checks run separately in tests/sql/whoopLink.mjs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WHOOP_TOKEN_URL } from '../supabase/functions/_shared/whoop';
import { whoopCallbackReceipt } from '@/lib/whoopStatus';

vi.mock('https://esm.sh/@supabase/supabase-js@2.115.0', () => import('@supabase/supabase-js'));

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ supabase: { functions: { invoke } } }));

const root = 'https://hyper-test.invalid';
const endpoint = root + '/functions/v1/whoop-oauth';
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
let handle: (req: Request) => Promise<Response>;
let early: boolean;
let pending: { nonce: string; app_proof: string; receipt: string | null; claimed: boolean };
let writes: string[];
let exchanges: number;
let confirmed: string | null;

beforeEach(async () => {
  vi.resetModules();
  early = true;
  confirmed = null;
  invoke.mockReset();
  writes = [];
  exchanges = 0;
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => name === 'SUPABASE_URL' ? root : 'fixture' },
    serve: (handler: typeof handle) => { handle = handler; },
  });
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {};
    if (url.href === WHOOP_TOKEN_URL) {
      exchanges++;
      return Response.json({ access_token: 'test', refresh_token: 'test', expires_in: 3600 });
    }
    if (url.pathname.endsWith('/profile/basic')) return Response.json({ user_id: 42 });
    if (url.origin !== root) throw new Error('Unexpected network call');
    if (url.pathname === '/auth/v1/user') {
      const header = new Headers(init.headers).get('authorization')!;
      return Response.json({ id: JSON.parse(atob(header.split('.')[1])).sub });
    }
    if (url.pathname === '/rest/v1/approved_users') return Response.json([{ early_access: early }]);
    if (url.pathname === '/rest/v1/whoop_link_requests') {
      if (init.method === 'POST') {
        pending = body;
        return new Response(null, { status: 201 });
      }
      if (init.method === 'PATCH' && url.searchParams.get('nonce') === 'eq.' + pending.nonce
        && url.searchParams.get('user_id') === 'eq.' + owner && url.searchParams.get('receipt') === 'is.null'
        && !pending.receipt) {
        pending.receipt = body.receipt;
        return Response.json({ user_id: owner });
      }
      return Response.json(null);
    }
    if (url.pathname === '/rest/v1/rpc/claim_whoop_link') {
      if (pending.claimed || body.p_user !== owner || body.p_proof !== pending.app_proof
        || body.p_receipt !== pending.receipt) return Response.json(null);
      pending.claimed = true;
      return Response.json('fixture-code');
    }
    if (url.pathname === '/rest/v1/rpc/whoop_link_status') {
      return Response.json(confirmed === [body.p_user, body.p_proof, body.p_receipt].join('.') ? 'connected' : 'invalid');
    }
    if (url.pathname === '/rest/v1/rpc/finish_whoop_link' && body.p_user === owner) {
      confirmed = [owner, pending.app_proof, body.p_receipt].join('.');
    }
    writes.push(url.pathname);
    return Response.json(url.pathname === '/rest/v1/rpc/finish_whoop_link' && body.p_user === owner);
  });
  await import(new URL('../supabase/functions/whoop-oauth/index.ts', import.meta.url).href);
});
afterEach(() => vi.unstubAllGlobals());

function post(body: object, user: string | null = owner) {
  return handle(new Request(endpoint, {
    method: 'POST', body: JSON.stringify(body),
    headers: user ? { Authorization: 'Bearer e30.' + btoa(JSON.stringify({ sub: user })) + '.fixture' } : {},
  }));
}

async function start() {
  const response = await post({ action: 'start', confirmsInApp: true });
  expect(response.status).toBe(200);
  const { authorizeUrl, proof } = await response.json();
  expect(authorizeUrl).not.toContain(proof);
  const state = new URL(authorizeUrl).searchParams.get('state')!;
  const callback = () => handle(new Request(endpoint + '/callback?' + new URLSearchParams({ state, code: 'fixture-code' })));
  return { proof, callback };
}

describe('WHOOP link confirmation', () => {
  it('cannot link after browser approval alone, without authentication, or from a different account', async () => {
    const { callback, proof } = await start();
    const response = await callback();
    expect(response.status).toBe(302);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const location = response.headers.get('Location')!;
    expect(location).not.toContain(proof);
    expect(location).not.toContain('fixture-code');
    const receipt = whoopCallbackReceipt(location);
    expect(receipt).toBeTruthy();
    const confirm = { action: 'confirm', receipt, proof };
    expect((await post(confirm, null)).status).toBe(401);
    expect((await post(confirm, other)).status).toBe(400);
    expect((await post({ ...confirm, proof: crypto.randomUUID() })).status).toBe(400);
    expect((await post({ ...confirm, receipt: crypto.randomUUID() })).status).toBe(400);
    expect(exchanges).toBe(0);
    expect(writes).toEqual([]);
  });

  it('allows exactly one confirmation by the app that started this attempt', async () => {
    const { callback, proof } = await start();
    const receipt = whoopCallbackReceipt((await callback()).headers.get('Location')!);
    expect(whoopCallbackReceipt((await callback()).headers.get('Location')!)).toBeNull();
    expect(exchanges).toBe(0);
    expect(writes).toEqual([]);
    const confirm = { action: 'confirm', proof, receipt };
    expect(await (await post(confirm)).json()).toEqual({ ok: true });
    expect((await post(confirm)).status).toBe(400);
    expect(exchanges).toBe(1);
    expect(writes).toEqual(['/rest/v1/rpc/finish_whoop_link']);
  });

  it('stops an older build before consent, without replacing an existing request', async () => {
    const original = await start();
    const response = await post({ action: 'start' });
    expect(await response.json()).toEqual({ error: 'Update hyPer to connect WHOOP.' });
    expect(whoopCallbackReceipt((await original.callback()).headers.get('Location')!)).toBeTruthy();
  });

  it('recovers a lost confirmation reply only for that exact attempt, without a second exchange', async () => {
    const { startWhoopConnect, confirmWhoopConnect } = await import('@/lib/whoopClient');
    const actions: string[] = [];
    invoke.mockImplementation(async (_name, { body }) => {
      actions.push(body.action);
      const response = await post(body);
      if (body.action === 'confirm') throw new Error('reply lost');
      return { data: await response.json(), error: null };
    });
    const { authorizeUrl, proof } = await startWhoopConnect();
    const state = new URL(authorizeUrl).searchParams.get('state')!;
    const redirect = await handle(new Request(endpoint + '/callback?' + new URLSearchParams({ state, code: 'fixture-code' })));
    const receipt = whoopCallbackReceipt(redirect.headers.get('Location')!)!;
    await expect(confirmWhoopConnect(proof, receipt)).resolves.toBe(true);
    expect(actions).toEqual(['start', 'confirm', 'status']);
    await expect(confirmWhoopConnect(crypto.randomUUID(), receipt)).resolves.toBe(false);
    expect(exchanges).toBe(1);
  });

  it('waits for a slow confirmation that the status check overtook and never exchanges the code twice', async () => {
    const { confirmWhoopConnect } = await import('@/lib/whoopClient');
    const calls: string[] = [];
    invoke.mockImplementation(async (_name, { body }) => {
      calls.push(body.action);
      if (body.action === 'confirm') throw new Error('response interrupted');
      return { data: { status: calls.length === 2 ? 'pending' : 'connected' }, error: null };
    });
    await expect(confirmWhoopConnect(crypto.randomUUID(), crypto.randomUUID())).resolves.toBe(true);
    expect(calls).toEqual(['confirm', 'status', 'status']);
  });

  it('refuses a superseded link and starting without early access', async () => {
    const previous = await start();
    await start();
    expect(whoopCallbackReceipt((await previous.callback()).headers.get('Location')!)).toBeNull();
    early = false;
    expect((await post({ action: 'start', confirmsInApp: true })).status).toBe(403);
    expect(exchanges).toBe(0);
    expect(writes).toEqual([]);
  });
});
