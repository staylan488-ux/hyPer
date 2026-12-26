import { format, startOfMonth, endOfMonth } from 'date-fns';
import { supabase } from '@/lib/supabase';
import { getSessionUserId } from '@/lib/sessionUser';
import { captureAccountScope } from '@/lib/accountScope';
import { findAbsorbableWhoopSession } from '@/lib/whoopImport';
import { planActivityMerge, whoopPieceMetrics } from '@/lib/mergeActivities';
import { finishedRunToActivity, type FinishedRun } from '@/lib/runTracker';
import { macroInputFromProfile, type NutritionProfile } from '@/lib/nutritionProfile';
import {
  WIDE_WINDOW_DAYS,
  estimateExpenditure,
  type ExpenditureEstimate,
} from '@/lib/adaptiveExpenditure';
import type { BurnProgress } from '@/lib/targetChanges';
import { getDailyIntake } from '@/lib/nutritionIntake';
import { getBodyWeightHistorySince, getLatestBodyWeight } from '@/lib/healthWeights';
import { calculateMacroTargets } from '@/lib/nutritionCalculator';
import { localIsoDate } from '@/lib/weightTrend';
import type {
  Workout,
  ActivitySession,
  ActivitySessionInput,
  ActivitySegment,
  ActivitySegmentInput,
} from '@/types';

/** Pull a little more than the estimator's window so its filter has slack. */
const ADAPTIVE_LOOKBACK_DAYS = WIDE_WINDOW_DAYS + 7;

// activity_sessions insert row, shared by createActivitySession and the WHOOP
// sync's create port so both write the same column defaults.
export function activitySessionInsertRow(userId: string, input: ActivitySessionInput) {
  return {
    user_id: userId,
    activity_type: input.activity_type,
    custom_type: input.custom_type ?? null,
    title: input.title ?? null,
    date: input.date,
    started_at: input.started_at ?? null,
    ended_at: input.ended_at ?? null,
    duration_seconds: input.duration_seconds ?? null,
    source: input.source ?? 'manual',
    notes: input.notes ?? null,
    strain: input.strain ?? null,
    avg_hr: input.avg_hr ?? null,
    max_hr: input.max_hr ?? null,
    energy_kcal: input.energy_kcal ?? null,
    distance_m: input.distance_m ?? null,
    auto_grouped: input.auto_grouped ?? false,
    user_edited: input.user_edited ?? false,
    dismissed_at: input.dismissed_at ?? null,
  };
}

// session_id is deliberately omitted: on conflict the upsert would null out
// existing links and every re-sync would churn sessions. Linkage is owned
// exclusively by session-link updates.
export function buildActivitySegmentRows(userId: string, inputs: ActivitySegmentInput[]) {
  const updatedAt = new Date().toISOString();
  return inputs.map((input) => ({
    user_id: userId,
    source: input.source,
    external_id: input.external_id,
    sport: input.sport ?? null,
    started_at: input.started_at,
    ended_at: input.ended_at,
    duration_seconds: input.duration_seconds ?? null,
    strain: input.strain ?? null,
    avg_hr: input.avg_hr ?? null,
    max_hr: input.max_hr ?? null,
    energy_kcal: input.energy_kcal ?? null,
    distance_m: input.distance_m ?? null,
    raw: input.raw ?? null,
    updated_at: updatedAt,
  }));
}

export async function fetchWorkoutsByMonth(month: Date): Promise<Workout[]> {
  const userId = await getSessionUserId();
  if (!userId) return [];

  const from = format(startOfMonth(month), 'yyyy-MM-dd');
  const to = format(endOfMonth(month), 'yyyy-MM-dd');

  const { data: workouts, error } = await supabase
    .from('workouts')
    .select(`
      *,
      sets (*, exercise:exercises!exercise_id (*)),
      split_day:split_days (day_name),
      workout_day_plans (day_label)
    `)
    .eq('user_id', userId)
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching workouts by month:', error);
    // History shows "Couldn't load" and keeps the month on screen, rather
    // than an empty month that reads as nothing logged.
    throw error;
  }

  return (workouts || []) as Workout[];
}

export async function fetchWorkoutById(workoutId: string): Promise<Workout | null> {
  const { data: workout, error } = await supabase
    .from('workouts')
    .select(`
      *,
      sets (*, exercise:exercises!exercise_id (*))
    `)
    .eq('id', workoutId)
    .maybeSingle();

  if (error) {
    console.error('Error fetching workout by id:', error);
    return null;
  }

  return workout as Workout | null;
}

export async function fetchActivitySessionsByMonth(month: Date): Promise<ActivitySession[]> {
  const userId = await getSessionUserId();
  if (!userId) return [];

  const from = format(startOfMonth(month), 'yyyy-MM-dd');
  const to = format(endOfMonth(month), 'yyyy-MM-dd');

  const { data, error } = await supabase
    .from('activity_sessions')
    .select('*')
    .eq('user_id', userId)
    .is('dismissed_at', null)
    .gte('date', from)
    .lte('date', to)
    .order('date', { ascending: false })
    .order('started_at', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching activity sessions by month:', error);
    // History shows "Couldn't load" and keeps the month on screen, rather
    // than an empty month that reads as nothing logged.
    throw error;
  }

  return (data || []) as ActivitySession[];
}

/** How far the latest run with a distance went, in metres; null without one. Throws when it can't be read. */
export async function fetchLastRunDistance(): Promise<number | null> {
  const userId = await getSessionUserId();
  if (!userId) return null;

  const { data, error } = await supabase
    .from('activity_sessions')
    .select('distance_m')
    .eq('user_id', userId)
    .in('activity_type', ['run', 'interval_run', 'sprint_session'])
    .is('dismissed_at', null)
    .gt('distance_m', 0)
    .order('date', { ascending: false })
    .order('started_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ? Number(data.distance_m) : null;
}

export async function createActivitySession(input: ActivitySessionInput & { id?: string }, expectedUserId?: string): Promise<ActivitySession | null> {
  const userId = await getSessionUserId();
  if (!userId || (expectedUserId && expectedUserId !== userId)) return null;

  const sessions = supabase.from('activity_sessions');
  // A manual form can retry a committed save. Only send the fields it owns
  // so the insert defaults cannot erase metrics synced in the meantime.
  const write = input.id && (input.source ?? 'manual') === 'manual'
    ? sessions.upsert({ ...input, user_id: userId }, { onConflict: 'id' })
    : sessions.insert(activitySessionInsertRow(userId, input));
  const { data, error } = await write.select().single();

  if (error || !data) {
    if (error) console.error('Error creating activity session:', error);
    return null;
  }

  return data as ActivitySession;
}

export async function updateActivitySession(
  activityId: string,
  updates: Partial<ActivitySessionInput>,
): Promise<ActivitySession | null> {
  const userId = await getSessionUserId();
  if (!userId) return null;

  const { data, error } = await supabase
    .from('activity_sessions')
    .update({
      ...updates,
      updated_at: new Date().toISOString(),
    })
    .eq('id', activityId)
    .eq('user_id', userId)
    .select()
    .single();

  if (error || !data) {
    if (error) console.error('Error updating activity session:', error);
    return null;
  }

  return data as ActivitySession;
}

export async function deleteActivitySession(activityId: string): Promise<void> {
  const userId = await getSessionUserId();
  if (!userId) return;

  const { error } = await supabase
    .from('activity_sessions')
    .delete()
    .eq('id', activityId)
    .eq('user_id', userId);

  if (error) {
    console.error('Error deleting activity session:', error);
    throw error;
  }
}

// Combines same-day sessions WHOOP split apart. Segments are re-pointed to the
// survivor FIRST so no child is orphaned if a later step fails, and the
// absorbed rows are hard-deleted (not tombstoned) because their data now lives
// on the survivor — a tombstone would leave the merged time double-counted.
export async function mergeActivitySessions(
  sessions: ActivitySession[],
  deps?: {
    updateActivitySession?: typeof updateActivitySession;
  },
): Promise<ActivitySession | null> {
  const userId = await getSessionUserId();
  if (!userId) return null;

  const plan = planActivityMerge(sessions);
  if (!plan) return null;

  if (plan.overlayWhoop) {
    // Read both sides before moving anything. A retry after a partial merge
    // can find all the pieces already linked to the surviving recording.
    const { data: pieces, error } = await supabase
      .from('activity_segments')
      .select('started_at, ended_at, duration_seconds, strain, avg_hr, max_hr, energy_kcal, distance_m')
      .eq('user_id', userId)
      .eq('source', 'whoop')
      .in('session_id', [plan.keepId, ...plan.absorbIds])
      .order('started_at');
    if (error) throw error;
    Object.assign(plan.patch, whoopPieceMetrics(pieces));
  }

  const { error: relinkError } = await supabase
    .from('activity_segments')
    .update({ session_id: plan.keepId, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .in('session_id', plan.absorbIds);
  if (relinkError) {
    console.error('Error re-pointing segments during merge:', relinkError);
    throw relinkError;
  }

  const updateSession = deps?.updateActivitySession ?? updateActivitySession;
  const merged = await updateSession(plan.keepId, plan.patch);
  if (!merged) throw new Error('Could not update the merged activity.');

  const { error: deleteError } = await supabase
    .from('activity_sessions')
    .delete()
    .eq('user_id', userId)
    .in('id', plan.absorbIds);
  if (deleteError) {
    console.error('Error removing absorbed activities:', deleteError);
    throw deleteError;
  }

  return merged;
}

export async function hasLinkedWhoopSegments(sessionId: string): Promise<boolean> {
  const userId = await getSessionUserId();
  if (!userId) return false;

  const { count, error } = await supabase
    .from('activity_segments')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('session_id', sessionId)
    .eq('source', 'whoop');

  if (error) {
    console.error('Error checking for linked WHOOP segments:', error);
    // fail toward dismissal: a stray tombstone is invisible, but a hard
    // delete of a whoop-backed session resurrects on the next sync
    return true;
  }
  return (count ?? 0) > 0;
}

export async function fetchActivitySegmentsBySessionIds(sessionIds: string[]): Promise<ActivitySegment[] | null> {
  if (sessionIds.length === 0) return [];

  const userId = await getSessionUserId();
  if (!userId) return null;

  const { data, error } = await supabase
    .from('activity_segments')
    .select('*')
    .eq('user_id', userId)
    .in('session_id', sessionIds)
    .order('started_at', { ascending: true });

  if (error) {
    console.error('Error fetching activity segments:', error);
    return null;
  }

  return (data || []) as ActivitySegment[];
}

export class IncompleteRunSave extends Error {
  readonly activityId: string;

  constructor(activityId: string, message: string) {
    super(message);
    this.activityId = activityId;
  }
}

async function runAccount(run: FinishedRun, current: () => boolean) {
  const userId = await getSessionUserId();
  if (!userId || run.ownerId !== userId || !current()) throw new Error('Sign in to the account that recorded this run.');
  return userId;
}

// The stable start/type pair also covers a crash or a lost response before the
// new ID could be checkpointed. A retry with an ID must match that row too.
async function findTrackedSession(userId: string, run: FinishedRun, input: ActivitySessionInput) {
  let query = supabase.from('activity_sessions').select('*')
    .eq('user_id', userId)
    .eq('source', 'gps')
    .eq('activity_type', input.activity_type)
    .eq('started_at', input.started_at as string);
  if (run.pendingActivityId) query = query.eq('id', run.pendingActivityId);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error('Could not check for an existing run. Try again.');
  return ((data as ActivitySession[] | null)?.[0] ?? null);
}

/** Only a still-hidden GPS draft may be discarded. A lost reply to the
 * final save can mean the activity was already published. */
export async function discardIncompleteRun(run: FinishedRun): Promise<void> {
  const current = captureAccountScope();
  const userId = await runAccount(run, current);
  const { session, segments } = finishedRunToActivity(run, run.runId);
  const draft = await findTrackedSession(userId, run, session);
  if (!current()) throw new Error('The account changed.');
  if (!draft) return; // A read also confirms a delete whose reply was lost.
  if (!draft.dismissed_at || Date.parse(draft.dismissed_at) !== Math.trunc(run.endedAtMs)) {
    throw new Error('This run is already saved. Check History before removing it.');
  }
  // Deleting a session alone would leave orphan GPS splits. Only this run's
  // stable external IDs are ours, never an attached WHOOP recording.
  if (segments.length) {
    const { error } = await supabase.from('activity_segments').delete()
      .eq('user_id', userId).eq('source', 'gps').in('external_id', segments.map((segment) => segment.external_id));
    if (error || !current()) throw new Error('Could not remove the splits. Try discarding again.');
  }
  const { data, error } = await supabase.from('activity_sessions').delete()
    .eq('user_id', userId).eq('id', draft.id).eq('source', 'gps').eq('dismissed_at', draft.dismissed_at)
    .select('id').single();
  if (error || data?.id !== draft.id || !current()) throw new Error('Could not remove the incomplete run. Try discarding again.');
}

export async function saveTrackedRun(
  run: FinishedRun,
  deps?: {
    createActivitySession?: typeof createActivitySession;
    updateActivitySession?: typeof updateActivitySession;
    deleteActivitySession?: typeof deleteActivitySession;
  },
): Promise<ActivitySession | null> {
  const current = captureAccountScope();
  const userId = await runAccount(run, current);

  const createSession = deps?.createActivitySession ?? createActivitySession;
  const updateSession = deps?.updateActivitySession ?? updateActivitySession;
  const deleteSession = deps?.deleteActivitySession ?? deleteActivitySession;

  const { session: sessionInput, segments: segmentInputs } = finishedRunToActivity(run, run.runId);

  const existing = await findTrackedSession(userId, run, sessionInput);
  if (!current()) throw new Error('The account changed.');
  if (run.pendingActivityId && !existing) throw new Error('Could not find the incomplete run. Check History and try again.');
  // Use the run's end as a deterministic hidden marker until every split is
  // attached. Both History and Last run already exclude dismissed activities.
  if (existing?.dismissed_at && Date.parse(existing.dismissed_at) !== Math.trunc(run.endedAtMs)) throw new Error('This activity was removed.');
  let session = existing ?? await createSession({ ...sessionInput, dismissed_at: sessionInput.ended_at }, userId);
  if (!session || session.user_id !== userId || !current()) throw new Error('The run could not be created. Try again.');
  try {
    if (segmentInputs.length > 0) {
      const { data, error } = await supabase.from('activity_segments')
        .upsert(buildActivitySegmentRows(userId, segmentInputs), { onConflict: 'user_id,source,external_id' })
        .select('id');
      if (error || data?.length !== segmentInputs.length || !current()) throw new Error('Could not save all the splits.');
      const linked = await supabase.from('activity_segments')
        .update({ session_id: session.id, updated_at: new Date().toISOString() })
        .eq('user_id', userId).in('id', data.map((segment) => segment.id)).select('id');
      if (linked.error || linked.data?.length !== segmentInputs.length || !current()) throw new Error('Could not attach all the splits.');
    }
    if (session.dismissed_at) {
      const published = await updateSession(session.id, { dismissed_at: null });
      if (!published || published.dismissed_at || !current()) throw new Error('Could not finish saving the run.');
      session = published;
    }
  } catch (error) {
    throw new IncompleteRunSave(session.id, error instanceof Error ? error.message : 'Could not finish saving the run.');
  }

  // cross-source merge: if WHOOP already auto-imported this same run, absorb
  // it — its segments and strain/HR/kcal move onto the recording we just made
  // The run itself is already saved, so a failure here logs and skips the
  // merge instead of throwing: the WHOOP copy stays as a separate activity.
  if (session.started_at && session.ended_at) {
    const { data: windowSessions, error: windowError } = await supabase
      .from('activity_sessions')
      .select('*')
      .eq('user_id', userId)
      .gte('started_at', new Date(Date.parse(session.started_at) - 6 * 60 * 60 * 1000).toISOString())
      .lte('started_at', session.ended_at);
    if (windowError) {
      console.error('Error checking for a WHOOP copy of the run:', windowError);
      return session;
    }

    const absorbable = findAbsorbableWhoopSession(
      session.started_at,
      session.ended_at,
      (windowSessions || []) as ActivitySession[],
    );

    if (absorbable) {
      const { error: absorbError } = await supabase
        .from('activity_segments')
        .update({ session_id: session.id, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('session_id', absorbable.id);
      // deleting the copy with its segments still attached would unlink them
      // (ON DELETE SET NULL) and the next WHOOP sync would recreate it
      if (absorbError) {
        console.error('Error moving WHOOP segments onto the run:', absorbError);
        return session;
      }

      const enriched = await updateSession(session.id, {
        strain: absorbable.strain,
        avg_hr: absorbable.avg_hr,
        max_hr: absorbable.max_hr,
        energy_kcal: absorbable.energy_kcal,
      });
      try {
        await deleteSession(absorbable.id);
      } catch (deleteError) {
        // Its segments already moved, so the emptied copy is only a leftover
        // row; the run is saved and must not be reported as a failed save.
        console.error('Error removing the WHOOP copy of the run:', deleteError);
      }
      return enriched ?? session;
    }
  }

  return session;
}

/**
 * The burn estimate from the account's own logs and weigh-ins, exactly as a
 * refresh computes it, with the weight and the predicted targets it used.
 * Null when there is no usable weigh-in yet.
 */
export async function estimateFromLogs(
  userId: string,
  profile: NutritionProfile,
  now: Date,
  isCurrent: () => boolean,
): Promise<{
  estimate: ExpenditureEstimate;
  weightKg: number;
  predictedTdee: number;
} | null> {
  const latest = await getLatestBodyWeight(userId);
  if (!latest || !isCurrent()) return null;
  const weightKg = Number(latest.kilograms);
  if (!Number.isFinite(weightKg) || weightKg <= 0) return null;

  const since = localIsoDate(
    new Date(now.getTime() - ADAPTIVE_LOOKBACK_DAYS * 24 * 60 * 60 * 1_000),
  );
  const [weightSamples, dailyIntake] = await Promise.all([
    getBodyWeightHistorySince(userId, ADAPTIVE_LOOKBACK_DAYS, now),
    getDailyIntake(userId, since),
  ]);

  // Seed the estimator with the PREDICTED figure, so a learned value can
  // never bootstrap itself off its own previous output.
  const predicted = calculateMacroTargets(macroInputFromProfile(profile, weightKg, null, now));

  const estimate = estimateExpenditure({
    predictedTdee: predicted.tdee,
    bmr: predicted.bmr,
    weightSamples,
    dailyIntake,
    phaseStartedOn: profile.phase_started_on,
    previousExpenditureKcal: profile.expenditure_kcal,
    previousConfidence: profile.expenditure_confidence,
    through: now,
  });
  return { estimate, weightKg, predictedTdee: predicted.tdee };
}

export async function readBurnProgress(
  profile: NutritionProfile | null,
): Promise<BurnProgress | null> {
  const isAccountCurrent = captureAccountScope();
  if (!profile) return null;
  try {
    const userId = await getSessionUserId();
    if (!userId || !isAccountCurrent() || profile.user_id !== userId) return null;
    const learned = await estimateFromLogs(userId, profile, new Date(), isAccountCurrent);
    if (!learned || !isAccountCurrent()) return null;
    return { loggedDays: learned.estimate.loggedDayCount, weighInDays: learned.estimate.weighInDayCount };
  } catch {
    return null;
  }
}
