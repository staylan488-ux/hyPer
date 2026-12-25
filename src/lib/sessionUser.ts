import { isAuthRetryableFetchError } from '@supabase/supabase-js';

import { userAwaitingRefresh } from '@/lib/storedSession';
import { supabase } from '@/lib/supabase';

/**
 * The signed-in user's id from the stored session, for queries and inserts
 * that only need the id (RLS enforces ownership on every request anyway).
 *
 * Unlike auth.getUser() this makes no request to Supabase Auth unless the
 * access token needs a refresh, which the query would trigger regardless.
 *
 * Null means nobody is signed in. An expired sign-in that could not be
 * refreshed for lack of a connection still answers with its person: the
 * request then fails as any other does offline (timedFetch refuses one without
 * a sign-in), so a caller reports a failure instead of an empty account. Never
 * substitute the auth store's user id: it can outlive the saved sign-in.
 *
 * Keep auth.getUser() where server-validated identity or user metadata
 * matters (account-changed checks, user_metadata or email reads).
 */
export async function getSessionUserId(): Promise<string | null> {
  const { data, error } = await supabase.auth.getSession();
  if (data.session) return data.session.user.id;
  if (!error || !isAuthRetryableFetchError(error)) return null;
  return (await userAwaitingRefresh())?.id ?? null;
}

/**
 * What to say when auth.getSession() gave no sign-in to use. `gone` only when
 * there is none: one that couldn't be refreshed for lack of a connection comes
 * back with it, and signing out offline would lock the person out.
 */
export function noSignInMessage(error: unknown, gone: string): string {
  return isAuthRetryableFetchError(error) ? 'Couldn’t reach hyPer. Check your connection and try again.' : gone;
}
