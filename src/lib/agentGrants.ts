// Connected AI agents (OAuth 2.1 grants for hyPer's remote MCP server).
// Pure formatting and Supabase Auth OAuth grant helpers shared across native and tests.
import { format } from 'date-fns';

import type { AgentAccess } from '../../supabase/functions/mcp/types';
import { supabase } from '@/lib/supabase';

export type { AgentAccess };

/** The remote MCP endpoint users paste into Claude, ChatGPT or another MCP app. */
export const MCP_SERVER_URL = 'https://mcp.thehyper.app';
export const MCP_SERVER_HOST = 'mcp.thehyper.app';

/** Public instructions only. The static page's selectable copy is checked against this in tests. */
export const MCP_SETUP_PROMPT = `Connect this assistant to hyPer at ${MCP_SERVER_URL} using remote MCP (Streamable HTTP) and OAuth 2.1 with dynamic client registration.

Check for this URL first, including inherited connectors. Reuse an existing connection. If missing, add it to your own user settings only. Leave project files, other servers and approval settings alone. Never overwrite an existing entry.

Use your built-in setup or the matching command for this client only.
Claude Code — claude mcp add --transport http --scope user hyper ${MCP_SERVER_URL}
Codex — codex mcp add hyper --url ${MCP_SERVER_URL}
Antigravity — agy mcp add --type http hyper ${MCP_SERVER_URL}

Start OAuth if needed and let me sign in and approve access in the browser. Never ask for passwords, tokens or codes in chat.

Verify the authenticated hyPer tool list without reading or changing my data. Look for any enabled tool such as get_day_summary, get_weight_history or get_workout_history. Only report success after verification. If you need a restart or cannot configure yourself, tell me the shortest next step for this app.`;

export interface AgentGrant {
  clientId: string;
  name: string;
  host: string | null;
  grantedAt: string;
  access?: AgentAccess;
}

export interface OAuthGrantLike {
  client?: {
    id?: string | null;
    name?: string | null;
    uri?: string | null;
  } | null;
  granted_at?: string | null;
}

type OAuthClientLike = {
  rpc?: (name: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  auth?: {
    oauth?: {
      listGrants?: () => Promise<{ data: OAuthGrantLike[] | null; error: unknown }>;
      revokeGrant?: (options: { clientId: string }) => Promise<{ data: unknown; error: unknown }>;
    };
  };
};

/** Clean host from a client URI (e.g. "https://www.claude.ai/..." -> "claude.ai"), or null. */
export function agentHost(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    const parsed = new URL(uri.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.host.replace(/^www\./i, '').trim();
    return host || null;
  } catch {
    return null;
  }
}

/** Normalizes a raw Supabase OAuth grant into the shape Connections displays. */
export function normalizeAgentGrant(raw: OAuthGrantLike | null | undefined): AgentGrant | null {
  const clientId = raw?.client?.id?.trim() ?? '';
  if (!clientId) return null;
  const host = agentHost(raw?.client?.uri);
  const name = raw?.client?.name?.trim() || host || 'Connected agent';
  const grantedAt = typeof raw?.granted_at === 'string' ? raw.granted_at : '';
  return { clientId, name, host, grantedAt };
}

function grantTimeMs(grantedAt: string): number {
  const parsed = Date.parse(grantedAt);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

/** Deduplicates by clientId (newest wins) and sorts newest-connected first, then by name. */
export function sortAgentGrants(grants: readonly AgentGrant[]): AgentGrant[] {
  const byId = new Map<string, AgentGrant>();
  for (const grant of grants) {
    const existing = byId.get(grant.clientId);
    if (!existing || grantTimeMs(grant.grantedAt) > grantTimeMs(existing.grantedAt)) {
      byId.set(grant.clientId, grant);
    }
  }
  return [...byId.values()].sort((a, b) => {
    const timeDiff = grantTimeMs(b.grantedAt) - grantTimeMs(a.grantedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.name.localeCompare(b.name);
  });
}

/**
 * "Connected today", "Connected Nov 23", or "Connected Nov 23, 2025" before this year.
 * Takes `todayKey` ('yyyy-MM-dd') so React Compiler memoization stays accurate past midnight.
 */
export function agentConnectedLabel(grantedAt: string, todayKey: string): string {
  const date = new Date(grantedAt);
  if (!Number.isFinite(date.getTime())) return 'Connected';
  const day = format(date, 'yyyy-MM-dd');
  if (day === todayKey) return 'Connected today';
  return `Connected ${format(date, day.slice(0, 4) === todayKey.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy')}`;
}

/** Quiet subtitle for a connected agent row, keeping the date intact if the host truncates. */
export function agentDetail(
  grant: Pick<AgentGrant, 'name' | 'host' | 'grantedAt'>,
  todayKey: string,
): string | readonly [string, string] {
  const connected = agentConnectedLabel(grant.grantedAt, todayKey);
  if (grant.host && grant.host.toLowerCase() !== grant.name.trim().toLowerCase()) {
    return [grant.host, connected] as const;
  }
  return connected;
}

/** Quiet summary value for You's Connections row (undefined when nothing is connected). */
export function connectionsSummaryLabel({
  whoop,
  health,
  agents,
}: {
  whoop: boolean;
  health: boolean;
  agents: readonly AgentGrant[] | null;
}): string | undefined {
  const agentPart = !agents || agents.length === 0
    ? null
    : agents.length === 1
      ? agents[0].name
      : `${agents.length} agents`;
  const parts = [agentPart, whoop ? 'WHOOP' : null, health ? 'Health' : null].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/** Lists every OAuth agent grant authorized by the signed-in user, newest first. */
export async function listAgentGrants(
  client: OAuthClientLike = supabase as unknown as OAuthClientLike,
): Promise<AgentGrant[]> {
  const oauth = client.auth?.oauth;
  if (typeof oauth?.listGrants !== 'function') return [];
  const { data, error } = await oauth.listGrants();
  if (error) throw error;
  const normalized = (data ?? [])
    .map((grant) => normalizeAgentGrant(grant))
    .filter((grant): grant is AgentGrant => grant !== null);
  const grants = sortAgentGrants(normalized);
  if (!grants.length || !client.rpc) return grants;
  // Keep disconnect available even if the permissions service is offline.
  try {
    let { data, error } = await client.rpc('agent_grants');
    // A database from before program changes.
    if ((error as { code?: string } | null)?.code === 'PGRST202') ({ data, error } = await client.rpc('agent_access'));
    if (error || !Array.isArray(data)) return grants;
    return grants.map((grant) => {
      const row = data.find((item) => item.client_id === grant.clientId);
      if (!row) return grant;
      const { nutrition, weight, workouts, programs = null } = row;
      return { ...grant, grantedAt: row.granted_at, access: { nutrition, weight, workouts, programs } };
    });
  } catch {
    return grants;
  }
}

export async function setAgentAccess(userId: string, grant: AgentGrant, access: AgentAccess,
  client: OAuthClientLike = supabase as unknown as OAuthClientLike,
): Promise<void> {
  if (!client.rpc || !grant.access) throw new Error('Refresh Connections first.');
  const { error } = await client.rpc('set_agent_access', {
    p_user_id: userId, p_client_id: grant.clientId, p_granted_at: grant.grantedAt,
    p_nutrition: access.nutrition, p_weight: access.weight, p_workouts: access.workouts,
    ...(access.programs ? { p_programs: access.programs } : {}),
  });
  if (error) throw error;
}

/** Revokes a connected OAuth agent's grant and active sessions. */
export async function revokeAgentGrant(
  clientId: string,
  client: OAuthClientLike = supabase as unknown as OAuthClientLike,
): Promise<void> {
  const oauth = client.auth?.oauth;
  if (typeof oauth?.revokeGrant !== 'function') {
    throw new Error('Could not disconnect this agent right now.');
  }
  const { error } = await oauth.revokeGrant({ clientId });
  if (error) throw error;
}
