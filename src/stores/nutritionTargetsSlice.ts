import type { StoreApi } from 'zustand';
import { supabase } from '@/lib/supabase';
import { getSessionUserId } from '@/lib/sessionUser';
import { captureAccountScope } from '@/lib/accountScope';
import { isPreviewActive } from '@/preview/flag';
import { macroTargetColumns } from '@/lib/settingsUx';
import type { WhoopSyncResult } from '@/lib/whoopSync';
import { createSaveGate } from '@/lib/requestGate';
import { disconnectWhoopRemote, startWhoopConnect, type WhoopLinkStart } from '@/lib/whoopClient';
import { runWhoopSyncForCurrentUser } from '@/lib/whoopSyncRunner';
import { estimateFromLogs, readBurnProgress } from '@/lib/activityDb';
import { deepEqual } from '@/lib/workoutMutations';
import {
  getNutritionProfile,
  isNewPhase,
  macroInputFromProfile,
  saveExpenditure,
  saveNutritionProfile,
  todayIsoDate,
  type NutritionProfile,
  type NutritionProfileInput,
} from '@/lib/nutritionProfile';
import { shouldRefreshExpenditure } from '@/lib/adaptiveExpenditure';
import {
  markTargetChangeUndone,
  newMacros,
  oldMacros,
  readLatestTargetChange,
  recordTargetChange,
  sameMacros,
  type BurnProgress,
  type MacroTargetChange,
} from '@/lib/targetChanges';
import { calculateMacroTargets } from '@/lib/nutritionCalculator';
import type { MacroTarget, WhoopConnection } from '@/types';
import type { AppState } from '@/stores/appStore';

/**
 * What an adaptive refresh did: 'skipped' (not due, off, or no weigh-in),
 * 'unchanged' (expenditure saved, target left alone), 'updated' (both
 * written) or 'failed'.
 */
export type AdaptiveRefreshStatus = 'updated' | 'unchanged' | 'skipped' | 'failed';

// Reads of the targets and the nutrition profile (here and You's loadTargets)
// show nothing from before a save that landed while they ran.
export const macroTargetSaves = createSaveGate();
export const nutritionProfileSaves = createSaveGate();

/**
 * One adaptive refresh at a time. An unforced call joins the run in flight; a
 * forced one waits for it and then computes afresh.
 */
const adaptiveRefreshFlights = new Map<string, Promise<AdaptiveRefreshStatus>>();

export function resetNutritionTargetsSlice() {
  adaptiveRefreshFlights.clear();
}

/**
 * The profile fields a refresh computes from. If any change while it runs,
 * its result was computed for inputs the user has since replaced.
 */
function sameAdaptiveInputs(a: NutritionProfile | null, b: NutritionProfile): boolean {
  return a != null
    && a.user_id === b.user_id
    && a.adaptive_enabled === b.adaptive_enabled
    && a.sex === b.sex
    && a.birth_year === b.birth_year
    && a.height_cm === b.height_cm
    && a.body_fat_pct === b.body_fat_pct
    && a.activity === b.activity
    && a.goal === b.goal
    && a.rate_pct_per_week === b.rate_pct_per_week
    && a.phase_started_on === b.phase_started_on;
}

/** Whether the stored target is still the one a refresh started from. */
function sameMacroTarget(a: MacroTarget | null, b: MacroTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id
    && a.user_id === b.user_id
    && a.source === b.source
    && a.updated_at === b.updated_at
    && a.calories === b.calories
    && a.protein === b.protein
    && a.carbs === b.carbs
    && a.fat === b.fat;
}

/**
 * The adaptive loop's own target write. "Never overwrite a hand-typed target"
 * is enforced inside each statement, so it holds even when the in-memory copy
 * is stale (a failed read) or a manual save lands mid-refresh. Returns the
 * stored row, or null when a manual target kept its place.
 */
async function writeAdaptiveMacroTarget(
  userId: string,
  macros: Pick<MacroTarget, 'calories' | 'protein' | 'carbs' | 'fat'>,
  isCurrent: () => boolean,
): Promise<MacroTarget | null> {
  const fields = { ...macros, source: 'adaptive' as const, updated_at: new Date().toISOString() };

  const updated = await supabase
    .from('macro_targets')
    .update(fields)
    .eq('user_id', userId)
    .neq('source', 'manual')
    .select()
    .maybeSingle();
  if (updated.error) throw updated.error;
  if (!isCurrent()) return null;
  if (updated.data) return updated.data;

  // Nothing matched: either no row yet, or a manual one. Insert only if absent
  // (ON CONFLICT DO NOTHING), so a manual row is left alone.
  const inserted = await supabase
    .from('macro_targets')
    .upsert({ user_id: userId, ...fields }, { onConflict: 'user_id', ignoreDuplicates: true })
    .select()
    .maybeSingle();
  if (inserted.error) throw inserted.error;
  return inserted.data ?? null;
}

export interface NutritionTargetsSlice {
  macroTarget: MacroTarget | null;
  /** The latest calorie target change the adaptive loop recorded, or null (none, or no table yet). */
  targetChange: MacroTargetChange | null;
  nutritionProfile: NutritionProfile | null;
  whoopConnection: WhoopConnection | null;
  macroTargetLoadedForUserId: string | null;
  macroTargetLoadFailed: boolean;
  nutritionProfileLoadedForUserId: string | null;

  // WHOOP connection & sync
  syncWhoop: () => Promise<WhoopSyncResult | null>;
  fetchWhoopConnection: () => Promise<WhoopConnection | null>;
  // Start a consent sheet with an app-only proof. Preview connects in place.
  connectWhoop: (returnTo?: string) => Promise<WhoopLinkStart | null>;
  disconnectWhoop: () => Promise<void>;

  // Macro targets
  fetchMacroTarget: () => Promise<void>;
  updateMacroTarget: (target: Partial<MacroTarget>) => Promise<void>;

  // Nutrition profile & adaptive targets
  fetchNutritionProfile: () => Promise<void>;
  updateNutritionProfile: (input: NutritionProfileInput) => Promise<void>;
  /**
   * Re-learn expenditure from logged intake vs weight trend, then re-target.
   * Never rejects; the status says what happened.
   */
  refreshAdaptiveTargets: (options?: { force?: boolean }) => Promise<AdaptiveRefreshStatus>;
  /** Reads the latest recorded target change. A failed read keeps what is shown, silently. */
  fetchTargetChange: () => Promise<void>;
  /**
   * Puts the target from before a change back, until the next weekly update.
   * False when the target has moved on since (typed by hand, or a newer one).
   * Throws when the save fails.
   */
  undoTargetChange: (change: MacroTargetChange) => Promise<boolean>;
  /** How far the burn is from being learned, from the same counts a refresh makes. Null when it can't tell. */
  readBurnProgress: () => Promise<BurnProgress | null>;
}

export const initialNutritionTargetsData = {
  macroTarget: null as MacroTarget | null,
  targetChange: null as MacroTargetChange | null,
  nutritionProfile: null as NutritionProfile | null,
  whoopConnection: null as WhoopConnection | null,
  macroTargetLoadedForUserId: null as string | null,
  macroTargetLoadFailed: false,
  nutritionProfileLoadedForUserId: null as string | null,
};

export function createNutritionTargetsSlice(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
): NutritionTargetsSlice {
  return {
    ...initialNutritionTargetsData,

    fetchWhoopConnection: async () => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return null;

      const { data, error } = await supabase
        .from('whoop_connections')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        console.error('Error fetching whoop connection:', error);
        return null;
      }

      const connection = (data as WhoopConnection | null) ?? null;
      if (!isAccountCurrent()) return null;
      if (!deepEqual(get().whoopConnection, connection)) set({ whoopConnection: connection });
      return connection;
    },

    connectWhoop: async (returnTo) => {
      const userId = await getSessionUserId();
      // Returning quietly read as connected.
      if (!userId) throw new Error('You are signed out. Sign in and try again.');

      if (isPreviewActive()) {
        // preview mode: connecting just plants a mock metadata row
        const nowIso = new Date().toISOString();
        await supabase.from('whoop_connections').upsert(
          {
            user_id: userId,
            whoop_user_id: 'preview-whoop-user',
            scopes: 'read:workout offline',
            connected_at: nowIso,
            updated_at: nowIso,
          },
          { onConflict: 'user_id' },
        );
        await get().fetchWhoopConnection();
        return null;
      }

      return startWhoopConnect(returnTo);
    },

    disconnectWhoop: async () => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId) throw new Error('You are signed out. Sign in and try again.');
      if (!isAccountCurrent()) return;

      if (isPreviewActive()) {
        await supabase.from('whoop_connections').delete().eq('user_id', userId);
      } else {
        await disconnectWhoopRemote();
      }
      if (isAccountCurrent()) set({ whoopConnection: null });
    },

    syncWhoop: () => runWhoopSyncForCurrentUser({
      onSynced: () => {
        void get().fetchWhoopConnection();
      },
    }),

    fetchMacroTarget: async () => {
      const isAccountCurrent = captureAccountScope();
      const beforeSaves = macroTargetSaves.begin();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;
      if (get().macroTargetLoadFailed) set({ macroTargetLoadFailed: false });

      // maybeSingle, not single — a user with no targets yet is the normal case,
      // not an error.
      const { data, error } = await supabase
        .from('macro_targets')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      // A successful read with no row clears a target left over from a previous
      // account. A failed read keeps what is shown, so a flaky connection never
      // blanks the targets, while noting a cold-start failure when none is read yet.
      if (!error && isAccountCurrent() && beforeSaves()) {
        const macroTarget = data ?? null;
        set(deepEqual(get().macroTarget, macroTarget)
          ? { macroTargetLoadedForUserId: userId, macroTargetLoadFailed: false }
          : { macroTarget, macroTargetLoadedForUserId: userId, macroTargetLoadFailed: false });
      } else if (error && isAccountCurrent() && beforeSaves() && get().macroTargetLoadedForUserId !== userId) {
        set({ macroTargetLoadFailed: true });
      }
    },

    updateMacroTarget: async (target) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      // Returning quietly read as saved.
      if (!userId) throw new Error('You are signed out. Sign in and try again.');
      if (!isAccountCurrent()) return;

      const { data, error } = await supabase
        .from('macro_targets')
        .upsert({
          user_id: userId,
          // Only the table's own columns: anything else (a coach suggestion's
          // rationale, say) makes the database refuse the whole save.
          ...macroTargetColumns(target),
          updated_at: new Date().toISOString(),
        }, {
          onConflict: 'user_id',
        })
        .select()
        .single();

      if (error) {
        throw error;
      }

      if (data && isAccountCurrent()) {
        macroTargetSaves.saved();
        set({ macroTarget: data, macroTargetLoadedForUserId: userId, macroTargetLoadFailed: false });
      }
    },

    fetchNutritionProfile: async () => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;

      const beforeSaves = nutritionProfileSaves.begin();
      try {
        const profile = await getNutritionProfile(userId);
        if (isAccountCurrent() && beforeSaves()) {
          set({ nutritionProfile: profile, nutritionProfileLoadedForUserId: userId });
        }
      } catch {
        // A missing table on an un-migrated client should not break the app.
      }
    },

    updateNutritionProfile: async (input) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId) throw new Error('You are signed out. Sign in and try again.');
      if (!isAccountCurrent()) return;

      // Changing goal or rate starts a new phase; the expenditure estimator uses
      // that date to skip the glycogen/water transient that follows.
      const previous = get().nutritionProfile;
      const payload: NutritionProfileInput = isNewPhase(previous, input)
        ? { ...input, phase_started_on: todayIsoDate() }
        : input;

      const profile = await saveNutritionProfile(userId, payload);
      if (isAccountCurrent()) {
        nutritionProfileSaves.saved();
        set({ nutritionProfile: profile, nutritionProfileLoadedForUserId: userId });
      }
    },

    refreshAdaptiveTargets: (options) => {
      const isAccountCurrent = captureAccountScope();
      const owner = get().nutritionProfile?.user_id;
      if (!owner) return Promise.resolve('skipped');
      const inFlight = adaptiveRefreshFlights.get(owner);
      if (inFlight && !options?.force) return inFlight;

      const run = (async (): Promise<AdaptiveRefreshStatus> => {
        // A forced run (Settings "Resume") must compute fresh, so it waits for
        // the one in flight rather than reusing its result.
        if (inFlight) await inFlight;
        if (!isAccountCurrent()) return 'skipped';

        try {
          // Local gates first: most calls stop here without an auth lookup.
          const profile = get().nutritionProfile;
          if (!profile || !profile.adaptive_enabled) return 'skipped';
          if (!options?.force && !shouldRefreshExpenditure(profile.expenditure_updated_at)) return 'skipped';

          const userId = await getSessionUserId();
          if (!userId || !isAccountCurrent() || profile.user_id !== userId) return 'skipped';
          const targetAtStart = get().macroTarget;
          if (targetAtStart && targetAtStart.user_id !== userId) return 'skipped';

          const now = new Date();
          const learned = await estimateFromLogs(userId, profile, now, isAccountCurrent);
          if (!learned || !isAccountCurrent()) return 'skipped';
          const { estimate, weightKg, predictedTdee } = learned;

          // The user changed their goal or saved a target while this ran: the
          // result is for inputs they replaced. Write nothing; the unchanged
          // stamp lets the next Today visit recompute from the new inputs.
          if (!isAccountCurrent() || !sameAdaptiveInputs(get().nutritionProfile, profile)) return 'skipped';
          if (!sameMacroTarget(get().macroTarget, targetAtStart)) return 'skipped';

          // A target the user typed by hand is theirs. Never overwrite it. This is
          // the fast exit; writeAdaptiveMacroTarget enforces it in the database.
          // Nothing learned yet means the existing calculated target already
          // reflects the prediction — rewriting it would just add churn.
          let retargeted = false;
          if (targetAtStart?.source !== 'manual' && estimate.confidence !== 'predicted') {
            const next = calculateMacroTargets(
              macroInputFromProfile(profile, weightKg, estimate.expenditureKcal, now),
            );
            const savedTarget = await writeAdaptiveMacroTarget(userId, {
              calories: next.calories,
              protein: next.protein,
              carbs: next.carbs,
              fat: next.fat,
            }, isAccountCurrent);
            // A target the user saved while the write was in flight already won
            // in the database; keep showing theirs instead of this stale echo.
            if (!isAccountCurrent()) return 'skipped';
            if (savedTarget) macroTargetSaves.saved();
            if (savedTarget && sameMacroTarget(get().macroTarget, targetAtStart)) {
              set({ macroTarget: savedTarget });
            }
            retargeted = !!savedTarget;

            // Keep a record of the change, so the app can say what moved and
            // why. Only a real change from an earlier target is recorded. A
            // backend without the table refuses the write: the refresh goes on
            // exactly as before, and nothing is shown.
            if (savedTarget && targetAtStart && !sameMacros(targetAtStart, savedTarget)) {
              try {
                const recorded = await recordTargetChange({
                  user_id: userId,
                  changed_at: now.toISOString(),
                  old_calories: targetAtStart.calories,
                  old_protein: targetAtStart.protein,
                  old_carbs: targetAtStart.carbs,
                  old_fat: targetAtStart.fat,
                  new_calories: savedTarget.calories,
                  new_protein: savedTarget.protein,
                  new_carbs: savedTarget.carbs,
                  new_fat: savedTarget.fat,
                  expenditure_kcal: estimate.expenditureKcal,
                  expenditure_confidence: estimate.confidence === 'measured' ? 'measured' : 'learning',
                  // What the old target was built on: the burn learned before, else the profile's estimate.
                  old_expenditure_kcal: Math.round(
                    profile.expenditure_kcal != null
                      && (profile.expenditure_confidence === 'learning' || profile.expenditure_confidence === 'measured')
                      ? profile.expenditure_kcal
                      : predictedTdee,
                  ),
                  kg_per_week: estimate.kgPerWeek == null ? null : Math.round(estimate.kgPerWeek * 1000) / 1000,
                  goal_kg_per_week: Math.round(next.requestedRatePctPerWeek * weightKg * 10) / 1000,
                  mean_intake_kcal: estimate.meanIntakeKcal == null ? null : Math.round(estimate.meanIntakeKcal),
                  logged_days: estimate.loggedDayCount,
                  weigh_in_days: estimate.weighInDayCount,
                });
                if (isAccountCurrent()) set({ targetChange: recorded });
              } catch {
                // No table yet, or offline: the change simply goes unrecorded.
              }
            }
          }

          if (!isAccountCurrent() || !sameAdaptiveInputs(get().nutritionProfile, profile)) {
            return retargeted ? 'updated' : 'skipped';
          }

          // Stamp the profile only after the target write, so a failed target
          // write is retried on the next visit instead of a week later. Only the
          // expenditure columns are written, never the snapshot's goal or rate.
          const saved = await saveExpenditure(userId, {
            expenditure_kcal: estimate.expenditureKcal,
            expenditure_confidence: estimate.confidence,
            expenditure_updated_at: now.toISOString(),
          });
          // A profile edit that landed during the write already set its own row.
          if (!isAccountCurrent()) return retargeted ? 'updated' : 'unchanged';
          nutritionProfileSaves.saved();
          if (sameAdaptiveInputs(get().nutritionProfile, profile)) set({ nutritionProfile: saved });

          return retargeted ? 'updated' : 'unchanged';
        } catch (error) {
          // Adaptive targets are an enhancement. A failure here must never take
          // down the screen that triggered it.
          console.warn('[adaptive] refresh failed', error);
          return 'failed';
        }
      })();

      adaptiveRefreshFlights.set(owner, run);
      void run.finally(() => {
        if (adaptiveRefreshFlights.get(owner) === run) adaptiveRefreshFlights.delete(owner);
      });
      return run;
    },

    fetchTargetChange: async () => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;
      try {
        const change = await readLatestTargetChange(userId);
        if (isAccountCurrent() && !deepEqual(get().targetChange, change)) set({ targetChange: change });
      } catch {
        // No table on this backend yet, or offline: show nothing new, say nothing.
      }
    },

    undoTargetChange: async (change) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId) throw new Error('You are signed out. Sign in and try again.');
      if (!isAccountCurrent() || change.user_id !== userId) return false;

      // Back to the old figures, still adaptive so next Monday's update can move
      // them again. Only while the target is still the adaptive one this change
      // set: a target typed by hand (or any other kind), or a newer one, is
      // never overwritten.
      const next = newMacros(change);
      const { data, error } = await supabase
        .from('macro_targets')
        .update({ ...oldMacros(change), source: 'adaptive', updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('source', 'adaptive')
        .eq('calories', next.calories)
        .eq('protein', next.protein)
        .eq('carbs', next.carbs)
        .eq('fat', next.fat)
        .select()
        .maybeSingle();
      if (error) throw error;
      if (!isAccountCurrent()) return false;
      if (!data) {
        // The target moved on: read it again so the screen stops offering Undo.
        void get().fetchMacroTarget();
        return false;
      }
      macroTargetSaves.saved();
      set({ macroTarget: data, macroTargetLoadedForUserId: userId });

      // The old target is back whatever happens here. If this mark is lost, the
      // line simply stops showing, since the target no longer matches the change.
      const undoneAt = new Date().toISOString();
      try {
        const undone = await markTargetChangeUndone(change, undoneAt);
        if (isAccountCurrent()) set({ targetChange: undone });
      } catch {
        if (isAccountCurrent() && get().targetChange?.id === change.id) {
          set({ targetChange: { ...change, undone_at: undoneAt } });
        }
      }
      return true;
    },

    readBurnProgress: () => readBurnProgress(get().nutritionProfile),
  };
}
