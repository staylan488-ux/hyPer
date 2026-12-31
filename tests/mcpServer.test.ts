import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import {
  DEVICE_ONLY_FOOD_NAME as CLIENT_DEVICE_ONLY_FOOD_NAME,
  deviceFoodStub,
  isDeviceFoodStub,
} from '@/lib/deviceFoods';
import {
  MEAL_COMPOSITION_PREFIX as CLIENT_MEAL_COMPOSITION_PREFIX,
  createMealIngredient,
  decodeMealComposition,
  encodeMealComposition,
} from '@/lib/mealComposition';
import {
  legacyMealTypeForGroup as clientLegacyMealTypeForGroup,
  normalizeNutritionGroupOrder,
  nutritionGroupTitle,
} from '@/lib/nutritionGroups';
import { serializeSetRangeNotes } from '@/lib/setRangeNotes';
import { serializeWorkoutNotes } from '@/lib/workoutNotes';
import type { Food, NutritionGroup } from '@/types';
import { foodBarcode, FoodVersionChanged } from '../supabase/functions/_shared/foodVersions';
import { NOT_APPROVED, approvalRefusal } from '../supabase/functions/_shared/approval';
import {
  DEFAULT_MACRO_TARGETS,
  DEVICE_ONLY_FOOD_NAME,
  MEAL_COMPOSITION_PREFIX,
  dateInTimezone,
  decodeMealCompositionForMcp,
  groupTitle as mcpGroupTitle,
  isDeviceOnlyFoodStub,
  isValidIanaTimezone,
  kgToLb,
  lbToKg,
  legacyMealTypeForGroup as mcpLegacyMealTypeForGroup,
  normalizeGroupOrder as mcpNormalizeGroupOrder,
} from '../supabase/functions/mcp/tools';
import {
  FATSECRET_ATTRIBUTION,
  createFatSecretFoodResolver,
  fatSecretConfigFrom,
  mapFatSecretFoodServing,
  parseFatSecretExternalId,
  type FatSecretFoodPayload,
} from '../supabase/functions/_shared/fatsecret';
import {
  LATEST_PROTOCOL_VERSION,
  MCP_CORS_HEADERS,
  MCP_SERVER_INFO,
  createMcpHandler,
  type AgentAccess,
  type AgentActionToolName,
  type BodyWeightRow,
  type FoodPatch,
  type FoodRow,
  type MacroTargetRow,
  type McpRepository,
  type McpServices,
  type McpToolCallResult,
  type McpToolDefinition,
  type NewFoodInsert,
  type NewNutritionLogInsert,
  type NutritionGroupRow,
  type NutritionLogPatch,
  type NutritionLogRow,
  type NutritionProfileRow,
} from '../supabase/functions/mcp/handler';

const allAccess = async (): Promise<AgentAccess> => ({ nutrition: 'edit', weight: 'edit', workouts: 'edit', programs: 'edit' });
const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const RESOURCE_URL = 'https://project.supabase.co/functions/v1/mcp';
const AUTH_ISSUER = 'https://project.supabase.co/auth/v1';
const METADATA_URL = `${RESOURCE_URL}/.well-known/oauth-protected-resource`;
const FIXED_NOW = new Date('2026-11-22T15:30:00.000Z');

interface MemoryDb {
  foods: FoodRow[];
  groups: NutritionGroupRow[];
  logs: NutritionLogRow[];
  macroTargets: Map<string, MacroTargetRow>;
  profiles: Map<string, NutritionProfileRow>;
  timezones: Map<string, string>;
  weights: BodyWeightRow[];
  agentActions: Array<{ id: string; tool_name: AgentActionToolName }>;
}

function makeUuid(counter: number): string {
  const hex = counter.toString(16).padStart(12, '0');
  return `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
}

function createMemoryDb(seed: Partial<MemoryDb> = {}) {
  let idSeq = 1;
  const nextId = () => makeUuid(idSeq++);

  const db: MemoryDb = {
    foods: [...(seed.foods ?? [])],
    groups: [...(seed.groups ?? [])],
    logs: [...(seed.logs ?? [])],
    macroTargets: new Map(seed.macroTargets ?? []),
    profiles: new Map(seed.profiles ?? []),
    timezones: new Map(seed.timezones ?? []),
    weights: [...(seed.weights ?? [])],
    agentActions: [...(seed.agentActions ?? [])],
  };

  function repositoryFor(callerUserId: string): McpRepository {
    // The SQL tests exercise the actual activity rows. Tools now get back
    // only the id of the history entry committed with the change.
    function receipt(tool_name: AgentActionToolName) {
      const id = nextId();
      db.agentActions.push({ id, tool_name });
      return id;
    }
    function insertFood(food: NewFoodInsert) {
      const description = food.description ?? null;
      if (description !== null) {
        const maxLen = description.startsWith(MEAL_COMPOSITION_PREFIX) ? 65_536 : 4000;
        if (description.length > maxLen) {
          throw Object.assign(new Error('new row for relation "foods" violates check constraint "foods_description_size"'), { code: '23514' });
        }
      }
      const row: FoodRow = {
        id: nextId(),
        ...food,
        description,
        created_at: FIXED_NOW.toISOString(),
      };
      db.foods.push(row);
      return row;
    }

    function dayGroup(userId: string, date: string, meal: NutritionLogRow['meal_type']) {
      const groups = db.groups.filter(g => g.user_id === userId && g.date === date);
      const existing = groups.find(g => meal === 'snack' ? g.kind === 'snack' && !g.label : g.label === meal);
      if (existing) return existing;
      const group: NutritionGroupRow = {
        id: nextId(), user_id: userId, date, kind: meal === 'snack' ? 'snack' : 'meal',
        label: meal === 'snack' ? null : meal, sort_order: groups.length,
        created_at: FIXED_NOW.toISOString(), updated_at: FIXED_NOW.toISOString(),
      };
      groups.push(group);
      db.groups.push(group);
      for (const ordered of mcpNormalizeGroupOrder(groups)) {
        groups.find(g => g.id === ordered.id)!.sort_order = ordered.sort_order;
      }
      return group;
    }

    return {
      async getMacroTargets(userId: string) {
        if (userId !== callerUserId) return null;
        return db.macroTargets.get(userId) ?? null;
      },
      async getNutritionProfile(userId: string) {
        if (userId !== callerUserId) return null;
        return db.profiles.get(userId) ?? null;
      },
      async getNutritionGroupsForDate(userId: string, date: string) {
        return db.groups
          .filter((g) => g.user_id === callerUserId && g.user_id === userId && g.date === date)
          .sort((a, b) => a.sort_order - b.sort_order || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
      },
      async getNutritionLogsForDate(userId: string, date: string) {
        return db.logs
          .filter((l) => l.user_id === callerUserId && l.user_id === userId && l.date === date)
          .sort((a, b) => a.sort_order - b.sort_order || (a.created_at ?? '').localeCompare(b.created_at ?? ''));
      },
      async getNutritionLogById(userId: string, logId: string) {
        return db.logs.find((l) => l.id === logId && l.user_id === callerUserId && l.user_id === userId) ?? null;
      },
      async getFoodsByIds(ids: string[]) {
        const set = new Set(ids);
        return db.foods.filter((f) => set.has(f.id) && (f.user_id === callerUserId || f.user_id === null));
      },
      async getFoodById(foodId: string) {
        return db.foods.find((f) => f.id === foodId && (f.user_id === callerUserId || f.user_id === null)) ?? null;
      },
      async searchUserFoods(userId: string, query: string | null, limit: number) {
        const needle = query?.toLowerCase() ?? null;
        return db.foods
          .filter((f) => f.user_id === callerUserId && f.user_id === userId)
          .filter((f) => !needle || f.name.toLowerCase().includes(needle))
          .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
          .slice(0, limit);
      },
      async insertFood(food) {
        return { saved: insertFood(food), action_id: receipt('create_food') };
      },
      async saveFoodVersions(previous, replacement) {
        expect(previous.user_id).toBe(callerUserId);
        expect(replacement.user_id).toBe(callerUserId);
        const index = db.foods.findIndex(row => row.id === previous.id && row.user_id === callerUserId);
        const current = db.foods[index];
        const saved = db.foods.find(row => row.id === replacement.id && row.user_id === callerUserId);
        if (current?.source === 'manual_entry' && saved?.source === 'saved_meal') return { food: saved, replay: true };
        if (!current || saved || JSON.stringify(current) !== JSON.stringify(previous)) throw new FoodVersionChanged();
        const empty = { external_source: null, external_id: null };
        const barcode = foodBarcode(current);
        const food = { ...replacement, ...(barcode ?? empty) };
        db.foods[index] = { ...current, source: 'manual_entry', ...(barcode ? empty : {}) };
        db.foods.push(food);
        return { food, replay: false, action_id: receipt('update_food') };
      },
      async updateFood(userId: string, expected: FoodRow, patch: FoodPatch) {
        const found = db.foods.find((f) => f.id === expected.id && f.user_id === callerUserId && f.user_id === userId);
        if (!found) return null;
        if (typeof patch.description === 'string') {
          const maxLen = patch.description.startsWith(MEAL_COMPOSITION_PREFIX) ? 65_536 : 4000;
          if (patch.description.length > maxLen) {
            throw Object.assign(new Error('new row for relation "foods" violates check constraint "foods_description_size"'), { code: '23514' });
          }
        }
        Object.assign(found, patch);
        return { saved: { ...found }, action_id: receipt('update_food') };
      },
      async insertNutritionLogs(logs: NewNutritionLogInsert[]) {
        const group = dayGroup(callerUserId, logs[0].date, logs[0].meal_type);
        const saved = logs.map(({ new_food, food_id, ...entry }) => {
          const food = new_food && insertFood(new_food);
          const row = { ...entry, id: nextId(), food_id: food?.id ?? food_id!, created_at: FIXED_NOW.toISOString(),
            group_id: group.id, sort_order: db.logs.filter(l => l.group_id === group.id).length };
          db.logs.push(row);
          return food ? { ...row, food } : row;
        });
        return { saved, group, action_id: receipt('log_food') };
      },
      async updateNutritionLog(userId: string, logId: string, patch: NutritionLogPatch) {
        const found = db.logs.find((l) => l.id === logId && l.user_id === callerUserId && l.user_id === userId);
        if (!found) return null;
        if (patch.meal_type !== undefined || (patch.date !== undefined && patch.date !== found.date)) {
          const target = patch.meal_type ?? found.meal_type;
          const group = target ? dayGroup(userId, patch.date ?? found.date, target) : null;
          if (group?.id !== found.group_id) found.sort_order = db.logs.filter(l => l.group_id === group?.id).length;
          found.group_id = group?.id ?? null;
        }
        Object.assign(found, patch);
        return { saved: { ...found }, action_id: receipt('update_food_log') };
      },
      async deleteNutritionLog(userId: string, logId: string) {
        const index = db.logs.findIndex((l) => l.id === logId && l.user_id === callerUserId && l.user_id === userId);
        if (index < 0) return null;
        return { saved: db.logs.splice(index, 1)[0], action_id: receipt('delete_food_log') };
      },
      async getNutritionDays() { return []; },
      async getWorkoutSets() { return []; },
      async editWorkoutSet() { return null; },
      async getWorkoutDetails() { return null; },
      async getPrograms() { return null; },
      async searchExercises() { return null; },
      async saveProgram() { return { error: 'missing' }; },
      async getActivities() { return null; },
      async getSetLimits() { return null; },
      async getFullNutritionProfile() { return null; },
      async getWeightHistory(start, end, timezone, offset) {
        return db.weights
          .filter((w) => {
            const date = dateInTimezone(new Date(w.measured_at), timezone);
            return w.user_id === callerUserId && (!start || date >= start) && (!end || date <= end);
          })
          .sort((a, b) => b.measured_at.localeCompare(a.measured_at) || a.id.localeCompare(b.id))
          .slice(offset, offset + (start ? 101 : 7));
      },
      async insertBodyWeight(measured_at, kilograms) {
        const id = nextId();
        const saved: BodyWeightRow = {
          id, user_id: callerUserId, source: 'manual', external_id: `agent:${id}`,
          source_name: 'Agent', source_bundle: 'agent', measured_at, kilograms, created_at: FIXED_NOW.toISOString(),
        };
        db.weights.push(saved);
        return { saved, action_id: receipt('log_body_weight') };
      },
      async getUserTimezone(userId: string) {
        if (userId !== callerUserId) return null;
        return db.timezones.get(userId) ?? null;
      },
      async updateUserTimezone(userId: string, timezone: string) {
        if (userId === callerUserId) db.timezones.set(userId, timezone);
      },
    };
  }

  return { db, repositoryFor, nextId };
}

function makeHarness(
  seed: Partial<MemoryDb> = {},
  overrides: Partial<McpServices> = {},
) {
  const { db, repositoryFor, nextId } = createMemoryDb(seed);
  const services: McpServices = {
    resourceUrl: RESOURCE_URL,
    authIssuer: AUTH_ISSUER,
    authenticate: vi.fn(async (token: string) => {
      if (token === 'valid-token') return { userId: USER_ID, clientId: 'test' };
      if (token === 'other-token') return { userId: OTHER_USER_ID, clientId: 'test' };
      return null;
    }),
    getAccess: allAccess,
    checkApproval: vi.fn(async () => null),
    repositoryFor: vi.fn((userId: string) => repositoryFor(userId)),
    now: () => FIXED_NOW,
    generateId: nextId,
    log: vi.fn(),
    ...overrides,
  };
  const handler = createMcpHandler(services);
  return { db, services, handler };
}

function mcpPost(
  body: unknown,
  options: { token?: string | null; headers?: Record<string, string>; url?: string } = {},
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...options.headers,
  };
  if (options.token !== null) {
    headers.Authorization = `Bearer ${options.token ?? 'valid-token'}`;
  }
  return new Request(options.url ?? RESOURCE_URL, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function callTool(
  handler: (request: Request) => Promise<Response>,
  name: string,
  args: Record<string, unknown> = {},
  token: string | null = 'valid-token',
): Promise<{ status: number; rpc: { jsonrpc: string; id: number; result?: McpToolCallResult; error?: { code: number; message: string } } }> {
  const response = await handler(
    mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: ['create_food','log_food','log_body_weight'].includes(name)
        ? { request_id: crypto.randomUUID(), ...args } : args },
    }, { token }),
  );
  return { status: response.status, rpc: await response.json() };
}

describe('hyPer MCP HTTP transport, CORS, OAuth discovery & approval gate', () => {
  it('answers CORS preflight with required methods and MCP headers', async () => {
    const { handler } = makeHarness();
    const response = await handler(new Request(RESOURCE_URL, { method: 'OPTIONS' }));
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe(MCP_CORS_HEADERS['Access-Control-Allow-Methods']);
    const allowedHeaders = (response.headers.get('Access-Control-Allow-Headers') ?? '').toLowerCase();
    for (const header of ['authorization', 'x-client-info', 'apikey', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version']) {
      expect(allowedHeaders).toContain(header);
    }
  });

  it('serves RFC 9728 OAuth Protected Resource Metadata without auth on well-known paths', async () => {
    const { handler, services } = makeHarness();
    const paths = [
      METADATA_URL,
      'https://project.supabase.co/mcp/.well-known/oauth-protected-resource',
      'https://project.supabase.co/.well-known/oauth-protected-resource/mcp',
    ];
    for (const url of paths) {
      const response = await handler(new Request(url, { method: 'GET' }));
      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(await response.json()).toEqual({
        resource: RESOURCE_URL,
        authorization_servers: [AUTH_ISSUER],
        bearer_methods_supported: ['header'],
        scopes_supported: ['openid', 'email', 'profile'],
      });
    }
    expect(services.authenticate).not.toHaveBeenCalled();
  });

  it('returns 401 with WWW-Authenticate resource_metadata when Bearer token is missing or invalid', async () => {
    const { handler, services } = makeHarness();
    const cases = [
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: null }),
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }, { token: 'bad-token' }),
      new Request(RESOURCE_URL, { method: 'POST', headers: { Authorization: 'Basic abc123' }, body: '{}' }),
      new Request(RESOURCE_URL, { method: 'GET' }),
    ];

    for (const request of cases) {
      const response = await handler(request);
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toBe(`Bearer resource_metadata="${METADATA_URL}"`);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
    }
    expect(services.repositoryFor).not.toHaveBeenCalled();
  });

  it('returns 503 when authentication check fails transiently instead of 401', async () => {
    const { handler } = makeHarness({}, {
      authenticate: vi.fn(async () => { throw new Error('auth upstream timeout'); }),
    });
    const response = await handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(response.status).toBe(503);
    expect(response.headers.get('WWW-Authenticate')).toBeNull();
  });

  it('fails closed on the approval gate (403 unapproved, 503 check error or throw)', async () => {
    const unapproved = makeHarness({}, {
      checkApproval: vi.fn(async () => ({ status: 403 as const, body: { ...NOT_APPROVED } })),
    });
    const res403 = await unapproved.handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    expect(res403.status).toBe(403);
    expect(await res403.json()).toEqual(NOT_APPROVED);
    expect(unapproved.services.repositoryFor).not.toHaveBeenCalled();

    const unavailable = makeHarness({}, {
      checkApproval: vi.fn(async () => ({ status: 503 as const, body: { error: 'Approval unavailable' } })),
    });
    const res503 = await unavailable.handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    expect(res503.status).toBe(503);

    const throwing = makeHarness({}, {
      checkApproval: vi.fn(async () => { throw new Error('db down'); }),
    });
    const resThrow = await throwing.handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    expect(resThrow.status).toBe(503);

    // Also confirm direct compatibility with _shared/approval.ts `approvalRefusal`.
    const fakeService = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    };
    const sharedGate = makeHarness({}, {
      checkApproval: (userId) => approvalRefusal(fakeService, userId, 'Unavailable'),
    });
    const resShared = await sharedGate.handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'ping' }));
    expect(resShared.status).toBe(403);
    expect(await resShared.json()).toEqual(NOT_APPROVED);
  });

  it('handles Streamable HTTP GET (405), DELETE (204), unsupported method (405), and bad Content-Type (415)', async () => {
    const { handler } = makeHarness();
    const authHeaders = { Authorization: 'Bearer valid-token' };

    const getRes = await handler(new Request(RESOURCE_URL, { method: 'GET', headers: authHeaders }));
    expect(getRes.status).toBe(405);

    const delRes = await handler(new Request(RESOURCE_URL, { method: 'DELETE', headers: authHeaders }));
    expect(delRes.status).toBe(204);

    const putRes = await handler(new Request(RESOURCE_URL, { method: 'PUT', headers: authHeaders }));
    expect(putRes.status).toBe(405);

    const ctRes = await handler(new Request(RESOURCE_URL, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'text/plain' },
      body: '{}',
    }));
    expect(ctRes.status).toBe(415);
  });
});

describe('MCP JSON-RPC 2.0 protocol lifecycle', () => {
  it('negotiates protocol versions on initialize and sets MCP-Protocol-Version', async () => {
    const { handler } = makeHarness();

    for (const requested of ['2025-03-26', '2025-06-18']) {
      const response = await handler(mcpPost({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: requested,
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0' },
        },
      }));
      expect(response.status).toBe(200);
      expect(response.headers.get('MCP-Protocol-Version')).toBe(requested);
      const body = await response.json();
      expect(body).toMatchObject({
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: requested,
          capabilities: { tools: { listChanged: false } },
          serverInfo: MCP_SERVER_INFO,
        },
      });
    }

    // Unsupported version falls back to server's latest supported version.
    const fallbackRes = await handler(mcpPost({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2099-01-01' },
    }));
    const fallbackBody = await fallbackRes.json();
    expect(fallbackBody.result.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
  });

  it('returns HTTP 202 with empty body for notifications/initialized', async () => {
    const { handler } = makeHarness();
    const response = await handler(mcpPost({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }));
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });

  it('responds to ping with an empty result object', async () => {
    const { handler } = makeHarness();
    const response = await handler(mcpPost({ jsonrpc: '2.0', id: 'p-1', method: 'ping' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 'p-1', result: {} });
  });

  it('lists all permitted MCP tools with expected MCP annotations', async () => {
    const { handler } = makeHarness();
    const response = await handler(mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
    expect(response.status).toBe(200);
    const body = await response.json() as { result: { tools: McpToolDefinition[] } };
    const tools = body.result.tools;
    expect(tools.map((t) => t.name)).toEqual([
      'get_day_summary',
      'search_foods',
      'create_food',
      'update_food',
      'log_food',
      'update_food_log',
      'delete_food_log',
      'log_body_weight',
      'get_nutrition_summary', 'get_weight_history', 'get_workout_history', 'update_workout_set',
      'get_programs', 'search_exercises', 'create_program', 'update_program',
      'get_activity_history', 'get_weekly_set_limits', 'get_nutrition_profile',
    ]);
    for (const tool of tools.filter(({ name }) => ['get_programs', 'search_exercises', 'get_activity_history', 'get_weekly_set_limits', 'get_nutrition_profile'].includes(name))) {
      expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }

    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get('get_day_summary')?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(byName.get('search_foods')?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(byName.get('create_food')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(byName.get('update_food')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(byName.get('log_food')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(byName.get('update_food_log')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(byName.get('delete_food_log')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    expect(byName.get('log_body_weight')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(byName.get('create_program')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
    expect(byName.get('update_program')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  });

  it('returns standard JSON-RPC errors for invalid JSON, bad envelopes, unknown methods, and unknown tools', async () => {
    const { handler } = makeHarness();

    const parseErr = await handler(mcpPost('{bad-json'));
    expect(parseErr.status).toBe(400);
    expect((await parseErr.json()).error.code).toBe(-32700);

    const invalidReq = await handler(mcpPost({ jsonrpc: '1.0', id: 1, method: 'ping' }));
    expect((await invalidReq.json()).error.code).toBe(-32600);

    const emptyBatch = await handler(mcpPost([]));
    expect(emptyBatch.status).toBe(400);
    expect((await emptyBatch.json()).error.code).toBe(-32600);

    const unknownMethod = await handler(mcpPost({ jsonrpc: '2.0', id: 9, method: 'resources/list' }));
    expect((await unknownMethod.json()).error.code).toBe(-32601);

    const unknownTool = await callTool(handler, 'does_not_exist', {});
    expect(unknownTool.rpc.error?.code).toBe(-32602);
  });

  it('supports JSON-RPC batch requests and notification-only batches', async () => {
    const { handler } = makeHarness();
    const res = await handler(mcpPost([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 10, method: 'ping' },
    ]));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ jsonrpc: '2.0', id: 10, result: {} }]);

    const notifBatch = await handler(mcpPost([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]));
    expect(notifBatch.status).toBe(202);
  });
});

describe('Tool 1: get_day_summary', () => {
  it('returns full day summary with totals, remaining, profile, groups, entries, and 7 weigh-ins', async () => {
    const foodId = 'f1111111-1111-4111-8111-111111111111';
    const breakfastId = 'b1111111-1111-4111-8111-111111111111';
    const lunchId = 'b2222222-2222-4222-8222-222222222222';
    const logId = 'c1111111-1111-4111-8111-111111111111';
    const weights: BodyWeightRow[] = Array.from({ length: 9 }, (_, i) => ({
      id: `d0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      user_id: USER_ID,
      source: i % 2 === 0 ? 'manual' : 'apple_health',
      external_id: `ext:${i}`,
      measured_at: `2026-11-${String(14 + i).padStart(2, '0')}T08:00:00.000Z`,
      kilograms: (80 + i * 0.2).toFixed(3),
      source_bundle: 'manual',
      source_name: i % 2 === 0 ? 'Manual entry' : 'Apple Health',
    }));

    const { handler } = makeHarness({
      foods: [{
        id: foodId,
        user_id: USER_ID,
        name: 'Greek Yogurt',
        calories: '150.0',
        protein: '18.0',
        carbs: '8.0',
        fat: '4.5',
        serving_size: '170.00',
        serving_unit: 'g',
        source: 'custom',
      }],
      groups: [
        { id: lunchId, user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'lunch', sort_order: 1 },
        { id: breakfastId, user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'breakfast', sort_order: 0 },
      ],
      logs: [{
        id: logId,
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T08:15:00.000Z',
        food_id: foodId,
        servings: '1.50',
        meal_type: 'breakfast',
        group_id: breakfastId,
        sort_order: 0,
        source: 'manual',
      }],
      macroTargets: new Map([[USER_ID, {
        user_id: USER_ID,
        calories: 2400,
        protein: 180,
        carbs: 260,
        fat: 70,
        source: 'adaptive',
      }]]),
      profiles: new Map([[USER_ID, {
        user_id: USER_ID,
        unit_system: 'imperial',
        goal: 'lean_bulk',
        adaptive_enabled: true,
      }]]),
      weights,
    });

    const { status, rpc } = await callTool(handler, 'get_day_summary', {});
    expect(status).toBe(200);
    expect(rpc.result?.isError).toBeUndefined();
    const data = rpc.result?.structuredContent as Record<string, unknown>;
    expect(data.date).toBe('2026-11-22');
    expect(data.macro_targets).toEqual({
      calories: 2400,
      protein: 180,
      carbs: 260,
      fat: 70,
      source: 'adaptive',
      is_default: false,
    });
    expect(data.totals).toEqual({ calories: 225, protein: 27, carbs: 12, fat: 6.8 });
    expect(data.remaining).toEqual({ calories: 2175, protein: 153, carbs: 248, fat: 63.2 });
    expect(data.nutrition_profile).toEqual({
      unit_system: 'imperial',
      goal: 'lean_bulk',
      adaptive_enabled: true,
    });
    expect((data.groups as Array<{ label: string }>).map((g) => g.label)).toEqual(['breakfast', 'lunch']);
    expect(data.entries).toEqual([{
      id: logId,
      date: '2026-11-22',
      food_id: foodId,
      food_name: 'Greek Yogurt',
      servings: 1.5,
      serving_size: 170,
      serving_unit: 'g',
      calories: 225,
      protein: 27,
      carbs: 12,
      fat: 6.8,
      meal_type: 'breakfast',
      group_id: breakfastId,
      logged_at: '2026-11-22T08:15:00.000Z',
    }]);

    const recent = data.recent_weigh_ins as Array<{ kilograms: number; pounds: number; measured_at: string }>;
    expect(recent).toHaveLength(7);
    expect(recent[0].measured_at).toBe('2026-11-22T08:00:00.000Z');
    expect(recent[0].kilograms).toBe(81.6);
    expect(recent[0].pounds).toBe(kgToLb(81.6));
  });

  it('uses default macro targets when none are saved, flags device-only stubs as incomplete, and rejects invalid dates', async () => {
    const stubFoodId = 'f8888888-8888-4888-8888-888888888888';
    const { handler } = makeHarness({
      foods: [{
        id: stubFoodId,
        user_id: USER_ID,
        name: DEVICE_ONLY_FOOD_NAME,
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        serving_size: 1,
        serving_unit: 'serving',
        source: 'fatsecret',
        external_source: 'fatsecret',
        external_id: '100:200',
      }],
      logs: [{
        id: 'c8888888-8888-4888-8888-888888888888',
        user_id: USER_ID,
        date: '2026-11-20',
        logged_at: '2026-11-20T12:00:00.000Z',
        food_id: stubFoodId,
        servings: 1,
        meal_type: 'lunch',
        group_id: null,
        sort_order: 0,
        source: 'barcode_fatsecret',
      }],
    });
    const ok = await callTool(handler, 'get_day_summary', { date: '2026-11-20' });
    expect(ok.rpc.result?.structuredContent?.macro_targets).toEqual({
      ...DEFAULT_MACRO_TARGETS,
      source: 'default',
      is_default: true,
    });
    expect(ok.rpc.result?.structuredContent?.nutrition_profile).toBeNull();
    expect(ok.rpc.result?.structuredContent?.incomplete).toBe(true);
    expect((ok.rpc.result?.structuredContent?.entries as Array<{ device_only_stub?: boolean }>)[0]?.device_only_stub).toBe(true);

    const bad = await callTool(handler, 'get_day_summary', { date: '2026-02-30' });
    expect(bad.rpc.result?.isError).toBe(true);
    expect(bad.rpc.result?.content[0].text).toContain('valid calendar date');
  });
});

describe('Tool 2: search_foods', () => {
  it('filters out FatSecret device-only stubs, deduplicates identical entries preferring saved_meal, and supports empty query', async () => {
    const { handler, db } = makeHarness({
      foods: [
        {
          id: 'f1111111-1111-4111-8111-111111111111',
          user_id: USER_ID,
          name: DEVICE_ONLY_FOOD_NAME,
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          serving_size: 1,
          serving_unit: 'serving',
          source: 'fatsecret',
          external_source: 'fatsecret',
          external_id: '12345:67890',
          created_at: '2026-11-22T12:00:00Z',
        },
        {
          id: 'f2222222-2222-4222-8222-222222222222',
          user_id: USER_ID,
          name: 'Chicken Breast',
          calories: 165,
          protein: 31,
          carbs: 0,
          fat: 3.6,
          serving_size: 100,
          serving_unit: 'g',
          source: 'manual_entry',
          created_at: '2026-11-22T11:00:00Z',
        },
        {
          id: 'f3333333-3333-4333-8333-333333333333',
          user_id: USER_ID,
          name: 'Chicken Breast',
          calories: 165,
          protein: 31,
          carbs: 0,
          fat: 3.6,
          serving_size: 100,
          serving_unit: 'g',
          source: 'saved_meal',
          created_at: '2026-11-20T11:00:00Z',
        },
        {
          id: 'f4444444-4444-4444-8444-444444444444',
          user_id: USER_ID,
          name: 'Grilled Chicken Bowl',
          calories: 550,
          protein: 45,
          carbs: 55,
          fat: 14,
          serving_size: 1,
          serving_unit: 'bowl',
          source: 'custom',
          created_at: '2026-11-21T10:00:00Z',
        },
        {
          id: 'f5555555-5555-4555-8555-555555555555',
          user_id: OTHER_USER_ID,
          name: 'Chicken Secret',
          calories: 200,
          protein: 30,
          carbs: 0,
          fat: 5,
          serving_size: 1,
          serving_unit: 'serving',
          source: 'custom',
          created_at: '2026-11-22T14:00:00Z',
        },
      ],
    });

    const initialCount = db.foods.length;

    const search = await callTool(handler, 'search_foods', { query: 'chicken' });
    expect(search.rpc.result?.isError).toBeUndefined();
    const foods = search.rpc.result?.structuredContent?.foods as Array<{ id: string; name: string; source: string }>;
    // Starts-with "Chicken Breast" first (and saved_meal deduplicates over manual_entry),
    // then "Grilled Chicken Bowl"; other user's food and FatSecret stub are excluded.
    expect(foods.map((f) => f.id)).toEqual([
      'f3333333-3333-4333-8333-333333333333',
      'f4444444-4444-4444-8444-444444444444',
    ]);

    const recent = await callTool(handler, 'search_foods', { limit: 10 });
    const recentFoods = recent.rpc.result?.structuredContent?.foods as Array<{ name: string }>;
    expect(recentFoods.some((f) => f.name === DEVICE_ONLY_FOOD_NAME)).toBe(false);
    expect(recentFoods).toHaveLength(2);
    expect(db.foods.length).toBe(initialCount);

    const badLimit = await callTool(handler, 'search_foods', { limit: 51 });
    expect(badLimit.rpc.result?.isError).toBe(true);
  });
});

describe('Tool 3: log_food', () => {
  it('logs a single inline food, inserts foods (manual_entry) and creates the named meal group', async () => {
    const { handler, db } = makeHarness();

    const { rpc } = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'breakfast',
      name: 'Scrambled Eggs',
      calories: 210,
      protein: 18,
      carbs: 2,
      fat: 14,
      servings: 2,
      serving_size: 3,
      serving_unit: 'eggs',
      description: 'Cooked in butter',
    });

    expect(rpc.result?.isError).toBeUndefined();
    const data = rpc.result?.structuredContent as Record<string, unknown>;
    expect(data.date).toBe('2026-11-22');
    expect(data.meal).toBe('breakfast');
    expect(data.logged_totals).toEqual({ calories: 420, protein: 36, carbs: 4, fat: 28 });

    expect(db.foods).toHaveLength(1);
    expect(db.foods[0]).toMatchObject({
      user_id: USER_ID,
      name: 'Scrambled Eggs',
      source: 'manual_entry',
      serving_size: 3,
      serving_unit: 'eggs',
      description: 'Cooked in butter',
    });

    expect(db.groups).toHaveLength(1);
    expect(db.groups[0]).toMatchObject({
      user_id: USER_ID,
      date: '2026-11-22',
      kind: 'meal',
      label: 'breakfast',
      sort_order: 0,
    });

    expect(db.logs).toHaveLength(1);
    expect(db.logs[0]).toMatchObject({
      user_id: USER_ID,
      date: '2026-11-22',
      food_id: db.foods[0].id,
      servings: 2,
      meal_type: 'breakfast',
      group_id: db.groups[0].id,
      sort_order: 0,
      source: 'manual',
    });
  });

  it('logs multiple items mixing existing food_id and inline food, reusing snack group (label: null)', async () => {
    const usdaFoodId = 'f1111111-1111-4111-8111-111111111111';
    const { handler, db } = makeHarness({
      foods: [{
        id: usdaFoodId,
        user_id: USER_ID,
        name: 'Banana',
        calories: 105,
        protein: 1.3,
        carbs: 27,
        fat: 0.4,
        serving_size: 1,
        serving_unit: 'medium',
        source: 'usda',
      }],
    });

    const first = await callTool(handler, 'log_food', {
      logged_at: '2026-11-22T15:00:00Z',
      items: [
        { food_id: usdaFoodId, servings: 1 },
        { name: 'Whey Shake', calories: 120, protein: 24, carbs: 3, fat: 1.5, servings: 1.5 },
      ],
    });
    expect(first.rpc.result?.isError).toBeUndefined();
    expect(db.groups).toHaveLength(1);
    expect(db.groups[0]).toMatchObject({ kind: 'snack', label: null });
    expect(db.logs).toHaveLength(2);
    expect(db.logs[0]).toMatchObject({ food_id: usdaFoodId, source: 'usda', meal_type: 'snack', sort_order: 0 });
    expect(db.logs[1]).toMatchObject({ source: 'manual', meal_type: 'snack', sort_order: 1, servings: 1.5 });
    expect(first.rpc.result?.structuredContent?.logged_totals).toEqual({
      calories: 285,
      protein: 37.3,
      carbs: 31.5,
      fat: 2.7,
    });

    // Second snack log on the same day reuses the existing snack group and advances sort_order.
    const second = await callTool(handler, 'log_food', {
      meal: 'snack',
      food_id: usdaFoodId,
      servings: 0.5,
    });
    expect(second.rpc.result?.isError).toBeUndefined();
    expect(db.groups).toHaveLength(1);
    expect(db.logs).toHaveLength(3);
    expect(db.logs[2]).toMatchObject({ group_id: db.groups[0].id, sort_order: 2 });
  });

  it('preserves Breakfast < Lunch < Dinner sort_order when inserting lunch between breakfast and dinner', async () => {
    const bId = 'b1111111-1111-4111-8111-111111111111';
    const dId = 'b2222222-2222-4222-8222-222222222222';
    const { handler, db } = makeHarness({
      groups: [
        { id: bId, user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'breakfast', sort_order: 0 },
        { id: dId, user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'dinner', sort_order: 1 },
      ],
    });

    const res = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'lunch',
      name: 'Turkey Sandwich',
      calories: 450,
      protein: 35,
      carbs: 42,
      fat: 14,
    });
    expect(res.rpc.result?.isError).toBeUndefined();

    const ordered = [...db.groups].sort((a, b) => a.sort_order - b.sort_order);
    expect(ordered.map((g) => `${g.label}:${g.sort_order}`)).toEqual(['breakfast:0', 'lunch:1', 'dinner:2']);
  });

  it('uses the group chosen by the protected save if another entry got there first', async () => {
    const racedGroupId = 'b9999999-9999-4999-8999-999999999999';
    const { db, repositoryFor, nextId } = createMemoryDb();
    const baseRepo = repositoryFor(USER_ID);
    const racingRepo: McpRepository = {
      ...baseRepo,
      async insertNutritionLogs(logs, request) {
        db.groups.push({
          id: racedGroupId, date: logs[0].date, user_id: USER_ID, kind: 'meal', label: 'breakfast', sort_order: 0,
          created_at: FIXED_NOW.toISOString(), updated_at: FIXED_NOW.toISOString(),
        });
        return baseRepo.insertNutritionLogs(logs, request);
      },
    };
    const handler = createMcpHandler({
      resourceUrl: RESOURCE_URL,
      authIssuer: AUTH_ISSUER,
      authenticate: async () => ({ userId: USER_ID, clientId: 'test' }),
      getAccess: allAccess,
      checkApproval: async () => null,
      repositoryFor: () => racingRepo,
      now: () => FIXED_NOW,
      generateId: nextId,
    });

    const res = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'breakfast',
      name: 'Oatmeal',
      calories: 300,
      protein: 10,
      carbs: 54,
      fat: 5,
    });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(db.logs[0]?.group_id).toBe(racedGroupId);
  });

  it('validates all items before writing anything (fail-fast) and rejects device-only stubs and invalid inputs', async () => {
    const stubId = 'f9999999-9999-4999-8999-999999999999';
    const { handler, db } = makeHarness({
      foods: [{
        id: stubId,
        user_id: USER_ID,
        name: DEVICE_ONLY_FOOD_NAME,
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        serving_size: 1,
        serving_unit: 'serving',
        source: 'fatsecret',
        external_source: 'fatsecret',
        external_id: '11:22',
      }],
    });

    // Item 1 valid inline, item 2 missing food_id -> zero rows created.
    const missingFood = await callTool(handler, 'log_food', {
      meal: 'lunch',
      items: [
        { name: 'Rice', calories: 200, protein: 4, carbs: 44, fat: 0.4 },
        { food_id: 'f0000000-0000-4000-8000-000000000000', servings: 1 },
      ],
    });
    expect(missingFood.rpc.result?.isError).toBe(true);
    expect(db.foods).toHaveLength(1); // Only the pre-seeded stub
    expect(db.logs).toHaveLength(0);
    expect(db.groups).toHaveLength(0);

    const stubAttempt = await callTool(handler, 'log_food', { food_id: stubId, servings: 1 });
    expect(stubAttempt.rpc.result?.isError).toBe(true);
    expect(stubAttempt.rpc.result?.content[0].text).toContain('device-only');

    const invalidCases: Record<string, unknown>[] = [
      { items: [] },
      { items: [{ name: 'A', calories: 100, protein: 10, carbs: 10, fat: 2 }], name: 'B' },
      { food_id: stubId, name: 'Mixed', calories: 100, protein: 10, carbs: 10, fat: 2 },
      { name: 'Rounds to zero', calories: 100, protein: 10, carbs: 10, fat: 2, servings: 0.001 },
      { name: 'Zero Servings', calories: 100, protein: 10, carbs: 10, fat: 2, servings: 0 },
      { name: 'Neg Cal', calories: -10, protein: 10, carbs: 10, fat: 2 },
      { name: 'Bad Meal', calories: 100, protein: 10, carbs: 10, fat: 2, meal: 'brunch' },
      { name: 'Bad Time', calories: 100, protein: 10, carbs: 10, fat: 2, logged_at: 'yesterday' },
    ];
    for (const args of invalidCases) {
      const res = await callTool(handler, 'log_food', args);
      expect(res.rpc.result?.isError).toBe(true);
    }
    expect(db.logs).toHaveLength(0);
  });
});

describe('Tool 4: update_food_log', () => {
  it('updates servings, logged_at, meal, and date (moving into target day group)', async () => {
    const foodId = 'f1111111-1111-4111-8111-111111111111';
    const logId = 'c1111111-1111-4111-8111-111111111111';
    const bGroupId = 'b1111111-1111-4111-8111-111111111111';
    const { handler, db } = makeHarness({
      foods: [{
        id: foodId,
        user_id: USER_ID,
        name: 'Oats',
        calories: 300,
        protein: 10,
        carbs: 54,
        fat: 5,
        serving_size: 80,
        serving_unit: 'g',
        source: 'custom',
      }],
      groups: [{
        id: bGroupId,
        user_id: USER_ID,
        date: '2026-11-22',
        kind: 'meal',
        label: 'breakfast',
        sort_order: 0,
      }],
      logs: [{
        id: logId,
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T08:00:00.000Z',
        food_id: foodId,
        servings: 1,
        meal_type: 'breakfast',
        group_id: bGroupId,
        sort_order: 0,
        source: 'manual',
      }],
    });

    // Update servings only -> keeps same group_id and date.
    const step1 = await callTool(handler, 'update_food_log', { log_id: logId, servings: 1.5 });
    expect(step1.rpc.result?.isError).toBeUndefined();
    expect(step1.rpc.result?.structuredContent?.entry).toMatchObject({
      id: logId,
      servings: 1.5,
      calories: 450,
      protein: 15,
      group_id: bGroupId,
      date: '2026-11-22',
    });

    // Move to another date and meal -> creates matching group on target date.
    const step2 = await callTool(handler, 'update_food_log', {
      log_id: logId,
      date: '2026-11-21',
      meal: 'dinner',
      logged_at: '2026-11-21T19:00:00Z',
    });
    expect(step2.rpc.result?.isError).toBeUndefined();
    const entry = step2.rpc.result?.structuredContent?.entry as Record<string, unknown>;
    expect(entry.date).toBe('2026-11-21');
    expect(entry.meal_type).toBe('dinner');
    expect(entry.logged_at).toBe('2026-11-21T19:00:00.000Z');
    expect(entry.group_id).not.toBe(bGroupId);

    const movedGroup = db.groups.find((g) => g.id === entry.group_id);
    expect(movedGroup).toMatchObject({ date: '2026-11-21', kind: 'meal', label: 'dinner' });

    // Moving date without specifying meal keeps meal_type ('dinner') and binds to new date's dinner group.
    const step3 = await callTool(handler, 'update_food_log', {
      log_id: logId,
      date: '2026-11-20',
    });
    expect(step3.rpc.result?.isError).toBeUndefined();
    const entry3 = step3.rpc.result?.structuredContent?.entry as Record<string, unknown>;
    const movedGroup3 = db.groups.find((g) => g.id === entry3.group_id);
    expect(movedGroup3).toMatchObject({ date: '2026-11-20', kind: 'meal', label: 'dinner' });
  });

  it('enforces ownership and rejects invalid inputs', async () => {
    const otherLogId = 'c9999999-9999-4999-8999-999999999999';
    const { handler } = makeHarness({
      logs: [{
        id: otherLogId,
        user_id: OTHER_USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T08:00:00.000Z',
        food_id: 'f1111111-1111-4111-8111-111111111111',
        servings: 1,
        meal_type: 'breakfast',
        group_id: null,
        sort_order: 0,
        source: 'manual',
      }],
    });

    const foreign = await callTool(handler, 'update_food_log', { log_id: otherLogId, servings: 2 });
    expect(foreign.rpc.result?.isError).toBe(true);
    expect(foreign.rpc.result?.content[0].text).toContain('not found');

    const empty = await callTool(handler, 'update_food_log', { log_id: otherLogId });
    expect(empty.rpc.result?.isError).toBe(true);

    const badServings = await callTool(handler, 'update_food_log', { log_id: otherLogId, servings: -2 });
    expect(badServings.rpc.result?.isError).toBe(true);

    const badId = await callTool(handler, 'update_food_log', { log_id: 'not-a-uuid', servings: 1 });
    expect(badId.rpc.result?.isError).toBe(true);
  });
});

describe('Tool 5: delete_food_log', () => {
  it('deletes an owned entry, returns deleted summary, and preserves the food row', async () => {
    const foodId = 'f1111111-1111-4111-8111-111111111111';
    const logId = 'c1111111-1111-4111-8111-111111111111';
    const { handler, db } = makeHarness({
      foods: [{
        id: foodId,
        user_id: USER_ID,
        name: 'Protein Bar',
        calories: 200,
        protein: 20,
        carbs: 22,
        fat: 7,
        serving_size: 1,
        serving_unit: 'bar',
        source: 'custom',
      }],
      logs: [{
        id: logId,
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T14:00:00.000Z',
        food_id: foodId,
        servings: 2,
        meal_type: 'snack',
        group_id: null,
        sort_order: 0,
        source: 'manual',
      }],
    });

    const res = await callTool(handler, 'delete_food_log', { log_id: logId });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(res.rpc.result?.structuredContent).toMatchObject({
      deleted: true,
      entry: {
        id: logId,
        food_id: foodId,
        food_name: 'Protein Bar',
        servings: 2,
        calories: 400,
        protein: 40,
      },
    });
    expect(db.logs).toHaveLength(0);
    expect(db.foods).toHaveLength(1);

    // Deleting a second time reports not found.
    const second = await callTool(handler, 'delete_food_log', { log_id: logId });
    expect(second.rpc.result?.isError).toBe(true);
    expect(second.rpc.result?.content[0].text).toContain('not found');
  });
});

describe('Tool 6: log_body_weight', () => {
  it('converts lb to kg accurately (3 decimals), writes agent metadata, and returns kg + lb', async () => {
    const { handler, db } = makeHarness();

    const lbRes = await callTool(handler, 'log_body_weight', { weight: 180.5, unit: 'lb' });
    expect(lbRes.rpc.result?.isError).toBeUndefined();

    const expectedKg = lbToKg(180.5); // 81.873
    expect(expectedKg).toBe(81.873);
    expect(lbRes.rpc.result?.structuredContent).toMatchObject({
      measured_at: FIXED_NOW.toISOString(),
      kilograms: 81.873,
      pounds: 180.5,
      source: 'manual',
      source_bundle: 'agent',
      source_name: 'Agent',
    });
    expect(db.weights).toHaveLength(1);
    expect(db.weights[0].external_id).toBe(`agent:${db.weights[0].id}`);
    expect(db.weights[0].source).toBe('manual');
    expect(db.weights[0].source_bundle).toBe('agent');
    expect(db.weights[0].source_name).toBe('Agent');

    const kgRes = await callTool(handler, 'log_body_weight', {
      weight: 80,
      unit: 'kg',
      measured_at: '2026-11-21T07:30:00-08:00',
    });
    expect(kgRes.rpc.result?.isError).toBeUndefined();
    expect(kgRes.rpc.result?.structuredContent).toMatchObject({
      measured_at: '2026-11-21T15:30:00.000Z',
      kilograms: 80,
      pounds: 176.37,
    });
    expect(db.weights).toHaveLength(2);
  });

  it('rejects non-positive, out-of-range (>= 500 kg), invalid unit, and invalid timestamp', async () => {
    const { handler, db } = makeHarness();

    const badCases: Record<string, unknown>[] = [
      { weight: 0, unit: 'lb' },
      { weight: -150, unit: 'lb' },
      { weight: 500, unit: 'kg' },
      { weight: 1103, unit: 'lb' },
      { weight: 0.0001, unit: 'lb' },
      { weight: 180, unit: 'st' },
      { weight: 180, unit: 'lb', measured_at: 'not-a-timestamp' },
    ];
    for (const args of badCases) {
      const res = await callTool(handler, 'log_body_weight', args);
      expect(res.rpc.result?.isError).toBe(true);
    }
    expect(db.weights).toHaveLength(0);
  });
});

describe('Activity receipts', () => {
  it('propagates the database receipt for each write, and none for reads', async () => {
    const { handler, db } = makeHarness();
    await callTool(handler, 'get_day_summary', {});
    await callTool(handler, 'search_foods', {});
    expect(db.agentActions).toHaveLength(0);
    const write = async (tool: AgentActionToolName, args: Record<string, unknown>) => {
      const count = db.agentActions.length;
      const response = await callTool(handler, tool, args);
      expect(db.agentActions).toHaveLength(count + 1);
      expect(db.agentActions[count]).toEqual({ tool_name: tool, id: response.rpc.result?.structuredContent?.action_id });
    };
    const food = { name: 'Chicken Bowl', calories: 550, protein: 45, carbs: 50, fat: 16 };
    await write('create_food', food);
    await write('update_food', { food_id: db.foods[0].id, calories: 600 });
    await write('update_food', { food_id: db.foods[1].id, name: 'Bowl', update_past_logs: true });
    await write('log_food', { date: '2026-11-22', meal: 'lunch', ...food });
    const log_id = db.logs[0].id;
    await write('update_food_log', { log_id, servings: 1.5 });
    await write('delete_food_log', { log_id });
    await write('log_body_weight', { weight: 180, unit: 'lb' });
  });

  it('requires a stable ID and carries the original entry across transport IDs and midnight', async () => {
    const { repositoryFor, db } = createMemoryDb();
    const repo = repositoryFor(USER_ID);
    const insert = vi.fn(repo.insertNutritionLogs);
    const reading = vi.fn(repo.insertBodyWeight);
    const save = vi.fn(repo.insertFood);
    let now = new Date('2026-11-22T23:59:59Z');
    const { handler } = makeHarness({}, {
      repositoryFor: () => ({ ...repo, insertNutritionLogs: insert, insertBodyWeight: reading, insertFood: save }),
      now: () => now,
    });
    const meal = { name: 'Toast', calories: 150, protein: 3, carbs: 21, fat: 4, request_id: 'one-meal' };
    const weight = { weight: 80, unit: 'kg', request_id: 'one-reading' };
    for (const name of ['log_food', 'log_body_weight', 'create_food']) {
      const bad = await callTool(handler, name, { ...(name === 'log_body_weight' ? weight : meal), request_id: undefined });
      expect(bad.rpc.result?.isError).toBe(true);
      expect(bad.rpc.result?.content[0].text).toContain('request_id');
    }
    expect(db.agentActions).toHaveLength(0);
    const send = async (id: number, name: string, args: object) => {
      const reply = await handler(mcpPost({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }));
      return (await reply.json()).result;
    };
    const first = await send(1, 'log_food', meal);
    const savedWeight = await send(2, 'log_body_weight', weight);
    const savedFood = await send(3, 'create_food', { ...meal, request_id: 'saved-meal' });
    now = new Date('2026-11-23T00:01:00Z');
    const receipt = (value: McpToolCallResult) => ({ replayed: true as const, action_id: String(value.structuredContent?.action_id), undone: false });
    insert.mockResolvedValueOnce(receipt(first));
    reading.mockResolvedValueOnce(receipt(savedWeight));
    save.mockResolvedValueOnce({ ...receipt(savedFood), undone: true });
    expect((await send(20,'log_food',meal)).structuredContent).toEqual(receipt(first));
    expect((await send(21,'log_body_weight',weight)).structuredContent).toEqual(receipt(savedWeight));
    expect((await send(22,'create_food',{ ...meal, request_id: 'saved-meal' })).content[0].text).toContain('left undone');
    expect(insert.mock.calls.map(call => call[1])).toEqual([meal, meal]);
    expect(reading.mock.calls.map(call => call[2])).toEqual([weight, weight]);
    expect(insert.mock.calls[0][0][0].logged_at).not.toEqual(insert.mock.calls[1][0][0].logged_at);
    expect(db.agentActions).toHaveLength(3);
  });

  it('explains a full history without telling the assistant to try the same write repeatedly', async () => {
    const { repositoryFor } = createMemoryDb();
    const { handler } = makeHarness({}, { repositoryFor: () => ({
      ...repositoryFor(USER_ID),
      insertBodyWeight: async () => { throw { code: '23514', message: 'This account has reached its storage limit for assistant activity. Email support@thehyper.app for help keeping your history.' }; },
    }) });
    const reply = await callTool(handler, 'log_body_weight', { weight: 80, unit: 'kg' });
    expect(reply.rpc.result?.isError).toBe(true);
    expect(reply.rpc.result?.content[0].text).toContain('support@thehyper.app');
    expect(reply.rpc.result?.content[0].text).toContain('Nothing was saved.');
  });

  it('reports a failed transaction instead of claiming an unrecorded change succeeded', async () => {
    const { db, repositoryFor } = createMemoryDb();
    const { handler } = makeHarness({}, { repositoryFor: () => ({
      ...repositoryFor(USER_ID),
      insertBodyWeight: async () => { throw new Error('Could not record activity'); },
    }) });
    const res = await callTool(handler, 'log_body_weight', { weight: 80, unit: 'kg' });
    expect(res.rpc.result?.isError).toBe(true);
    expect(res.rpc.result?.content[0].text).toContain('same request_id and arguments');
    expect(db.weights).toEqual([]);
    expect(db.agentActions).toEqual([]);
  });
});

describe('MCP v1.1 upgrades: create_food, composed meals, update_food, timezone defaults & day_totals', () => {
  const toast: Food = {
    id: 'f4000000-0000-4000-8000-000000000021', user_id: USER_ID, name: 'Toast',
    calories: 100, protein: 4, carbs: 15, fat: 2, serving_size: 1, serving_unit: 'slice',
    source: 'saved_meal', fdc_id: null,
  };
  const breakfast = {
    ...toast, id: 'f4000000-0000-4000-8000-000000000022', name: 'Breakfast', serving_unit: 'meal',
    description: encodeMealComposition([createMealIngredient(toast, 1, 'toast')]),
  };

  it.each([false, true])('keeps the ingredients when a rename echoes the empty description (edit past logs: %s)', async (updatePast) => {
    const { db, handler } = makeHarness({ foods: [{ ...breakfast }] });
    const result = await callTool(handler, 'update_food', {
      food_id: breakfast.id, name: 'Quick breakfast', description: null, update_past_logs: updatePast,
    });
    expect(result.rpc.result?.isError).toBeUndefined();
    expect(db.foods.find((food) => food.source === 'saved_meal')).toMatchObject({
      name: 'Quick breakfast', description: breakfast.description,
    });
    expect(result.rpc.result?.structuredContent?.food).toMatchObject({
      description: null, ingredients: [expect.objectContaining({ servings: 1 })],
    });
  });

  it('refuses a note that would erase ingredients before changing the meal', async () => {
    const { db, handler } = makeHarness({ foods: [{ ...breakfast }] });
    const result = await callTool(handler, 'update_food', { food_id: breakfast.id, description: 'With coffee' });
    expect(result.rpc.result?.isError).toBe(true);
    expect(result.rpc.result?.content[0].text).toMatch(/ingredients/);
    expect(db.foods).toEqual([breakfast]);
    expect(db.agentActions).toEqual([]);
  });

  it('distinguishes echoed totals from an intentional change to a recipe’s nutrition', async () => {
    const { db, handler } = makeHarness({ foods: [{ ...breakfast }] });
    const edit = { food_id: breakfast.id, name: 'Morning toast', description: ' ', update_past_logs: true };
    await callTool(handler, 'update_food', { ...edit, calories: breakfast.calories });
    expect(db.foods[0]).toMatchObject({ name: edit.name, description: breakfast.description });
    await callTool(handler, 'update_food', { ...edit, calories: 150 });
    expect(db.foods[0]).toMatchObject({ calories: 150, description: null });
  });

  it('keeps just the original when retiring it fails, then saves a single replacement on retry', async () => {
    const { db, repositoryFor } = createMemoryDb({ foods: [{ ...toast }] });
    const repo = repositoryFor(USER_ID);
    const refuseRetirement = async () => { throw new Error('Could not retire the old food'); };
    const { handler } = makeHarness({}, {
      repositoryFor: vi.fn(() => repo).mockReturnValueOnce({
        ...repo, updateFood: refuseRetirement, saveFoodVersions: refuseRetirement,
      }),
    });
    const edit = { food_id: toast.id, name: 'Rye toast' };
    expect((await callTool(handler, 'update_food', edit)).rpc.result?.isError).toBe(true);
    expect(db.foods).toEqual([toast]);
    expect(db.agentActions).toEqual([]);
    expect((await callTool(handler, 'update_food', edit)).rpc.result?.isError).toBeUndefined();
    expect(db.foods.map((food) => [food.name, food.source])).toEqual([
      ['Toast', 'manual_entry'], ['Rye toast', 'saved_meal'],
    ]);
    expect(db.agentActions).toHaveLength(1);
  });

  it.each([false, true])('recognizes an edit after the save reply is lost, including a recipe with new ingredient ids (recipe: %s)', async (recipe) => {
    const barcode = { external_source: 'barcode', external_id: '012345678905' };
    const { db, repositoryFor } = createMemoryDb({ foods: [{ ...toast, ...barcode }] });
    const repo = repositoryFor(USER_ID);
    const interrupted = {
      ...repo,
      saveFoodVersions: async (...args: Parameters<McpRepository['saveFoodVersions']>) => {
        await repo.saveFoodVersions(...args);
        throw new Error('Reply lost after commit');
      },
    };
    const edit = {
      food_id: toast.id, name: 'Rye toast',
      ...(recipe ? { ingredients: [
        { name: 'Rye', calories: 80, protein: 2, carbs: 14, fat: 1 },
        { name: 'Butter', calories: 35, protein: 0, carbs: 0, fat: 4 },
      ] } : {}),
    };
    await callTool(makeHarness({}, { repositoryFor: () => interrupted }).handler, 'update_food', edit);
    const saved = structuredClone(db.foods[1]);
    expect(saved).toMatchObject({ ...barcode, source: 'saved_meal', name: 'Rye toast' });
    // A retry can arrive in a new server process with a new request id.
    const retry = await callTool(makeHarness({}, { repositoryFor }).handler, 'update_food', edit);
    expect(retry.rpc.result?.isError).toBeUndefined();
    expect(retry.rpc.result?.structuredContent?.food).toMatchObject({ id: saved.id });
    expect(db.foods).toEqual([
      expect.objectContaining({ id: toast.id, calories: 100, source: 'manual_entry', external_id: null }), saved,
    ]);
  });

  it('does not undo a simultaneous correction to an earlier log when renaming the saved food', async () => {
    const { db, repositoryFor } = createMemoryDb({ foods: [{ ...toast }] });
    const repo = repositoryFor(USER_ID);
    const { handler } = makeHarness({}, { repositoryFor: () => ({
      ...repo,
      async getFoodById(id) {
        const seen = structuredClone(await repo.getFoodById(id));
        if (id === toast.id) Object.assign(db.foods[0], { calories: 160, description: 'Corrected' });
        return seen;
      },
    }) });
    const result = await callTool(handler, 'update_food', { food_id: toast.id, name: 'Rye toast' });
    expect(result.rpc.result?.isError).toBe(true);
    expect(db.foods).toEqual([{ ...toast, calories: 160, description: 'Corrected' }]);
  });

  it('does not restore an old replacement over a subsequent correction or a newer version', async () => {
    const { handler, db } = makeHarness({ foods: [{ ...toast }] });
    const edit = { food_id: toast.id, name: 'Rye toast' };
    await callTool(handler, 'update_food', edit);
    await callTool(handler, 'update_food', { food_id: db.foods[1].id, calories: 190, update_past_logs: true });
    await callTool(handler, 'update_food', edit);
    expect(db.foods).toHaveLength(2);
    expect(db.foods[1]).toMatchObject({ calories: 190, source: 'saved_meal' });
    await callTool(handler, 'update_food', { food_id: db.foods[1].id, name: 'Rye with butter' });
    await callTool(handler, 'update_food', edit);
    const stale = await callTool(handler, 'update_food', { ...edit, name: 'Other toast' });
    expect(stale.rpc.result?.isError).toBe(true);
    expect(db.foods.filter(row => row.source === 'saved_meal')).toEqual([
      expect.objectContaining({ name: 'Rye with butter', calories: 190 }),
    ]);
    expect(db.agentActions).toHaveLength(3);
  });

  it('never guesses tomorrow when the saved time zone cannot be read on a Pacific evening', async () => {
    const { db, repositoryFor } = createMemoryDb({ timezones: new Map([[USER_ID, 'America/Los_Angeles']]) });
    const repo = repositoryFor(USER_ID);
    const { handler } = makeHarness({}, { repositoryFor: () => repo, now: () => new Date('2026-11-30T02:30:00Z') });
    const read = vi.spyOn(repo, 'getUserTimezone').mockRejectedValueOnce(new Error('offline'));
    const food = { name: 'Toast', calories: 100, protein: 4, carbs: 15, fat: 2 };
    const result = await callTool(handler, 'log_food', food);
    expect(result.rpc.result?.isError).toBe(true);
    expect(result.rpc.result?.content[0].text).toMatch(/time zone/i);
    expect([db.foods, db.groups, db.logs, db.agentActions]).toEqual([[], [], [], []]);
    await callTool(handler, 'log_food', food);
    read.mockRejectedValueOnce(new Error('offline'));
    await callTool(handler, 'log_food', { ...food, timezone: 'America/Los_Angeles' });
    read.mockRejectedValueOnce(new Error('offline'));
    await callTool(handler, 'log_food', { ...food, logged_at: '2026-11-29T18:30:00-08:00' });
    expect(db.logs.map((row) => row.date)).toEqual(['2026-11-29', '2026-11-29', '2026-11-29']);
  });

  it.each(['create_food', 'log_food', 'update_food'])('%s refuses to lose a brand food nested in a saved meal', async (tool) => {
    const id = 'f3000000-0000-4000-8000-000000000011';
    const food: Food = {
      id, user_id: USER_ID, name: 'Shake', calories: 355, protein: 30, carbs: 35, fat: 10,
      serving_size: 1, serving_unit: 'meal', source: 'saved_meal', fdc_id: null,
    };
    const description = encodeMealComposition([
      createMealIngredient({ ...food, id: 'milk', name: 'Milk', calories: 255, source: 'manual_entry' }, 1, 'milk'),
      createMealIngredient({ id: 'brand', user_id: USER_ID, ...deviceFoodStub('4411:991') }, 1, 'brand'),
    ]);
    const { db, handler } = makeHarness({ foods: [{ ...food, description }] });
    const result = await callTool(handler, tool, {
      ...(tool === 'update_food' ? { food_id: id } : { name: 'Breakfast shake' }),
      ingredients: [{ food_id: id, servings: 1 }],
    });
    expect(result.rpc.result?.isError).toBe(true);
    expect(result.rpc.result?.content[0].text).toMatch(/device-only brand food/);
    expect(db.logs).toHaveLength(0);
    expect(db.foods).toEqual([{ ...food, description }]);
    expect(db.agentActions).toHaveLength(0);
    // Logging the saved meal itself already has the correct totals.
    const direct = await callTool(handler, 'log_food', { food_id: id, servings: 1 });
    expect(direct.rpc.result?.structuredContent?.day_totals).toMatchObject({ calories: 355 });
  });

  it.each([
    ['America/Los_Angeles', '2026-11-01', 'dinner', '2026-11-02T02:00:00.000Z'],
    ['America/Los_Angeles', '2026-03-08', 'breakfast', '2026-03-08T15:00:00.000Z'],
    ['Pacific/Auckland', '2026-02-01', 'lunch', '2026-01-31T23:00:00.000Z'],
    ['Asia/Kathmandu', '2026-07-05', 'snack', '2026-07-05T06:15:00.000Z'],
  ])('places a past meal with no clock time on its local day in %s (%s)', async (timezone, date, meal, expected) => {
    const { db, handler } = makeHarness({ timezones: new Map([[USER_ID, timezone]]) });
    const args = { date, meal, name: 'Toast', calories: 100, protein: 4, carbs: 15, fat: 2 };
    await callTool(handler, 'log_food', args);
    expect(db.logs[0]).toMatchObject({ date, logged_at: expected });
    const explicit = date + 'T09:23:00.000Z';
    await callTool(handler, 'log_food', { ...args, logged_at: explicit });
    expect(db.logs[1]).toMatchObject({ date, logged_at: explicit });
  });

  it('create_food saves a flat food without logging it and records an undoable agent_action', async () => {
    const { db, handler } = makeHarness();
    const res = await callTool(handler, 'create_food', {
      name: 'Two-Egg Panini',
      calories: 480,
      protein: 28,
      carbs: 44,
      fat: 20,
      serving_size: 1,
      serving_unit: 'panini',
      description: 'Pressed on sourdough',
    });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(db.logs).toHaveLength(0);
    expect(db.foods).toHaveLength(1);
    expect(db.foods[0]).toMatchObject({
      user_id: USER_ID,
      name: 'Two-Egg Panini',
      source: 'saved_meal',
      calories: 480,
      protein: 28,
      carbs: 44,
      fat: 20,
      serving_size: 1,
      serving_unit: 'panini',
      description: 'Pressed on sourdough',
    });
    expect(res.rpc.result?.structuredContent).toMatchObject({
      created: true,
      food: {
        id: db.foods[0].id,
        name: 'Two-Egg Panini',
        source: 'saved_meal',
        calories: 480,
        description: 'Pressed on sourdough',
      },
    });
    expect(db.agentActions).toHaveLength(1);
    expect(db.agentActions[0]).toMatchObject({ tool_name: 'create_food', id: res.rpc.result?.structuredContent?.action_id });
  });

  it('create_food builds composed meals compatible with decodeMealComposition and search_foods returns clean ingredients instead of JSON in description', async () => {
    const breadId = 'f3000000-0000-4000-8000-000000000001';
    const { db, handler } = makeHarness({
      foods: [{
        id: breadId,
        user_id: USER_ID,
        name: 'Sourdough Slice',
        calories: 120,
        protein: 4,
        carbs: 24,
        fat: 1,
        serving_size: 1,
        serving_unit: 'slice',
        source: 'saved_meal',
        fdc_id: null,
        description: null,
        created_at: '2026-11-20T08:00:00Z',
      }],
    });

    const created = await callTool(handler, 'create_food', {
      name: 'Egg Paninis',
      ingredients: [
        { food_id: breadId, servings: 2 },
        { name: 'Large Egg', calories: 70, protein: 6, carbs: 0.4, fat: 5, servings: 2, serving_size: 1, serving_unit: 'egg' },
        { name: 'Cheddar Slice', calories: 110, protein: 7, carbs: 1, fat: 9, servings: 1, serving_size: 1, serving_unit: 'slice' },
      ],
    });
    expect(created.rpc.result?.isError).toBeUndefined();
    expect(db.logs).toHaveLength(0);

    const savedRow = db.foods.find((f) => f.name === 'Egg Paninis')!;
    expect(savedRow.source).toBe('saved_meal');
    expect(savedRow.serving_unit).toBe('meal');
    expect(savedRow.calories).toBe(490);
    expect(savedRow.protein).toBe(27);
    expect(savedRow.carbs).toBe(49.8);
    expect(savedRow.fat).toBe(21);
    expect(savedRow.description?.startsWith(MEAL_COMPOSITION_PREFIX)).toBe(true);

    // Round-trip through the real iPhone app's decodeMealComposition parser.
    const appDecoded = decodeMealComposition(savedRow.description);
    expect(appDecoded).not.toBeNull();
    expect(appDecoded?.ingredients).toHaveLength(3);
    expect(appDecoded?.ingredients[0]).toMatchObject({ servings: 2, food: { id: breadId, name: 'Sourdough Slice', fdc_id: null } });
    expect(appDecoded?.ingredients[1]).toMatchObject({ servings: 2, food: { name: 'Large Egg', calories: 70, fdc_id: null } });

    // Structured MCP response & search_foods return clean ingredients and description: null (never a JSON blob).
    const mcpDecoded = decodeMealCompositionForMcp(savedRow.description);
    expect(mcpDecoded).toHaveLength(3);
    expect(created.rpc.result?.structuredContent?.food).toMatchObject({
      name: 'Egg Paninis',
      calories: 490,
      description: null,
      is_composed_meal: true,
      ingredients: [
        { food_id: breadId, name: 'Sourdough Slice', servings: 2, calories: 240 },
        { name: 'Large Egg', servings: 2, calories: 140, protein: 12 },
        { name: 'Cheddar Slice', servings: 1, calories: 110 },
      ],
    });

    const searched = await callTool(handler, 'search_foods', { query: 'panini' });
    expect(searched.rpc.result?.isError).toBeUndefined();
    const foods = searched.rpc.result?.structuredContent?.foods as Array<Record<string, unknown>>;
    expect(foods).toHaveLength(1);
    expect(foods[0]).toMatchObject({
      name: 'Egg Paninis',
      description: null,
      is_composed_meal: true,
    });
    expect(foods[0].ingredients).toHaveLength(3);

    // Mixing ingredients and flat macros is rejected cleanly.
    const bad = await callTool(handler, 'create_food', {
      name: 'Bad Mix',
      calories: 300,
      ingredients: [{ food_id: breadId }],
    });
    expect(bad.rpc.result?.isError).toBe(true);
  });

  it.each(['barcode', 'open_food_facts'])('protects %s corrections from older Undo while keeping past amounts', async (source) => {
    const barcode = { external_source: source, external_id: '0012345678905' };
    const saved: FoodRow = {
      id: 'f4000000-0000-4000-8000-000000000015', user_id: USER_ID, name: 'My yogurt',
      calories: 130, protein: 15, carbs: 10, fat: 3, serving_size: 150, serving_unit: 'g',
      source: 'saved_meal', ...barcode,
    };
    const { db, handler } = makeHarness({ foods: [saved] });
    const result = await callTool(handler, 'update_food', { food_id: saved.id, calories: 155 });
    expect(result.rpc.result?.isError).toBeUndefined();
    const corrected = db.foods.find((food) => food.external_id === barcode.external_id);
    expect(corrected).toMatchObject({ ...barcode, source: 'saved_meal', calories: 155 });
    expect(db.foods.find((food) => food.id === saved.id)).toMatchObject({
      calories: 130, source: 'manual_entry', external_source: null, external_id: null,
    });
    expect(db.agentActions[0]).toMatchObject({ tool_name: 'update_food', id: result.rpc.result?.structuredContent?.action_id });
  });

  it('update_food defaults to snapshot mode (preserving past logs) and supports update_past_logs: true in-place edits', async () => {
    const paniniId = 'f4000000-0000-4000-8000-000000000001';
    const usdaId = 'f4000000-0000-4000-8000-000000000002';
    const { db, handler } = makeHarness({
      foods: [
        {
          id: paniniId,
          user_id: USER_ID,
          name: 'Egg Panini',
          calories: 450,
          protein: 24,
          carbs: 40,
          fat: 20,
          serving_size: 1,
          serving_unit: 'meal',
          source: 'saved_meal',
          fdc_id: null,
          description: null,
          created_at: '2026-11-20T08:00:00Z',
        },
        {
          id: usdaId,
          user_id: null,
          name: 'Banana, raw',
          calories: 105,
          protein: 1.3,
          carbs: 27,
          fat: 0.4,
          serving_size: 1,
          serving_unit: 'medium',
          source: 'usda',
          fdc_id: '173944',
          description: null,
          created_at: '2026-11-20T08:00:00Z',
        },
      ],
      logs: [{
        id: 'c4000000-0000-4000-8000-000000000001',
        user_id: USER_ID,
        date: '2026-11-21',
        logged_at: '2026-11-21T16:00:00Z',
        food_id: paniniId,
        servings: 1,
        meal_type: 'breakfast',
        group_id: null,
        sort_order: 0,
        source: 'manual',
      }],
    });

    // Rejects shared / USDA foods.
    const usdaErr = await callTool(handler, 'update_food', { food_id: usdaId, calories: 99 });
    expect(usdaErr.rpc.result?.isError).toBe(true);

    // Default snapshot mode: creates new saved_meal row, retires old row, leaves Nov 21 log untouched.
    const snap = await callTool(handler, 'update_food', {
      food_id: paniniId,
      calories: 520,
      protein: 32,
    });
    expect(snap.rpc.result?.isError).toBeUndefined();
    const newFood = snap.rpc.result?.structuredContent?.food as { id: string; calories: number; protein: number };
    expect(newFood.id).not.toBe(paniniId);
    expect(newFood.calories).toBe(520);
    expect(newFood.protein).toBe(32);
    expect(snap.rpc.result?.structuredContent).toMatchObject({
      updated: true,
      update_past_logs: false,
      replaced_food_id: paniniId,
    });
    expect(db.foods.find((f) => f.id === paniniId)?.source).toBe('manual_entry');
    expect(db.foods.find((f) => f.id === paniniId)?.calories).toBe(450);

    const pastDay = await callTool(handler, 'get_day_summary', { date: '2026-11-21' });
    expect((pastDay.rpc.result?.structuredContent?.totals as { calories: number }).calories).toBe(450);

    // In-place mode: updates the food row directly.
    const inPlace = await callTool(handler, 'update_food', {
      food_id: newFood.id,
      name: 'Double-Egg Panini',
      calories: 560,
      update_past_logs: true,
    });
    expect(inPlace.rpc.result?.isError).toBeUndefined();
    expect(inPlace.rpc.result?.structuredContent).toMatchObject({
      updated: true,
      update_past_logs: true,
      food: { id: newFood.id, name: 'Double-Egg Panini', calories: 560 },
    });
    expect(db.foods.find((f) => f.id === newFood.id)).toMatchObject({ name: 'Double-Egg Panini', calories: 560 });
    expect(db.agentActions.map((a) => a.tool_name)).toEqual(['update_food', 'update_food']);
  });

  it('uses user timezone for default dates after 4pm Pacific and derives date from logged_at offset', async () => {
    // 2026-11-30T02:30:00Z is 2026-11-29 6:30 PM Pacific (PST, UTC-8).
    const eveningPacificNow = new Date('2026-11-30T02:30:00.000Z');
    expect(isValidIanaTimezone('America/Los_Angeles')).toBe(true);
    expect(isValidIanaTimezone('Not/A_Zone')).toBe(false);
    expect(dateInTimezone(eveningPacificNow, 'America/Los_Angeles')).toBe('2026-11-29');

    const { db, handler } = makeHarness(
      { timezones: new Map([[USER_ID, 'America/Los_Angeles']]) },
      { now: () => eveningPacificNow },
    );

    const summary = await callTool(handler, 'get_day_summary', {});
    expect(summary.rpc.result?.structuredContent).toMatchObject({
      date: '2026-11-29',
      timezone: 'America/Los_Angeles',
    });

    const logged = await callTool(handler, 'log_food', {
      meal: 'dinner',
      name: 'Steak & Potatoes',
      calories: 700,
      protein: 55,
      carbs: 60,
      fat: 25,
    });
    expect(logged.rpc.result?.isError).toBeUndefined();
    expect(logged.rpc.result?.structuredContent).toMatchObject({
      date: '2026-11-29',
      timezone: 'America/Los_Angeles',
    });
    expect(db.logs[0].date).toBe('2026-11-29');
    expect(db.logs[0].logged_at).toBe('2026-11-30T02:30:00.000Z');

    // Even with no saved timezone, an explicit offset on logged_at derives its local calendar date,
    // and passing timezone persists it to the profile for future calls.
    const fresh = makeHarness({}, { now: () => eveningPacificNow });
    const byOffset = await callTool(fresh.handler, 'log_food', {
      logged_at: '2026-11-29T18:15:00-08:00',
      name: 'Orange Juice',
      calories: 110,
      protein: 2,
      carbs: 26,
      fat: 0,
    });
    expect(byOffset.rpc.result?.structuredContent?.date).toBe('2026-11-29');

    const withTz = await callTool(fresh.handler, 'get_day_summary', { timezone: 'America/Los_Angeles' });
    expect(withTz.rpc.result?.structuredContent).toMatchObject({
      date: '2026-11-29',
      timezone: 'America/Los_Angeles',
    });
    expect(fresh.db.timezones.get(USER_ID)).toBe('America/Los_Angeles');

    const badTz = await callTool(fresh.handler, 'get_day_summary', { timezone: 'Mars/Olympus' });
    expect(badTz.rpc.result?.isError).toBe(true);
  });

  it('returns updated day_totals and day_remaining on log_food, update_food_log, and delete_food_log including prior user-logged foods', async () => {
    const juiceId = 'f5000000-0000-4000-8000-000000000001';
    const { handler } = makeHarness({
      macroTargets: new Map([[USER_ID, { user_id: USER_ID, calories: 2500, protein: 180, carbs: 260, fat: 80, source: 'adaptive' }]]),
      foods: [{
        id: juiceId,
        user_id: USER_ID,
        name: 'Orange Juice',
        calories: 200,
        protein: 3,
        carbs: 46,
        fat: 0,
        serving_size: 1,
        serving_unit: 'glass',
        source: 'manual_entry',
        fdc_id: null,
        description: null,
        created_at: '2026-11-22T09:00:00Z',
      }],
      logs: [{
        id: 'c5000000-0000-4000-8000-000000000001',
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T09:00:00Z',
        food_id: juiceId,
        servings: 1,
        meal_type: 'breakfast',
        group_id: null,
        sort_order: 0,
        source: 'manual',
      }],
    });

    // Agent logs lunch (600 kcal) — response includes the 200 kcal juice the user logged themselves (total 800 kcal).
    const logged = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'lunch',
      name: 'Chicken Bowl',
      calories: 600,
      protein: 50,
      carbs: 65,
      fat: 15,
    });
    expect(logged.rpc.result?.structuredContent).toMatchObject({
      logged_totals: { calories: 600, protein: 50, carbs: 65, fat: 15 },
      day_totals: { calories: 800, protein: 53, carbs: 111, fat: 15 },
      day_remaining: { calories: 1700, protein: 127, carbs: 149, fat: 65 },
      macro_targets: { calories: 2500, protein: 180 },
    });
    expect(logged.rpc.result?.content[0].text).toContain('Day total: 800/2500 kcal');

    const logId = (logged.rpc.result?.structuredContent?.entries as Array<{ id: string }>)[0].id;
    const updated = await callTool(handler, 'update_food_log', { log_id: logId, servings: 1.5 });
    expect(updated.rpc.result?.structuredContent).toMatchObject({
      day_totals: { calories: 1100, protein: 78, carbs: 143.5, fat: 22.5 },
      day_remaining: { calories: 1400, protein: 102, carbs: 116.5, fat: 57.5 },
    });

    const deleted = await callTool(handler, 'delete_food_log', { log_id: logId });
    expect(deleted.rpc.result?.structuredContent).toMatchObject({
      day_totals: { calories: 200, protein: 3, carbs: 46, fat: 0 },
      day_remaining: { calories: 2300, protein: 177, carbs: 214, fat: 80 },
    });
  });

  it('log_food supports inline composed meals with ingredients and optional save_as_meal', async () => {
    const { db, handler } = makeHarness();
    const res = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'breakfast',
      name: 'Yogurt Bowl',
      save_as_meal: true,
      ingredients: [
        { name: 'Greek Yogurt', calories: 150, protein: 17, carbs: 9, fat: 4, servings: 1, serving_size: 170, serving_unit: 'g' },
        { name: 'Granola', calories: 200, protein: 5, carbs: 30, fat: 7, servings: 0.5, serving_size: 50, serving_unit: 'g' },
      ],
    });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(res.rpc.result?.structuredContent).toMatchObject({
      logged_totals: { calories: 250, protein: 19.5, carbs: 24, fat: 7.5 },
      day_totals: { calories: 250, protein: 19.5, carbs: 24, fat: 7.5 },
    });
    expect(res.rpc.result?.structuredContent?.undo_scope).toBe('diary_only');
    expect(res.rpc.result?.content[0].text).toContain('keeps the saved meals');
    expect(db.foods[0].source).toBe('saved_meal');
    expect(decodeMealComposition(db.foods[0].description)?.ingredients).toHaveLength(2);
    expect(db.logs[0].source).toBe('meal_builder');
  });

  it('allows a 15-ingredient composed meal (> 4000 chars) while rejecting plain descriptions > 4000 and compositions > 65536', async () => {
    const { db, handler } = makeHarness();
    const fifteenIngredients = Array.from({ length: 15 }, (_, index) => ({
      name: `Roasted Mediterranean Ingredient #${index + 1} with olive oil and herbs seasoning`,
      calories: 60 + index * 5,
      protein: 4 + (index % 5),
      carbs: 6 + (index % 7),
      fat: 2 + (index % 3),
      servings: 1,
      serving_size: 50,
      serving_unit: 'g',
    }));

    const composedRes = await callTool(handler, 'create_food', {
      name: '15-Ingredient Harvest Bowl',
      ingredients: fifteenIngredients,
    });
    expect(composedRes.rpc.result?.isError).toBeUndefined();
    const saved = db.foods[0];
    expect(saved.description?.startsWith(MEAL_COMPOSITION_PREFIX)).toBe(true);
    expect(saved.description!.length).toBeGreaterThan(4000);
    expect(saved.description!.length).toBeLessThanOrEqual(65_536);
    expect(decodeMealComposition(saved.description)?.ingredients).toHaveLength(15);
    expect(decodeMealCompositionForMcp(saved.description)).toHaveLength(15);

    // Plain descriptions <= 4000 chars pass; > 4000 chars are rejected cleanly.
    const okPlain = await callTool(handler, 'create_food', {
      name: 'Notes at cap',
      calories: 100,
      protein: 10,
      carbs: 10,
      fat: 2,
      description: 'x'.repeat(4000),
    });
    expect(okPlain.rpc.result?.isError).toBeUndefined();

    const tooLongPlain = await callTool(handler, 'create_food', {
      name: 'Notes over cap',
      calories: 100,
      protein: 10,
      carbs: 10,
      fat: 2,
      description: 'x'.repeat(4001),
    });
    expect(tooLongPlain.rpc.result?.isError).toBe(true);
    expect(tooLongPlain.rpc.result?.content?.[0]?.text).toContain('4000');

    // A composed meal flattened past 65,536 chars is rejected before hitting Postgres.
    const parentIngredients = Array.from({ length: 50 }, (_, index) => ({
      name: `Long Ingredient ${index + 1} ${'a'.repeat(250)}`,
      calories: 10,
      protein: 1,
      carbs: 1,
      fat: 0,
      servings: 1,
    }));
    const parentRes = await callTool(handler, 'create_food', {
      name: 'Large Base Mix',
      ingredients: parentIngredients,
    });
    expect(parentRes.rpc.result?.isError).toBeUndefined();
    const parentId = (parentRes.rpc.result?.structuredContent as { food: { id: string } }).food.id;

    const oversizedComposed = await callTool(handler, 'create_food', {
      name: 'Oversized Nested Meal',
      ingredients: Array.from({ length: 4 }, () => ({ food_id: parentId, servings: 1 })),
    });
    expect(oversizedComposed.rpc.result?.isError).toBe(true);
    expect(oversizedComposed.rpc.result?.content?.[0]?.text).toContain('too many ingredient details');
  });

  it('keeps the widened foods_description_size CHECK in sync between migration and schema.sql', () => {
    const migration = readFileSync(
      new URL('../supabase/migrations/20261212222000_widen_composed_meal_description_size.sql', import.meta.url),
      'utf8',
    );
    const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
    for (const sql of [migration, schema]) {
      expect(sql).toContain('DROP CONSTRAINT IF EXISTS foods_description_size');
      expect(sql).toContain("description LIKE 'hyper:meal-composition:v1:%'");
      expect(sql).toContain('char_length(description) <= 65536');
      expect(sql).toContain('char_length(description) <= 4000');
    }
    expect(schema).not.toContain("('foods', 'description', 4000)");
  });

  it('hydrates FatSecret device-only stubs live in get_day_summary without persisting FatSecret data', async () => {
    const stubFoodId = 'f8888888-8888-4888-8888-888888888881';
    const regularFoodId = 'f8888888-8888-4888-8888-888888888882';
    const resolver = vi.fn(async (foodIds: readonly string[]): Promise<Record<string, FatSecretFoodPayload>> => {
      expect(foodIds).toEqual(['4411']);
      return {
        '4411': {
          food_id: '4411',
          food_name: 'Greek Yogurt',
          brand_name: 'Chobani',
          food_type: 'Brand',
          servings: {
            serving: [
              {
                serving_id: '991',
                serving_description: '1 container',
                metric_serving_amount: '150',
                metric_serving_unit: 'g',
                is_default: '1',
                calories: '180',
                protein: '15',
                carbohydrate: '14',
                fat: '7',
              },
            ],
          },
        },
      };
    });

    const { db, handler } = makeHarness({
      macroTargets: new Map([[USER_ID, { user_id: USER_ID, calories: 2800, protein: 190, carbs: 300, fat: 80, source: 'adaptive' }]]),
      foods: [
        {
          id: regularFoodId,
          user_id: USER_ID,
          name: 'Chicken Breast',
          calories: 500,
          protein: 90,
          carbs: 0,
          fat: 12,
          serving_size: 300,
          serving_unit: 'g',
          source: 'manual_entry',
          fdc_id: null,
          description: null,
          created_at: '2026-11-22T12:00:00Z',
        },
        {
          id: stubFoodId,
          user_id: USER_ID,
          name: DEVICE_ONLY_FOOD_NAME,
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          serving_size: 1,
          serving_unit: 'serving',
          source: 'fatsecret',
          external_source: 'fatsecret',
          external_id: '4411:991',
          fdc_id: null,
          description: null,
          created_at: '2026-11-22T15:29:00Z',
        },
      ],
      logs: [
        {
          id: 'c8888888-8888-4888-8888-888888888881',
          user_id: USER_ID,
          date: '2026-11-22',
          logged_at: '2026-11-22T12:00:00Z',
          food_id: regularFoodId,
          servings: 1,
          meal_type: 'lunch',
          group_id: null,
          sort_order: 0,
          source: 'manual',
        },
        {
          id: 'c8888888-8888-4888-8888-888888888882',
          user_id: USER_ID,
          date: '2026-11-22',
          logged_at: '2026-11-22T15:29:00Z',
          food_id: stubFoodId,
          servings: 2.55,
          meal_type: 'lunch',
          group_id: null,
          sort_order: 1,
          source: 'barcode_fatsecret',
        },
      ],
    }, { resolveFatSecretFoods: resolver });

    const res = await callTool(handler, 'get_day_summary', { date: '2026-11-22' });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(resolver).toHaveBeenCalledTimes(1);

    const sc = res.rpc.result?.structuredContent as Record<string, unknown>;
    expect(sc.incomplete).toBeUndefined();
    expect(sc.food_data_attribution).toBe(FATSECRET_ATTRIBUTION);
    expect(sc.totals).toEqual({
      calories: 959, // 500 + 2.55 * 180 = 959
      protein: 128.3, // 90 + 2.55 * 15 = 128.25 -> 128.3
      carbs: 35.7, // 2.55 * 14 = 35.7
      fat: 29.9, // 12 + 2.55 * 7 = 29.85 -> 29.9
    });
    expect(sc.remaining).toEqual({
      calories: 1841,
      protein: 61.7,
      carbs: 264.3,
      fat: 50.1,
    });
    const entries = sc.entries as Array<Record<string, unknown>>;
    expect(entries[1]).toMatchObject({
      food_id: stubFoodId,
      food_name: 'Greek Yogurt · Chobani',
      servings: 2.55,
      serving_size: 150,
      serving_unit: 'g',
      calories: 459,
      protein: 38.3,
      carbs: 35.7,
      fat: 17.8,
    });
    expect(entries[1].device_only_stub).toBeUndefined();
    // Underlying Postgres stub row stays untouched (zero FatSecret server persistence).
    expect(db.foods.find((f) => f.id === stubFoodId)?.name).toBe(DEVICE_ONLY_FOOD_NAME);
    expect(db.foods.find((f) => f.id === stubFoodId)?.calories).toBe(0);
  });

  it('hydrates FatSecret stubs in day_totals and entry responses on log/update/delete while keeping agent_actions free of FatSecret data', async () => {
    const stubFoodId = 'f8888888-8888-4888-8888-888888888883';
    const resolver = vi.fn(async (): Promise<Record<string, FatSecretFoodPayload>> => ({
      '7711': {
        food_id: '7711',
        food_name: 'Protein Bar',
        brand_name: 'Quest',
        food_type: 'Brand',
        servings: {
          serving: [{
            serving_id: '551',
            serving_description: '1 bar',
            metric_serving_amount: '60',
            metric_serving_unit: 'g',
            calories: '200',
            protein: '21',
            carbohydrate: '22',
            fat: '8',
          }],
        },
      },
    }));

    const { db, handler } = makeHarness({
      macroTargets: new Map([[USER_ID, { user_id: USER_ID, calories: 2500, protein: 180, carbs: 260, fat: 80, source: 'adaptive' }]]),
      foods: [{
        id: stubFoodId,
        user_id: USER_ID,
        name: DEVICE_ONLY_FOOD_NAME,
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        serving_size: 1,
        serving_unit: 'serving',
        source: 'fatsecret',
        external_source: 'fatsecret',
        external_id: '7711:551',
        fdc_id: null,
        description: null,
        created_at: '2026-11-22T12:00:00Z',
      }],
    }, { resolveFatSecretFoods: resolver });

    // 1. Logging an existing hydrated FatSecret stub succeeds, returns hydrated macros,
    //    and writes only "Brand food" / 0 kcal to public.agent_actions.
    const logged = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'snack',
      food_id: stubFoodId,
      servings: 1,
    });
    expect(logged.rpc.result?.isError).toBeUndefined();
    expect(logged.rpc.result?.structuredContent).toMatchObject({
      logged_totals: { calories: 200, protein: 21, carbs: 22, fat: 8 },
      day_totals: { calories: 200, protein: 21, carbs: 22, fat: 8 },
      day_remaining: { calories: 2300, protein: 159, carbs: 238, fat: 72 },
      food_data_attribution: FATSECRET_ATTRIBUTION,
    });
    expect(logged.rpc.result?.structuredContent?.day_incomplete).toBeUndefined();
    expect(JSON.stringify(db)).not.toContain('Protein Bar');
    expect(db.foods[0]).toMatchObject({ name: DEVICE_ONLY_FOOD_NAME, calories: 0 });

    const logId = (logged.rpc.result?.structuredContent?.entries as Array<{ id: string }>)[0].id;

    // 2. Updating servings returns hydrated entry & day_totals, keeps agent_actions free of brand name.
    const updated = await callTool(handler, 'update_food_log', { log_id: logId, servings: 2 });
    expect(updated.rpc.result?.structuredContent).toMatchObject({
      entry: { food_name: 'Protein Bar · Quest', calories: 400, servings: 2 },
      day_totals: { calories: 400, protein: 42, carbs: 44, fat: 16 },
    });
    expect(JSON.stringify(db)).not.toContain('Protein Bar');
    expect(db.foods[0]).toMatchObject({ name: DEVICE_ONLY_FOOD_NAME, calories: 0 });

    // 3. Deleting returns hydrated entry & 0 remaining day_totals, keeps agent_actions free of FatSecret data.
    const deleted = await callTool(handler, 'delete_food_log', { log_id: logId });
    expect(deleted.rpc.result?.structuredContent).toMatchObject({
      entry: { food_name: 'Protein Bar · Quest', calories: 400 },
      day_totals: { calories: 0, protein: 0, carbs: 0, fat: 0 },
    });
    expect(JSON.stringify(db)).not.toContain('Protein Bar');
    expect(db.foods[0]).toMatchObject({ name: DEVICE_ONLY_FOOD_NAME, calories: 0 });
  });

  it('degrades gracefully to incomplete/device_only_stub when FatSecret lookup throws or misses a serving', async () => {
    const stubFoodId = 'f8888888-8888-4888-8888-888888888884';
    const throwingResolver = vi.fn(async () => {
      throw new Error('FatSecret timeout');
    });

    const { handler, services } = makeHarness({
      foods: [{
        id: stubFoodId,
        user_id: USER_ID,
        name: DEVICE_ONLY_FOOD_NAME,
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        serving_size: 1,
        serving_unit: 'serving',
        source: 'fatsecret',
        external_source: 'fatsecret',
        external_id: '9999:111',
        fdc_id: null,
        description: null,
        created_at: '2026-11-22T12:00:00Z',
      }],
      logs: [{
        id: 'c8888888-8888-4888-8888-888888888884',
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T12:00:00Z',
        food_id: stubFoodId,
        servings: 1,
        meal_type: 'lunch',
        group_id: null,
        sort_order: 0,
        source: 'barcode_fatsecret',
      }],
    }, { resolveFatSecretFoods: throwingResolver });

    const res = await callTool(handler, 'get_day_summary', { date: '2026-11-22' });
    expect(res.rpc.result?.isError).toBeUndefined();
    expect(res.rpc.result?.structuredContent?.incomplete).toBe(true);
    expect((res.rpc.result?.structuredContent?.entries as Array<{ device_only_stub?: boolean }>)[0]?.device_only_stub).toBe(true);
    expect(services.log).toHaveBeenCalled();
  });

  it('hydrates embedded FatSecret stub ingredients inside composed meals returned by search_foods', async () => {
    const composedId = 'f8888888-8888-4888-8888-888888888885';
    const encoded = `${MEAL_COMPOSITION_PREFIX}${JSON.stringify({
      version: 1,
      ingredients: [
        {
          id: 'ing-1',
          servings: 1,
          food: {
            id: 'fs-stub-1',
            user_id: USER_ID,
            name: DEVICE_ONLY_FOOD_NAME,
            calories: 0,
            protein: 0,
            carbs: 0,
            fat: 0,
            serving_size: 1,
            serving_unit: 'serving',
            source: 'fatsecret',
            fdc_id: null,
            external_source: 'fatsecret',
            external_id: '4411:991',
          },
        },
      ],
    })}`;

    const resolver = vi.fn(async (): Promise<Record<string, FatSecretFoodPayload>> => ({
      '4411': {
        food_id: '4411',
        food_name: 'Greek Yogurt',
        brand_name: 'Chobani',
        food_type: 'Brand',
        servings: {
          serving: [{
            serving_id: '991',
            metric_serving_amount: '150',
            metric_serving_unit: 'g',
            calories: '120',
            protein: '16',
            carbohydrate: '6',
            fat: '3',
          }],
        },
      },
    }));

    const { handler } = makeHarness({
      foods: [{
        id: composedId,
        user_id: USER_ID,
        name: 'Morning Bowl',
        calories: 320,
        protein: 24,
        carbs: 40,
        fat: 8,
        serving_size: 1,
        serving_unit: 'meal',
        source: 'saved_meal',
        fdc_id: null,
        description: encoded,
        created_at: '2026-11-22T08:00:00Z',
      }],
    }, { resolveFatSecretFoods: resolver });

    const res = await callTool(handler, 'search_foods', { query: 'Morning' });
    expect(res.rpc.result?.isError).toBeUndefined();
    const foods = res.rpc.result?.structuredContent?.foods as Array<{ ingredients?: Array<Record<string, unknown>> }>;
    expect(foods[0].ingredients?.[0]).toMatchObject({
      name: 'Greek Yogurt · Chobani',
      calories: 120,
      protein: 16,
      carbs: 6,
      fat: 3,
      serving_size: 150,
      serving_unit: 'g',
    });
    expect(foods[0].ingredients?.[0].device_only_stub).toBeUndefined();
    expect(res.rpc.result?.structuredContent?.food_data_attribution).toBe(FATSECRET_ATTRIBUTION);
  });
});

describe('shared FatSecret live resolver helpers', () => {
  it('parses external IDs and maps exact serving details matching src/lib/fatSecret.ts', () => {
    expect(parseFatSecretExternalId('4411:991')).toEqual({ foodId: '4411', servingId: '991' });
    expect(parseFatSecretExternalId('invalid')).toBeNull();
    expect(parseFatSecretExternalId(null)).toBeNull();

    const mapped = mapFatSecretFoodServing({
      food_id: '4411',
      food_name: 'Nonfat Greek Yogurt',
      brand_name: 'Chobani',
      servings: {
        serving: [
          { serving_id: '100', calories: '59', protein: '10', carbohydrate: '3.6', fat: '0.4', metric_serving_amount: '100', metric_serving_unit: 'g' },
          { serving_id: '991', calories: '120', protein: '16.24', carbohydrate: '6', fat: '3.06', metric_serving_amount: '150', metric_serving_unit: 'g' },
        ],
      },
    }, '991');
    expect(mapped).toEqual({
      name: 'Nonfat Greek Yogurt · Chobani',
      calories: 120,
      protein: 16.2,
      carbs: 6,
      fat: 3.1,
      serving_size: 150,
      serving_unit: 'g',
    });
    expect(mapFatSecretFoodServing({ food_id: '4411', food_name: 'Chobani Yogurt', brand_name: 'Chobani', servings: { serving: [{ serving_id: '1', calories: '90', protein: '12', carbohydrate: '8', fat: '0' }] } }, '1')).toEqual({
      name: 'Chobani Yogurt',
      calories: 90,
      protein: 12,
      carbs: 8,
      fat: 0,
      serving_size: 1,
      serving_unit: 'serving',
    });
  });

  it('reuses only the OAuth token across calls, refreshes on 401, and never caches food payloads', async () => {
    let tokenCalls = 0;
    let foodCalls = 0;
    const send = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('oauth.fatsecret.com')) {
        tokenCalls += 1;
        return new Response(JSON.stringify({ access_token: `tok-${tokenCalls}`, expires_in: 3600 }), { status: 200 });
      }
      foodCalls += 1;
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (foodCalls === 2 && auth === 'Bearer tok-1') {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response(JSON.stringify({
        food: {
          food_id: '4411',
          food_name: 'Greek Yogurt',
          brand_name: 'Chobani',
          servings: { serving: [{ serving_id: '991', calories: String(100 + foodCalls), protein: '15', carbohydrate: '6', fat: '2' }] },
        },
      }), { status: 200 });
    });

    const resolve = createFatSecretFoodResolver({
      getConfig: () => fatSecretConfigFrom((k) => ({
        FATSECRET_ENABLED: '1',
        FATSECRET_CLIENT_ID: 'cid',
        FATSECRET_CLIENT_SECRET: 'csec',
      })[k]),
      send: send as unknown as typeof fetch,
      now: () => 1_000_000,
    });

    const first = await resolve(['4411', '4411']);
    expect(first['4411']?.food_name).toBe('Greek Yogurt');
    expect(tokenCalls).toBe(1);
    expect(foodCalls).toBe(1);

    // Second call fetches fresh from FatSecret (never cached), hits 401 on tok-1, refreshes to tok-2 and succeeds.
    const second = await resolve(['4411']);
    expect(second['4411']?.food_name).toBe('Greek Yogurt');
    expect(tokenCalls).toBe(2);
    expect(foodCalls).toBe(3);

    // Disabled config returns empty without touching the network.
    const disabled = createFatSecretFoodResolver({
      getConfig: () => fatSecretConfigFrom(() => undefined),
      send: send as unknown as typeof fetch,
    });
    expect(await disabled(['4411'])).toEqual({});
    expect(tokenCalls).toBe(2);
  });
});

describe('MCP Edge Function module boundaries & security wiring', () => {
  it('keeps handler/tools/types and _shared/fatsecret free of Deno globals and esm.sh imports', () => {
    for (const rel of ['mcp/handler.ts', 'mcp/tools.ts', 'mcp/input.ts', 'mcp/programs.ts', 'mcp/types.ts', '_shared/fatsecret.ts']) {
      const source = readFileSync(new URL(`../supabase/functions/${rel}`, import.meta.url), 'utf8');
      expect(source).not.toMatch(/\bDeno\./);
      expect(source).not.toContain('https://esm.sh/');
    }
  });

  it('wires index.ts with user-scoped RLS client and restricts service role to approvalRefusal', () => {
    const source = readFileSync(new URL('../supabase/functions/mcp/index.ts', import.meta.url), 'utf8');
    expect(source).toContain('SUPABASE_ANON_KEY');
    expect(source).toContain('Authorization: `Bearer ${token}`');
    expect(source).toContain('approvalRefusal(service, userId');
    expect(source).not.toContain('createUserRepository(service)');
    expect(source).toContain('food:foods(');
    expect(source).not.toContain(".from('agent_actions')");
    for (const routine of ['agent_log_food', 'agent_change_food_log', 'agent_save_food', 'agent_log_weight']) {
      expect(source).toContain(`write('${routine}'`);
    }
  });
});

describe('MCP P1 batching & PostgREST embed optimizations', () => {
  it('batches food reads and saves inline foods together with their diary entries', async () => {
    const f1 = 'f7000000-0000-4000-8000-000000000001';
    const f2 = 'f7000000-0000-4000-8000-000000000002';
    const f3 = 'f7000000-0000-4000-8000-000000000003';
    const { db, repositoryFor, nextId } = createMemoryDb({
      foods: [
        { id: f1, user_id: USER_ID, name: 'Oats', calories: 150, protein: 5, carbs: 27, fat: 3, serving_size: 40, serving_unit: 'g', source: 'custom' },
        { id: f2, user_id: USER_ID, name: 'Whey', calories: 120, protein: 24, carbs: 3, fat: 1, serving_size: 30, serving_unit: 'g', source: 'custom' },
        { id: f3, user_id: USER_ID, name: 'Banana', calories: 105, protein: 1.3, carbs: 27, fat: 0.4, serving_size: 1, serving_unit: 'medium', source: 'usda' },
      ],
    });
    const baseRepo = repositoryFor(USER_ID);
    const spies = {
      getFoodById: vi.fn(baseRepo.getFoodById),
      getFoodsByIds: vi.fn(baseRepo.getFoodsByIds),
      insertFood: vi.fn(baseRepo.insertFood),
      insertNutritionLogs: vi.fn(baseRepo.insertNutritionLogs),
      getNutritionLogsForDate: vi.fn(baseRepo.getNutritionLogsForDate),
    };
    const handler = createMcpHandler({
      resourceUrl: RESOURCE_URL,
      authIssuer: AUTH_ISSUER,
      authenticate: async () => ({ userId: USER_ID, clientId: 'test' }),
      checkApproval: async () => null,
      getAccess: async () => ({ nutrition: 'edit', weight: 'recent_log', workouts: 'off', programs: 'off' }),
      repositoryFor: () => ({ ...baseRepo, ...spies }),
      now: () => FIXED_NOW,
      generateId: nextId,
    });

    // create_food with 3 existing ingredients -> 1 batched getFoodsByIds, 0 getFoodById calls.
    const created = await callTool(handler, 'create_food', {
      name: 'Proats',
      ingredients: [
        { food_id: f1, servings: 1 },
        { food_id: f2, servings: 1 },
        { food_id: f3, servings: 0.5 },
      ],
    });
    expect(created.rpc.result?.isError).toBeUndefined();
    expect(spies.getFoodById).not.toHaveBeenCalled();
    expect(spies.getFoodsByIds).toHaveBeenCalledTimes(1);
    expect(spies.getFoodsByIds).toHaveBeenCalledWith([f1, f2, f3]);

    vi.clearAllMocks();

    // log_food mixing existing items, multiple inline foods, and a composed meal with existing ingredients:
    // 1 batched getFoodsByIds, 1 bulk diary write, 1 getNutritionLogsForDate, 0 getFoodById, 0 single insertFood.
    const logged = await callTool(handler, 'log_food', {
      date: '2026-11-22',
      meal: 'breakfast',
      items: [
        { food_id: f3, servings: 1 },
        { name: 'Coffee', calories: 5, protein: 0, carbs: 1, fat: 0 },
        { name: 'Toast', calories: 110, protein: 4, carbs: 20, fat: 1.5 },
        {
          name: 'Oat Bowl',
          ingredients: [
            { food_id: f1, servings: 1 },
            { food_id: f2, servings: 1 },
          ],
        },
      ],
    });
    expect(logged.rpc.result?.isError).toBeUndefined();
    expect(spies.getFoodById).not.toHaveBeenCalled();
    expect(spies.getFoodsByIds).toHaveBeenCalledTimes(1);
    expect(spies.getFoodsByIds).toHaveBeenCalledWith([f3, f1, f2]);
    expect(spies.insertFood).not.toHaveBeenCalled();
    expect(spies.insertNutritionLogs).toHaveBeenCalledTimes(1);
    const batch = spies.insertNutritionLogs.mock.calls[0][0];
    expect(batch).toHaveLength(4);
    expect(batch.filter(item => item.new_food)).toHaveLength(3);
    expect(spies.getNutritionLogsForDate).toHaveBeenCalledTimes(1);
    expect(db.logs).toHaveLength(4);
    expect(logged.rpc.result?.structuredContent?.day_totals).toEqual({
      calories: 490,
      protein: 34.3,
      carbs: 78,
      fat: 5.9,
    });
  });

  it('uses PostgREST-embedded food rows in get_day_summary, update_food_log, and delete_food_log with zero follow-up food queries', async () => {
    const foodId = 'f8000000-0000-4000-8000-000000000001';
    const logId = 'c8000000-0000-4000-8000-000000000001';
    const foodRow: FoodRow = {
      id: foodId,
      user_id: USER_ID,
      name: 'Skyr',
      calories: 140,
      protein: 17,
      carbs: 9,
      fat: 3,
      serving_size: 170,
      serving_unit: 'g',
      source: 'custom',
    };
    const { repositoryFor, nextId } = createMemoryDb({
      foods: [foodRow],
      logs: [{
        id: logId,
        user_id: USER_ID,
        date: '2026-11-22',
        logged_at: '2026-11-22T09:00:00.000Z',
        food_id: foodId,
        servings: 1,
        meal_type: 'breakfast',
        group_id: null,
        sort_order: 0,
        source: 'manual',
      }],
    });
    const baseRepo = repositoryFor(USER_ID);
    const foodById = new Map<string, FoodRow>([[foodId, foodRow]]);
    const spies = {
      getFoodById: vi.fn(baseRepo.getFoodById),
      getFoodsByIds: vi.fn(baseRepo.getFoodsByIds),
      getNutritionLogsForDate: vi.fn(async (userId: string, date: string) =>
        (await baseRepo.getNutritionLogsForDate(userId, date)).map((log) => ({ ...log, food: foodById.get(log.food_id) ?? null })),
      ),
      getNutritionLogById: vi.fn(async (userId: string, id: string) => {
        const log = await baseRepo.getNutritionLogById(userId, id);
        return log ? { ...log, food: foodById.get(log.food_id) ?? null } : null;
      }),
    };
    const handler = createMcpHandler({
      resourceUrl: RESOURCE_URL,
      authIssuer: AUTH_ISSUER,
      authenticate: async () => ({ userId: USER_ID, clientId: 'test' }),
      checkApproval: async () => null,
      getAccess: async () => ({ nutrition: 'edit', weight: 'recent_log', workouts: 'off', programs: 'off' }),
      repositoryFor: () => ({ ...baseRepo, ...spies }),
      now: () => FIXED_NOW,
      generateId: nextId,
    });

    const summary = await callTool(handler, 'get_day_summary', { date: '2026-11-22' });
    expect(summary.rpc.result?.structuredContent?.totals).toEqual({ calories: 140, protein: 17, carbs: 9, fat: 3 });

    const updated = await callTool(handler, 'update_food_log', { log_id: logId, servings: 2 });
    expect(updated.rpc.result?.structuredContent?.day_totals).toEqual({ calories: 280, protein: 34, carbs: 18, fat: 6 });

    const deleted = await callTool(handler, 'delete_food_log', { log_id: logId });
    expect(deleted.rpc.result?.structuredContent?.day_totals).toEqual({ calories: 0, protein: 0, carbs: 0, fat: 0 });

    // Embedded food eliminated every follow-up foods table query across all 3 tools!
    expect(spies.getFoodsByIds).not.toHaveBeenCalled();
    expect(spies.getFoodById).not.toHaveBeenCalled();
  });
});

describe('Cross-layer parity between MCP domain helpers and src/lib', () => {
  it('matches src/lib/deviceFoods isDeviceFoodStub including FATSECRET_ID validation', () => {
    expect(DEVICE_ONLY_FOOD_NAME).toBe(CLIENT_DEVICE_ONLY_FOOD_NAME);

    const cases: Array<Pick<FoodRow, 'name' | 'source' | 'external_source' | 'external_id'>> = [
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: '12345:67890' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: null, external_id: '1:2' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'custom', external_source: 'fatsecret', external_id: '999:888' },
      // Missing or malformed external_id must NOT be treated as a FatSecret device-only stub
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: null },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: '' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: '12345' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: 'abc:def' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'fatsecret', external_id: `${'1'.repeat(21)}:1` },
      // Real name or non-FatSecret provider
      { name: 'Greek Yogurt', source: 'fatsecret', external_source: 'fatsecret', external_id: '12345:67890' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'usda', external_source: 'usda', external_id: '12345:67890' },
      { name: DEVICE_ONLY_FOOD_NAME, source: 'fatsecret', external_source: 'usda', external_id: '12345:67890' },
    ];

    for (const candidate of cases) {
      expect(isDeviceOnlyFoodStub(candidate), JSON.stringify(candidate)).toBe(isDeviceFoodStub(candidate));
    }
  });

  it('matches src/lib/mealComposition encoding, decoding, and rejection rules', () => {
    expect(MEAL_COMPOSITION_PREFIX).toBe(CLIENT_MEAL_COMPOSITION_PREFIX);

    const plainFood: Food = {
      id: 'f1000000-0000-4000-8000-000000000001',
      user_id: USER_ID,
      name: 'Oats',
      calories: 150,
      protein: 5,
      carbs: 27,
      fat: 3,
      serving_size: 40,
      serving_unit: 'g',
      source: 'custom',
      fdc_id: null,
      serving_label: '1/2 cup',
    };
    const stubFood: Food = {
      id: 'f1000000-0000-4000-8000-000000000002',
      user_id: USER_ID,
      ...deviceFoodStub('4411:5522'),
    };
    const encoded = encodeMealComposition([
      createMealIngredient(plainFood, 1.5, 'ing-1'),
      createMealIngredient(stubFood, 1, 'ing-2'),
    ]);

    const clientDecoded = decodeMealComposition(encoded);
    const mcpDecoded = decodeMealCompositionForMcp(encoded);
    expect(clientDecoded?.ingredients).toHaveLength(2);
    expect(mcpDecoded).toHaveLength(2);
    expect(mcpDecoded?.[0]).toMatchObject({
      food_id: plainFood.id,
      name: 'Oats',
      servings: 1.5,
      calories: 225,
    });
    expect(mcpDecoded?.[1]).toMatchObject({
      food_id: stubFood.id,
      name: DEVICE_ONLY_FOOD_NAME,
      device_only_stub: true,
      calories: 0,
    });

    const malformedPayloads = [
      null,
      undefined,
      'plain text description',
      `${MEAL_COMPOSITION_PREFIX}not-json`,
      `${MEAL_COMPOSITION_PREFIX}${JSON.stringify({ version: 2, ingredients: [] })}`,
      `${MEAL_COMPOSITION_PREFIX}${JSON.stringify({ version: 1, ingredients: [] })}`,
      // Invalid optional field type (external_id must be string <= 500)
      `${MEAL_COMPOSITION_PREFIX}${JSON.stringify({
        version: 1,
        ingredients: [{ id: 'a', servings: 1, food: { ...plainFood, external_id: 12345 } }],
      })}`,
      // Overflowing calories * servings
      `${MEAL_COMPOSITION_PREFIX}${JSON.stringify({
        version: 1,
        ingredients: [{ id: 'a', servings: 1e308, food: { ...plainFood, calories: 1e308 } }],
      })}`,
    ];
    for (const payload of malformedPayloads) {
      expect(decodeMealComposition(payload)).toBeNull();
      expect(decodeMealCompositionForMcp(payload)).toBeNull();
    }
  });

  it('matches src/lib/nutritionGroups titles, legacy meal types, and ordering', () => {
    const groups: NutritionGroup[] = [
      { id: 'g-din', user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'dinner', sort_order: 0, created_at: '2026-11-22T01:00:00Z', updated_at: '2026-11-22T01:00:00Z' },
      { id: 'g-snk1', user_id: USER_ID, date: '2026-11-22', kind: 'snack', label: null, sort_order: 1, created_at: '2026-11-22T02:00:00Z', updated_at: '2026-11-22T02:00:00Z' },
      { id: 'g-brk', user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: 'breakfast', sort_order: 2, created_at: '2026-11-22T03:00:00Z', updated_at: '2026-11-22T03:00:00Z' },
      { id: 'g-meal', user_id: USER_ID, date: '2026-11-22', kind: 'meal', label: null, sort_order: 3, created_at: '2026-11-22T04:00:00Z', updated_at: '2026-11-22T04:00:00Z' },
      { id: 'g-snk2', user_id: USER_ID, date: '2026-11-22', kind: 'snack', label: null, sort_order: 4, created_at: '2026-11-22T05:00:00Z', updated_at: '2026-11-22T05:00:00Z' },
    ];

    const normalizedClient = normalizeNutritionGroupOrder(groups);
    const normalizedMcp = mcpNormalizeGroupOrder(groups);
    expect(normalizedMcp.map((g) => [g.id, g.sort_order])).toEqual(
      normalizedClient.map((g) => [g.id, g.sort_order]),
    );

    for (const group of normalizedClient) {
      expect(mcpGroupTitle(group, normalizedClient)).toBe(nutritionGroupTitle(group, normalizedClient));
      expect(mcpLegacyMealTypeForGroup(group)).toBe(clientLegacyMealTypeForGroup(group));
    }
    expect(mcpLegacyMealTypeForGroup(null)).toBe(clientLegacyMealTypeForGroup(null));

    const singleSnackOnly = [groups[1]];
    expect(mcpGroupTitle(singleSnackOnly[0], singleSnackOnly)).toBe(nutritionGroupTitle(singleSnackOnly[0], singleSnackOnly));
  });

});

describe('Scale migration (RLS InitPlan + composite indexes) and schema.sql sync', () => {
  const migration = readFileSync(
    new URL('../supabase/migrations/20261213000000_rls_initplan_and_scale_indexes.sql', import.meta.url),
    'utf8',
  );
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

  it('keeps all 4 composite/partial scale indexes in sync between migration and schema.sql', () => {
    const indexPatterns = [
      /CREATE INDEX IF NOT EXISTS idx_workouts_user_date\s+ON (?:public\.)?workouts\s*\(user_id,\s*date DESC\);/,
      /CREATE INDEX IF NOT EXISTS idx_workouts_user_open_created_at\s+ON (?:public\.)?workouts\s*\(user_id,\s*created_at DESC\)\s+WHERE NOT completed;/,
      /CREATE INDEX IF NOT EXISTS idx_sets_workout_exercise_completed\s+ON (?:public\.)?sets\s*\(workout_id,\s*exercise_id\)\s+WHERE completed;/,
      /CREATE INDEX IF NOT EXISTS idx_foods_user_created_at\s+ON (?:public\.)?foods\s*\(user_id,\s*created_at DESC\);/,
    ];
    for (const pattern of indexPatterns) {
      expect(migration).toMatch(pattern);
      expect(schema).toMatch(pattern);
    }
  });

  it('wraps every RLS policy auth.uid() call in (SELECT auth.uid()) with idempotent DROP/CREATE pairs', () => {
    const extractPolicies = (sql: string) => [...sql.matchAll(/CREATE POLICY "([^"]+)" ON (?:public\.)?([a-z_]+)[\s\S]*?;/g)];

    const migrationPolicies = extractPolicies(migration);
    const schemaPolicies = extractPolicies(schema);
    expect(migrationPolicies.length).toBeGreaterThanOrEqual(80);
    expect(schemaPolicies.length).toBeGreaterThanOrEqual(90);

    for (const [statement, policyName, tableName] of migrationPolicies) {
      expect(statement, `migration policy ${tableName}.${policyName}`).toContain('(SELECT auth.uid())');
      // Strip (SELECT auth.uid()) and confirm no bare auth.uid() remains.
      expect(statement.replaceAll('(SELECT auth.uid())', ''), `bare auth.uid() in migration ${tableName}.${policyName}`).not.toContain('auth.uid()');
      // Idempotency: every CREATE POLICY in the migration has a matching DROP POLICY IF EXISTS.
      expect(migration).toContain(`DROP POLICY IF EXISTS "${policyName}" ON public.${tableName};`);
    }

    for (const [statement, policyName, tableName] of schemaPolicies) {
      expect(statement.replaceAll('(SELECT auth.uid())', ''), `bare auth.uid() in schema.sql ${tableName}.${policyName}`).not.toContain('auth.uid()');
    }
  });

  it('keeps save_split_snapshot untouched by the scale migration so 20261212040000 OAuth guard stays intact', () => {
    expect(migration).not.toContain('CREATE OR REPLACE FUNCTION public.save_split_snapshot');
  });
});

describe('MCP grant permissions and history', () => {
  const range = { start_date: '2026-11-01', end_date: '2026-11-30' };
  const tools = async (handler: ReturnType<typeof createMcpHandler>) => {
    const response = await handler(mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    return (await response.json()).result.tools.map((tool: McpToolDefinition) => tool.name);
  };

  it('checks the grant on every request, including cached calls and batches, without hidden weight reads or timezone writes', async () => {
    let access: AgentAccess = { nutrition: 'read', weight: 'off', workouts: 'off', programs: 'off' };
    const getAccess = vi.fn(async () => access);
    const { handler, db } = makeHarness({}, { getAccess });
    expect(await tools(handler)).toEqual(['get_day_summary', 'search_foods', 'get_nutrition_summary', 'get_nutrition_profile']);
    expect(getAccess).toHaveBeenCalledWith('valid-token', 'test');
    const summary = await callTool(handler, 'get_day_summary', { timezone: 'Europe/Paris' });
    expect(summary.rpc.result?.structuredContent?.timezone).toBe('Europe/Paris');
    expect(summary.rpc.result?.structuredContent).not.toHaveProperty('recent_weigh_ins');
    expect(db.timezones.size).toBe(0);
    const forbidden = ['create_food', 'log_food', 'delete_food_log', 'update_food', 'update_food_log',
      'log_body_weight', 'get_weight_history', 'get_workout_history', 'update_workout_set',
      'get_programs', 'get_activity_history', 'get_weekly_set_limits', 'search_exercises', 'create_program', 'update_program'];
    const batch = await handler(mcpPost(forbidden.map((name, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name } }))));
    expect((await batch.json()).map((item: { error: { code: number } }) => item.error.code)).toEqual(forbidden.map(() => -32003));
    // Editing logged sets never brings program changes with it, nor does a connection from before they existed.
    for (const programs of ['off', null] as const) {
      access = { nutrition: 'edit', weight: 'edit', workouts: 'edit', programs };
      expect((await tools(handler)).filter((name: string) => /exercises|_program$/.test(name))).toEqual([]);
      for (const name of ['search_exercises', 'create_program', 'update_program']) {
        expect((await callTool(handler, name)).rpc.error?.code, name).toBe(-32003);
      }
    }
    access = { nutrition: 'off', weight: 'recent', workouts: 'read', programs: 'off' };
    expect(await tools(handler)).toEqual([
      'get_weight_history', 'get_workout_history', 'get_programs', 'get_activity_history', 'get_weekly_set_limits',
    ]);
    expect((await callTool(handler, 'get_day_summary')).rpc.error?.code).toBe(-32003);
    expect((await callTool(handler, 'get_nutrition_profile')).rpc.error?.code).toBe(-32003);
    expect((await callTool(handler, 'get_weight_history', range)).rpc.result?.isError).toBe(true);
    expect((await callTool(handler, 'get_weight_history')).rpc.result?.structuredContent?.weigh_ins).toEqual([]);
    expect((await callTool(handler, 'update_workout_set')).rpc.error?.code).toBe(-32003);
    expect(db.agentActions).toEqual([]);
  });

  it('fails closed for revoked grants, unidentified clients and permission service failures', async () => {
    for (const [overrides, status] of [
      [{ getAccess: async () => null }, 401],
      [{ authenticate: async () => USER_ID }, 401],
      [{ getAccess: async () => { throw new Error('offline'); } }, 503],
    ] as const) {
      const { handler, services } = makeHarness({}, overrides);
      expect((await callTool(handler, 'log_body_weight', { weight: 73, unit: 'kg' })).status).toBe(status);
      expect(services.repositoryFor).not.toHaveBeenCalled();
    }
  });

  it('averages complete logged days and distinguishes missing, incomplete and zero days', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    repo.getNutritionDays = vi.fn(async () => [
      { date: '2026-11-01', entries: 2, calories: 2000, protein: 112, carbs: 202, fat: 45, incomplete: false },
      { date: '2026-11-02', entries: 1, calories: 0, protein: 0, carbs: 0, fat: 0, incomplete: false },
      { date: '2026-11-03', entries: 2, calories: 500, protein: 12, carbs: 20, fat: 15, incomplete: true },
    ]);
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    const summary = await callTool(handler, 'get_nutrition_summary', range);
    expect(summary.rpc.result?.structuredContent).toMatchObject({
      logged_days: 3, missing_days: 27, incomplete_days: 1, averages: { calories: 1000, protein: 56, fat: 22.5 },
    });
    expect(repo.getNutritionDays).toHaveBeenCalledWith(range.start_date, range.end_date);
    for (const start_date of ['2026-11-31', '2026-12-01', '2025-11-01', undefined]) {
      expect((await callTool(handler, 'get_nutrition_summary', { ...range, start_date })).rpc.result?.isError).toBe(true);
    }
    expect(repo.getNutritionDays).toHaveBeenCalledTimes(1);
  });

  it('returns local dates, both weight units and paginated history beyond seven readings', async () => {
    const weights: BodyWeightRow[] = Array.from({ length: 102 }, (_, i) => ({
      id: makeUuid(i), user_id: i === 0 ? OTHER_USER_ID : USER_ID, source: 'manual', external_id: String(i),
      measured_at: '2026-12-01T02:00:00Z', kilograms: 80, source_name: 'Agent', source_bundle: 'agent',
    }));
    const { handler } = makeHarness({ weights });
    const args = { ...range, timezone: 'America/Los_Angeles' };
    const result = (await callTool(handler, 'get_weight_history', args)).rpc.result?.structuredContent;
    expect(result?.weigh_ins).toHaveLength(100);
    expect(result?.next_offset).toBe(100);
    const page = await callTool(handler, 'get_weight_history', { ...args, offset: 100 });
    expect(page.rpc.result?.structuredContent).toMatchObject({
      next_offset: null, weigh_ins: [{ date: '2026-11-30', kilograms: 80, pounds: kgToLb(80), id: makeUuid(101) }],
    });
    expect((await callTool(handler, 'get_weight_history', range)).rpc.result?.structuredContent?.weigh_ins).toEqual([]);
    expect((await callTool(handler, 'get_weight_history', { offset: 7 })).rpc.result?.isError).toBe(true);
  });

  it('requires the exact version and only allows explicit changes to weight, reps or RPE', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    const ids = { set_id: makeUuid(1), workout_id: makeUuid(2), version: 'a'.repeat(32) };
    repo.getWorkoutSets = vi.fn(async () => Array.from({ length: 101 }, () => ids));
    const edit = vi.fn<McpRepository['editWorkoutSet']>().mockResolvedValueOnce({ changed: true, reps: 0 }).mockResolvedValue(null);
    repo.editWorkoutSet = edit;
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    const history = (await callTool(handler, 'get_workout_history', range)).rpc.result?.structuredContent;
    expect(history?.sets).toHaveLength(100);
    expect(history?.next_offset).toBe(100);
    for (const invalid of [{}, { reps: 1.1 }, { reps: -1 }, { reps: 9, completed: true }, { rpe: 11 }, { weight_lb: -1 }, { weight_lb: 1.012 }, { version: '', reps: 9 }]) {
      expect((await callTool(handler, 'update_workout_set', { ...ids, ...invalid })).rpc.result?.isError).toBe(true);
    }
    expect(edit).not.toHaveBeenCalled();
    const patch = { reps: 0, weight_lb: 0, rpe: null };
    const corrected = await callTool(handler, 'update_workout_set', { ...ids, ...patch });
    expect(corrected.rpc.result?.structuredContent).toMatchObject({ changed: true, reps: 0 });
    expect(edit).toHaveBeenCalledWith(ids.workout_id, ids.set_id, ids.version, patch);
    const stale = await callTool(handler, 'update_workout_set', { ...ids, ...patch });
    expect(stale.rpc.result?.isError).toBe(true);
  });

  it('tells an assistant connected before these were shared how to get them, and leaves its workout history as it was', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    repo.getWorkoutSets = async () => [{ workout_id: makeUuid(1), set_id: makeUuid(2) }];
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    for (const [name, args] of [['get_programs', {}], ['get_activity_history', range], ['get_weekly_set_limits', {}], ['get_nutrition_profile', {}]] as const) {
      const { result } = (await callTool(handler, name, args)).rpc;
      expect(result?.isError, name).toBe(true);
      expect(result?.content[0].text, name).toContain('You → Connections');
    }
    const history = (await callTool(handler, 'get_workout_history', range)).rpc.result?.structuredContent;
    expect(history?.sets).toHaveLength(1);
    expect(history).not.toHaveProperty('workouts');
  });

  it('reads one program in full, with set ranges and notes as the app shows them', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    const planned = {
      planned_id: makeUuid(4), exercise_id: makeUuid(5), exercise: 'Bench press', muscle_group: 'chest', secondary_muscle_group: 'triceps',
      target_sets: 3, target_reps_min: 8, target_reps_max: 12, superset_group_id: null,
    };
    const programs = [{ id: makeUuid(1), name: 'Upper lower', active: true, days_per_week: 4 }];
    const program = {
      ...programs[0], version: 'a'.repeat(32), description: null,
      days: [{ id: makeUuid(2), name: 'Upper', exercises: [
        { ...planned, notes: serializeSetRangeNotes('Pause at the chest', 2, 3, 4) }, { ...planned, notes: null },
      ] }],
    };
    const read = vi.fn<McpRepository['getPrograms']>().mockResolvedValueOnce({ workout_mode: 'split', programs, program })
      .mockResolvedValue({ workout_mode: 'flexible', programs, program: null });
    repo.getPrograms = read;
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    const plan = (await callTool(handler, 'get_programs')).rpc.result?.structuredContent;
    expect(read).toHaveBeenLastCalledWith(null);
    expect(plan).toMatchObject({ workout_mode: 'split', programs, program: { version: 'a'.repeat(32), name: 'Upper lower', days: [{ name: 'Upper', exercises: [
      { exercise: 'Bench press', target_sets: 3, target_sets_min: 2, target_sets_max: 4, target_reps_min: 8, notes: 'Pause at the chest' },
      { target_sets: 3, target_sets_min: 3, target_sets_max: 3, notes: null },
    ] }] } });

    const flexible = (await callTool(handler, 'get_programs')).rpc.result;
    expect(flexible?.content[0].text).toContain('Flexible mode');
    expect(flexible?.structuredContent).toMatchObject({ programs, program: null });
    expect((await callTool(handler, 'get_programs', { program_id: makeUuid(9) })).rpc.result?.isError).toBe(true);
    expect(read).toHaveBeenLastCalledWith(makeUuid(9));
    expect((await callTool(handler, 'get_programs', { program_id: 'mine' })).rpc.result?.isError).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('pages activities and refuses a range the database would answer with nothing', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    const read = vi.fn(async () => Array.from({ length: 101 }, (_, id) => ({ id, activity_type: 'run', distance_m: 5000 })));
    repo.getActivities = read;
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    const page = (await callTool(handler, 'get_activity_history', { ...range, offset: 100 })).rpc.result?.structuredContent;
    expect(read).toHaveBeenCalledWith(range.start_date, range.end_date, 100);
    expect(page?.activities).toHaveLength(100);
    expect(page?.next_offset).toBe(200);
    for (const invalid of [{}, { start_date: '2025-01-01', end_date: '2026-11-30' }, { ...range, offset: -1 }]) {
      expect((await callTool(handler, 'get_activity_history', invalid)).rpc.result?.isError).toBe(true);
    }
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('adds each workout on the page once, with its notes in plain text', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    const [first, second, bench] = [makeUuid(1), makeUuid(2), makeUuid(3)];
    repo.getWorkoutSets = async () => [first, first, second].map((workout_id) => ({ workout_id, exercise_id: bench }));
    const measured = { completed_at: '2026-11-02T18:00:00Z', strain: 11.2, avg_hr: 128, max_hr: 160, energy_kcal: 400 };
    const read = vi.fn(async () => [
      { workout_id: first, ...measured, notes: serializeWorkoutNotes({ [bench]: 'Pause at the chest' }, 'Slept badly') },
      { workout_id: second, ...measured, strain: null, notes: null },
    ]);
    repo.getWorkoutDetails = read;
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    const history = (await callTool(handler, 'get_workout_history', range)).rpc.result?.structuredContent;
    expect(read).toHaveBeenCalledExactlyOnceWith([first, second]);
    expect(history?.workouts).toEqual([
      { workout_id: first, ...measured, note: 'Slept badly', movement_notes: { [bench]: 'Pause at the chest' } },
      { workout_id: second, ...measured, strain: null, note: null, movement_notes: {} },
    ]);
  });

  it('tells nothing saved apart from nothing shared', async () => {
    const repo = createMemoryDb().repositoryFor(USER_ID);
    repo.getSetLimits = async () => [];
    repo.getFullNutritionProfile = async () => ({ profile: null });
    repo.getActivities = async () => [];
    const { handler } = makeHarness({}, { repositoryFor: () => repo });
    expect((await callTool(handler, 'get_weekly_set_limits')).rpc.result?.structuredContent).toEqual({ limits: [] });
    expect((await callTool(handler, 'get_nutrition_profile')).rpc.result?.structuredContent).toEqual({ profile: null });
    expect((await callTool(handler, 'get_activity_history', range)).rpc.result?.structuredContent).toMatchObject({ activities: [], next_offset: null });
    // No sets, so there is no workout to ask about.
    const details = vi.fn(async () => []);
    repo.getWorkoutDetails = details;
    expect((await callTool(handler, 'get_workout_history', range)).rpc.result?.structuredContent).toMatchObject({ sets: [], workouts: [] });
    expect(details).not.toHaveBeenCalled();
  });
});
