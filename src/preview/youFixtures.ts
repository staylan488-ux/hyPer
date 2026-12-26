// Sample nutrition profile and weight history for the phone.
import { PREVIEW_USER_ID } from './previewData';

/** Days before today with a sample weigh-in, newest first. */
const SAMPLE_WEIGH_IN_DAYS = Array.from({ length: 210 }, (_, index) => index).filter(
  (index) => index < 14 || (index % 7 !== 3 && index % 7 !== 5 && (index < 100 || index >= 110)),
);

export function buildYouFixtures(now = new Date()): Record<string, Record<string, unknown>[]> {
  const stamp = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    date.setHours(8, 0, 0, 0);
    // Before breakfast a future sample would hide a weigh-in just logged.
    if (date > now) return now.toISOString();
    return date.toISOString();
  };
  return {
    nutrition_profiles: [{
      user_id: PREVIEW_USER_ID, sex: 'male', birth_year: 1992, height_cm: 178,
      body_fat_pct: null, activity: 'moderately_active', goal: 'maintain', rate_pct_per_week: 0,
      unit_system: 'metric', adaptive_enabled: false, phase_started_on: stamp(30).slice(0, 10),
      expenditure_kcal: 2600, expenditure_confidence: 'learning', expenditure_updated_at: stamp(1),
      created_at: stamp(30), updated_at: stamp(1),
    }],
    // Seven months of a slow gain: every morning for the last two weeks, most
    // mornings before that, and ten days away in the middle.
    body_weight_measurements: SAMPLE_WEIGH_IN_DAYS.map((index) => ({
      id: `you-weight-${index}`, user_id: PREVIEW_USER_ID, source: 'manual',
      external_id: `you-weight-${index}`, measured_at: stamp(index),
      kilograms: Number((78.4 - index * 0.02 + [0, 0.2, -0.1, 0.1, -0.2, 0.3, -0.05][index % 7]).toFixed(1)),
      source_bundle: 'app.hyper', source_name: 'hyPer', created_at: stamp(index),
    })),
  };
}
