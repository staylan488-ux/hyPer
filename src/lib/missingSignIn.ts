// The one database call the app makes with nobody signed in (native/src/lib/appConfig.ts).
const PUBLIC_PATHS = new Set(['/rest/v1/rpc/app_public_config']);

/**
 * Whether a database request is about to leave without the person's sign-in.
 *
 * When supabase-js can't refresh an expired sign-in it signs the request with
 * the app's public key instead. The database then answers a read with no rows
 * and no error, which would show (and be kept on the phone) as an empty
 * account. The app's fetch (timedFetch) fails such a request like a lost
 * connection, so what is on screen stays and saves are tried again.
 */
export function lacksSignIn(input: RequestInfo | URL, init?: RequestInit): boolean {
  try {
    const { pathname } = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!pathname.startsWith('/rest/v1/') || PUBLIC_PATHS.has(pathname)) return false;
    const headers = new Headers(init?.headers);
    const key = headers.get('apikey');
    return key !== null && headers.get('Authorization') === `Bearer ${key}`;
  } catch {
    return false;
  }
}
