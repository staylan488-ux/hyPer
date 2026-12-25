import { useEffect } from 'react';

import { onAppVisible } from '@/lib/appVisibility';
import { onSignalBack } from '@/lib/signal';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { shouldAttemptWhoopAutoSync } from '@/lib/whoopForegroundSync';

const lastAttemptByUser = new Map<string, number>();

export function useWhoopForegroundSync(userId: string | undefined, enabled?: boolean): void {
  const fetchWhoopConnection = useAppStore((state) => state.fetchWhoopConnection);
  const syncWhoop = useAppStore((state) => state.syncWhoop);
  const earlyAccess = useAuthStore((state) => state.earlyAccess);
  const active = Boolean(userId) && (enabled ?? earlyAccess);

  useEffect(() => {
    if (!userId || !active) return;
    let cancelled = false;
    let syncing = false;

    const reconcile = async () => {
      if (cancelled || syncing) return;
      syncing = true;
      try {
        const connection = await fetchWhoopConnection();
        const nowMs = Date.now();
        if (
          connection
          && shouldAttemptWhoopAutoSync(
            nowMs,
            lastAttemptByUser.get(userId),
            connection.last_synced_at,
          )
        ) {
          lastAttemptByUser.set(userId, nowMs);
          await syncWhoop();
        }
      } catch (error) {
        // Offline / expired session must not surface as an unhandled rejection
        // on mount and every foreground; auto-sync is best-effort.
        console.error('WHOOP foreground sync failed:', error);
      } finally {
        syncing = false;
      }
    };
    void reconcile();
    const stopWatching = onAppVisible(() => void reconcile());
    const stopListening = onSignalBack(({ reads }) => {
      if (reads) void reconcile();
    });
    return () => {
      cancelled = true;
      stopWatching();
      stopListening();
    };
  }, [active, fetchWhoopConnection, syncWhoop, userId]);
}
