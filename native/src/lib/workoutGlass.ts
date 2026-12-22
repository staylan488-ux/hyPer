// What the workout's glass remembers from one page to the next: the layers
// that have been seen, and where it stood when the workout was finished.
import { create } from 'zustand';

import type { RestTimerSession } from '@/lib/restTimer';
import { useAppStore } from '@/stores/appStore';

import { pourOf } from './pourModel';

// A set logged since the glass was last up pours in when it comes back; what
// was done before the app opened is simply there.
const useSeen = create<{ workoutId: string | null; sets: string[] }>(() => ({ workoutId: null, sets: [] }));

function open({ currentWorkout: workout }: ReturnType<typeof useAppStore.getState>) {
  if (workout && workout.id !== useSeen.getState().workoutId) {
    useSeen.setState({ workoutId: workout.id, sets: pourOf({ sets: workout.sets, flexible: false }).sets });
  }
}
open(useAppStore.getState());
useAppStore.subscribe(open);

const layersIn = (workoutId: string) => (seen: { workoutId: string | null; sets: string[] }) => (seen.workoutId === workoutId ? seen.sets : undefined);

/** The sets in the block, from the floor up, as they were last shown. */
export const layersSeen = (workoutId: string) => layersIn(workoutId)(useSeen.getState());
export const useLayersSeen = (workoutId: string) => useSeen(layersIn(workoutId));
export function seeLayers(workoutId: string, sets: string[]) {
  const known = layersSeen(workoutId);
  if (known?.length === sets.length && sets.every((id, index) => known[index] === id)) return;
  useSeen.setState({ workoutId, sets });
}

/** Where the glass was, and the rest its last layer was still cooling with. */
export type GlassPlace = { x: number; y: number; width: number; height: number; rest: RestTimerSession | null };
type Measure = (done: (x: number, y: number, width: number, height: number) => void) => void;

let shown: Measure | null = null;
let kept: { workoutId: string; place: GlassPlace } | null = null;

/** The glass on the page in front. Returns what takes it away again. */
export function showGlass(measure: Measure) {
  shown = measure;
  return () => { if (shown === measure) shown = null; };
}

/** The workout is finished: its finished block starts from where the glass is now, if it is up. */
export function keepGlassPlace(workoutId: string, rest: RestTimerSession | null) {
  kept = null;
  shown?.((x, y, width, height) => {
    if (width > 0 && height > 0) kept = { workoutId, place: { x, y, width, height, rest } };
  });
}

export const glassPlace = (workoutId: string) => (kept?.workoutId === workoutId ? kept.place : null);
