// The first moment of every how-to animation, to stand there until the phone has
// drawn it and where it cannot. Metro only bundles a file named in full, so each
// is written out here; tests/exerciseDemos.test.ts holds this list to the shared one.
import type { DemoSlug } from '@/lib/exerciseDemos';

export const DEMO_STILLS: Record<DemoSlug, { light: number; dark: number }> = {
  'flat-barbell-bench-press': { light: require('../../assets/demos/flat-barbell-bench-press/light.webp'), dark: require('../../assets/demos/flat-barbell-bench-press/dark.webp') },
  'flat-dumbbell-bench-press': { light: require('../../assets/demos/flat-dumbbell-bench-press/light.webp'), dark: require('../../assets/demos/flat-dumbbell-bench-press/dark.webp') },
  'incline-barbell-bench-press': { light: require('../../assets/demos/incline-barbell-bench-press/light.webp'), dark: require('../../assets/demos/incline-barbell-bench-press/dark.webp') },
  'incline-dumbbell-bench-press': { light: require('../../assets/demos/incline-dumbbell-bench-press/light.webp'), dark: require('../../assets/demos/incline-dumbbell-bench-press/dark.webp') },
  'machine-chest-press': { light: require('../../assets/demos/machine-chest-press/light.webp'), dark: require('../../assets/demos/machine-chest-press/dark.webp') },
  'push-up': { light: require('../../assets/demos/push-up/light.webp'), dark: require('../../assets/demos/push-up/dark.webp') },
  'pull-up': { light: require('../../assets/demos/pull-up/light.webp'), dark: require('../../assets/demos/pull-up/dark.webp') },
  'chin-up': { light: require('../../assets/demos/chin-up/light.webp'), dark: require('../../assets/demos/chin-up/dark.webp') },
  'lat-pulldown': { light: require('../../assets/demos/lat-pulldown/light.webp'), dark: require('../../assets/demos/lat-pulldown/dark.webp') },
  'seated-cable-row': { light: require('../../assets/demos/seated-cable-row/light.webp'), dark: require('../../assets/demos/seated-cable-row/dark.webp') },
  'one-arm-dumbbell-row': { light: require('../../assets/demos/one-arm-dumbbell-row/light.webp'), dark: require('../../assets/demos/one-arm-dumbbell-row/dark.webp') },
  'barbell-back-squat': { light: require('../../assets/demos/barbell-back-squat/light.webp'), dark: require('../../assets/demos/barbell-back-squat/dark.webp') },
  'bulgarian-split-squat': { light: require('../../assets/demos/bulgarian-split-squat/light.webp'), dark: require('../../assets/demos/bulgarian-split-squat/dark.webp') },
  'romanian-deadlift': { light: require('../../assets/demos/romanian-deadlift/light.webp'), dark: require('../../assets/demos/romanian-deadlift/dark.webp') },
  'dumbbell-romanian-deadlift': { light: require('../../assets/demos/dumbbell-romanian-deadlift/light.webp'), dark: require('../../assets/demos/dumbbell-romanian-deadlift/dark.webp') },
};
