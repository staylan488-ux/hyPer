import type { MuscleGroup } from '@/types';

/**
 * Muscle shading rules for Progress's anatomy figure: grades how far each
 * drawn muscle is through this week's planned sets, plus RGB colour helpers.
 */

export const MAQUETTE_MUSCLES: readonly MuscleGroup[] = [
  'chest',
  'core',
  'traps',
  'back',
  'front_delts',
  'side_delts',
  'rear_delts',
  'biceps',
  'triceps',
  'glutes',
  'quads',
  'hamstrings',
  'calves',
];

// ═══════════════════════════════════
// SHADING
// ═══════════════════════════════════

/**
 * How far a muscle is through the week: nothing done, under way (some of its
 * planned sets done), or done (all of them, or any sets with no plan to count
 * against). Never a warning: done past the plan is still done.
 */
export type MuscleProgressState = 'untouched' | 'under_way' | 'done';

/** Ink share for each state, for the drawn figures. */
const STATE_INK: Record<MuscleProgressState, number> = {
  untouched: 0,
  under_way: 0.3,
  done: 0.62,
};

export interface MuscleShade {
  muscle: MuscleGroup;
  state: MuscleProgressState;
  /** 0 = bare porcelain, 1 = full ink. */
  ink: number;
  /** Sets done this week. */
  done: number;
  /** Sets planned this week; null with no plan. */
  planned: number | null;
}

export function progressState(done: number, planned: number | null): MuscleProgressState {
  if (!(done > 0)) return 'untouched';
  if (planned === null || done >= planned) return 'done';
  return 'under_way';
}

/**
 * Shade for every drawn muscle from this week's done and planned sets per
 * muscle (src/lib/muscleVolume's counts, where shoulders already count as
 * front delts). `planned` is null with no plan: anything trained is done.
 */
export function shadeMuscles(done: ReadonlyMap<string, number>, planned: ReadonlyMap<string, number> | null): Map<MuscleGroup, MuscleShade> {
  const shades = new Map<MuscleGroup, MuscleShade>();
  for (const muscle of MAQUETTE_MUSCLES) {
    const doneSets = done.get(muscle) ?? 0;
    const plannedSets = planned ? planned.get(muscle) ?? 0 : null;
    const state = progressState(doneSets, plannedSets);
    shades.set(muscle, { muscle, state, ink: STATE_INK[state], done: doneSets, planned: plannedSets });
  }
  return shades;
}

// ═══════════════════════════════════
// COLOUR
// ═══════════════════════════════════

export type Rgb = [number, number, number];

export function parseColor(input: string, fallback: Rgb): Rgb {
  const value = input.trim();
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].split('').map((d) => d + d).join('') : hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16) / 255) as Rgb;
  }
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255];
  return fallback;
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

export function rgbToCss([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}
