import { supabase } from '@/lib/supabase';
import { getSessionUserId } from '@/lib/sessionUser';
import { captureAccountScope, getAccountScopeGeneration } from '@/lib/accountScope';
import { isPreviewActive } from '@/preview/flag';
import { runWhoopSync, whoopFetchStart, type WhoopSyncResult } from '@/lib/whoopSync';
import { beginWhoopReconciliation, completeWhoopReconciliation, readWhoopReconciliation } from '@/lib/whoopReconciliation';
import { createKeyedSingleFlight } from '@/lib/singleFlight';
import { fetchWhoopBatchRemote } from '@/lib/whoopClient';
import { activitySessionInsertRow, buildActivitySegmentRows } from '@/lib/activityDb';
import type { ActivitySegment, ActivitySession } from '@/types';

export { buildActivitySegmentRows };

// In-flight WHOOP sync per user + account generation.
const whoopSyncFlight = createKeyedSingleFlight<WhoopSyncResult | null>();

export async function runWhoopSyncForCurrentUser(options?: {
  onSynced?: () => void;
}): Promise<WhoopSyncResult | null> {
  const isCurrentAccount = captureAccountScope();
  const accountGeneration = getAccountScopeGeneration();
  const userId = await getSessionUserId();
  if (!userId || !isCurrentAccount()) return null;
  const requireCurrentAccount = () => {
    if (!isCurrentAccount()) throw new Error('WHOOP sync stopped because the account changed.');
  };

  // One run per user at a time: a manual Sync tap during the automatic
  // launch/foreground sync joins that run instead of racing it into
  // duplicate sessions. Registered with no await after the user lookup, so the first
  // caller to resume claims the key and later callers see it.
  return whoopSyncFlight.run(`${userId}:${accountGeneration}`, async () => {
    // preview drives the identical pipeline from fixture batches; production
    // fetches raw pages through the whoop-sync Edge Function
    const fetchBatch = isPreviewActive()
      ? (await import('@/preview/whoopFixtures')).fetchWhoopFixtureBatch
      : fetchWhoopBatchRemote;

    // Every port below throws on a failed read or write rather than returning
    // []: an empty read looks like "WHOOP has nothing here", and reconciling
    // against it deletes, duplicates or un-dismisses activities. A throw aborts
    // the run before any destructive step and surfaces as "Sync unavailable".
    try {
      requireCurrentAccount();
      // watermark: newest whoop segment already imported. A failed read must
      // not fall back to the 30-day first-sync window
      const { data: latest, error: latestError } = await supabase
        .from('activity_segments')
        .select('started_at')
        .eq('user_id', userId)
        .eq('source', 'whoop')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError) throw latestError;
      requireCurrentAccount();

      const sinceIso = (latest as { started_at?: string } | null)?.started_at ?? null;
      const checkpoint = readWhoopReconciliation(userId);
      let reconcileFromIso = whoopFetchStart(new Date(), sinceIso);
      if (!checkpoint.historyReconciled) {
        // First use of the checkpoint (also after clearing app storage):
        // repair historical segments stranded by the old watermark rule.
        // This reads stored history, without refetching years from WHOOP.
        const { data: oldest, error } = await supabase
          .from('activity_segments')
          .select('started_at')
          .eq('user_id', userId)
          .eq('source', 'whoop')
          .order('started_at', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (error) throw error;
        requireCurrentAccount();
        if (oldest?.started_at && Date.parse(oldest.started_at) < Date.parse(reconcileFromIso)) {
          reconcileFromIso = oldest.started_at;
        }
      }
      reconcileFromIso = beginWhoopReconciliation(userId, checkpoint, reconcileFromIso);

      // Reconciliation cannot treat a truncated database result as the full
      // window. Stable ordering and pages below the API row limit preserve
      // older memberships when repairing a large backlog.
      const PAGE_SIZE = 500;
      const readWindow = async <T,>(
        table: 'activity_segments' | 'activity_sessions',
        fromIso: string,
        toIso: string,
      ): Promise<T[]> => {
        const rows: T[] = [];
        for (let page = 0; page < 100; page++) {
          requireCurrentAccount();
          let query = supabase.from(table).select('*').eq('user_id', userId)
            .gte('started_at', fromIso).lte('started_at', toIso)
            .order('started_at', { ascending: true }).order('id', { ascending: true });
          if (table === 'activity_segments') query = query.eq('source', 'whoop');
          const { data, error } = await query.range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
          if (error) throw error;
          requireCurrentAccount();
          rows.push(...((data ?? []) as T[]));
          if (!data || data.length < PAGE_SIZE) return rows;
        }
        throw new Error('WHOOP history is too large to reconcile safely in one sync.');
      };

      const result = await runWhoopSync(
        {
          fetchBatch: async (params) => {
            requireCurrentAccount();
            const batch = await fetchBatch(params);
            requireCurrentAccount();
            return batch;
          },
          data: {
            // Capture this sync's account for every row instead of resolving
            // the current user again in a shared store action mid-sync.
            upsertSegments: async (inputs) => {
              requireCurrentAccount();
              // Omit session_id so re-ingestion preserves existing links.
              // Only confirm the saves here. The window read below supplies
              // the full records, including the original WHOOP measurements.
              const { data, error } = await supabase.from('activity_segments')
                .upsert(buildActivitySegmentRows(userId, inputs), { onConflict: 'user_id,source,external_id' }).select('id');
              if (error) throw error;
              requireCurrentAccount();
              if (!data || data.length !== inputs.length || data.some((row) => !row.id)) {
                throw new Error('WHOOP segment upsert was incomplete');
              }
              return data;
            },
            fetchWhoopSegmentsInWindow: (fromIso, toIso) =>
              readWindow<ActivitySegment>('activity_segments', fromIso, toIso),
            fetchSessionsInWindow: (fromIso, toIso) =>
              readWindow<ActivitySession>('activity_sessions', fromIso, toIso),
            fetchSessionsByIds: async (ids) => {
              const sessions: ActivitySession[] = [];
              // Keep PostgREST URLs bounded when a repair covers many hosts.
              for (let offset = 0; offset < ids.length; offset += 100) {
                requireCurrentAccount();
                const { data, error } = await supabase
                  .from('activity_sessions')
                  .select('*')
                  .eq('user_id', userId)
                  .in('id', ids.slice(offset, offset + 100));
                if (error) throw error;
                requireCurrentAccount();
                sessions.push(...((data ?? []) as ActivitySession[]));
              }
              return sessions;
            },
            fetchWhoopSegmentsBySessionIds: async (ids) => {
              const rows: ActivitySegment[] = [];
              for (let offset = 0; offset < ids.length; offset += 100) {
                for (let page = 0; ; page++) {
                  if (page >= 100) throw new Error('WHOOP history is too large to reconcile safely in one sync.');
                  requireCurrentAccount();
                  const { data, error } = await supabase
                    .from('activity_segments')
                    .select('*')
                    .eq('user_id', userId)
                    .eq('source', 'whoop')
                    .in('session_id', ids.slice(offset, offset + 100))
                    .order('started_at', { ascending: true })
                    .order('id', { ascending: true })
                    .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
                  if (error) throw error;
                  requireCurrentAccount();
                  rows.push(...((data ?? []) as ActivitySegment[]));
                  if (!data || data.length < PAGE_SIZE) break;
                }
              }
              return rows;
            },
            // create/update/delete mirror createActivitySession,
            // updateActivitySession and deleteActivitySession but reuse the
            // user resolved above instead of a user lookup per item
            createSession: async (input) => {
              requireCurrentAccount();
              const { data, error } = await supabase
                .from('activity_sessions')
                .insert(activitySessionInsertRow(userId, input))
                .select('id')
                .single();
              requireCurrentAccount();
              if (error || !data?.id) {
                if (error) console.error('Error creating activity session:', error);
                return null;
              }
              return data;
            },
            updateSession: async (sessionId, patch) => {
              requireCurrentAccount();
              const { data, error } = await supabase
                .from('activity_sessions')
                .update({ ...patch, updated_at: new Date().toISOString() })
                .eq('id', sessionId)
                .eq('user_id', userId)
                .select('id')
                .single();
              requireCurrentAccount();
              if (error || !data?.id) {
                if (error) console.error('Error updating activity session:', error);
                return null;
              }
              return data;
            },
            deleteSession: async (sessionId) => {
              requireCurrentAccount();
              const { error } = await supabase
                .from('activity_sessions')
                .delete()
                .eq('id', sessionId)
                .eq('user_id', userId);
              requireCurrentAccount();
              if (error) {
                console.error('Error deleting activity session:', error);
                throw error;
              }
            },
            // A failed link retains the durable reconciliation window and
            // makes this sync unavailable; a later sync repairs the partial
            // import, including activities outside the normal overlap.
            linkSegmentsToSession: async (segmentIds, sessionId) => {
              requireCurrentAccount();
              const { error } = await supabase
                .from('activity_segments')
                .update({ session_id: sessionId, updated_at: new Date().toISOString() })
                .eq('user_id', userId)
                .in('id', segmentIds);
              requireCurrentAccount();
              if (error) {
                console.error('Error linking segments to session:', error);
                return false;
              }
              return true;
            },
          },
        },
        { sinceIso, reconcileFromIso },
      );

      requireCurrentAccount();
      completeWhoopReconciliation(userId);

      // whoop-sync stamps last_synced_at server-side; refresh the status row
      if (!isPreviewActive()) options?.onSynced?.();
      return result;
    } catch (error) {
      console.error('Error running whoop sync:', error);
      return null;
    }
  });
}
