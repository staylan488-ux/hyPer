// What You and History say about the WHOOP connection.
import { formatDistanceStrict } from 'date-fns';

import type { WhoopSyncResult } from '@/lib/whoopSync';
import type { WhoopConnection } from '@/types';

/** "synced 5 minutes ago" or "never synced". */
export function whoopSyncedLabel(
  connection: Pick<WhoopConnection, 'last_synced_at'>,
  now: Date = new Date(),
): string {
  if (!connection.last_synced_at) return 'never synced';
  const syncedAt = new Date(connection.last_synced_at);
  if (!Number.isFinite(syncedAt.getTime())) return 'never synced';
  // A clock a little behind the server still reads as just now.
  if (syncedAt.getTime() >= now.getTime()) return 'synced just now';
  return `synced ${formatDistanceStrict(syncedAt, now, { addSuffix: true })}`;
}

/** The result of a manual sync, or why there is none. */
export function whoopSyncMessage(result: Pick<WhoopSyncResult, 'created' | 'updated'> | null): string {
  if (!result) return 'Sync unavailable';
  return result.created + result.updated > 0 ? `${result.created} new · ${result.updated} updated` : 'Up to date';
}

// The iOS sign-in sheet catches this address in both the test and released app.
export const WHOOP_RETURN = 'app.hyper.mobile://settings';

/** Only a pending receipt from our consent sheet can be presented for confirmation. */
export function whoopCallbackReceipt(callbackUrl: string): string | null {
  if (!callbackUrl.startsWith(`${WHOOP_RETURN}?`)) return null;
  try {
    const params = new URL(callbackUrl).searchParams;
    if (params.get('whoop') !== 'pending' || params.getAll('receipt').length !== 1) return null;
    return params.get('receipt') || null;
  } catch {
    return null;
  }
}
