import type { StoreApi } from 'zustand';
import { supabase } from '@/lib/supabase';
import { getSessionUserId } from '@/lib/sessionUser';
import { userAwaitingRefresh } from '@/lib/storedSession';
import { captureAccountScope } from '@/lib/accountScope';
import { createReadFlight } from '@/lib/singleFlight';
import { parseWorkoutNotes } from '@/lib/workoutNotes';
import { withoutSessionMarks } from '@/lib/exerciseSubstitution';
import { deepEqual, normalizeFlexiblePlanItems } from '@/lib/workoutMutations';
import type { FlexDayTemplate, Split, SplitDay, Workout, WorkoutMode } from '@/types';
import type { AppState, HydrationPart } from '@/stores/appStore';

const WORKOUT_MODE_STORAGE_KEY = 'program:workout-mode';

function readWorkoutModeFallback(): WorkoutMode {
  try {
    const stored = globalThis.localStorage?.getItem(WORKOUT_MODE_STORAGE_KEY);
    return stored === 'flexible' ? 'flexible' : 'split';
  } catch {
    return 'split';
  }
}

function writeWorkoutModeFallback(mode: WorkoutMode): void {
  try {
    globalThis.localStorage?.setItem(WORKOUT_MODE_STORAGE_KEY, mode);
  } catch {
    // no-op
  }
}

// An account's mode switch whose cloud save has not landed yet. It wins over
// what the cloud reads back, and the next read sends it again.
function pendingWorkoutModeKey(userId: string): string {
  return `${WORKOUT_MODE_STORAGE_KEY}:pending:${userId}`;
}

function readPendingWorkoutMode(userId: string): WorkoutMode | null {
  try {
    const stored = globalThis.localStorage?.getItem(pendingWorkoutModeKey(userId));
    return stored === 'flexible' || stored === 'split' ? stored : null;
  } catch {
    return null;
  }
}

function writePendingWorkoutMode(userId: string, mode: WorkoutMode | null): void {
  try {
    if (mode) globalThis.localStorage?.setItem(pendingWorkoutModeKey(userId), mode);
    else globalThis.localStorage?.removeItem(pendingWorkoutModeKey(userId));
  } catch {
    // no-op
  }
}

// Activates the target before deactivating the rest, so a failure part-way
// leaves two active rows (the newest still wins) rather than none.
// `activated` reports whether the first step took effect. An update that
// matches no row (deleted elsewhere, or hidden by RLS) returns no error, so the
// returned rows are checked before anything is deactivated.
async function activateSplitRow(
  splitId: string,
  userId: string,
): Promise<{ ok: boolean; activated: boolean; reason?: string }> {
  const { data: activatedRows, error: activateError } = await supabase
    .from('splits')
    .update({ is_active: true })
    .eq('id', splitId)
    .select('id');
  if (activateError || !activatedRows?.length) {
    return { ok: false, activated: false, reason: 'Could not set the active program. Try again.' };
  }

  const { error: deactivateError } = await supabase
    .from('splits')
    .update({ is_active: false })
    .eq('user_id', userId)
    .neq('id', splitId);
  if (deactivateError) {
    return { ok: false, activated: true, reason: 'Could not deactivate your other programs. Try again.' };
  }

  return { ok: true, activated: true };
}

// Screens call the same reads on every mount (Today, Train and Program each
// load splits, the live workout, the mode and templates), so concurrent calls
// share one request.
const splitsFlight = createReadFlight();
const workoutModeFlight = createReadFlight();
// Mode saves run one at a time, so an older one never lands after a newer one.
let workoutModeSave: Promise<void> = Promise.resolve();
// Moves with every mode switch; a save queued before the latest switch is dropped.
let workoutModeSwitches = 0;
const flexTemplatesFlight = createReadFlight();

/** Saves the mode to the account; it stays pending on this device until a save lands. */
function saveWorkoutMode(userId: string, mode: WorkoutMode, isAccountCurrent: () => boolean): Promise<void> {
  const switchedAt = workoutModeSwitches;
  const send = workoutModeSave.then(async () => {
    if (switchedAt !== workoutModeSwitches || !isAccountCurrent()) return;
    const { error } = await supabase
      .from('program_preferences')
      .upsert({
        user_id: userId,
        workout_mode: mode,
      }, {
        onConflict: 'user_id',
      });
    // Reads that ran meanwhile may hold the old mode.
    if (isAccountCurrent()) workoutModeFlight.invalidate();
    if (error) {
      console.error('Error saving workout mode remotely, kept local mode:', error);
      return;
    }
    // A switch made while this save ran is still to send.
    if (switchedAt === workoutModeSwitches) writePendingWorkoutMode(userId, null);
  });
  workoutModeSave = send.catch(() => undefined);
  return send;
}

export function resetProgramSlice() {
  splitsFlight.invalidate();
  workoutModeFlight.invalidate();
  flexTemplatesFlight.invalidate();
}

export type CreateSplitInput = Omit<Split, 'id' | 'user_id' | 'days'> & {
  days: {
    day_name: string;
    day_order: number;
    exercises?: {
      exercise_id: string;
      target_sets: number;
      target_reps_min: number;
      target_reps_max: number;
      exercise_order: number;
      notes?: string | null;
      superset_group_id?: string | null;
    }[];
  }[];
};

export interface ProgramSlice {
  activeSplit: Split | null;
  splits: Split[];
  workoutMode: WorkoutMode;
  flexTemplates: FlexDayTemplate[];

  // Split actions
  /** force: read again even if a read is running; pass it after a write. */
  fetchSplits: (options?: { force?: boolean }) => Promise<void>;
  createSplit: (split: CreateSplitInput) => Promise<Split | null>;
  deleteSplit: (id: string) => Promise<{ ok: boolean; reason?: string }>;
  setActiveSplit: (splitId: string) => Promise<{ ok: boolean; reason?: string }>;
  /**
   * Adds an exercise to the end of a program day (3 × 8–12, as a movement
   * added in a workout starts), unless the day already has it; throws when
   * it doesn't save. The programs are read again after.
   */
  addExerciseToProgramDay: (splitDayId: string, exerciseId: string) => Promise<void>;

  // Workout mode & flexible templates
  fetchWorkoutMode: () => Promise<void>;
  setWorkoutMode: (mode: WorkoutMode) => Promise<{ ok: boolean; reason?: string }>;
  /** force: read again even if a read is running; pass it after a write. */
  fetchFlexTemplates: (options?: { force?: boolean }) => Promise<void>;
  startFlexibleWorkoutFromTemplate: (label: string) => Promise<Workout | null>;
  renameFlexTemplate: (
    templateId: string,
    nextLabel: string,
    allowOverwrite?: boolean,
  ) => Promise<{ ok: boolean; conflictLabel?: string; reason?: string }>;
  deleteFlexTemplate: (templateId: string) => Promise<void>;
  // movementNotesOverride: the notes on screen; a key there wins over the saved notes.
  saveFlexibleTemplateFromCurrentWorkout: (movementNotesOverride?: Record<string, string>) => Promise<void>;
}

// Per-account program data (workoutMode is a device preference reloaded by
// fetchWorkoutMode, so it stays out of initialAppData).
export const initialProgramData = {
  activeSplit: null as Split | null,
  splits: [] as Split[],
  flexTemplates: [] as FlexDayTemplate[],
};

export function createProgramSlice(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  markHydrated: (userId: string, part: HydrationPart) => void,
): ProgramSlice {
  return {
    ...initialProgramData,
    workoutMode: 'split',

    fetchSplits: async (options) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;
      if (options?.force) splitsFlight.invalidate();

      return splitsFlight.run(userId, async (isCurrent) => {
        const { data: splits } = await supabase
          .from('splits')
          .select(`
            *,
            days:split_days (
              *,
              exercises:split_exercises (
                *,
                exercise:exercises (*)
              )
            )
          `)
          .eq('user_id', userId)
          .order('created_at', { ascending: false });

        if (splits && isCurrent() && isAccountCurrent()) {
          const formattedSplits = splits.map((split) => ({
            ...split,
            days: split.days
              .map((day: SplitDay) => ({
                ...day,
                exercises: [...(day.exercises || [])].sort((a, b) => a.exercise_order - b.exercise_order),
              }))
              .sort((a: SplitDay, b: SplitDay) => a.day_order - b.day_order),
          }));

          // Unchanged content keeps the existing references, so effects keyed on
          // activeSplit (schedule, plan, calendar) don't refetch on every visit.
          if (!deepEqual(get().splits, formattedSplits)) {
            const active = formattedSplits.find((s: Split) => s.is_active);
            set({
              splits: formattedSplits,
              activeSplit: active || null,
            });
          }
          markHydrated(userId, 'splits');
        }
      });
    },

    createSplit: async (splitData) => {
      const userId = await getSessionUserId();
      if (!userId) return null;

      // Inserted inactive: a failed create must never replace the program in use.
      const { data: split, error } = await supabase
        .from('splits')
        .insert({
          user_id: userId,
          name: splitData.name,
          description: splitData.description,
          days_per_week: splitData.days_per_week,
          is_active: false,
        })
        .select()
        .single();

      if (error || !split) return null;

      // One transactional call writes every day and exercise. Order comes from
      // the array position, and rows without an id take the RPC's insert branch.
      const { error: snapshotError } = await supabase.rpc('save_split_snapshot', {
        p_split_id: split.id,
        p_name: splitData.name,
        p_description: splitData.description,
        p_days_per_week: splitData.days_per_week,
        p_days: splitData.days.map((day, i) => ({
          day_name: day.day_name,
          day_order: i,
          exercises: (day.exercises ?? []).map((ex, j) => ({
            exercise_id: ex.exercise_id,
            target_sets: ex.target_sets,
            target_reps_min: ex.target_reps_min,
            target_reps_max: ex.target_reps_max,
            exercise_order: j,
            notes: ex.notes ?? null,
            superset_group_id: ex.superset_group_id ?? null,
          })),
        })),
      });

      // Best effort cleanup; if the delete also fails the leftover stays inactive.
      const discard = async () => {
        await supabase.from('splits').delete().eq('id', split.id);
      };

      if (snapshotError) {
        await discard();
        return null;
      }

      if (splitData.is_active) {
        const activation = await activateSplitRow(split.id, userId);
        if (!activation.activated) {
          await discard();
          return null;
        }
      }

      await get().fetchSplits({ force: true });
      return { ...split, is_active: splitData.is_active } as Split;
    },

    deleteSplit: async (id) => {
      const isAccountCurrent = captureAccountScope();
      const { error } = await supabase.from('splits').delete().eq('id', id);
      if (error) return { ok: false, reason: 'Could not delete the program. Try again.' };
      // Prevent an in-flight read from before the delete from restoring it.
      splitsFlight.invalidate();
      if (isAccountCurrent()) {
        const nextSplits = get().splits.filter((split) => split.id !== id);
        const nextActive = get().activeSplit?.id === id
          ? (nextSplits.find((split) => split.is_active) ?? null)
          : get().activeSplit;
        set({ splits: nextSplits, activeSplit: nextActive });
      }
      return { ok: true };
    },

    setActiveSplit: async (splitId) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId) return { ok: false, reason: 'Not signed in.' };

      const activation = await activateSplitRow(splitId, userId);
      if (!activation.activated) {
        return { ok: false, reason: activation.reason };
      }

      splitsFlight.invalidate();
      if (!activation.ok) {
        // A partial write still changed rows, so show what the database now holds.
        await get().fetchSplits({ force: true });
        return { ok: false, reason: activation.reason };
      }

      if (isAccountCurrent()) {
        const currentSplits = get().splits;
        if (currentSplits.some((split) => split.id === splitId)) {
          const nextSplits = currentSplits.map((split) => ({
            ...split,
            is_active: split.id === splitId,
          }));
          const nextActive = nextSplits.find((split) => split.id === splitId) ?? null;
          set({ splits: nextSplits, activeSplit: nextActive });
        } else {
          await get().fetchSplits({ force: true });
        }
      }
      return { ok: true };
    },

    addExerciseToProgramDay: async (splitDayId, exerciseId) => {
      const failed = 'Could not add it to your program. Try again.';
      const { data: rows, error: readError } = await supabase
        .from('split_exercises')
        .select('exercise_id, exercise_order')
        .eq('split_day_id', splitDayId);
      if (readError || !rows) throw new Error(failed);
      if (!rows.some((row) => row.exercise_id === exerciseId)) {
        const lastOrder = rows.reduce((highest, row) => Math.max(highest, Number(row.exercise_order) || 0), -1);
        const { error } = await supabase.from('split_exercises').insert({
          split_day_id: splitDayId,
          exercise_id: exerciseId,
          target_sets: 3,
          target_reps_min: 8,
          target_reps_max: 12,
          exercise_order: lastOrder + 1,
          notes: null,
          superset_group_id: null,
        });
        if (error) throw new Error(failed);
      }
      await get().fetchSplits({ force: true });
    },

    fetchWorkoutMode: async () => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!isAccountCurrent()) return;
      if (!userId) {
        set({ workoutMode: readWorkoutModeFallback() });
        return;
      }

      return workoutModeFlight.run(userId, async (isCurrent) => {
        const { data, error } = await supabase
          .from('program_preferences')
          .select('workout_mode')
          .eq('user_id', userId)
          .maybeSingle();

        // A mode switch made while this read ran wins over what it read.
        if (!isCurrent() || !isAccountCurrent()) return;
        // So does one made earlier whose save has not landed.
        const pendingMode = readPendingWorkoutMode(userId);
        const fallbackMode = pendingMode ?? readWorkoutModeFallback();

        if (error) {
          console.error('Error fetching workout mode, using local fallback:', error);
          set({ workoutMode: fallbackMode });
          return;
        }

        const mode = pendingMode ?? ((data?.workout_mode as WorkoutMode) || fallbackMode);
        set({ workoutMode: mode });
        writeWorkoutModeFallback(mode);
        markHydrated(userId, 'mode');
        if (pendingMode) void saveWorkoutMode(userId, pendingMode, isAccountCurrent).catch(() => undefined);
      });
    },

    setWorkoutMode: async (mode) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkout } = get();

      if (currentWorkout && !currentWorkout.completed) {
        return { ok: false, reason: 'Finish current workout before switching modes.' };
      }

      // Reads running now, or until the save lands, may still see the old mode.
      workoutModeFlight.invalidate();
      const switchedAt = ++workoutModeSwitches;
      set({ workoutMode: mode });
      writeWorkoutModeFallback(mode);

      const isLatest = () => isAccountCurrent() && switchedAt === workoutModeSwitches;
      // An expired sign-in is refreshed first, which can take long or fail: the
      // app may be closed by then, so what is still to send is noted before it.
      const waiting = await userAwaitingRefresh();
      if (waiting && isLatest()) writePendingWorkoutMode(waiting.id, mode);
      const userId = await getSessionUserId();
      if (!userId || !isLatest()) return { ok: true };

      // Pending before the request, so a failed save (or a closed app) is sent again.
      writePendingWorkoutMode(userId, mode);
      await saveWorkoutMode(userId, mode, isAccountCurrent);
      return { ok: true };
    },

    fetchFlexTemplates: async (options) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return;
      if (options?.force) flexTemplatesFlight.invalidate();

      return flexTemplatesFlight.run(userId, async (isCurrent) => {
        const { data, error } = await supabase
          .from('flex_day_templates')
          .select('id, user_id, label, items')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false });

        if (error) {
          console.error('Error fetching flex templates:', error);
          return;
        }
        if (!isCurrent() || !isAccountCurrent()) return;

        const templates = (data || []).map((row) => ({
          id: row.id,
          user_id: row.user_id,
          label: row.label,
          items: normalizeFlexiblePlanItems(row.items),
        } as FlexDayTemplate));

        if (!deepEqual(get().flexTemplates, templates)) set({ flexTemplates: templates });
      });
    },

    startFlexibleWorkoutFromTemplate: async (label) => {
      const trimmed = label.trim();
      if (!trimmed) return null;

      return get().startFlexibleWorkout(trimmed, trimmed);
    },

    renameFlexTemplate: async (templateId, nextLabel, allowOverwrite = false) => {
      const isAccountCurrent = captureAccountScope();
      const trimmed = nextLabel.trim();
      if (!trimmed) return { ok: false, reason: 'Template label is required.' };

      const userId = await getSessionUserId();
      if (!userId || !isAccountCurrent()) return { ok: false, reason: 'Not signed in.' };

      const { flexTemplates } = get();
      const sourceTemplate = flexTemplates.find((template) => template.id === templateId);
      if (!sourceTemplate) return { ok: false, reason: 'Template not found.' };

      if (sourceTemplate.label === trimmed) {
        return { ok: true };
      }

      const lowered = trimmed.toLowerCase();
      const conflictTemplate = flexTemplates.find((template) => (
        template.id !== templateId && template.label.trim().toLowerCase() === lowered
      ));

      if (conflictTemplate && !allowOverwrite) {
        return { ok: false, conflictLabel: conflictTemplate.label };
      }

      if (conflictTemplate && allowOverwrite) {
        // The confirmation compares names without case, the database does not.
        // Replace the exact quick start the person agreed to overwrite.
        const { data: replaced, error: overwriteError } = await supabase
          .from('flex_day_templates')
          .update({ label: trimmed, items: sourceTemplate.items })
          .eq('id', conflictTemplate.id)
          .eq('user_id', userId)
          .select('id')
          .maybeSingle();

        if (overwriteError || !replaced || !isAccountCurrent()) {
          if (overwriteError) console.error('Error overwriting flexible template label:', overwriteError);
          return { ok: false, reason: 'Could not overwrite existing template.' };
        }

        const { error: cleanupError } = await supabase
          .from('flex_day_templates')
          .delete()
          .eq('id', templateId)
          .eq('user_id', userId);

        if (cleanupError) {
          console.error('Error removing original template after overwrite:', cleanupError);
          return { ok: false, reason: 'Template overwrite partially failed.' };
        }

        flexTemplatesFlight.invalidate();
        if (isAccountCurrent()) {
          const updatedConflict: FlexDayTemplate = {
            ...conflictTemplate,
            label: trimmed,
            items: sourceTemplate.items,
          };
          set({
            flexTemplates: [
              updatedConflict,
              ...get().flexTemplates.filter((template) => template.id !== templateId && template.id !== conflictTemplate.id),
            ],
          });
        }
        return { ok: true };
      }

      const { error } = await supabase
        .from('flex_day_templates')
        .update({ label: trimmed })
        .eq('id', templateId)
        .eq('user_id', userId);

      if (error) {
        console.error('Error renaming flexible template:', error);
        return { ok: false, reason: 'Could not rename template.' };
      }

      flexTemplatesFlight.invalidate();
      if (isAccountCurrent()) {
        set({
          flexTemplates: get().flexTemplates.map((template) => (
            template.id === templateId ? { ...template, label: trimmed } : template
          )),
        });
      }
      return { ok: true };
    },

    deleteFlexTemplate: async (templateId) => {
      const isAccountCurrent = captureAccountScope();
      const userId = await getSessionUserId();
      if (!userId) return;

      const { error } = await supabase
        .from('flex_day_templates')
        .delete()
        .eq('id', templateId)
        .eq('user_id', userId);

      if (error) {
        console.error('Error deleting flexible template:', error);
        return;
      }

      // No read from before can bring the deleted template back.
      flexTemplatesFlight.invalidate();
      if (isAccountCurrent()) {
        set({ flexTemplates: get().flexTemplates.filter((template) => template.id !== templateId) });
      }
    },

    saveFlexibleTemplateFromCurrentWorkout: async (movementNotesOverride) => {
      const isAccountCurrent = captureAccountScope();
      const { currentWorkoutDayPlan, currentWorkout } = get();
      const userId = await getSessionUserId();
      if (!userId || !currentWorkoutDayPlan || !isAccountCurrent()) return;
      if (currentWorkout && currentWorkout.user_id !== userId) return;

      const label = currentWorkoutDayPlan.day_label.trim();
      if (!label) return;

      const movementNotes = parseWorkoutNotes(currentWorkout?.notes || null).movementNotes;
      const itemsWithNotes = currentWorkoutDayPlan.items.map((item) => {
        if (movementNotesOverride && item.exercise_id in movementNotesOverride) {
          return { ...item, notes: movementNotesOverride[item.exercise_id].trim() || null };
        }
        return { ...item, notes: movementNotes[item.exercise_id] ?? item.notes ?? null };
      }).map(withoutSessionMarks);

      const { error } = await supabase
        .from('flex_day_templates')
        .upsert({
          user_id: userId,
          label,
          items: itemsWithNotes,
        }, {
          onConflict: 'user_id,label',
        });

      if (error) {
        console.error('Error saving flexible template:', error);
        // Finish waits on this: a quick start that didn't save keeps the workout open to retry.
        throw new Error('Could not save the quick start. Check your connection and try again.');
      }

      if (isAccountCurrent()) await get().fetchFlexTemplates({ force: true });
    },
  };
}
