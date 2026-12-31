// Signed state identifies the start request. The caller must also store and
// consume its nonce and authenticate the app completing the link.

export { corsHeaders, jsonResponse } from './http.ts';

/* ── Stateless signed OAuth state: base64url(payload).base64url(hmac) ── */

const encoder = new TextEncoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let str = '';
  for (const byte of bytes) str += String.fromCharCode(byte);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(input: string) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(signature);
}

async function verifyHmacSha256(secret: string, message: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    return crypto.subtle.verify('HMAC', key, base64UrlDecode(signature), encoder.encode(message));
  } catch {
    return false;
  }
}

export interface OAuthStatePayload {
  userId: string;
  expiresAtMs: number;
  nonce: string;
}

export async function signOAuthState(
  secret: string,
  userId: string,
  ttlMs = 10 * 60 * 1000,
): Promise<{ state: string; nonce: string; expiresAtMs: number }> {
  const payload: OAuthStatePayload = {
    userId,
    expiresAtMs: Date.now() + ttlMs,
    nonce: crypto.randomUUID(),
  };
  const encoded = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const mac = base64UrlEncode(await hmacSha256(secret, encoded));
  return { state: `${encoded}.${mac}`, nonce: payload.nonce, expiresAtMs: payload.expiresAtMs };
}

export async function verifyOAuthState(secret: string, state: string): Promise<OAuthStatePayload | null> {
  const [encoded, mac, extra] = state.split('.');
  if (!encoded || !mac || extra !== undefined) return null;

  if (!await verifyHmacSha256(secret, encoded, mac)) return null;

  try {
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(encoded))) as OAuthStatePayload;
    if (!payload.userId || !payload.nonce || typeof payload.expiresAtMs !== 'number') return null;
    if (payload.expiresAtMs <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
