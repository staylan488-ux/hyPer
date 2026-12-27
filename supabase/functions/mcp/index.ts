// hyPer Remote MCP Server Edge Function.
// Deployed with verify_jwt = false (see supabase/config.toml) so RFC 9728 OAuth
// Protected Resource Metadata discovery and 401 WWW-Authenticate challenges work,
// and Bearer tokens are validated in-code via getClaims.
//
// Security invariant:
// - The service-role client is used ONLY for approvalRefusal (approved_users has
//   no client grants).
// - All user authentication and table reads/writes run through a user-scoped
//   client created with SUPABASE_ANON_KEY + Authorization: Bearer <token>, so
//   Postgres RLS enforces tenant isolation automatically.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.115.0';
import { changeFoodListing, saveFoodVersions } from '../_shared/foodVersions.ts';
import { approvalRefusal } from '../_shared/approval.ts';
import { createFatSecretFoodResolver, fatSecretConfigFrom } from '../_shared/fatsecret.ts';
import {
  MCP_CORS_HEADERS,
  createMcpHandler,
  type AgentAccess,
  type BodyWeightRow,
  type FoodPatch,
  type FoodRow,
  type MacroTargetRow,
  type McpRepository,
  type NewAgentActionInsert,
  type NewBodyWeightInsert,
  type NewFoodInsert,
  type NewNutritionGroupInsert,
  type NewNutritionLogInsert,
  type NutritionGroupRow,
  type NutritionLogPatch,
  type NutritionLogRow,
  type NutritionProfileRow,
} from './handler.ts';

const FETCH_TIMEOUT_MS = 15_000;
const FOOD_ID_CHUNK_SIZE = 200;
const FOOD_SELECT = 'id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, source, fdc_id, external_source, external_id, description, created_at';
const NUTRITION_LOG_SELECT = 'id, user_id, date, logged_at, food_id, servings, meal_type, group_id, sort_order, source, created_at';
const NUTRITION_LOG_WITH_FOOD_SELECT = `${NUTRITION_LOG_SELECT}, food:foods(${FOOD_SELECT})`;

// Track per-isolate whether PostgREST has the nutrition_logs -> foods FK in its
// schema cache; falls back cleanly on PGRST200 without failing requests.
let embedFoodSupported = true;

function isMissingRelationshipError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'PGRST200');
}

function normalizeLogRow(raw: Record<string, unknown>): NutritionLogRow {
  if (!('food' in raw)) return raw as unknown as NutritionLogRow;
  const embedded = raw.food;
  const food = Array.isArray(embedded)
    ? ((embedded[0] as FoodRow | undefined) ?? null)
    : ((embedded as FoodRow | null | undefined) ?? null);
  return { ...(raw as unknown as NutritionLogRow), food };
}

// Reuses only the OAuth2 bearer token per Edge Function isolate; food payloads
// are fetched live per request and never cached or stored server-side.
const resolveFatSecretFoods = createFatSecretFoodResolver({
  getConfig: () => fatSecretConfigFrom((name) => Deno.env.get(name)),
  log: (message, error) => console.error(`mcp: ${message}`, error instanceof Error ? error.message : error ?? ''),
});

function timedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

function createUserRepository(client: SupabaseClient): McpRepository {
  // One repository per tool call. Never cache permissions or preferences across requests.
  const getPreferences = async () => {
    const { data, error } = await client.rpc('agent_preferences');
    if (error) throw error;
    return data as { timezone: string | null; nutrition: Omit<NutritionProfileRow, 'user_id'> | null } | null;
  };
  let preferences: ReturnType<typeof getPreferences> | undefined;

  return {
    async getMacroTargets(userId: string): Promise<MacroTargetRow | null> {
      const { data, error } = await client
        .from('macro_targets')
        .select('id, user_id, calories, protein, carbs, fat, source')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw error;
      return (data as MacroTargetRow | null) ?? null;
    },

    async getNutritionProfile(userId: string): Promise<NutritionProfileRow | null> {
      const profile = await (preferences ??= getPreferences());
      return profile?.nutrition ? { ...profile.nutrition, user_id: userId } : null;
    },

    async getNutritionGroupsForDate(userId: string, date: string): Promise<NutritionGroupRow[]> {
      const { data, error } = await client
        .from('nutrition_groups')
        .select('id, user_id, date, kind, label, sort_order, created_at, updated_at')
        .eq('user_id', userId)
        .eq('date', date)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
      if (error) throw error;
      return (data ?? []) as NutritionGroupRow[];
    },

    async getNutritionLogsForDate(userId: string, date: string): Promise<NutritionLogRow[]> {
      if (embedFoodSupported) {
        const { data, error } = await client
          .from('nutrition_logs')
          .select(NUTRITION_LOG_WITH_FOOD_SELECT)
          .eq('user_id', userId)
          .eq('date', date)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });
        if (!error) return ((data ?? []) as Array<Record<string, unknown>>).map(normalizeLogRow);
        if (!isMissingRelationshipError(error)) throw error;
        embedFoodSupported = false;
      }
      const { data, error } = await client
        .from('nutrition_logs')
        .select(NUTRITION_LOG_SELECT)
        .eq('user_id', userId)
        .eq('date', date)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
      if (error) throw error;
      return (data ?? []) as NutritionLogRow[];
    },

    async getNutritionLogById(userId: string, logId: string): Promise<NutritionLogRow | null> {
      if (embedFoodSupported) {
        const { data, error } = await client
          .from('nutrition_logs')
          .select(NUTRITION_LOG_WITH_FOOD_SELECT)
          .eq('id', logId)
          .eq('user_id', userId)
          .maybeSingle();
        if (!error) return data ? normalizeLogRow(data as Record<string, unknown>) : null;
        if (!isMissingRelationshipError(error)) throw error;
        embedFoodSupported = false;
      }
      const { data, error } = await client
        .from('nutrition_logs')
        .select(NUTRITION_LOG_SELECT)
        .eq('id', logId)
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw error;
      return (data as NutritionLogRow | null) ?? null;
    },

    async getFoodsByIds(ids: string[]): Promise<FoodRow[]> {
      const unique = [...new Set(ids.filter(Boolean))];
      if (unique.length === 0) return [];
      const pages = await Promise.all(
        chunkIds(unique, FOOD_ID_CHUNK_SIZE).map((part) =>
          client
            .from('foods')
            .select(FOOD_SELECT)
            .in('id', part),
        ),
      );
      const rows: FoodRow[] = [];
      for (const page of pages) {
        if (page.error) throw page.error;
        if (page.data) rows.push(...(page.data as FoodRow[]));
      }
      return rows;
    },

    async getFoodById(foodId: string): Promise<FoodRow | null> {
      const { data, error } = await client
        .from('foods')
        .select(FOOD_SELECT)
        .eq('id', foodId)
        .maybeSingle();
      if (error) throw error;
      return (data as FoodRow | null) ?? null;
    },

    async searchUserFoods(userId: string, query: string | null, limit: number): Promise<FoodRow[]> {
      let builder = client
        .from('foods')
        .select(FOOD_SELECT)
        .eq('user_id', userId);
      if (query) {
        builder = builder.ilike('name', `%${escapeIlikePattern(query)}%`);
      }
      const { data, error } = await builder
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as FoodRow[];
    },

    async insertFood(food: NewFoodInsert): Promise<FoodRow> {
      const { data, error } = await client
        .from('foods')
        .insert(food)
        .select(FOOD_SELECT)
        .single();
      if (error || !data) throw error ?? new Error('Could not insert food');
      return data as FoodRow;
    },

    async saveFoodVersions(previous, replacement) {
      return saveFoodVersions<FoodRow>({
        read: (id) => this.getFoodById(id),
        changeListing: (expected, listing) => changeFoodListing(client.from('foods').update(listing), expected),
        async insert(row) {
          const { error } = await client.from('foods').insert(row);
          if (error) throw error;
        },
      }, previous, replacement);
    },

    async insertFoods(foods: NewFoodInsert[]): Promise<FoodRow[]> {
      if (foods.length === 0) return [];
      const { data, error } = await client
        .from('foods')
        .insert(foods)
        .select(FOOD_SELECT);
      if (error || !data) throw error ?? new Error('Could not insert foods');
      return data as FoodRow[];
    },

    async updateFood(userId: string, expected: FoodRow, patch: FoodPatch): Promise<FoodRow | null> {
      let query = client.from('foods').update(patch).eq('id', expected.id).eq('user_id', userId);
      for (const field of ['source', 'external_source', 'external_id', 'calories', 'protein', 'carbs', 'fat',
        'name', 'serving_size', 'serving_unit'] as const) {
        const value = expected[field];
        query = value == null ? query.is(field, null) : query.eq(field, value);
      }
      const { data, error } = await query.select(FOOD_SELECT).maybeSingle();
      if (error) throw error;
      return (data as FoodRow | null) ?? null;
    },

    async insertNutritionGroup(group: NewNutritionGroupInsert): Promise<NutritionGroupRow> {
      const { data, error } = await client
        .from('nutrition_groups')
        .insert(group)
        .select('id, user_id, date, kind, label, sort_order, created_at, updated_at')
        .single();
      if (error || !data) throw error ?? new Error('Could not insert nutrition group');
      return data as NutritionGroupRow;
    },

    async updateNutritionGroupSortOrder(userId: string, groupId: string, sortOrder: number): Promise<void> {
      const { error } = await client
        .from('nutrition_groups')
        .update({ sort_order: sortOrder })
        .eq('id', groupId)
        .eq('user_id', userId);
      if (error) throw error;
    },

    async insertNutritionLogs(logs: NewNutritionLogInsert[]): Promise<NutritionLogRow[]> {
      const { data, error } = await client
        .from('nutrition_logs')
        .insert(logs)
        .select('id, user_id, date, logged_at, food_id, servings, meal_type, group_id, sort_order, source, created_at');
      if (error || !data) throw error ?? new Error('Could not insert nutrition logs');
      return data as NutritionLogRow[];
    },

    async updateNutritionLog(userId: string, logId: string, patch: NutritionLogPatch): Promise<NutritionLogRow | null> {
      const { data, error } = await client
        .from('nutrition_logs')
        .update(patch)
        .eq('id', logId)
        .eq('user_id', userId)
        .select('id, user_id, date, logged_at, food_id, servings, meal_type, group_id, sort_order, source, created_at')
        .maybeSingle();
      if (error) throw error;
      return (data as NutritionLogRow | null) ?? null;
    },

    async deleteNutritionLog(userId: string, logId: string): Promise<boolean> {
      const { data, error } = await client
        .from('nutrition_logs')
        .delete()
        .eq('id', logId)
        .eq('user_id', userId)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      return Boolean(data);
    },

    async getNutritionDays(start, end) {
      const { data, error } = await client.rpc('agent_nutrition_days', { p_start: start, p_end: end });
      if (error) throw error;
      return data;
    },

    async getWorkoutSets(start, end, offset) {
      const { data, error } = await client.rpc('agent_workout_sets', { p_start: start, p_end: end, p_offset: offset });
      if (error) throw error;
      return data;
    },

    async getWorkoutDetails(workoutIds) {
      const { data, error } = await client.rpc('agent_workout_details', { p_workouts: workoutIds });
      if (error) throw error;
      return data;
    },

    async getPrograms(programId) {
      const { data, error } = await client.rpc('agent_programs', { p_program: programId });
      if (error) throw error;
      return data;
    },

    async searchExercises(query, muscle, offset) {
      const { data, error } = await client.rpc('agent_exercises', { p_query: query, p_muscle: muscle, p_offset: offset });
      if (error) throw error;
      return data;
    },

    async saveProgram(base, draft) {
      const { data, error } = await client.rpc('agent_save_program', {
        p_program: base?.id ?? null, p_version: base?.version ?? null,
        p_name: draft.name, p_description: draft.description, p_days: draft.days,
      });
      if (error) throw error;
      return data;
    },

    async getActivities(start, end, offset) {
      const { data, error } = await client.rpc('agent_activities', { p_start: start, p_end: end, p_offset: offset });
      if (error) throw error;
      return data;
    },

    async getSetLimits() {
      const { data, error } = await client.rpc('agent_set_limits');
      if (error) throw error;
      return data;
    },

    async getFullNutritionProfile() {
      const { data, error } = await client.rpc('agent_nutrition_profile');
      if (error) throw error;
      return data;
    },

    async editWorkoutSet(workoutId, setId, version, patch) {
      const { data, error } = await client.rpc('agent_edit_set', {
        p_workout: workoutId, p_set: setId, p_version: version, p_patch: patch,
      });
      if (error) throw error;
      return data;
    },

    async getWeightHistory(start, end, timezone, offset) {
      const { data, error } = await client.rpc('agent_weights', {
        p_start: start, p_end: end, p_timezone: timezone, p_offset: offset,
      });
      if (error) throw error;
      return data;
    },

    async insertBodyWeight(row: NewBodyWeightInsert): Promise<BodyWeightRow> {
      // The ID is generated in the tool. No SELECT grant on the full history is necessary.
      const { error } = await client.from('body_weight_measurements').insert(row);
      if (error) throw error;
      return row;
    },

    async insertAgentAction(action: NewAgentActionInsert) {
      const id = crypto.randomUUID();
      const { error } = await client.from('agent_actions').insert({ ...action, id });
      if (error) throw error;
      return { id };
    },

    async getUserTimezone() {
      const profile = await (preferences ??= getPreferences());
      return profile?.timezone ?? null;
    },

    async updateUserTimezone(_userId, timezone) {
      const { error } = await client.rpc('agent_save_timezone', { p_timezone: timezone });
      if (error) throw error;
    },
  };
}

Deno.serve(async (request: Request) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();

  if (!supabaseUrl || !anonKey || !serviceKey) {
    return new Response(JSON.stringify({ error: 'hyPer MCP is not configured.' }), {
      status: 503,
      headers: { ...MCP_CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  const baseUrl = supabaseUrl.replace(/\/+$/, '');
  const resourceUrl = Deno.env.get('MCP_RESOURCE_URL')?.trim() || `${baseUrl}/functions/v1/mcp`;
  const authIssuer = Deno.env.get('MCP_AUTH_ISSUER')?.trim() || `${baseUrl}/auth/v1`;
  // Pre-cutover projects without public.approved_users (docs/handoffs/current.md)
  // can opt out explicitly via MCP_APPROVAL_GATE=off; default stays fail-closed.
  const skipApprovalGate = Deno.env.get('MCP_APPROVAL_GATE') === 'off';

  // Service-role client is used ONLY for the approved_users lookup.
  const service = createClient(baseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: timedFetch },
  });

  // Cache the user-scoped client for the lifetime of this single HTTP request.
  const userClients = new Map<string, SupabaseClient>();
  const getUserClient = (token: string): SupabaseClient => {
    let existing = userClients.get(token);
    if (!existing) {
      existing = createClient(baseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: { Authorization: `Bearer ${token}` },
          fetch: timedFetch,
        },
      });
      userClients.set(token, existing);
    }
    return existing;
  };

  const handler = createMcpHandler({
    resourceUrl,
    authIssuer,
    async authenticate(token: string) {
      const client = getUserClient(token);
      // Verify OAuth 2.1 asymmetric JWTs locally via JWKS (and fall back to
      // getUser for symmetric tokens). Only accept authenticated user tokens.
      const { data, error } = await client.auth.getClaims(token);
      if (error) {
        const status = (error as { status?: number }).status;
        if (status !== undefined && status >= 500) throw error;
        return null;
      }
      const claims = data?.claims as { sub?: unknown; role?: unknown; client_id?: unknown } | undefined;
      if (claims?.role !== 'authenticated' || typeof claims.sub !== 'string' || !claims.sub.trim()) {
        return null;
      }
      const clientId = typeof claims.client_id === 'string' && claims.client_id.trim()
        ? claims.client_id.trim()
        : null;
      return { userId: claims.sub, clientId };
    },
    checkApproval(userId: string) {
      if (skipApprovalGate) return Promise.resolve(null);
      return approvalRefusal(service, userId, 'hyPer MCP is temporarily unavailable.');
    },
    async getAccess(token, clientId) {
      const { data, error } = await getUserClient(token).rpc('agent_grants').eq('client_id', clientId).maybeSingle<AgentAccess>();
      if (error) throw error;
      return data;
    },
    repositoryFor(_userId: string, token: string) {
      return createUserRepository(getUserClient(token));
    },
    resolveFatSecretFoods,
    log: (message, error) => console.error(message, error instanceof Error ? error.message : error ?? ''),
  });

  return handler(request);
});
