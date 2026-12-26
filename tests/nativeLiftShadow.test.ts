import { describe, expect, it } from 'vitest';

import { liftShadow, RESTING_SHADOW } from '../native/src/lib/liftShadow';

// Reanimated 4's own patterns (src/Colors.ts, src/common/utils/parsers.ts):
// its colour parser takes a number as plain decimals, never "1.6e-7".
const NUMBER = String.raw`[-+]?\d*\.?\d+`;
const RGBA = new RegExp(String.raw`^rgba\(\s*(${NUMBER})\s*,\s*(${NUMBER})\s*,\s*(${NUMBER})\s*,\s*(${NUMBER})\s*\)$`);
const SHADOW_PARTS = /(?:[^\s()]+|\([^()]*\))+/g;

/** Reads a shadow the way Reanimated does on the UI thread; throws where it would. */
function parseShadow(shadow: string) {
  const lengths: number[] = [];
  let color: RegExpExecArray | null = null;
  for (const part of shadow.match(SHADOW_PARTS) ?? []) {
    if (part.endsWith('px') || !Number.isNaN(Number(part))) lengths.push(parseFloat(part));
    else if (!(color = RGBA.exec(part))) throw new Error(`Invalid color value: ${part}`);
  }
  if (!color) throw new Error(`No colour in ${shadow}`);
  return { offsetY: lengths[1], blur: lengths[2], alpha: Number(color[4]) };
}

describe('native lift shadow', () => {
  it('draws the held row as before', () => {
    expect(liftShadow(1)).toBe('0 8.00px 24.00px rgba(0, 0, 0, 0.160)');
    expect(parseShadow(liftShadow(0.5))).toEqual({ offsetY: 4, blur: 12, alpha: 0.08 });
    // The spring can overshoot before it settles.
    expect(parseShadow(liftShadow(1.12))).toEqual({ offsetY: 8.96, blur: 26.88, alpha: 0.179 });
  });

  it('writes out an empty shadow at rest, so the last lifted frame never stays', () => {
    // Reanimated sends nothing for a style value that is undefined, so a row
    // set down kept the shadow of its last lifted frame.
    for (const raised of [0, -0.01, Number.NaN]) {
      const shadow = liftShadow(raised);
      expect(shadow).toBe(RESTING_SHADOW);
      expect(parseShadow(shadow)).toEqual({ offsetY: 0, blur: 0, alpha: 0 });
    }
  });

  it('stays readable as the lift comes within a millionth of 0', () => {
    // The old shadow wrote these as "9.6e-7", "1.6e-7" and "5.12e-10".
    for (const raised of [6.26e-6, 6.25e-6, 6e-6, 1e-6, 3.2e-9, 1e-12, Number.MIN_VALUE]) {
      const shadow = liftShadow(raised);
      expect(shadow).not.toMatch(/e/i);
      expect(() => parseShadow(shadow)).not.toThrow();
    }
  });
});
