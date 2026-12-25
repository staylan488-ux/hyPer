// Meals this phone has had estimated from words alone, kept per account so the
// same words another day show their estimate at once: no wait, and none of the
// day's AI estimates used. (The service itself only repeats an answer for the
// same words on the same day.) A photo is never the same twice, so a meal with
// one always asks.
import { FOOD_ANALYSIS_VERSION, parseFoodTrialPayload, type FoodTrialResult } from '@/lib/foodTrial';

type KeptEstimate = { words: string; at: number; version: string; result: FoodTrialResult };

/** How long an estimate stands before the same words are estimated again. */
export const KEPT_ESTIMATE_MS = 30 * 24 * 60 * 60 * 1000;
/** Meals kept per account, the latest estimated first. */
export const KEPT_ESTIMATE_LIMIT = 50;

const listKey = (userId: string) => `hyper:kept-estimates:${userId}`;

/** The words without what says nothing about the meal: capitals and spacing. */
const wordsOf = (description: string) => description.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

function readList(userId: string): KeptEstimate[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(listKey(userId)) ?? '[]');
    const now = Date.now();
    return !Array.isArray(saved) ? [] : saved.filter((entry: Partial<KeptEstimate> | null) => typeof entry?.words === 'string'
      && typeof entry.at === 'number'
      // An entry from the future means the phone's clock moved: its age is unknown.
      && entry.at <= now && now - entry.at < KEPT_ESTIMATE_MS
      && entry.version === FOOD_ANALYSIS_VERSION);
  } catch {
    return [];
  }
}

function writeList(userId: string, list: KeptEstimate[]): void {
  try {
    globalThis.localStorage?.setItem(listKey(userId), JSON.stringify(list));
  } catch {
    // Storage is full: give back what the list held, and the meals are estimated again.
    try {
      globalThis.localStorage?.removeItem(listKey(userId));
    } catch { /* nothing more to give back */ }
  }
}

/** The estimate this phone keeps for these words, or null to ask the AI. */
export function readKeptEstimate(userId: string, description: string): FoodTrialResult | null {
  const words = wordsOf(description);
  const kept = readList(userId).find((entry) => entry.words === words);
  try {
    // Checked as an answer from the service is.
    const result = kept ? parseFoodTrialPayload(kept.result as unknown as Record<string, unknown>) : null;
    return result?.items.length ? result : null;
  } catch {
    return null;
  }
}

/** Keeps an estimate made from words alone. A question back is no estimate. */
export function keepEstimate(userId: string, description: string, result: FoodTrialResult): void {
  const words = wordsOf(description);
  if (!words || result.clarification || result.items.length === 0) return;
  const others = readList(userId).filter((entry) => entry.words !== words);
  const entry: KeptEstimate = { words, at: Date.now(), version: FOOD_ANALYSIS_VERSION, result: { ...result, usage: { ...result.usage, raw: {} } } };
  writeList(userId, [entry, ...others].slice(0, KEPT_ESTIMATE_LIMIT));
}

/** Drops the estimate for these words: the person did not want it, so the AI is asked next time. */
export function forgetEstimate(userId: string, description: string): void {
  const words = wordsOf(description);
  const list = readList(userId);
  const others = list.filter((entry) => entry.words !== words);
  if (others.length < list.length) writeList(userId, others);
}
