import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({ supabase: { from: vi.fn() } }));

import {
  convertWeighInDraft,
  lastWeighInLabel,
  parseWeighIn,
  weeklyRateLabel,
} from '@/lib/bodyWeightSummary';
import { foodTrialUsageLine, usageResetLabel } from '@/lib/foodTrialUsage';
import { healthSyncMessage } from '@/lib/healthWeights';
import { lbsToKg } from '@/lib/nutritionCalculator';
import type { NutritionProfile } from '@/lib/nutritionProfile';
import {
  goalLine,
  initialWizardDraft,
  selectWizardGoal,
  stepWizardRate,
  switchWizardUnits,
  wizardBodyFatPct,
  wizardBodyReady,
  learnedBurnLooksLow,
  wizardBreakdown,
  wizardBurns,
  wizardDraftChanged,
  wizardOutcome,
  wizardRateBounds,
  wizardRateDisplay,
  wizardResult,
  wizardWeightChanged,
} from '@/lib/nutritionWizard';
import {
  baseTargets,
  carbShare,
  editTargetField,
  expenditureSummary,
  followNote,
  macroTargetColumns,
  rebalanceMacros,
  resumeAdaptiveMessage,
  signOutQuestion,
  targetDrift,
  targetsChanged,
} from '@/lib/settingsUx';
import { whoopCallbackStatus, whoopSyncMessage, whoopSyncedLabel } from '@/lib/whoopStatus';

const profile: NutritionProfile = {
  user_id: 'u1',
  sex: 'male',
  birth_year: 1992,
  height_cm: 178,
  body_fat_pct: null,
  activity: 'moderately_active',
  goal: 'maintain',
  rate_pct_per_week: 0,
  unit_system: 'imperial',
  adaptive_enabled: true,
  phase_started_on: '2026-09-01',
  expenditure_kcal: 2650,
  expenditure_confidence: 'learning',
  expenditure_updated_at: null,
};

describe('target rules on You', () => {
  it('falls back to the starting defaults, kept by hand, when nothing is saved', () => {
    expect(baseTargets(null)).toEqual({ calories: 2000, protein: 150, carbs: 200, fat: 65, source: 'manual' });
    expect(baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 70, source: 'adaptive' }).source).toBe('adaptive');
  });

  it('makes a hand edit a manual target and notices the change', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 70, source: 'calculated' });
    const edited = editTargetField(base, 'calories', '2300');
    expect(edited).toMatchObject({ calories: 2300, source: 'manual' });
    expect(targetsChanged(edited, base)).toBe(true);
    expect(targetsChanged(base, base)).toBe(false);
    expect(editTargetField(base, 'fat', '').fat).toBe(0);
  });

  it('moves carbs and fat with the calories, keeping protein and their split', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 71, source: 'calculated' });
    const share = carbShare(base);
    const raised = rebalanceMacros(editTargetField(base, 'calories', '2800'), share, {});
    expect(raised).toMatchObject({ calories: 2800, protein: 180, carbs: 317, fat: 90, source: 'manual' });
    expect(targetDrift(raised).driftPct).toBe(0);
    expect(Math.abs(targetDrift(raised).kcalFromMacros - 2800)).toBeLessThanOrEqual(5);
    // The split holds: carbs still carry about 61% of the carb and fat calories.
    expect(carbShare(raised)).toBeCloseTo(share, 2);
    const lowered = rebalanceMacros(editTargetField(base, 'calories', '2000'), share, {});
    expect(lowered.protein).toBe(180);
    expect(lowered.carbs).toBeLessThan(250);
    expect(lowered.fat).toBeLessThan(71);
    expect(targetDrift(lowered).driftPct).toBe(0);
  });

  it('ends where the whole number would when calories are typed digit by digit', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 71, source: 'calculated' });
    const share = carbShare(base);
    let draft = base;
    for (const text of ['', '2', '28', '280', '2800']) {
      draft = rebalanceMacros(editTargetField(draft, 'calories', text), share, {});
      expect(draft.carbs).toBeGreaterThanOrEqual(0);
      expect(draft.fat).toBeGreaterThanOrEqual(0);
    }
    expect(draft).toEqual(rebalanceMacros(editTargetField(base, 'calories', '2800'), share, {}));
  });

  it('leaves a macro typed by hand where it is', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 71, source: 'manual' });
    const share = carbShare(base);
    const carbsTyped = rebalanceMacros({ ...base, carbs: 300, calories: 2800 }, share, { carbs: true });
    expect(carbsTyped).toMatchObject({ protein: 180, carbs: 300, fat: 98 });
    const fatTyped = rebalanceMacros({ ...base, fat: 60, calories: 2800 }, share, { fat: true });
    expect(fatTyped).toMatchObject({ protein: 180, fat: 60, carbs: 385 });
    const bothTyped = { ...base, carbs: 300, fat: 60, calories: 2800 };
    expect(rebalanceMacros(bothTyped, share, { carbs: true, fat: true })).toBe(bothTyped);
  });

  it('counts protein typed by hand before filling carbs and fat', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 71, source: 'manual' });
    const next = rebalanceMacros({ ...base, protein: 220, calories: 2800 }, carbShare(base), {});
    expect(next.protein).toBe(220);
    expect(targetDrift(next).driftPct).toBe(0);
  });

  it('never goes below zero, and falls back to the default split', () => {
    const base = baseTargets({ calories: 2400, protein: 180, carbs: 250, fat: 71, source: 'manual' });
    expect(rebalanceMacros({ ...base, calories: 500 }, carbShare(base), {})).toMatchObject({ protein: 180, carbs: 0, fat: 0 });
    expect(rebalanceMacros({ ...base, calories: 500, carbs: 0 }, carbShare(base), { carbs: true }).fat).toBe(0);
    expect(carbShare({ carbs: 0, fat: 0 })).toBeCloseTo(800 / 1385, 5);
    const fromNothing = rebalanceMacros({ calories: 2000, protein: 150, carbs: 0, fat: 0, source: 'manual' }, carbShare({ carbs: 0, fat: 0 }), {});
    expect(fromNothing).toMatchObject({ carbs: 202, fat: 66 });
  });

  it('says which macros follow the calories', () => {
    expect(followNote({})).toBe('Carbs and fat adjust as you change calories.');
    expect(followNote({ carbs: true })).toBe('Only fat adjusts as you change calories.');
    expect(followNote({ fat: true })).toBe('Only carbs adjust as you change calories.');
    expect(followNote({ carbs: true, fat: true })).toBeNull();
  });

  it('saves only the targets table’s columns, never a suggestion’s words', () => {
    // A coach suggestion staged whole made every save fail: the database has
    // no rationale or cautions columns (2026-10-28).
    const suggestion = { calories: 2450, protein: 150, carbs: 310, fat: 70, rationale: 'Why', cautions: '', confidence: 0.7, provider: 'gemini', reconciled: false, source: 'manual' };
    expect(macroTargetColumns(suggestion)).toEqual({ calories: 2450, protein: 150, carbs: 310, fat: 70, source: 'manual' });
    expect(macroTargetColumns({ calories: Number.NaN, source: 'other' })).toEqual({});
  });

  it('measures how far the calories are from what the macros add up to', () => {
    expect(targetDrift({ calories: 2400, protein: 180, carbs: 250, fat: 70 })).toEqual({ kcalFromMacros: 2350, driftPct: 2 });
    expect(targetDrift({ calories: 2000, protein: 180, carbs: 250, fat: 70 }).driftPct).toBe(18);
    expect(targetDrift({ calories: 0, protein: 10, carbs: 0, fat: 0 }).driftPct).toBe(0);
  });

  it('describes the daily burn only once it is being learned', () => {
    expect(expenditureSummary(profile)).toMatchObject({ kcal: 2650, source: 'Learning from your logs' });
    expect(expenditureSummary({ ...profile, expenditure_confidence: 'predicted' }).kcal).toBeNull();
    expect(expenditureSummary(null).source).toBe('Estimated from your profile');
    const progress = 'Log food on 5 more days and your burn shows here.';
    expect(expenditureSummary({ ...profile, expenditure_confidence: 'predicted' }, progress).explanation)
      .toBe(`Your daily burn is estimated from your profile. ${progress}`);
    expect(expenditureSummary({ ...profile, expenditure_confidence: 'measured' }).source).toBe('Inferred from logs and weight trend');
  });

  it('words the resume result and the sign-out question', () => {
    expect(resumeAdaptiveMessage(false, 'updated')).toMatch(/Complete nutrition setup/);
    expect(resumeAdaptiveMessage(true, 'failed')).toMatch(/once the app can recalculate/);
    expect(resumeAdaptiveMessage(true, 'unchanged')).toMatch(/as your logs and weigh-ins come in/);
    expect(signOutQuestion(false)).toBe('Sign out?');
    expect(signOutQuestion(true, true)).toBe('Sign out and discard unsaved edits? Already saved profile details and weight will be kept.');
  });
});

describe('body weight words', () => {
  it('labels the weekly rate with a sign, or nothing without one', () => {
    expect(weeklyRateLabel(-0.2, 'lb')).toBe('−0.44 lb/wk');
    expect(weeklyRateLabel(0.1, 'kg')).toBe('+0.10 kg/wk');
    expect(weeklyRateLabel(null, 'lb')).toBeNull();
  });

  it('gives a flat rate no sign', () => {
    expect(weeklyRateLabel(0, 'lb')).toBe('0.00 lb/wk');
    expect(weeklyRateLabel(-0.001, 'lb')).toBe('0.00 lb/wk');
    expect(weeklyRateLabel(0.002, 'kg')).toBe('0.00 kg/wk');
    expect(weeklyRateLabel(-0.004, 'kg')).toBe('0.00 kg/wk');
    expect(weeklyRateLabel(-0.005, 'kg')).toBe('−0.01 kg/wk');
  });

  it('says when the last weigh-in was, or why there is none', () => {
    const now = new Date();
    now.setHours(8, 0, 0, 0);
    expect(lastWeighInLabel({ measured_at: now.toISOString() })).toBe('Last weighed today, 8:00 AM');
    // Local time, so the day and hour do not depend on the machine's zone.
    expect(lastWeighInLabel({ measured_at: '2026-03-04T18:30:00' })).toBe('Last weighed Mar 4, 6:30 PM');
    expect(lastWeighInLabel(null)).toBe('First weigh-in');
    expect(lastWeighInLabel(null, true)).toBe('History unavailable');
    // a sheet left open past midnight passes the day it now is
    const morning = new Date(2026, 10, 4, 7, 0);
    expect(lastWeighInLabel({ measured_at: morning.toISOString() }, false, '2026-11-04')).toBe('Last weighed today, 7:00 AM');
    expect(lastWeighInLabel({ measured_at: morning.toISOString() }, false, '2026-11-05')).toBe('Last weighed Nov 4, 7:00 AM');
  });

  it('reads a typed weigh-in in the chosen unit', () => {
    expect(parseWeighIn('180', 'lb')).toEqual({ kilograms: lbsToKg(180) });
    expect(parseWeighIn('82.5', 'kg')).toEqual({ kilograms: 82.5 });
    expect(parseWeighIn('', 'kg')).toEqual({ error: 'Enter a weight first.' });
    expect(parseWeighIn('-3', 'kg')).toEqual({ error: 'Enter a weight first.' });
    expect(parseWeighIn('17.3.4', 'lb')).toEqual({ error: 'Use just one decimal point or comma.' });
    expect(parseWeighIn('78,3.5', 'kg')).toHaveProperty('error');
    expect(parseWeighIn('73kg', 'kg')).toHaveProperty('error');
  });

  it('reads a weigh-in typed with a decimal comma', () => {
    expect(parseWeighIn('80,5', 'kg')).toEqual({ kilograms: 80.5 });
    expect(parseWeighIn('171,4', 'lb')).toEqual({ kilograms: lbsToKg(171.4) });
    expect(convertWeighInDraft('77,7', 'kg', 'lb')).toBe('171.3');
    expect(convertWeighInDraft('171,4', 'lb', 'kg')).toBe('77.7');
  });

  it('carries a typed weigh-in across a unit switch', () => {
    expect(convertWeighInDraft('171.4', 'lb', 'kg')).toBe('77.7');
    expect(convertWeighInDraft('77.7', 'kg', 'lb')).toBe('171.3');
    expect(convertWeighInDraft('', 'lb', 'kg')).toBe('');
    expect(convertWeighInDraft('abc', 'lb', 'kg')).toBe('abc');
  });
});

describe('target calculator draft', () => {
  const now = new Date('2026-10-27T12:00:00');

  it('starts from the profile and the latest weigh-in, at one decimal', () => {
    const draft = initialWizardDraft(profile, 78.4, now);
    expect(draft).toMatchObject({ unitSystem: 'imperial', age: '34', weight: '172.8', heightFeet: '5', heightInches: '10' });
    expect(initialWizardDraft(null, null, now)).toMatchObject({ unitSystem: 'imperial', weight: '169.8', goal: 'lean_bulk', rate: 0.25, burn: 'formula' });
    // A rate saved under the old, slower bulk range starts at today's floor.
    expect(initialWizardDraft({ ...profile, goal: 'bulk', rate_pct_per_week: 0.2 }, 59, now)).toMatchObject({ rate: 0.35, burn: 'learned' });
  });

  it('does not log a new weigh-in when the prefilled weight is saved untouched', () => {
    const draft = initialWizardDraft(profile, 78.4, now);
    const outcome = wizardOutcome(draft, profile, now);
    expect(wizardWeightChanged(78.4, outcome.weightKg)).toBe(false);
    expect(wizardWeightChanged(78.4, wizardOutcome(switchWizardUnits(draft, 'metric'), profile, now).weightKg)).toBe(false);
    expect(wizardWeightChanged(78.4, wizardOutcome({ ...draft, weight: '172.9' }, profile, now).weightKg)).toBe(true);
    expect(wizardWeightChanged(78.4, wizardOutcome({ ...draft, weight: '175' }, profile, now).weightKg)).toBe(true);
    expect(wizardWeightChanged(null, outcome.weightKg)).toBe(true);
    // 78.35 kg shows as 78.4: the rounding alone is not a new weigh-in.
    const metricProfile = { ...profile, unit_system: 'metric' as const };
    const metric = initialWizardDraft(metricProfile, 78.35, now);
    expect(metric.weight).toBe('78.4');
    expect(wizardWeightChanged(78.35, wizardOutcome(metric, metricProfile, now).weightKg)).toBe(false);
    expect(wizardWeightChanged(78.35, wizardOutcome({ ...metric, weight: '78.5' }, metricProfile, now).weightKg)).toBe(true);
  });

  it('carries weight and height across a unit switch', () => {
    const metric = switchWizardUnits(initialWizardDraft(profile, 78.4, now), 'metric');
    expect(metric).toMatchObject({ unitSystem: 'metric', weight: '78.4', heightCm: '178' });
    const back = switchWizardUnits(metric, 'imperial');
    expect(back).toMatchObject({ weight: '172.8', heightFeet: '5', heightInches: '10' });
  });

  it('keeps the typed measurements through a round trip, including a change to just one of them', () => {
    const draft = { ...initialWizardDraft(profile, 78.4, now), weight: '173.4' };
    const metric = switchWizardUnits(draft, 'metric');
    expect(metric.weight).toBe('78.7');
    expect(wizardOutcome(metric, profile, now).weightKg).toBeCloseTo(lbsToKg(173.4), 5);
    const imperial = switchWizardUnits({ ...metric, heightCm: '182' }, 'imperial');
    expect(imperial).toMatchObject({ weight: '173.4', heightFeet: '6', heightInches: '0' });
    expect(wizardOutcome(imperial, profile, now).profile.height_cm).toBe(182);
    const edited = switchWizardUnits({ ...imperial, weight: '175' }, 'metric');
    expect(edited).toMatchObject({ heightCm: '182', weight: '79.4' });
    expect(switchWizardUnits({ ...edited, heightCm: '165' }, 'imperial')).toMatchObject({
      heightFeet: '5', heightInches: '5', weight: '175',
    });
  });

  it('never uses the start of an invalid weight or body fat entry as a measurement', () => {
    const draft = initialWizardDraft(profile, 78.4, now);
    for (const weight of ['', '17..4', '7,8.4', '12', '930']) {
      expect(wizardBodyReady({ ...draft, weight })).toBe(false);
      expect(wizardBodyReady(switchWizardUnits({ ...draft, weight }, 'metric'))).toBe(false);
    }
    expect(wizardBodyReady({ ...draft, bodyFat: '1..5' })).toBe(false);
    expect(wizardBodyReady({ ...draft, heightInches: '14' })).toBe(false);
    expect(wizardBodyReady({ ...draft, heightInches: '' })).toBe(true);
  });

  it('reads weight and body fat typed with a decimal comma', () => {
    const draft = { ...initialWizardDraft(profile, 78.4, now), unitSystem: 'metric' as const, weight: '80,5', bodyFat: '14,5' };
    expect(wizardBodyReady(draft)).toBe(true);
    expect(wizardBodyFatPct(draft)).toBe(14.5);
    expect(wizardOutcome(draft, profile, now)).toMatchObject({ weightKg: 80.5, profile: { body_fat_pct: 14.5 } });
    expect(switchWizardUnits(draft, 'imperial').weight).toBe('177.5');
    expect(switchWizardUnits({ ...draft, unitSystem: 'imperial', weight: '177,5' }, 'metric').weight).toBe('80.5');
  });

  it('starts a 182 cm height at 6 ft 0 in, never 5 ft 12 in', () => {
    const draft = initialWizardDraft({ ...profile, height_cm: 182 }, 78.4, now);
    expect(draft).toMatchObject({ heightFeet: '6', heightInches: '0' });
    expect(wizardOutcome(draft, profile, now).profile.height_cm).toBe(182);
    expect(wizardOutcome({ ...draft, heightInches: '1' }, profile, now).profile.height_cm).toBe(185.4);
  });

  it('keeps the original height even when the displayed feet and inches are rounded', () => {
    const imperial = initialWizardDraft({ ...profile, height_cm: 182 }, 78.4, now);
    const inCm = switchWizardUnits(imperial, 'metric');
    expect(inCm.heightCm).toBe('182');
    expect(wizardDraftChanged(inCm, imperial)).toBe(true);
    expect(wizardDraftChanged(switchWizardUnits(inCm, 'imperial'), imperial)).toBe(false);
    const oneMore = switchWizardUnits({ ...inCm, heightCm: '183' }, 'imperial');
    expect(oneMore).toMatchObject({ heightFeet: '6', heightInches: '0' });
    expect(wizardDraftChanged(oneMore, imperial)).toBe(true);
    expect(wizardOutcome(oneMore, profile, now).profile.height_cm).toBe(183);
    const metric = initialWizardDraft({ ...profile, height_cm: 182, unit_system: 'metric' }, 78.4, now);
    const there = switchWizardUnits(metric, 'imperial');
    expect(there).toMatchObject({ heightFeet: '6', heightInches: '0' });
    // The rounded feet and inches are for display. The starting 182 cm is still known.
    expect(switchWizardUnits(there, 'metric').heightCm).toBe('182');
    // Invalid heights stay incomplete. Switching units cannot invent a valid height.
    for (const fields of [{ heightInches: '13' }, { heightFeet: '', heightInches: '' }, { heightFeet: '0', heightInches: '4' }]) {
      const incomplete = switchWizardUnits({ ...imperial, ...fields }, 'metric');
      expect(incomplete.heightCm).toBe('');
      expect(wizardBodyReady(incomplete)).toBe(false);
      expect(switchWizardUnits(incomplete, 'imperial')).toMatchObject(fields);
    }
    // Blank inches beside typed feet are 0, as Save reads them.
    expect(switchWizardUnits({ ...imperial, heightFeet: '6', heightInches: '' }, 'metric').heightCm).toBe('183');
  });

  it('keeps the rate inside the goal and resets it with a new goal', () => {
    const cut = selectWizardGoal(initialWizardDraft(profile, 78.4, now), 'cut');
    expect(cut.rate).toBe(-0.7);
    let fastest = cut;
    for (let i = 0; i < 20; i += 1) fastest = stepWizardRate(fastest, -1);
    expect(fastest.rate).toBeCloseTo(-1);
    expect(wizardRateBounds(fastest)).toEqual({ slower: false, faster: true });
    const bulk = selectWizardGoal(cut, 'bulk');
    expect(bulk.rate).toBe(0.5);
    // 0.5% a week of 172.8 lb is about 0.86 lb a week, 3.75 lb a month.
    const shown = wizardRateDisplay(bulk, wizardResult(bulk, profile));
    expect(shown).toMatchObject({ value: 0.5, unit: 'lb' });
    expect(shown.weeklyChange).toBeCloseTo(0.86, 1);
    expect(shown.monthlyChange).toBeCloseTo(shown.weeklyChange * 4.345, 5);
  });

  it('says the saved goal and its weekly pace in one line', () => {
    // 0.4% a week of 60.1 kg (132.5 lb) is about half a pound.
    const bulk = { goal: 'bulk', rate_pct_per_week: 0.4, unit_system: 'imperial' } as const;
    expect(goalLine(bulk, 60.1)).toBe('Bulk · about 0.5 lb a week');
    expect(goalLine({ ...bulk, unit_system: 'metric' }, 60.1)).toBe('Bulk · about 0.24 kg a week');
    // The goal names the direction, so a cut's pace carries no minus.
    expect(goalLine({ goal: 'cut', rate_pct_per_week: -0.7, unit_system: 'imperial' }, 80)).toBe('Cut · about 1.2 lb a week');
    expect(goalLine({ goal: 'lean_bulk', rate_pct_per_week: 0.25, unit_system: 'metric' }, 80)).toBe('Lean bulk · about 0.20 kg a week');
    expect(goalLine({ goal: 'maintain', rate_pct_per_week: 0, unit_system: 'imperial' }, 80)).toBe('Maintain');
    // With no weigh-in to work from, the pace stays the percent the calculator shows.
    expect(goalLine(bulk, null)).toBe('Bulk · 0.40% a week');
    expect(goalLine(bulk, undefined)).toBe('Bulk · 0.40% a week');
  });

  it('holds inputs to their limits and builds the profile to save', () => {
    const draft = { ...initialWizardDraft(profile, 78.4, now), age: '9', bodyFat: '80' };
    expect(wizardBodyFatPct(draft)).toBe(60);
    expect(wizardBodyFatPct({ ...draft, bodyFat: ' ' })).toBeNull();
    expect(wizardBodyReady(draft)).toBe(false);
    // hyPer is for adults: 17 isn't enough, 18 is.
    expect(wizardBodyReady({ ...draft, age: '17', bodyFat: '' })).toBe(false);
    expect(wizardBodyReady({ ...draft, age: '18', bodyFat: '' })).toBe(true);
    expect(wizardBodyReady({ ...draft, age: '18', bodyFat: '80' })).toBe(false);
    const outcome = wizardOutcome({ ...draft, age: '34' }, profile, now);
    expect(outcome.profile).toMatchObject({ birth_year: 1992, height_cm: profile.height_cm, adaptive_enabled: true, phase_started_on: '2026-09-01' });
    expect(outcome.targets.calories).toBe(outcome.computed.calories);
  });
});

describe('learned or formula burn in the calculator', () => {
  const now = new Date('2026-10-27T12:00:00');
  // The owner's case: 130 lb, 5'9", 12% body fat, moderately active, bulking,
  // with a learned burn of about 2,060 kcal.
  const owner: NutritionProfile = { ...profile, sex: 'male', height_cm: 175.3, body_fat_pct: 12, goal: 'bulk', rate_pct_per_week: 0.5, expenditure_kcal: 2060 };
  const draft = { ...initialWizardDraft(owner, lbsToKg(130), now), weight: '130' };

  it('offers both burns and builds on the chosen one', () => {
    expect(wizardBurns(draft, owner)).toEqual({ learned: 2060, formula: 2791 });
    expect(learnedBurnLooksLow(wizardBurns(draft, owner))).toBe(true);
    expect(learnedBurnLooksLow({ learned: 2700, formula: 2791 })).toBe(false);
    expect(wizardResult(draft, owner).tdee).toBe(2060);
    const formula = { ...draft, burn: 'formula' as const };
    const result = wizardResult(formula, owner);
    expect(result.tdee).toBe(2791);
    // A 0.5%-a-week bulk adds about 325 kcal a day for them; the parts add up.
    expect(wizardBreakdown(result)).toEqual({ burn: 2791, change: 334 });
    expect(result.calories).toBe(3125);
  });

  it('keeps formula targets by hand so the weekly adaptive update leaves them', () => {
    expect(wizardOutcome(draft, owner, now).source).toBe('calculated');
    expect(wizardOutcome({ ...draft, burn: 'formula' }, owner, now).source).toBe('manual');
    expect(wizardBurns(draft, { ...owner, adaptive_enabled: false }).learned).toBeNull();
    expect(wizardOutcome({ ...draft, burn: 'formula' }, { ...owner, expenditure_confidence: 'predicted' }, now).source).toBe('calculated');
  });
});

describe('WHOOP status words', () => {
  it('says when WHOOP last synced', () => {
    const now = new Date('2026-10-27T12:00:00Z');
    expect(whoopSyncedLabel({ last_synced_at: null }, now)).toBe('never synced');
    expect(whoopSyncedLabel({ last_synced_at: '2026-10-27T11:55:00Z' }, now)).toBe('synced 5 minutes ago');
    expect(whoopSyncedLabel({ last_synced_at: '2026-10-27T12:01:00Z' }, now)).toBe('synced just now');
  });

  it('words a sync result and reads the consent screen’s return', () => {
    expect(whoopSyncMessage(null)).toBe('Sync unavailable');
    expect(whoopSyncMessage({ created: 0, updated: 0 })).toBe('Up to date');
    expect(whoopSyncMessage({ created: 2, updated: 1 })).toBe('2 new · 1 updated');
    expect(whoopCallbackStatus('app.hyper.mobile://settings?whoop=connected')).toBe('connected');
    expect(whoopCallbackStatus('app.hyper.mobile://settings?whoop=error')).toBe('error');
    expect(whoopCallbackStatus('not a url')).toBe('error');
  });
});

/** The reset phrase worked out by hand in the runner's time zone. */
function expectedResetLabel(now: Date, reset: Date): string {
  const hours = reset.getHours();
  const minutes = reset.getMinutes();
  if (hours === 0 && minutes === 0) return 'at midnight';
  const time = `${hours % 12 === 0 ? 12 : hours % 12}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''} ${hours < 12 ? 'AM' : 'PM'}`;
  const sameDay = reset.getFullYear() === now.getFullYear() && reset.getMonth() === now.getMonth() && reset.getDate() === now.getDate();
  return sameDay ? `at ${time}` : `tomorrow at ${time}`;
}

describe('short status lines', () => {
  it('counts hosted food analyses', () => {
    // Midnight UTC, shown in the device's time zone (the test runner's).
    const now = new Date('2026-10-27T18:00:00Z');
    const reset = new Date('2026-10-28T00:00:00Z');
    const label = usageResetLabel(now);
    expect(label).toBe(expectedResetLabel(now, reset));
    expect(foodTrialUsageLine({ date: '2026-10-27', maxAttempts: 24, attemptsUsed: 3, attempts: [] }, now)).toBe(`3 of 24 analyses used. The count starts over ${label}.`);
    expect(foodTrialUsageLine({ maxAttempts: 24, attemptsUsed: 24 }, now)).toBe(`Daily limit reached: 24 of 24 used. It starts over ${label}.`);
    expect(foodTrialUsageLine({ maxAttempts: 24, attemptsUsed: 3, globalLimitReached: true }, now)).toBe(`Today’s limit for everyone is reached. It starts over ${label}.`);
    expect(foodTrialUsageLine({ maxAttempts: 24, attemptsUsed: 3, globalLimitReached: false }, now)).toBe(`3 of 24 analyses used. The count starts over ${label}.`);
    // Switched off for everyone: said before any count.
    expect(foodTrialUsageLine({ maxAttempts: 24, attemptsUsed: 3, aiEnabled: false, globalLimitReached: false }, now)).toBe('AI estimates are paused for now.');
    expect(foodTrialUsageLine({ preview: true })).toBe('Sample data: no analyses counted.');
    expect(() => foodTrialUsageLine({ maxAttempts: 0, attemptsUsed: 0 })).toThrow();
  });

  it('says tomorrow when the reset falls on the next local day', () => {
    // Every hour of one UTC day: the label names the local time, adds
    // "tomorrow" only when the local date moves on, and never a time already gone.
    for (let hour = 0; hour < 24; hour += 1) {
      const now = new Date(Date.UTC(2026, 10, 11, hour, 37));
      const reset = new Date(Date.UTC(2026, 10, 12));
      expect(usageResetLabel(now)).toBe(expectedResetLabel(now, reset));
    }
  });

  it('words an Apple Health sync', () => {
    expect(healthSyncMessage({ imported: 1, latest: null })).toBe('Imported 1 Apple Health weight entry.');
    expect(healthSyncMessage({ imported: 3, latest: null })).toBe('Imported 3 Apple Health weight entries.');
    expect(healthSyncMessage({ imported: 0, latest: null })).toBe('Apple Health weight is up to date.');
  });
});

describe('last time’s movement notes', () => {
  it('takes each movement’s note from the newest earlier workout that has one', async () => {
    const { buildPreviousMovementNotes } = await import('@/lib/previousSetTargets');
    const workouts = [
      { id: 'w3', date: '2026-10-25', notes: JSON.stringify({ movementNotes: { row: 'Straps on the last set' } }) },
      { id: 'w2', date: '2026-10-21', notes: JSON.stringify({ movementNotes: { bench: 'Notch 4', row: 'Older row note' } }) },
      { id: 'w1', date: '2026-10-18', notes: 'a plain legacy note' },
      { id: 'w0', date: '2026-10-14', notes: null },
    ];
    expect(buildPreviousMovementNotes(workouts, ['bench', 'row', 'squat'])).toEqual({
      row: { note: 'Straps on the last set', date: '2026-10-25', workoutId: 'w3' },
      bench: { note: 'Notch 4', date: '2026-10-21', workoutId: 'w2' },
    });
    expect(buildPreviousMovementNotes([], ['bench'])).toEqual({});
  });
});
