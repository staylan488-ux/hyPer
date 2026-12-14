// A small in-memory trail of auth timing events, for diagnosing stalls like a
// set save stuck behind a token refresh after iOS resumes the app. Kept only in
// memory (never written to SQLite localStorage or sent anywhere).
// Entries carry event names, outcomes and durations only — never tokens,
// emails, user ids or server messages.
import { isLocalDev, isTestRuntime } from '@/lib/env';

export const AUTH_DIAGNOSTICS_LIMIT = 50;

export type AuthDiagnosticEvent =
  | 'refresh:start'
  | 'refresh:end'
  | 'resume'
  | 'resume:end'
  | 'pause'
  | 'recovery:end'
  | 'keychain:timeout'
  | 'keychain:error'
  | 'set-save:timeout'
  | 'set-save:error';

export interface AuthDiagnostic {
  at: string;
  event: AuthDiagnosticEvent;
  outcome?: string;
  durationMs?: number;
  detail?: string;
}

let entries: AuthDiagnostic[] = [];

export function recordAuthDiagnostic(
  event: AuthDiagnosticEvent,
  fields: Omit<AuthDiagnostic, 'at' | 'event'> = {},
): void {
  try {
    const entry: AuthDiagnostic = { at: new Date().toISOString(), event, ...fields };
    entries.push(entry);
    if (entries.length > AUTH_DIAGNOSTICS_LIMIT) entries.splice(0, entries.length - AUTH_DIAGNOSTICS_LIMIT);
    if (isLocalDev() && !isTestRuntime()) console.info('[auth]', event, fields);
  } catch {
    // Diagnostics must never affect the app.
  }
}

export function readAuthDiagnostics(): AuthDiagnostic[] {
  return [...entries];
}

export function clearAuthDiagnostics(): void {
  entries = [];
}

// A short, PII-free label for a failure: the error's class name or status.
export function describeAuthError(error: unknown): string {
  if (error && typeof error === 'object') {
    const { name, status } = error as { name?: unknown; status?: unknown };
    if (typeof status === 'number') return `${typeof name === 'string' ? name : 'Error'}:${status}`;
    if (typeof name === 'string') return name;
  }
  return 'unknown';
}

function isRefreshRequest(input: RequestInfo | URL): boolean {
  try {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return url.pathname.endsWith('/auth/v1/token') && url.searchParams.get('grant_type') === 'refresh_token';
  } catch {
    return false;
  }
}

// Wraps the Supabase client's fetch to time every token refresh, including the
// SDK's own background ticks, without touching request or response.
export function withRefreshDiagnostics(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (!isRefreshRequest(input)) return fetchImpl(input, init);
    const startedAt = Date.now();
    recordAuthDiagnostic('refresh:start');
    try {
      const response = await fetchImpl(input, init);
      recordAuthDiagnostic('refresh:end', {
        outcome: response.ok ? 'ok' : `http:${response.status}`,
        durationMs: Date.now() - startedAt,
      });
      return response;
    } catch (error) {
      recordAuthDiagnostic('refresh:end', { outcome: describeAuthError(error), durationMs: Date.now() - startedAt });
      throw error;
    }
  };
}
