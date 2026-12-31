// The how-to animations' files, installed with the app so a gym with no signal
// still has them. Metro only bundles a file named in full, so each is written
// out here; tests/exerciseDemos.test.ts holds this list to the shared one.
import type { DemoSlug } from '@/lib/exerciseDemos';

export type DemoMedia = { still: number; movie: number };

export const DEMO_MEDIA: Record<DemoSlug, { light: DemoMedia; dark: DemoMedia }> = {
  'incline-dumbbell-bench-press': {
    light: { still: require('../../assets/demos/incline-dumbbell-bench-press/light.webp'), movie: require('../../assets/demos/incline-dumbbell-bench-press/light.mp4') },
    dark: { still: require('../../assets/demos/incline-dumbbell-bench-press/dark.webp'), movie: require('../../assets/demos/incline-dumbbell-bench-press/dark.mp4') },
  },
  'barbell-back-squat': {
    light: { still: require('../../assets/demos/barbell-back-squat/light.webp'), movie: require('../../assets/demos/barbell-back-squat/light.mp4') },
    dark: { still: require('../../assets/demos/barbell-back-squat/dark.webp'), movie: require('../../assets/demos/barbell-back-squat/dark.mp4') },
  },
  'lat-pulldown': {
    light: { still: require('../../assets/demos/lat-pulldown/light.webp'), movie: require('../../assets/demos/lat-pulldown/light.mp4') },
    dark: { still: require('../../assets/demos/lat-pulldown/dark.webp'), movie: require('../../assets/demos/lat-pulldown/dark.mp4') },
  },
};
