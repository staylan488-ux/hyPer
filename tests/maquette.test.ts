import { describe, expect, it } from 'vitest';
import {
  MAQUETTE_MUSCLES,
  mixRgb,
  parseColor,
  rgbToCss,
  shadeMuscles,
} from '../src/lib/maquette';

const sets = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe('volume maquette', () => {
  it('lists all 13 shaded muscles without duplicates', () => {
    expect(new Set(MAQUETTE_MUSCLES).size).toBe(13);
    expect(MAQUETTE_MUSCLES).toEqual(expect.arrayContaining([
      'chest', 'core', 'traps', 'back', 'biceps', 'triceps',
      'quads', 'hamstrings', 'glutes', 'calves', 'front_delts', 'side_delts', 'rear_delts',
    ]));
  });

  it('shades each muscle by how far it is through the week, never as a warning', () => {
    const shades = shadeMuscles(sets({ chest: 6, quads: 2, side_delts: 12, calves: 0 }), sets({ chest: 6, quads: 10, side_delts: 6, calves: 4 }));
    expect(shades.get('chest')).toMatchObject({ state: 'done', ink: 0.62, done: 6, planned: 6 });
    expect(shades.get('quads')).toMatchObject({ state: 'under_way', ink: 0.3, done: 2, planned: 10 });
    // Past the plan is still done.
    expect(shades.get('side_delts')).toMatchObject({ state: 'done', done: 12 });
    expect(shades.get('calves')).toMatchObject({ state: 'untouched', ink: 0 });
    expect(shades.get('back')).toMatchObject({ state: 'untouched', done: 0, planned: 0 });
  });

  it('counts sets off the plan as done, and anything trained as done with no plan', () => {
    expect(shadeMuscles(sets({ traps: 2 }), sets({})).get('traps')?.state).toBe('done');
    const free = shadeMuscles(sets({ chest: 1 }), null);
    expect(free.get('chest')).toMatchObject({ state: 'done', planned: null });
    expect(free.get('back')?.state).toBe('untouched');
  });

  it('mixes colours from theme tokens', () => {
    expect(parseColor('#fff', [0, 0, 0])).toEqual([1, 1, 1]);
    expect(parseColor('#A8352A', [0, 0, 0])[0]).toBeCloseTo(0xa8 / 255);
    expect(parseColor('rgb(10, 20, 30)', [0, 0, 0])).toEqual([10 / 255, 20 / 255, 30 / 255]);
    expect(parseColor('var(--x)', [0.5, 0.5, 0.5])).toEqual([0.5, 0.5, 0.5]);
    expect(mixRgb([0, 0, 0], [1, 1, 1], 0.25)).toEqual([0.25, 0.25, 0.25]);
    expect(rgbToCss([0, 0.5, 1])).toBe('rgb(0, 128, 255)');
  });
});
