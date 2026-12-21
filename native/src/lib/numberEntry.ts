import { parseDecimalField } from '@/lib/decimalText';

// A sideways drag has to clear ordinary fingertip drift first. Compute each
// value from the start rather than the last tick, so dragging back restores
// the exact draft (including a blank, a decimal comma or a trailing zero).
export const SCRUB_START = 12;
const TICK_DISTANCE = 21;

export function scrubTicks(distance: number) {
  const travel = Math.abs(distance);
  return travel < SCRUB_START ? 0 : Math.sign(distance) * (1 + Math.floor((travel - SCRUB_START) / TICK_DISTANCE));
}

export function scrubNumber(draft: string, ticks: number, step: number): string {
  if (!Number.isSafeInteger(ticks) || !ticks || !Number.isFinite(step) || step <= 0) return draft;
  const value = draft.trim() ? parseDecimalField(draft) : 0;
  if (!Number.isFinite(value) || value < 0) return draft;
  // Stop on the last step that fits this six-character field. Crossing
  // its limit must never jump the display back to the start of a drag.
  const direction = Math.sign(ticks);
  let next = value;
  for (let i = 1; i <= Math.abs(ticks); i++) {
    const candidate = Math.round(Math.max(0, value + i * direction * step) * 1000) / 1000;
    if (String(candidate).length > 6 || candidate === next) break;
    next = candidate;
  }
  if (next === value) return draft;
  return draft.includes(',') ? String(next).replace('.', ',') : String(next);
}
