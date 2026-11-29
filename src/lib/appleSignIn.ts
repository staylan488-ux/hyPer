import type { Session } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

export interface AppleNameParts {
  givenName?: string | null;
  familyName?: string | null;
}

/** Joins Apple's first-sign-in name parts into a single display name, or null when empty. */
export function formatAppleFullName(fullName: AppleNameParts | null | undefined): string | null {
  if (!fullName) return null;
  const parts = [fullName.givenName, fullName.familyName]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * After a web OAuth Sign in with Apple, hands Apple's refresh token to the
 * server so deleting the account can revoke it. Kept for web/legacy flows;
 * native iOS Sign in with Apple uses exchangeNativeAppleCode below instead.
 */
export async function rememberAppleRefreshToken(provider: string, session: Session | null | undefined): Promise<void> {
  const token = session?.provider_refresh_token;
  if (provider !== 'apple' || !token) return;
  try {
    await supabase.rpc('save_apple_refresh_token', { p_refresh_token: token });
  } catch {
    // Offline or an older backend without the function: nothing to do.
  }
}

/**
 * After a native iOS Sign in with Apple, sends Apple's short-lived
 * authorization code to our backend so it can exchange it for a refresh token
 * and store it for later revocation on account deletion (Guideline 5.1.1(v)).
 *
 * Best-effort and never awaited by sign-in: a failure only means a later
 * deletion cannot revoke, and the next Apple sign-in tries again.
 */
export async function exchangeNativeAppleCode(
  authorizationCode: string | null | undefined,
  clientId?: string,
): Promise<void> {
  const code = typeof authorizationCode === 'string' ? authorizationCode.trim() : '';
  if (!code) return;
  try {
    await supabase.functions.invoke('apple-auth-token', {
      method: 'POST',
      body: { authorizationCode: code, ...(clientId ? { clientId } : {}) },
    });
  } catch {
    // Offline or an older backend without the function: nothing to do.
  }
}

/**
 * Apple returns the person's name only on their very first native Sign in with
 * Apple. Save it to their profile if it is still empty, never overwriting a
 * custom name. Best-effort and never throws into sign-in.
 */
export async function saveAppleDisplayNameIfEmpty(
  userId: string | null | undefined,
  fullName: AppleNameParts | null | undefined,
): Promise<void> {
  const name = formatAppleFullName(fullName);
  if (!userId || !name) return;
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ display_name: name })
      .eq('id', userId)
      .is('display_name', null);
    if (!error) {
      await supabase.auth.updateUser({ data: { display_name: name, full_name: name } }).catch(() => {});
    }
  } catch {
    // Best-effort: sign-in still succeeds without a display name.
  }
}
