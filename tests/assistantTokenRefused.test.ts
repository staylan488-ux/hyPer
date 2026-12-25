import { existsSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAssistantToken } from '../supabase/functions/_shared/http';

const USER = '11111111-1111-4111-8111-111111111111';
const FUNCTIONS = new URL('../supabase/functions/', import.meta.url);

// The assistants' own way in. It reads client_id itself and applies the access
// the person chose (mcpServer.test.ts).
const FOR_ASSISTANTS = ['mcp'];
// Read from the folder, so a function added later has to refuse assistants too.
const appFunctions = readdirSync(FUNCTIONS)
  .filter((name) => existsSync(new URL(`${name}/index.ts`, FUNCTIONS)) && !FOR_ASSISTANTS.includes(name));

const token = (claims: object) => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'signature'].join('.');
const session = { sub: USER, role: 'authenticated', session_id: 's-1', user_metadata: { name: 'Zoë 🏋️' } };
const APP = token(session);
const ASSISTANT = token({ ...session, client_id: '22222222-2222-4222-8222-222222222222' });

const backend = vi.hoisted(() => ({ used: [] as string[] }));

// Supabase accepts both tokens, as the real getUser does. Anything past the
// sign-in check is recorded and then fails, so no function does real work.
vi.mock('https://esm.sh/@supabase/supabase-js@2.115.0', () => ({
  createClient: () => {
    const record = (what: string) => (name: string) => {
      backend.used.push(`${what} ${name}`);
      throw new Error('stop here');
    };
    return {
      auth: {
        getUser: async () => ({ data: { user: { id: '11111111-1111-4111-8111-111111111111', identities: [{ provider: 'apple' }] } }, error: null }),
        admin: { deleteUser: record('delete') },
      },
      from: record('table'),
      rpc: record('rpc'),
      storage: { from: record('storage') },
    };
  },
}));

let handle: (request: Request) => Promise<Response>;

beforeEach(() => {
  backend.used = [];
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
  vi.stubGlobal('Deno', {
    env: { get: (name: string) => name === 'SUPABASE_URL' ? 'https://hyper-test.invalid' : name.endsWith('_READY') ? 'true' : '40' },
    serve: (handler: typeof handle) => { handle = handler; },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function call(name: string, bearer: string) {
  await import(new URL(`${name}/index.ts`, FUNCTIONS).href);
  const body = name === 'whoop-oauth' ? { action: 'disconnect' } : name === 'apple-auth-token' ? { authorizationCode: 'code' } : {};
  try {
    return (await handle(new Request(`https://hyper-test.invalid/functions/v1/${name}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }))).status;
  } catch {
    return 'went on to the work';
  }
}

describe("a connected assistant's token at the app's own functions", () => {
  it('covers every function but the one for assistants', () => {
    expect(appFunctions).toEqual(expect.arrayContaining(['analyze-food-trial', 'apple-auth-token', 'delete-account', 'food-lookup', 'whoop-oauth', 'whoop-sync']));
  });

  it.each(appFunctions)('%s refuses it before touching anything', async (name) => {
    expect(await call(name, ASSISTANT)).toBe(401);
    expect(backend.used).toEqual([]);
  });

  it.each(appFunctions)("%s still accepts the app's own", async (name) => {
    expect(await call(name, APP)).not.toBe(401);
  });
});

describe('telling the two tokens apart', () => {
  it('goes by client_id, and distrusts a token it cannot read', () => {
    expect(isAssistantToken(APP)).toBe(false);
    expect(isAssistantToken(token({ ...session, client_id: null }))).toBe(false);
    expect(isAssistantToken(ASSISTANT)).toBe(true);
    for (const unreadable of ['', 'not-a-token', 'a.%%%.c', `a.${Buffer.from('null').toString('base64url')}.c`]) {
      expect(isAssistantToken(unreadable)).toBe(true);
    }
  });
});
