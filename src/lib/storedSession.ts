import type { User } from '@supabase/supabase-js';

import { supabase } from '@/lib/supabase';

// The sign-in as saved on this phone, read without supabase.auth.getSession(),
// which first refreshes an expired access token over the network. It says who
// is signed in while that refresh runs or can't, and clears what an offline
// sign-out leaves behind. Never a way to sign a request.

// auth-js refreshes a token with this long left, or less (its EXPIRY_MARGIN_MS).
// Were its margin to change, the app would only open as it does without this.
const REFRESH_MARGIN_MS = 90_000;

/** The person whose saved sign-in needs a refresh before it can be used, or null. */
export async function userAwaitingRefresh(): Promise<User | null> {
  try {
    const { auth } = supabase;
    const raw = await auth['storage'].getItem(auth['storageKey']);
    const session = raw ? (JSON.parse(raw) as { user?: User; refresh_token?: unknown; access_token?: unknown; expires_at?: unknown } | null) : null;
    if (!session?.user?.id || !session.refresh_token || !session.access_token || typeof session.expires_at !== 'number') return null;
    return session.expires_at * 1000 - Date.now() < REFRESH_MARGIN_MS ? session.user : null;
  } catch {
    return null;
  }
}

/**
 * Removes the saved sign-in from this phone. auth-js's signOut keeps it when
 * it can't refresh it (no connection), and would sign the person back in once
 * the connection returns. This is auth-js's own removal rather than a storage
 * delete, so that a refresh saving at this moment is undone too.
 */
export async function forgetStoredSession(): Promise<void> {
  try {
    await supabase.auth['_removeSession']();
  } catch {
    // Nothing more to do: the app has already let go of the account.
  }
}
