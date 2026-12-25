// Shared HTTP helpers for Edge Functions: CORS headers, JSON responses,
// and Bearer / authenticated-user extraction. Kept free of Deno and esm.sh
// imports so Vitest can import handlers and helpers directly.

export const DEFAULT_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
} as const;

export const POST_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
} as const;

/** Default CORS headers shared by GET/POST Edge Functions. */
export const corsHeaders = DEFAULT_CORS_HEADERS;

export interface JsonResponseOptions {
  headers?: Record<string, string>;
  cors?: Record<string, string> | false;
  noStore?: boolean;
}

export function jsonResponse(
  body: unknown,
  status = 200,
  options?: JsonResponseOptions,
): Response {
  const baseCors = options?.cors === false ? {} : (options?.cors ?? corsHeaders);
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...baseCors,
      'Content-Type': 'application/json',
      ...(options?.noStore ? { 'Cache-Control': 'no-store' } : {}),
      ...(options?.headers ?? {}),
    },
  });
}

export function optionsResponse(headers: Record<string, string> = corsHeaders): Response {
  return new Response('ok', { headers });
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * True for a token issued to a connected AI assistant instead of the app.
 * Supabase puts client_id on every token from its OAuth server and on no
 * other; the database policies tell the two apart the same way. A token whose
 * claims cannot be read counts as an assistant's.
 *
 * This does not check the signature, so it only ever refuses. getUser must
 * still accept the same token.
 */
export function isAssistantToken(token: string): boolean {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).client_id != null;
  } catch {
    return true;
  }
}

interface GetUserResult<User> {
  data: { user: User | null };
  error: unknown;
}

/**
 * The person whose app sent this token, or null. The functions that act with
 * the service role skip the database's limits on assistants, so they must use
 * this and never getUser alone, which accepts an assistant's token. Assistants
 * go through the mcp function, which applies the access the person chose.
 */
export async function getAppUser<User>(
  auth: { getUser(token: string): Promise<GetUserResult<User>> },
  token: string,
): Promise<User | null> {
  if (isAssistantToken(token)) return null;
  const { data, error } = await auth.getUser(token);
  return error ? null : data.user;
}

/**
 * The id of the person whose app sent this request, or null, using the
 * caller's user-scoped Supabase client factory. Refuses connected assistants.
 */
export async function requireRequestUser(
  request: Request,
  createAuthedClient: (authHeader: string) => { auth: { getUser(token: string): Promise<GetUserResult<{ id: string }>> } },
): Promise<string | null> {
  const token = extractBearerToken(request);
  if (!token) return null;
  return (await getAppUser(createAuthedClient(`Bearer ${token}`).auth, token))?.id ?? null;
}
