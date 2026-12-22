// How History's pieces move between their shelves and up close. The glass
// (HyperShelfView) follows the same two values, so what fades with them here
// has the glass's own timing.
import { withSpring, type SharedValue } from 'react-native-reanimated';

/** Between two pieces up close, in points, as the glass sets them out. */
export const REACH = 172;
/** Off its shelf, back onto it, and from one piece to the next. */
export const RISE = { mass: 1, stiffness: 90, damping: 15.2 };
export const FALL = { mass: 1, stiffness: 90, damping: 16.4 };
export const FLICK = { mass: 1, stiffness: 110, damping: 17.2 };
export const SLIDE = { mass: 1, stiffness: 170, damping: 24 };

export type ShelfMotion = {
  /** 0 on the shelves, 1 up close. */
  open: SharedValue<number>;
  /** The slot in front up close, and where between two it is. */
  at: SharedValue<number>;
  /** How far a finger has pulled the piece from its place. */
  pullX: SharedValue<number>;
  pullY: SharedValue<number>;
};

export function step(from: number, to: number, value: number): number {
  'worklet';
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Past either end it gives, but less and less. */
export function held(at: number, first: number, last: number): number {
  'worklet';
  if (at < first) return first - (first - at) * 0.42;
  return at > last ? last + (at - last) * 0.42 : at;
}

/**
 * Where a sideways flick comes to rest: the piece it was thrown towards, at
 * least one along when it was a flick and not a slow drag back. Below `first`
 * or above `last` it left the month.
 */
export function flickTo(from: number, dragged: number, speed: number, first: number, last: number): number {
  'worklet';
  const thrown = from - (dragged + speed * 0.12) / REACH;
  let to = Math.round(thrown);
  const start = Math.round(from);
  if (to === start && Math.abs(speed) > 420) to = start + (speed < 0 ? 1 : -1);
  if (to < first) return thrown < first - 0.4 ? first - 1 : first;
  if (to > last) return thrown > last + 0.4 ? last + 1 : last;
  return to;
}

export function letGo({ pullX, pullY }: ShelfMotion) {
  'worklet';
  pullX.set(withSpring(0, SLIDE));
  pullY.set(withSpring(0, SLIDE));
}
