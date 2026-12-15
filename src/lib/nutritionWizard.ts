// The target calculator's draft: what the person typed, the limits it is held
// to, and the profile and targets it produces.
import {
  GOAL_RATE_PRESETS,
  GOAL_RATE_RANGES,
  calculateMacroTargets,
  resolveRatePctPerWeek,
  cmToFeetInches,
  feetInchesToCm,
  kgToLbs,
  lbsToKg,
  type ActivityLevel,
  type BiologicalSex,
  type MacroTargetInput,
  type MacroTargetResult,
  type NutritionGoal,
  type UnitSystem,
} from '@/lib/nutritionCalculator';
import { parseDecimalField } from '@/lib/decimalText';
import {
  ageFromBirthYear,
  birthYearFromAge,
  todayIsoDate,
  type NutritionProfile,
  type NutritionProfileInput,
} from '@/lib/nutritionProfile';

export interface NutritionWizardOutcome {
  targets: { calories: number; protein: number; carbs: number; fat: number };
  /** How the targets are kept once saved (see wizardTargetSource). */
  source: 'calculated' | 'manual';
  profile: NutritionProfileInput;
  weightKg: number;
  computed: MacroTargetResult;
}

export type WizardOption<T extends string> = { value: T; label: string; hint: string };

export const ACTIVITY_OPTIONS: WizardOption<ActivityLevel>[] = [
  { value: 'sedentary', label: 'Sedentary', hint: 'Desk job, little walking, no training' },
  { value: 'lightly_active', label: 'Lightly Active', hint: 'Desk job, 1–3 sessions a week' },
  { value: 'moderately_active', label: 'Moderately Active', hint: 'On your feet some, 3–5 sessions' },
  { value: 'very_active', label: 'Very Active', hint: 'Active job or 6–7 hard sessions' },
  { value: 'extra_active', label: 'Extra Active', hint: 'Physical job plus daily training' },
];

export const GOAL_OPTIONS: WizardOption<NutritionGoal>[] = [
  { value: 'cut', label: 'Cut', hint: 'Lose fat, preserve muscle' },
  { value: 'maintain', label: 'Maintain', hint: 'Stay at current composition' },
  { value: 'lean_bulk', label: 'Lean Bulk', hint: 'Slow, controlled muscle gain' },
  { value: 'bulk', label: 'Bulk', hint: 'Maximize muscle growth' },
];

export const RATE_STEP = 0.05;
const WEEKS_PER_MONTH = 4.345;

/** A learned burn the calculator can use: adaptive on and past the profile-only estimate. */
export function learnedBurn(profile: NutritionProfile | null | undefined): number | null {
  if (!profile?.adaptive_enabled) return null;
  const kcal = profile.expenditure_kcal;
  if (typeof kcal !== 'number' || !Number.isFinite(kcal) || kcal <= 0) return null;
  return profile.expenditure_confidence === 'predicted' ? null : Math.round(kcal);
}

/** Everything the calculator holds as typed text, so a half-typed field stays as typed. */
export interface WizardDraft {
  unitSystem: UnitSystem;
  sex: BiologicalSex;
  age: string;
  weight: string;
  heightFeet: string;
  heightInches: string;
  heightCm: string;
  /** A converted readout is rounded. Keep the original until that field is edited. */
  weightReading: { imperial: string; metric: string; kg: number };
  heightReading: { imperial: string; metric: string; cm: number };
  bodyFat: string;
  activity: ActivityLevel;
  goal: NutritionGoal;
  rate: number;
  /**
   * The daily burn to build on: what the app learned from the person's logs
   * and weigh-ins, or the activity formula. Learned only when there is one.
   */
  burn: 'learned' | 'formula';
}

/**
 * A weight as the calculator shows it: one decimal, none when whole. Whole
 * numbers used to be shown, so saving the calculator recorded a rounded,
 * made-up weigh-in (172.8 lb became 173) even when the weight was untouched.
 */
function weightText(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/**
 * hyPer is for adults: Google's Gemini terms rule out apps likely to be used by
 * anyone under 18, and calorie targets stay away from minors.
 */
export const MIN_AGE = 18;

/** A typed number, a decimal comma included ("80,5"), held to its limits. */
export function clampInput(value: string, min: number, max: number): number {
  const parsed = parseDecimalField(value);
  if (Number.isNaN(parsed)) return min;
  return Math.max(min, Math.min(max, parsed));
}

export function roundRate(value: number): number {
  return Math.round(value / RATE_STEP) * RATE_STEP;
}

/** Starts from the saved profile and the latest weigh-in, else the defaults. */
export function initialWizardDraft(
  profile: NutritionProfile | null | undefined,
  weightKg: number | null | undefined,
  now: Date = new Date(),
): WizardDraft {
  const units = profile?.unit_system ?? 'imperial';
  const savedWeightKg = weightKg ?? 77;
  const savedHeightCm = profile?.height_cm ?? 178;
  const height = cmToFeetInches(savedHeightCm);
  const weightReading = { imperial: weightText(kgToLbs(savedWeightKg)), metric: weightText(savedWeightKg), kg: savedWeightKg };
  const heightReading = { imperial: `${height.feet}:${height.inches}`, metric: String(Math.round(savedHeightCm)), cm: savedHeightCm };
  const goal = profile?.goal ?? 'lean_bulk';
  return {
    unitSystem: units,
    sex: profile?.sex ?? 'male',
    age: String(profile ? ageFromBirthYear(profile.birth_year, now) : 25),
    weight: weightReading[units],
    weightReading,
    heightReading,
    heightFeet: String(height.feet),
    heightInches: String(height.inches),
    heightCm: heightReading.metric,
    bodyFat: profile?.body_fat_pct != null ? String(profile.body_fat_pct) : '',
    activity: profile?.activity ?? 'moderately_active',
    goal,
    // A saved rate outside today's range starts at its nearest edge.
    rate: resolveRatePctPerWeek(goal, profile?.rate_pct_per_week),
    burn: learnedBurn(profile) === null ? 'formula' : 'learned',
  };
}

const heightText = (draft: WizardDraft) => draft.unitSystem === 'metric'
  ? draft.heightCm
  : `${draft.heightFeet}:${draft.heightInches}`;

/** Switch units independently for each measurement. A height edit after
 * converting 173.4 lb to 78.7 kg must not turn it into 173.5 lb on return. */
export function switchWizardUnits(draft: WizardDraft, next: UnitSystem): WizardDraft {
  if (next === draft.unitSystem) return draft;
  const from = draft.unitSystem;
  const result = { ...draft, unitSystem: next };
  if (draft.weightReading[from] !== draft.weight) {
    const kg = wizardWeightKg(draft);
    result.weightReading = {
      kg,
      imperial: from === 'imperial' ? draft.weight : validWeight(draft) ? weightText(kgToLbs(kg)) : '',
      metric: from === 'metric' ? draft.weight : validWeight(draft) ? weightText(kg) : '',
    };
  }
  result.weight = result.weightReading[next];
  // The original height fields stay in the draft. Only rewrite the other
  // unit after an edit. A blank or invalid field must stay incomplete.
  if (draft.heightReading[from] !== heightText(draft)) {
    const cm = wizardHeightCm(draft);
    const valid = validHeight(draft);
    if (next === 'metric') {
      result.heightCm = valid ? String(Math.round(cm)) : '';
    } else {
      const { feet, inches } = cmToFeetInches(cm);
      result.heightFeet = valid ? String(feet) : '';
      result.heightInches = valid ? String(inches) : '';
    }
    result.heightReading = { imperial: `${result.heightFeet}:${result.heightInches}`, metric: result.heightCm, cm };
  }
  return result;
}

/** Switching units and back leaves nothing to discard. */
export function wizardDraftChanged(draft: WizardDraft, initial: WizardDraft): boolean {
  return draft.unitSystem !== initial.unitSystem || draft.sex !== initial.sex ||
    draft.age !== initial.age || draft.bodyFat !== initial.bodyFat ||
    draft.activity !== initial.activity || draft.goal !== initial.goal ||
    draft.burn !== initial.burn || Math.abs(draft.rate - initial.rate) > 1e-9 ||
    draft.weight !== initial.weight || heightText(draft) !== heightText(initial) ||
    wizardWeightChanged(wizardWeightKg(initial), wizardWeightKg(draft)) ||
    Math.abs(wizardHeightCm(draft) - wizardHeightCm(initial)) > 1e-9;
}

/** A new goal starts at that goal's usual rate. */
export function selectWizardGoal(draft: WizardDraft, goal: NutritionGoal): WizardDraft {
  return { ...draft, goal, rate: GOAL_RATE_PRESETS[goal] };
}

/** One step slower (-1) or faster (+1), inside the goal's range. */
export function stepWizardRate(draft: WizardDraft, direction: -1 | 1): WizardDraft {
  const [min, max] = GOAL_RATE_RANGES[draft.goal];
  const next = direction < 0
    ? Math.max(min, roundRate(draft.rate - RATE_STEP))
    : Math.min(max, roundRate(draft.rate + RATE_STEP));
  return { ...draft, rate: next };
}

export function wizardRateBounds(draft: WizardDraft): { slower: boolean; faster: boolean } {
  const [min, max] = GOAL_RATE_RANGES[draft.goal];
  return {
    slower: roundRate(draft.rate) > min + 1e-9,
    faster: roundRate(draft.rate) < max - 1e-9,
  };
}

export function wizardWeightKg(draft: WizardDraft): number {
  if (draft.weightReading[draft.unitSystem] === draft.weight) return draft.weightReading.kg;
  return draft.unitSystem === 'imperial'
    ? lbsToKg(clampInput(draft.weight, 60, 700))
    : clampInput(draft.weight, 30, 300);
}

export function wizardHeightCm(draft: WizardDraft): number {
  if (draft.heightReading[draft.unitSystem] === heightText(draft)) return draft.heightReading.cm;
  return draft.unitSystem === 'imperial'
    ? feetInchesToCm(clampInput(draft.heightFeet, 3, 8), clampInput(draft.heightInches, 0, 11))
    : clampInput(draft.heightCm, 100, 250);
}

/** Optional: blank or unreadable means none; otherwise held to 3–60%. */
export function wizardBodyFatPct(draft: WizardDraft): number | null {
  const trimmed = draft.bodyFat.trim();
  if (!trimmed) return null;
  const parsed = parseDecimalField(trimmed);
  return Number.isFinite(parsed) ? Math.max(3, Math.min(60, parsed)) : null;
}

function inRange(text: string, min: number, max: number, whole = false): boolean {
  const value = parseDecimalField(text);
  return value >= min && value <= max && (!whole || Number.isInteger(value));
}

function validWeight(draft: WizardDraft): boolean {
  return draft.unitSystem === 'imperial' ? inRange(draft.weight, 60, 700) : inRange(draft.weight, 30, 300);
}

function validHeight(draft: WizardDraft): boolean {
  if (draft.unitSystem === 'metric') return inRange(draft.heightCm, 100, 250, true);
  return inRange(draft.heightFeet, 3, 8, true) && (!draft.heightInches.trim() || inRange(draft.heightInches, 0, 11, true));
}

/** Show what to correct before saving, instead of silently saving a different number. */
export function wizardBodyIssue(draft: WizardDraft): string | null {
  const imperial = draft.unitSystem === 'imperial';
  if (!inRange(draft.age, MIN_AGE, 100, true)) {
    return parseDecimalField(draft.age) < MIN_AGE ? 'hyPer is for people 18 and over.' : 'Enter an age from 18 to 100.';
  }
  if (!validWeight(draft)) return imperial ? 'Enter a weight from 60 to 700 lb.' : 'Enter a weight from 30 to 300 kg.';
  if (!validHeight(draft)) return imperial ? 'Enter 3 to 8 feet and 0 to 11 inches.' : 'Enter a height from 100 to 250 cm.';
  if (draft.bodyFat.trim() && !inRange(draft.bodyFat, 3, 60)) return 'Enter body fat from 3% to 60% or leave it blank.';
  return null;
}

export function wizardBodyReady(draft: WizardDraft): boolean {
  return wizardBodyIssue(draft) === null;
}

export function wizardInput(draft: WizardDraft, profile: NutritionProfile | null | undefined): MacroTargetInput {
  return {
    sex: draft.sex,
    age: clampInput(draft.age, MIN_AGE, 100),
    heightCm: wizardHeightCm(draft),
    weightKg: wizardWeightKg(draft),
    bodyFatPct: wizardBodyFatPct(draft),
    activity: draft.activity,
    goal: draft.goal,
    ratePctPerWeek: draft.rate,
    expenditureKcal: draft.burn === 'learned' ? learnedBurn(profile) : null,
  };
}

/** Both daily burns, so the person can see what each one gives and choose. */
export function wizardBurns(draft: WizardDraft, profile: NutritionProfile | null | undefined): {
  learned: number | null;
  formula: number;
} {
  const formula = calculateMacroTargets({ ...wizardInput(draft, profile), expenditureKcal: null }).tdee;
  return { learned: learnedBurn(profile), formula: Math.round(formula) };
}

export function wizardResult(draft: WizardDraft, profile: NutritionProfile | null | undefined): MacroTargetResult {
  return calculateMacroTargets(wizardInput(draft, profile));
}

/**
 * The rate as people read it: % of bodyweight a week, and roughly how much
 * weight that is a week and a month in the chosen unit.
 */
export function wizardRateDisplay(draft: WizardDraft, result: MacroTargetResult): {
  value: number;
  weeklyChange: number;
  monthlyChange: number;
  unit: 'lb' | 'kg';
} {
  const imperial = draft.unitSystem === 'imperial';
  const weekly = Math.abs(imperial ? kgToLbs(result.projectedKgPerWeek) : result.projectedKgPerWeek);
  return {
    value: draft.rate,
    weeklyChange: weekly,
    monthlyChange: weekly * WEEKS_PER_MONTH,
    unit: imperial ? 'lb' : 'kg',
  };
}

/** "Lean Bulk" → "Lean bulk": the app writes in sentence case. */
export function sentenceLabel(label: string): string {
  return label.charAt(0) + label.slice(1).toLowerCase();
}

/**
 * The saved goal as Targets says it under the calories, so a change of goal
 * shows where the numbers are: "Bulk · about 0.5 lb a week". The pace is the
 * one asked for, at the latest weigh-in; with no weigh-in it stays a percent.
 */
export function goalLine(
  profile: Pick<NutritionProfile, 'goal' | 'rate_pct_per_week' | 'unit_system'>,
  weightKg: number | null | undefined,
): string {
  const name = sentenceLabel(GOAL_OPTIONS.find((option) => option.value === profile.goal)?.label ?? profile.goal);
  const rate = Math.abs(resolveRatePctPerWeek(profile.goal, profile.rate_pct_per_week));
  if (profile.goal === 'maintain' || rate === 0) return name;
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg <= 0) return `${name} · ${rate.toFixed(2)}% a week`;
  const weeklyKg = (weightKg * rate) / 100;
  const pace = profile.unit_system === 'imperial' ? `${kgToLbs(weeklyKg).toFixed(1)} lb` : `${weeklyKg.toFixed(2)} kg`;
  return `${name} · about ${pace} a week`;
}

/** One line on how the resting rate and protein were worked out. */
export function wizardMethodNote(result: MacroTargetResult): string {
  return result.bmrMethod === 'cunningham'
    ? `Resting burn ${result.bmr.toLocaleString('en-US')} kcal from your lean mass (Cunningham, the best fit for lean lifters), protein set per kg of lean mass.`
    : `Resting burn ${result.bmr.toLocaleString('en-US')} kcal (Mifflin-St Jeor). Protein is set per kg of body weight.`;
}

/**
 * How the targets should be kept: from the learned burn they can keep
 * adapting; from the formula they are set by hand, or the weekly adaptive
 * update would pull them straight back to the learned burn.
 */
export function wizardTargetSource(draft: WizardDraft, profile: NutritionProfile | null | undefined): 'calculated' | 'manual' {
  return draft.burn === 'formula' && learnedBurn(profile) !== null ? 'manual' : 'calculated';
}

/** The profile to save and the targets to review, from the finished draft. */
export function wizardOutcome(
  draft: WizardDraft,
  profile: NutritionProfile | null | undefined,
  now: Date = new Date(),
): NutritionWizardOutcome {
  const result = wizardResult(draft, profile);
  const heightCm = wizardHeightCm(draft);
  return {
    targets: { calories: result.calories, protein: result.protein, carbs: result.carbs, fat: result.fat },
    source: wizardTargetSource(draft, profile),
    profile: {
      sex: draft.sex,
      birth_year: birthYearFromAge(clampInput(draft.age, MIN_AGE, 100), now),
      height_cm: Math.round(heightCm * 10) / 10,
      body_fat_pct: wizardBodyFatPct(draft),
      activity: draft.activity,
      goal: draft.goal,
      rate_pct_per_week: Math.round(draft.rate * 100) / 100,
      unit_system: draft.unitSystem,
      adaptive_enabled: profile?.adaptive_enabled ?? true,
      phase_started_on: profile?.phase_started_on ?? todayIsoDate(now),
      expenditure_kcal: profile?.expenditure_kcal ?? null,
      expenditure_confidence: profile?.expenditure_confidence ?? null,
      expenditure_updated_at: profile?.expenditure_updated_at ?? null,
    },
    weightKg: wizardWeightKg(draft),
    computed: result,
  };
}

/** Untouched values retain their full precision. Even a 0.1 lb edit counts. */
export function wizardWeightChanged(latestKg: number | null, weightKg: number): boolean {
  return latestKg == null || Math.abs(latestKg - weightKg) > 1e-9;
}

/**
 * The calorie target in two parts that add up exactly: the daily burn it
 * builds on, and what the goal adds or takes away.
 */
export function wizardBreakdown(result: MacroTargetResult): { burn: number; change: number } {
  return { burn: result.tdee, change: result.calories - result.tdee };
}

/**
 * When the learned burn sits well below the formula, the usual reason is
 * food that never got logged; the calculator says so beside the choice.
 */
export function learnedBurnLooksLow(burns: { learned: number | null; formula: number }): boolean {
  return burns.learned !== null && burns.learned < burns.formula * 0.85;
}
