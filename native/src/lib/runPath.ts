import { DEFAULT_AUTO_LAP, autoLapDistanceM, isAutoLapValid, type AutoLapChoice } from '@/lib/runDisplay';
import type { RunMode } from '@/lib/runTracker';

// The run ahead as a path of glass (HyperPathView): whole for a long run, cut
// into stones for splits. This is where it stands on the screen, how long its
// stones are, and what the page says about it.

/** A split's length, as the row of them says it, and in full. */
export const SPLIT_CHOICES: { value: AutoLapChoice; label: string; spoken: string }[] = [
  { value: '100', label: '100', spoken: 'Every 100 meters' },
  { value: '200', label: '200', spoken: 'Every 200 meters' },
  { value: '400', label: '400', spoken: 'Every 400 meters' },
  { value: '1600', label: '1600', spoken: 'Every 1600 meters' },
  { value: 'custom', label: 'Custom', spoken: 'Custom distance' },
  { value: 'off', label: 'By hand', spoken: 'By hand, each time you tap Split' },
];

export const MODE_LINE = 'One unbroken run, with your pace as you go.';

/** What the splits chosen do, or null while the distance typed can't be one. */
export function splitLine(choice: AutoLapChoice, customMetres: string): string | null {
  if (!isAutoLapValid(choice, customMetres)) return null;
  const metres = autoLapDistanceM(choice, customMetres);
  return metres === null ? 'A new split each time you tap Split.' : `A new split every ${metres.toLocaleString('en-US', { useGrouping: metres >= 10_000 })} m, hands free.`;
}

/** How long a stone is along the path: longer for a longer split, without the shortest or the longest getting lost. */
export function stoneLength(metres: number): number {
  return Math.min(11, Math.max(0.62, 0.95 * (metres / 100) ** 0.665));
}

/** The path a run takes: how it is cut, and how long its stones are. */
export function pathOf(mode: RunMode, choice: AutoLapChoice, customMetres: string): { cut: 0 | 1 | 2; stone: number } {
  // A distance half typed keeps the stones of the usual one.
  const metres = autoLapDistanceM(isAutoLapValid(choice, customMetres) ? choice : DEFAULT_AUTO_LAP, customMetres);
  return { cut: mode === 'free' ? 0 : metres === null ? 2 : 1, stone: stoneLength(metres ?? 400) };
}

export type PathStage = { horizon: number; feet: number; focal: number };

/** Where the path stands between the words over it and the choices under it. */
export function pathStage(width: number, from: number, to: number): PathStage {
  const feet = to + 10, horizon = from + Math.max(34, (feet - from) * 0.15);
  return { horizon, feet, focal: Math.max(80, Math.min(width, ((feet - horizon) * 420) / 458)) };
}

/** Once the run starts: opened out past the screen, so the path runs in at its bottom edge and out at its top. */
export const openStage = (height: number): PathStage => ({ horizon: height * -0.066, feet: height * 1.2, focal: height * 0.55 });

/**
 * How far down the screen the words beside the path stand: level with the
 * first stone, or with larger text (`text`, 1 at iOS's own size) further along,
 * where the path leaves them more room.
 */
export const besidePath = ({ horizon, focal }: PathStage, text = 1) => horizon + focal * (0.55 - 0.6 * Math.min(0.35, Math.max(0, text - 1)));

const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Where the path's left edge is this far down the screen: PathShaders.swift bends it the same way. */
export function pathEdge(width: number, y: number, { horizon, focal }: PathStage): number {
  const z = (focal * 1.395) / Math.max(1, y - horizon);
  const side = smooth(1.2, 6.5, z) * z * (0.235 * Math.sin(z * 0.235 - 1.02) + 0.05 * Math.sin(z * 0.46 + 0.6));
  return width / 2 + (focal * (side - 0.535)) / z;
}
