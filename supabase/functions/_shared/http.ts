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

interface AuthGetUserClient {
  auth: {
    getUser(): Promise<{ data: { user: { id: string } | null }; error: unknown }>;
  };
}

/**
 * Extracts the signed-in user id from the request's Authorization header using
 * the caller's user-scoped Supabase client factory.
 */
export async function requireRequestUser(
  request: Request,
  createAuthedClient: (authHeader: string) => AuthGetUserClient,
): Promise<string | null> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return null;
  const { data, error } = await createAuthedClient(authHeader).auth.getUser();
  if (error || !data.user) return null;
  return data.user.id;
}
