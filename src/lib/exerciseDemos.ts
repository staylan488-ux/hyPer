/**
 * The movements that have a how-to animation: one rep by hyPer's own lifter,
 * drawn live in "How to do it" on the phone and as a silent movie in the guide
 * at thehyper.app/how-to/.
 *
 * Stricter than the written lines (src/lib/movementHowTo.ts), which match a
 * typed name as well: a picture of nearly the right lift teaches the wrong one.
 * So a demo belongs to a shared exercise by its exact stored name and
 * equipment, and never to one a person made. Everything else keeps its words.
 *
 * Adding one: docs/exercise-demos.md.
 */
import { gearName } from '@/lib/exerciseNames';
import type { Exercise } from '@/types';

export interface ExerciseDemo {
  /** Its file in native/modules/hyper-glass-field/ios/Resources, its folders under native/assets/demos and site/assets/demos, and its page at /how-to/. */
  slug: string;
  /** The shared exercise's stored name. */
  name: string;
  equipment: string;
  /** What the sample workout calls it, where that is shorter. */
  sampleName?: string;
  /** The guide lists them by this. */
  group: 'Press' | 'Pull' | 'Legs';
  /** Where the camera stands, in the words the guide uses. */
  view: string;
}

/** In the order the guide lists them. */
export const EXERCISE_DEMOS = [
  {
    slug: 'flat-barbell-bench-press',
    name: 'Flat Barbell Bench Press',
    equipment: 'barbell',
    sampleName: 'Barbell Bench Press',
    group: 'Press',
    view: 'Seen from the foot of the bench, a little to one side',
  },
  {
    slug: 'flat-dumbbell-bench-press',
    name: 'Flat Dumbbell Bench Press',
    equipment: 'dumbbell',
    group: 'Press',
    view: 'Seen from the foot of the bench, a little to one side',
  },
  {
    slug: 'incline-barbell-bench-press',
    name: 'Incline Barbell Bench Press',
    equipment: 'barbell',
    group: 'Press',
    view: 'Seen from the foot of the bench, a little to one side',
  },
  {
    slug: 'incline-dumbbell-bench-press',
    name: 'Incline Dumbbell Bench Press',
    equipment: 'dumbbell',
    sampleName: 'Incline Dumbbell Press',
    group: 'Press',
    view: 'Seen from the foot of the bench, a little to one side',
  },
  {
    slug: 'machine-chest-press',
    name: 'Machine Chest Press',
    equipment: 'machine',
    group: 'Press',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'push-up',
    name: 'Push-Up',
    equipment: 'bodyweight',
    group: 'Press',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'pull-up',
    name: 'Pull-Up',
    equipment: 'bodyweight',
    group: 'Pull',
    view: 'Seen from behind, turned to the side',
  },
  {
    slug: 'chin-up',
    name: 'Chin-Up',
    equipment: 'bodyweight',
    group: 'Pull',
    view: 'Seen from the front, turned to the side',
  },
  {
    slug: 'lat-pulldown',
    name: 'Lat Pulldown',
    equipment: 'cable',
    group: 'Pull',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'seated-cable-row',
    name: 'Seated Cable Row',
    equipment: 'cable',
    group: 'Pull',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'one-arm-dumbbell-row',
    name: 'One-Arm Dumbbell Row',
    equipment: 'dumbbell',
    group: 'Pull',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'barbell-back-squat',
    name: 'Barbell Back Squat',
    equipment: 'barbell',
    sampleName: 'Back Squat',
    group: 'Legs',
    view: 'Seen from behind, turned to the side',
  },
  {
    slug: 'bulgarian-split-squat',
    name: 'Bulgarian Split Squat',
    equipment: 'dumbbell',
    group: 'Legs',
    view: 'Seen from the side, turned to the front',
  },
  {
    slug: 'romanian-deadlift',
    name: 'Romanian Deadlift',
    equipment: 'barbell',
    group: 'Legs',
    view: 'Seen from behind, turned to the side',
  },
  {
    slug: 'dumbbell-romanian-deadlift',
    name: 'Dumbbell Romanian Deadlift',
    equipment: 'dumbbell',
    group: 'Legs',
    view: 'Seen from the side, turned to the front',
  },
] as const satisfies readonly ExerciseDemo[];

export type DemoSlug = (typeof EXERCISE_DEMOS)[number]['slug'];

/** An exercise's demo, or null. A row whose owner is unknown counts as private. */
export function exerciseDemo(exercise: Pick<Exercise, 'name' | 'user_id' | 'equipment'> | null | undefined): (typeof EXERCISE_DEMOS)[number] | null {
  if (!exercise || exercise.user_id !== null) return null;
  const gear = gearName(exercise.equipment);
  return EXERCISE_DEMOS.find((demo) => demo.equipment === gear && (demo.name === exercise.name || ('sampleName' in demo && demo.sampleName === exercise.name))) ?? null;
}
