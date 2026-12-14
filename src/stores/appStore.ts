import { create } from 'zustand';
import { invalidateAccountScope } from '@/lib/accountScope';
import { invalidateMovementHistoryCache } from '@/lib/movementHistory';
import { invalidatePreviousMovementNotesCache } from '@/lib/previousSetTargets';
import {
  createProgramSlice,
  initialProgramData,
  resetProgramSlice,
  type ProgramSlice,
} from '@/stores/programSlice';
import {
  createWorkoutSlice,
  getWorkoutWriteSeq,
  initialWorkoutData,
  resetWorkoutSlice,
  type WorkoutSlice,
} from '@/stores/workoutSlice';
import {
  createNutritionTargetsSlice,
  initialNutritionTargetsData,
  macroTargetSaves,
  nutritionProfileSaves,
  resetNutritionTargetsSlice,
  type AdaptiveRefreshStatus,
  type NutritionTargetsSlice,
} from '@/stores/nutritionTargetsSlice';

export type { AdaptiveRefreshStatus };
export { getWorkoutWriteSeq, macroTargetSaves, nutritionProfileSaves };

// Which of the reads behind hydratedForUserId have succeeded, and for whom.
export type HydrationPart = 'splits' | 'workout' | 'mode';

export interface AppState extends ProgramSlice, WorkoutSlice, NutritionTargetsSlice {
  /** The account whose splits, live workout and workout mode have each loaded
   * into this store at least once, so a screen can show them while it reads
   * again instead of a spinner. Null after a reset for another account. */
  hydratedForUserId: string | null;
}

// Per-account data, reset when a different account signs in. workoutMode is
// a device preference that fetchWorkoutMode reloads, so it stays out.
export const initialAppData = {
  ...initialProgramData,
  ...initialWorkoutData,
  ...initialNutritionTargetsData,
  hydratedForUserId: null as string | null,
} satisfies Partial<AppState>;

let hydration: { userId: string; loaded: Set<HydrationPart> } | null = null;

function markHydrated(userId: string, part: HydrationPart) {
  if (hydration?.userId !== userId) hydration = { userId, loaded: new Set() };
  hydration.loaded.add(part);
  if (part === 'workout') useAppStore.setState({ workoutLoadedForUserId: userId });
  if (hydration.loaded.size === 3 && useAppStore.getState().hydratedForUserId !== userId) {
    useAppStore.setState({ hydratedForUserId: userId });
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  ...createProgramSlice(set, get, markHydrated),
  ...createWorkoutSlice(set, get, markHydrated),
  ...createNutritionTargetsSlice(set, get),
  hydratedForUserId: initialAppData.hydratedForUserId,
}));

// Clears the in-memory copy of the previous account's data; every set is
// already saved, and each screen's fetch rebuilds the store for the new user.
// A read still running for the old account must not land afterwards, and
// screens show a spinner again until the new account's data has loaded.
export function resetAppData() {
  invalidateAccountScope();
  invalidateMovementHistoryCache();
  invalidatePreviousMovementNotesCache();
  resetNutritionTargetsSlice();
  resetWorkoutSlice();
  resetProgramSlice();
  hydration = null;
  useAppStore.setState(initialAppData);
}
