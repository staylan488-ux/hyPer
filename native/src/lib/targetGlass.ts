// Pure: the day's target as one full orb of glass (TargetsGlass). Protein, carbs and fat are its
// layers, each as big as its share of the calories, and a change to one is made up by the others.
import {
  carbShare,
  editTargetField,
  rebalanceMacros,
  targetDrift,
  TARGET_DRIFT_WARNING_PCT,
  type TargetDraft,
  type TargetNumbers,
} from '@/lib/settingsUx';
import { kgToUnit, type WeightUnit } from '@/lib/weightDisplayCore';

import { formatWhole } from './format';

export type Macro = 'protein' | 'carbs' | 'fat';
export type Target = Macro | 'calories';

/** From the crown of the orb down, as the page reads. */
export const MACROS: readonly Macro[] = ['protein', 'carbs', 'fat'];
export const MACRO_NAMES: Record<Macro, string> = { protein: 'Protein', carbs: 'Carbs', fat: 'Fat' };
export const KCAL: Record<Macro, number> = { protein: 4, carbs: 4, fat: 9 };

const GRAM_STEP = 5;
const KCAL_STEP = 50;
/** The orb is for nudging a day's calories. Anything past these is typed. */
const LEAST_KCAL = 800;
const MOST_KCAL = 8000;

/** Each macro's part of the calories. They come to less than 1 when the macros don't fill the day. */
export function sharesOf({ calories, protein, carbs, fat }: TargetNumbers): [number, number, number] {
  const day = Math.max(1, calories);
  return [(Math.max(0, protein) * 4) / day, (Math.max(0, carbs) * 4) / day, (Math.max(0, fat) * 9) / day];
}

// ── Where the layers lie ──────────────────────────────────────

/** How much of the orb's face lies below this height, which runs from -1 at its foot to 1 at its crown. */
export function shareBelow(height: number): number {
  const h = Math.max(-1, Math.min(1, height));
  return (h * Math.sqrt(1 - h * h) + Math.asin(h)) / Math.PI + 0.5;
}

/** The height glass comes to when it takes up this much of the face: the other way round. */
export function heightOf(share: number): number {
  let low = -1, high = 1;
  for (let step = 0; step < 26; step += 1) {
    const middle = (low + high) / 2;
    if (shareBelow(middle) < share) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** The top of each layer, in the order of MACROS. */
export function layerTops(shares: readonly number[]): [number, number, number] {
  const whole = Math.max(1, shares[0] + shares[1] + shares[2]);
  const [protein, carbs, fat] = shares.map((share) => share / whole);
  return [heightOf(protein + carbs + fat), heightOf(carbs + fat), heightOf(fat)];
}

/** The layer at this height, or null in the empty glass above them. */
export function layerAt(height: number, tops: readonly number[]): Macro | null {
  return height > tops[0] + 0.04 ? null : height > tops[1] ? 'protein' : height > tops[2] ? 'carbs' : 'fat';
}

/** Where each one's words go, down from the orb's middle: beside its layer, and clear of each other. */
export function labelPlaces(tops: readonly number[], radius: number, apart: number): [number, number, number] {
  const limit = radius - apart * 0.25;
  const middle = [(tops[0] + tops[1]) / 2, (tops[1] + tops[2]) / 2, (tops[2] - 1) / 2].map((height) => -height * radius);
  const places = middle.map((y) => Math.max(-limit, Math.min(limit, y)));
  places[1] = Math.max(places[1], places[0] + apart);
  places[2] = Math.max(places[2], places[1] + apart);
  // Pushed past the foot: back up, the last one first.
  places[2] = Math.min(places[2], limit);
  places[1] = Math.min(places[1], places[2] - apart);
  places[0] = Math.min(places[0], places[1] - apart);
  return [places[0], places[1], places[2]];
}

/** How tall one's words are, and how much of the page's width they need with the line to the layer. */
export const LABEL = 54;
const WORDS = 112;
/** The number and its reason over the orb. */
export const HEAD = 112;
const MARGIN = 16;

/**
 * The orb is as big as the page has room for, `free` points of it from the bar
 * down to the tab bar, and never so small that the words beside it would
 * touch: the page scrolls before that. With `large` text they go under it.
 */
export function orbRadius(width: number, free: number, text: number, large: boolean): number {
  if (large) return Math.round(Math.min(104, width / 2 - MARGIN));
  const foot = 126 + 100 * text;
  const room = Math.min((width - MARGIN - WORDS * text) / 2, (free - HEAD * text - foot - 28) / 2);
  return Math.round(Math.max(LABEL * text * 1.56, room));
}

// ── Changing one ──────────────────────────────────────────────

/** The most of it the day has room for, given what stays put. */
function most(draft: TargetDraft, macro: Macro): number {
  const left = draft.calories - (macro === 'protein' ? 0 : draft.protein * 4);
  return Math.max(0, Math.floor(left / KCAL[macro]));
}

/**
 * The targets with one macro at `grams`, still adding up to the calories.
 * Protein is made up by carbs and fat, which keep the split they had
 * (`share`); carbs by fat, and fat by carbs. It makes them set by hand.
 */
export function withMacro(draft: TargetDraft, macro: Macro, grams: number, share: number): TargetDraft {
  const next = editTargetField(draft, macro, String(Math.round(Math.max(0, Math.min(most(draft, macro), grams)))));
  return rebalanceMacros(next, share, macro === 'protein' ? {} : { [macro]: true });
}

/** The targets at another number of calories: protein stays, carbs and fat keep their split. */
export function withCalories(draft: TargetDraft, calories: number, share: number): TargetDraft {
  return rebalanceMacros(editTargetField(draft, 'calories', String(Math.round(calories))), share, {});
}

/** The split carbs and fat keep through the changes that follow. */
export const splitOf = (draft: TargetNumbers) => carbShare(draft);

/** One step up or down, onto the next round number; null when the day has no room for it. */
export function stepTarget(draft: TargetDraft, target: Target, by: 1 | -1, share: number): TargetDraft | null {
  const size = target === 'calories' ? KCAL_STEP : GRAM_STEP, now = draft[target];
  const next = by > 0 ? (Math.floor(now / size) + 1) * size : (Math.ceil(now / size) - 1) * size;
  if (target === 'calories') {
    // Never less than the protein already in it. Typed past either end, they can still be stepped back.
    return (by > 0 && next > MOST_KCAL) || (by < 0 && next < Math.max(LEAST_KCAL, draft.protein * 4)) ? null : withCalories(draft, next, share);
  }
  return next < 0 || next > most(draft, target) ? null : withMacro(draft, target, next, share);
}

/**
 * Where a finger that has moved the edge of a layer `down` radii puts it.
 * Protein's edge is the one under it. Carbs and fat share theirs: down is more
 * carbs, up more fat. In whole steps, so it lands on round numbers.
 */
export function pulledTo(draft: TargetDraft, macro: Macro, down: number, share: number): TargetDraft {
  // From where the layers lie once they add up, which the first step makes them do.
  const shares = sharesOf(withMacro(draft, macro, draft[macro], share)), [, carbs, fat] = layerTops(shares);
  const below = shareBelow((macro === 'protein' ? carbs : fat) - down);
  const part = macro === 'protein' ? 1 - below : macro === 'fat' ? below : 1 - below - shares[0];
  const grams = (Math.max(0, part) * draft.calories) / KCAL[macro];
  if (Math.abs(grams - draft[macro]) < GRAM_STEP / 2) return draft;
  const room = Math.floor(most(draft, macro) / GRAM_STEP) * GRAM_STEP;
  return withMacro(draft, macro, Math.min(room, Math.round(grams / GRAM_STEP) * GRAM_STEP), share);
}

export const sameNumbers = (a: TargetNumbers, b: TargetNumbers) =>
  a.calories === b.calories && a.protein === b.protein && a.carbs === b.carbs && a.fat === b.fat;

// ── In words ──────────────────────────────────────────────────

/** Nearer than this to the burn is at it: a step of the calories is 50. */
const AT_BURN_KCAL = 25;

/** How the calories sit against the burn: "200" and "under". Null `kcal` when they are at it. */
export function againstBurn(calories: number, burn: number): { kcal: string | null; side: 'under' | 'over' | 'right at' } {
  const gap = calories - burn;
  if (Math.abs(gap) < AT_BURN_KCAL) return { kcal: null, side: 'right at' };
  return { kcal: formatWhole(Math.round(Math.abs(gap) / 10) * 10), side: gap < 0 ? 'under' : 'over' };
}

export const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * Why the number is what it is, under it. With a learned burn: "Maintain,
 * right at your daily burn", or, with a goal that has a pace, the goal over
 * "250 over your daily burn". Before one is learned, `mode` alone. Null `mode`
 * is a target set by hand, which the page says elsewhere.
 */
export function targetReason(calories: number, burn: number | null, mode: string | null): string[] {
  if (burn === null) return mode ? [mode] : [];
  const { kcal, side } = againstBurn(calories, burn), where = `${kcal ? `${kcal} ${side}` : side} your daily burn`;
  if (!mode) return [capital(where)];
  return mode.includes('·') ? [mode, capital(where)] : [`${mode}, ${where}`];
}

/** "29% of the day · 1.1 g per lb": protein is also weighed against the body it is for. */
export function macroMeaning(draft: TargetNumbers, macro: Macro, kilograms: number | null, unit: WeightUnit): string {
  const day = `${Math.round((draft[macro] * KCAL[macro] * 100) / Math.max(1, draft.calories))}% of the day`;
  const weight = kilograms !== null && Number.isFinite(kilograms) && kilograms > 0 ? kgToUnit(kilograms, unit) : null;
  return macro === 'protein' && weight ? `${day} · ${(draft.protein / weight).toFixed(1)} g per ${unit}` : day;
}

/** Who makes room for the change being made. */
export function makesRoom(macro: Macro, calories: number): string {
  const who = macro === 'protein' ? 'Carbs and fat make' : macro === 'carbs' ? 'Fat makes' : 'Carbs make';
  return `${who} room. It still adds up to ${formatWhole(calories)}.`;
}

/** The macros' own calories, when they are far enough from the target to say so. */
export function unevenKcal(draft: TargetNumbers): number | null {
  const { kcalFromMacros, driftPct } = targetDrift(draft);
  return driftPct > TARGET_DRIFT_WARNING_PCT ? kcalFromMacros : null;
}

/** What taking a change back put back, for VoiceOver: only what moved, and how the targets are kept when that did. */
export function undoneWords(from: TargetDraft, to: TargetDraft, adapts: boolean): string {
  const figures = [
    ...(to.calories !== from.calories ? [`${formatWhole(to.calories)} kcal`] : []),
    ...(to.protein !== from.protein ? [`${formatWhole(to.protein)} g protein`] : []),
  ];
  // Carbs and fat make room for the other two, so they are said only when they are what was changed.
  if (figures.length === 0 && (to.carbs !== from.carbs || to.fat !== from.fat)) figures.push(`${formatWhole(to.carbs)} g carbs`, `${formatWhole(to.fat)} g fat`);
  const kept = (to.source === 'manual') === (from.source === 'manual') ? null
    : to.source === 'manual' ? 'Set by hand again' : adapts ? 'Adapting again' : null;
  return [figures.length > 0 ? `Back to ${figures.join(', ')}` : null, kept].filter(Boolean).join('. ') || `Back to ${formatWhole(to.calories)} kcal`;
}
