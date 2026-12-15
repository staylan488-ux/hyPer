// The words VoiceOver speaks for Blanc's shorthand ("3 × 8–12 · last 135 lb").
// Plain functions, no React Native, so the shared tests can run them.

type UnitSpec = {
  one: string;
  many: string;
};

// Keys for spaced-only units (" s", " m") include their leading space so "20m"
// reads as minutes while "400 m" reads as meters and "30s" stays untouched.
const UNIT_SPECS: Record<string, UnitSpec> = {
  'm/s': { one: 'meter per second', many: 'meters per second' },
  kcal: { one: 'calorie', many: 'calories' },
  lb: { one: 'pound', many: 'pounds' },
  lbs: { one: 'pound', many: 'pounds' },
  kg: { one: 'kilogram', many: 'kilograms' },
  g: { one: 'gram', many: 'grams' },
  oz: { one: 'ounce', many: 'ounces' },
  ml: { one: 'milliliter', many: 'milliliters' },
  mi: { one: 'mile', many: 'miles' },
  km: { one: 'kilometer', many: 'kilometers' },
  min: { one: 'minute', many: 'minutes' },
  sec: { one: 'second', many: 'seconds' },
  h: { one: 'hour', many: 'hours' },
  cm: { one: 'centimeter', many: 'centimeters' },
  ft: { one: 'foot', many: 'feet' },
  yr: { one: 'year', many: 'years' },
  yrs: { one: 'year', many: 'years' },
  ' s': { one: 'second', many: 'seconds' },
  m: { one: 'minute', many: 'minutes' },
  ' m': { one: 'meter', many: 'meters' },
};

const RATE_WORDS: Record<string, string> = {
  wk: ' a week',
  week: ' a week',
  day: ' a day',
  mi: ' per mile',
  km: ' per kilometer',
};

// Fast bailout: every rule in `speak()` requires at least one of these tokens.
const NEEDS_SPEAK = /[·–—/~↑\u00a0\d]|\b(?:avg|kcal)\b/;

// Built once: BlancText speaks every plain line it draws. Longer units come
// before the ones they start with ("m/s" before "m").
const UNIT_PATTERN = /(^|[^\w.,])(\d[\d,]*(?:\.\d+)?)( ?(?:m\/s|kcal|lbs?|kg|g|oz|ml|mi|km|min|sec|h|cm|ft|yrs?)| s|m| m)\b/g;

/**
 * What VoiceOver should say for a line written in Blanc's shorthand: the
 * middle dot is a pause, a dash between numbers is "to", "x / y" is "x of
 * y", "~2" is "about 2", rates and units after a number are words, and the
 * beat-last-time arrow is left out. "Set 2 of 3 · 8–10 reps" → "Set 2 of 3, 8 to 10 reps"; "135 lb × 8"
 * → "135 pounds × 8" (VoiceOver says "times").
 */
export function speak(text: string): string {
  if (!NEEDS_SPEAK.test(text)) return text;
  const spoken = text
    // A no-break space (it keeps "avg 172.4 lb" on one line) reads as a space.
    .replace(/\u00a0/g, ' ')
    .replace(/\s*·\s*/g, ', ')
    .replace(/(\d)\s*[–—]\s*(\d)/g, '$1 to $2')
    // Date ranges across months: "Oct 29–Nov 4".
    .replace(/(\d)\s*[–—]\s*(?=(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b)/g, '$1 to ')
    .replace(/(\d) \/ (\d)/g, '$1 of $2')
    // Rates: "+0.42 lb/wk", "7:59 /mi".
    .replace(/ ?\/(wk|week|day|mi|km)\b/g, (_match, unit: string) => RATE_WORDS[unit])
    // "add ~2 sets"
    .replace(/~(\d)/g, 'about $1')
    // A month's "avg 172.4 lb"
    .replace(/\bavg\b/g, 'average')
    .replace(/↑\s*/g, '')
    .replace(UNIT_PATTERN, (_match, before: string, value: string, rawUnit: string) => {
      const spec = UNIT_SPECS[rawUnit === ' s' || rawUnit === ' m' ? rawUnit : rawUnit.trimStart()];
      return `${before}${value} ${value === '1' ? spec.one : spec.many}`;
    });
  // A bare "kcal" (a column's unit) reads as calories too.
  return spoken.replace(/\bkcal\b/g, 'calories');
}

/** The spoken form of `text` when it differs from the text itself; otherwise undefined, so VoiceOver reads the text. */
export function spokenLabel(text: string): string | undefined {
  const spoken = speak(text);
  return spoken === text ? undefined : spoken;
}

/** A clock reading ("1:05") as VoiceOver should say it: "1 minute 5 seconds". */
export function spokenClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const part = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`;
  const parts = [h > 0 ? part(h, 'hour') : null, m > 0 ? part(m, 'minute') : null, s > 0 || seconds === 0 ? part(s, 'second') : null];
  return parts.filter(Boolean).join(' ');
}

const UNIT_WORDS: Record<string, string> = {
  kcal: 'calories',
  g: 'grams',
  lb: 'pounds',
  lbs: 'pounds',
  kg: 'kilograms',
  oz: 'ounces',
  ml: 'milliliters',
  min: 'minutes',
  s: 'seconds',
  sec: 'seconds',
  '%': 'percent',
  mi: 'miles',
  km: 'kilometers',
  m: 'meters',
  cm: 'centimeters',
  ft: 'feet',
  yr: 'years',
  yrs: 'years',
};

/** A unit shown beside a field ("kcal", "g", "%") as VoiceOver should say it. */
export function spokenUnit(unit: string): string {
  return UNIT_WORDS[unit.trim()] ?? unit.trim();
}

/**
 * A field's VoiceOver label with its unit, when the unit adds something:
 * "Protein, grams", "Body fat, percent", but "Calories" for kcal.
 */
export function fieldLabel(label: string, unit?: string): string {
  if (!unit) return label;
  const words = spokenUnit(unit);
  return label.toLowerCase().includes(words.toLowerCase()) ? label : `${label}, ${words}`;
}
