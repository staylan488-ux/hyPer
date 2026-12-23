import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { movementsLine, trainedTodayLine } from '@/lib/muscleProgress';
import { shapesDigest } from '../native/scripts/bake-body.mjs';
import { BODY_MUSCLES, FIGURE, GLASS_FIGURE, REGIONS } from '../native/src/lib/anatomy';
import { BODY_BOX, bodyGlass, bodyMuscleAt, glassShare, trainedToday, warmthOf } from '../native/src/lib/bodyGlass';

const at = (hour: number, day = 21) => new Date(2026, 11, day, hour).getTime();
const iso = (hour: number, day = 21) => new Date(at(hour, day)).toISOString();

describe("Progress's glass body", () => {
  it('is baked from the shapes the app has now (run node native/scripts/bake-body.mjs)', () => {
    const baked = readFileSync(path.resolve('native/modules/hyper-glass-field/ios/Resources/body.bin'));
    expect(baked.subarray(0, 16).toString('hex')).toBe(shapesDigest().toString('hex'));
  });

  it('numbers every muscle it draws once', () => {
    expect([...BODY_MUSCLES].sort()).toEqual([...new Set([...REGIONS.front, ...REGIONS.back].map((region) => region.muscle))].sort());
    const swift = readFileSync(path.resolve('native/modules/hyper-glass-field/ios/BodyFigure.swift'), 'utf8');
    expect(swift).toContain(`static let muscles = ${BODY_MUSCLES.length}`);
  });

  it('grows solid with the planned sets, and past the plan is simply solid', () => {
    expect(glassShare(0, 10)).toBe(0);
    expect(glassShare(4, 10)).toBe(0.4);
    expect(glassShare(12, 10)).toBe(1);
  });

  it('grows with each set when nothing is planned, a little less each time', () => {
    const sets = [1, 2, 3, 6, 12].map((done) => glassShare(done, null));
    expect(sets.every((share, i) => share > (sets[i - 1] ?? 0) && share < 1)).toBe(true);
    expect(sets[1] - sets[0]).toBeLessThan(sets[0]);
    expect(glassShare(3, 0)).toBe(glassShare(3, null));
  });

  it('is hot after the last set, keeps a glow through the day and is cold by the next', () => {
    expect(warmthOf(iso(9), at(9))).toBe(1);
    expect(warmthOf(iso(9), at(13))).toBeLessThan(1);
    expect(warmthOf(iso(9), at(13))).toBeGreaterThan(warmthOf(iso(9), at(16)));
    expect(warmthOf(iso(7), at(23))).toBe(0.3);
    expect(warmthOf(iso(20), at(9, 22))).toBe(0);
    // Yesterday's late-night sets (23:00) cool to 0 past midnight even within 10 hours, aligned with trainedToday.
    expect(trainedToday(iso(23, 21), at(1, 22))).toBe(false);
    expect(warmthOf(iso(23, 21), at(1, 22))).toBe(0);
    expect(warmthOf(iso(23, 21), at(6, 22))).toBe(0);
    // A live late-night set finished after midnight today (00:15) stays warm today.
    expect(trainedToday(new Date(2026, 11, 22, 0, 15).toISOString(), at(8, 22))).toBe(true);
    expect(warmthOf(new Date(2026, 11, 22, 0, 15).toISOString(), at(8, 22))).toBeGreaterThanOrEqual(0.3);
    expect(warmthOf(undefined, at(9))).toBe(0);
    expect(warmthOf('not a time', at(9))).toBe(0);
    // A phone clock a little behind the server's.
    expect(warmthOf(iso(10), at(9))).toBe(1);
  });

  it('gives the glass one value for each muscle, in its own order', () => {
    const { shares, warmth } = bodyGlass([{ muscle_group: 'quads', weekly_sets: 5, last_set_at: iso(9) }], new Map([['quads', 10], ['chest', 6]]), at(9));
    expect(shares).toHaveLength(BODY_MUSCLES.length);
    expect(BODY_MUSCLES.filter((_, i) => shares[i] > 0)).toEqual(['quads']);
    expect(shares[BODY_MUSCLES.indexOf('quads')]).toBe(0.5);
    expect(warmth[BODY_MUSCLES.indexOf('quads')]).toBe(1);
  });

  it('finds the muscle under a finger on either figure, in any size', () => {
    // A figure's midline, and a height on it, as the glass lays the pair out.
    const half = FIGURE.right - 50 + GLASS_FIGURE.margin;
    const touch = (side: -1 | 1, across: number, y: number, width: number, height: number) => {
      const scale = Math.min(width / BODY_BOX.width, height / BODY_BOX.height);
      const x = width / 2 + (side * (half + GLASS_FIGURE.gap / 2) + across) * scale;
      return bodyMuscleAt(x, height / 2 + (y - (FIGURE.top + FIGURE.bottom) / 2) * scale, width, height);
    };
    for (const [width, height] of [[420, 387], [420, 500], [600, 387]]) {
      expect(touch(-1, 8, 47, width, height)).toBe('chest');
      expect(touch(-1, -8, 47, width, height)).toBe('chest');
      expect(touch(-1, 10, 125, width, height)).toBe('quads');
      expect(touch(1, 10, 70, width, height)).toBe('back');
      expect(touch(1, -10, 138, width, height)).toBe('hamstrings');
      expect(touch(-1, 45, 190, width, height)).toBeNull();
    }
    expect(bodyMuscleAt(10, 10, 0, 0)).toBeNull();
  });
});

describe('The words under it', () => {
  it('names what was trained today', () => {
    expect(trainedTodayLine([])).toBeNull();
    expect(trainedTodayLine(['Chest'])).toBe('Chest today');
    expect(trainedTodayLine(['Back', 'Rear delts', 'Biceps'])).toBe('Back, rear delts and biceps today');
    expect(trainedTodayLine(['Back', 'Chest', 'Quads', 'Glutes', 'Calves', 'Core'])).toBe('Back, chest, quads, glutes and 2 more today');
  });

  it('names the movements that trained a muscle', () => {
    expect(movementsLine(undefined)).toBeNull();
    expect(movementsLine(['Barbell Row', 'Pull-Up'])).toBe('Barbell Row and Pull-Up');
    expect(movementsLine(['Row', 'Pull-Up', 'Pulldown', 'Curl'])).toBe('Row, Pull-Up and 2 more');
  });
});
