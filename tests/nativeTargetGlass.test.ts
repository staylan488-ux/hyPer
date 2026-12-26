import { describe, expect, it } from 'vitest';

import { carbShare, type TargetDraft } from '@/lib/settingsUx';
import {
  againstBurn, heightOf, labelPlaces, LABEL, layerAt, layerTops, macroMeaning, makesRoom, orbRadius, pulledTo, shareBelow, sharesOf,
  stepTarget, targetReason, undoneWords, unevenKcal, withCalories, withMacro, type Macro,
} from '../native/src/lib/targetGlass';

// The day's target as one full orb (native/src/lib/targetGlass.ts): how much
// of it each macro takes up, and how a change to one is made up by the others.

const draft = (calories: number, protein: number, carbs: number, fat: number): TargetDraft => ({ calories, protein, carbs, fat, source: 'adaptive' }) as TargetDraft;
const sample = draft(2600, 190, 280, 80);
const kcal = (each: TargetDraft) => each.protein * 4 + each.carbs * 4 + each.fat * 9;
/** As near as whole grams of fat allow. */
const addsUp = (each: TargetDraft) => expect(Math.abs(kcal(each) - each.calories)).toBeLessThanOrEqual(5);

describe('the layers', () => {
  it('fill the orb by their share of the calories, whatever its shape does to their height', () => {
    expect(sharesOf(sample).map((share) => Math.round(share * 100))).toEqual([29, 43, 28]);
    for (const share of [0.02, 0.28, 0.5, 0.71, 0.98]) expect(shareBelow(heightOf(share))).toBeCloseTo(share, 5);
    const [top, carbs, fat] = layerTops(sharesOf(sample));
    expect(top).toBeCloseTo(1, 1);
    expect(carbs).toBeGreaterThan(0);
    expect(fat).toBeLessThan(0);
  });

  it('leave the crown empty when they do not come to the calories, and only fill it when they come to more', () => {
    expect(layerTops(sharesOf(draft(2600, 120, 200, 60)))[0]).toBeLessThan(0.6);
    expect(layerTops(sharesOf(draft(2600, 260, 330, 110)))[0]).toBeCloseTo(1, 1);
    expect(unevenKcal(draft(2600, 120, 200, 60))).toBe(1820);
    expect(unevenKcal(sample)).toBeNull();
  });

  it('are found under a finger', () => {
    const tops = layerTops(sharesOf(sample));
    expect([0.8, 0, -0.8].map((height) => layerAt(height, tops))).toEqual(['protein', 'carbs', 'fat']);
    expect(layerAt(0.9, layerTops(sharesOf(draft(2600, 120, 200, 60))))).toBeNull();
  });

  it('keep their words apart and beside the orb, even with nothing between them', () => {
    for (const each of [sample, draft(2600, 0, 650, 0), draft(2600, 650, 0, 0), draft(2600, 5, 5, 280)]) {
      for (const text of [1, 1.35]) {
        // The smallest it is ever drawn.
        const radius = orbRadius(375, 300, text, false), places = labelPlaces(layerTops(sharesOf(each)), radius, LABEL * text);
        expect(places[1] - places[0]).toBeGreaterThanOrEqual(LABEL * text - 0.001);
        expect(places[2] - places[1]).toBeGreaterThanOrEqual(LABEL * text - 0.001);
        expect(places[0]).toBeGreaterThanOrEqual(-radius - LABEL * text * 0.35);
        expect(places[2]).toBeLessThanOrEqual(radius);
      }
    }
  });
});

describe('changing one', () => {
  const share = carbShare(sample);

  it('has carbs and fat make room for protein in the split they had, and says it is set by hand', () => {
    const more = stepTarget(sample, 'protein', 1, share)!;
    expect(more.protein).toBe(195);
    expect(more.source).toBe('manual');
    expect(more.carbs).toBeLessThan(280);
    expect(more.fat).toBeLessThan(80);
    expect(more.calories).toBe(2600);
    addsUp(more);
    // All the way back is where it began.
    const back = stepTarget(more, 'protein', -1, share)!;
    expect([back.protein, back.carbs, back.fat]).toEqual([190, 280, 80]);
  });

  it('has fat make room for carbs, and carbs for fat, with protein left alone', () => {
    const carbs = stepTarget(sample, 'carbs', 1, share)!, fat = stepTarget(sample, 'fat', 1, share)!;
    expect([carbs.protein, carbs.carbs]).toEqual([190, 285]);
    expect(carbs.fat).toBeLessThan(80);
    expect([fat.protein, fat.fat]).toEqual([190, 85]);
    expect(fat.carbs).toBeLessThan(280);
    [carbs, fat].forEach(addsUp);
  });

  it('keeps protein through a change of calories', () => {
    const less = stepTarget(sample, 'calories', -1, share)!;
    expect([less.calories, less.protein]).toEqual([2550, 190]);
    addsUp(less);
    addsUp(withCalories(sample, 3200, share));
  });

  it('steps onto round numbers', () => {
    const odd = draft(2610, 142, 353, 70);
    expect(stepTarget(odd, 'protein', 1, carbShare(odd))!.protein).toBe(145);
    expect(stepTarget(odd, 'protein', -1, carbShare(odd))!.protein).toBe(140);
    expect(stepTarget(odd, 'calories', 1, carbShare(odd))!.calories).toBe(2650);
    expect(stepTarget(odd, 'calories', -1, carbShare(odd))!.calories).toBe(2600);
  });

  it('stops where the day has no more room, or there is none left of it', () => {
    let full = sample, steps = 0;
    for (let next = stepTarget(full, 'protein', 1, share); next && steps < 500; next = stepTarget(full, 'protein', 1, share), steps += 1) full = next;
    expect(full.protein).toBe(650);
    expect([full.carbs, full.fat]).toEqual([0, 0]);
    expect(stepTarget(draft(2600, 0, 400, 111), 'protein', -1, share)).toBeNull();
    // Never fewer calories than the protein in them.
    expect(stepTarget(draft(1200, 295, 5, 0), 'calories', -1, share)).toBeNull();
    expect(stepTarget(draft(8000, 200, 900, 400), 'calories', 1, share)).toBeNull();
    // Typed past the most, they go no further up and all the way back down.
    const huge = draft(9020, 200, 1200, 380);
    expect(stepTarget(huge, 'calories', 1, share)).toBeNull();
    expect(stepTarget(huge, 'calories', -1, share)!.calories).toBe(9000);
  });

  it('makes numbers that did not add up do so', () => {
    const uneven = draft(2600, 120, 200, 60), next = stepTarget(uneven, 'protein', 1, carbShare(uneven))!;
    expect(next.protein).toBe(125);
    addsUp(next);
  });

  it('follows a finger in whole steps: down is more protein and carbs, up is more fat', () => {
    expect(pulledTo(sample, 'protein', 0, share)).toBe(sample);
    expect(pulledTo(sample, 'protein', 0.2, share).protein).toBeGreaterThan(220);
    expect(pulledTo(sample, 'carbs', 0.2, share).carbs).toBeGreaterThan(300);
    expect(pulledTo(sample, 'fat', -0.2, share).fat).toBeGreaterThan(90);
    for (const macro of ['protein', 'carbs', 'fat'] as Macro[]) {
      for (const down of [-3, -0.4, -0.1, 0.1, 0.4, 3]) {
        const next = pulledTo(sample, macro, down, share);
        expect(next[macro] % 5).toBe(0);
        expect(Math.min(next.protein, next.carbs, next.fat)).toBeGreaterThanOrEqual(0);
        addsUp(next);
      }
    }
  });

  it('never gives one more than the day holds', () => expect(withMacro(sample, 'fat', 900, share).fat).toBe(204));
});

describe('the words', () => {
  it('say what was put back: what moved, and how the targets are kept when that did', () => {
    const mine = { ...sample, source: 'manual' as const };
    expect(undoneWords(stepTarget(mine, 'calories', 1, 0.6)!, mine, true)).toBe('Back to 2,600 kcal');
    expect(undoneWords(stepTarget(mine, 'protein', 1, 0.6)!, mine, true)).toBe('Back to 190 g protein');
    expect(undoneWords(stepTarget(mine, 'carbs', 1, 0.6)!, mine, true)).toBe('Back to 280 g carbs, 80 g fat');
    expect(undoneWords(stepTarget(sample, 'protein', 1, 0.6)!, sample, true)).toBe('Back to 190 g protein. Adapting again');
    // With adapting off they do not.
    expect(undoneWords(stepTarget(sample, 'protein', 1, 0.6)!, sample, false)).toBe('Back to 190 g protein');
    expect(undoneWords(draft(2500, 180, 270, 78), mine, true)).toBe('Back to 2,600 kcal, 190 g protein. Set by hand again');
    expect(undoneWords(sample, mine, true)).toBe('Set by hand again');
  });

  it('say how the calories sit against the burn, and why', () => {
    expect(targetReason(2600, 2600, 'Maintain')).toEqual(['Maintain, right at your daily burn']);
    expect(targetReason(2610, 2600, 'Maintain')).toEqual(['Maintain, right at your daily burn']);
    expect(targetReason(2850, 2600, 'Lean bulk · about 0.4 lb a week')).toEqual(['Lean bulk · about 0.4 lb a week', '250 over your daily burn']);
    expect(targetReason(2400, 2600, null)).toEqual(['200 under your daily burn']);
    // Not learned yet: only the goal, or nothing to say.
    expect(targetReason(2600, null, 'Maintain')).toEqual(['Maintain']);
    expect(targetReason(2600, null, null)).toEqual([]);
    expect(againstBurn(1400, 2650)).toEqual({ kcal: '1,250', side: 'under' });
  });

  it('weigh protein against the body, in its own unit, once there is a weigh-in', () => {
    expect(macroMeaning(draft(2600, 215, 262, 77), 'protein', 78.4, 'lb')).toBe('33% of the day · 1.2 g per lb');
    expect(macroMeaning(sample, 'protein', 78.4, 'kg')).toBe('29% of the day · 2.4 g per kg');
    expect(macroMeaning(sample, 'protein', null, 'lb')).toBe('29% of the day');
    expect(macroMeaning(sample, 'fat', 78.4, 'lb')).toBe('28% of the day');
  });

  it('say who makes room', () => {
    expect(makesRoom('protein', 2600)).toBe('Carbs and fat make room. It still adds up to 2,600.');
    expect(makesRoom('carbs', 2600)).toBe('Fat makes room. It still adds up to 2,600.');
    expect(makesRoom('fat', 2600)).toBe('Carbs make room. It still adds up to 2,600.');
  });
});

describe('the size of it', () => {
  it('is the width’s on a big phone, the height’s on a small one, and never too small for its words', () => {
    expect(orbRadius(420, 712, 1, false)).toBe(146);
    const se = orbRadius(375, 453, 1, false);
    expect(se).toBeLessThan(100);
    expect(se * 2).toBeGreaterThanOrEqual(LABEL * 3);
    expect(orbRadius(420, 660, 1.35, false) * 2).toBeGreaterThanOrEqual(LABEL * 1.35 * 3);
    expect(orbRadius(420, 712, 1.35, true)).toBe(104);
  });
});
