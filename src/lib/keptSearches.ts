// Food searches this phone has had answered, kept per account so the same
// words another day show their foods at once instead of asking again
// (docs/fatsecret.md lets the phone keep FatSecret's foods).
//
// Every search has an entry of its own, so typing reads and an answer writes
// one search (about 6 KB), never all of them. A list of the words, the latest
// first, says which entry to drop.
import { validateDetails } from '@/lib/deviceFoods';
import type { Food } from '@/types';

/** Who answered: FatSecret for brands, USDA's live search for plain food. */
export type SearchCatalog = 'fatsecret' | 'usda';

type KeptSearch = { at: number; foods: Food[] };

/** How long an answer stands before the catalog is asked again. */
export const KEPT_SEARCH_MS = 30 * 24 * 60 * 60 * 1000;
/** Searches kept per account and catalog, the latest answered first. */
export const KEPT_SEARCH_LIMIT = 50;

const wordsKey = (userId: string, catalog: SearchCatalog) => `hyper:kept-searches:${catalog}:${userId}`;
const foodsKey = (userId: string, catalog: SearchCatalog, query: string) => `${wordsKey(userId, catalog)}:${query}`;

function isKept(value: unknown, catalog: SearchCatalog): value is KeptSearch {
  const entry = value as Partial<KeptSearch> | null;
  return typeof entry?.at === 'number'
    && Array.isArray(entry.foods)
    && entry.foods.length > 0
    && entry.foods.every((food: Food | null) => typeof food?.id === 'string'
      && food.source === catalog
      && validateDetails(food as unknown as Record<string, unknown>) !== null);
}

function readWords(userId: string, catalog: SearchCatalog): string[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(wordsKey(userId, catalog)) ?? '[]');
    return Array.isArray(saved) ? saved.filter((words) => typeof words === 'string') : [];
  } catch {
    return [];
  }
}

/** The foods this phone keeps for a search's exact words, or null to ask again. */
export function readKeptSearch(userId: string, catalog: SearchCatalog, query: string): Food[] | null {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(foodsKey(userId, catalog, query)) ?? 'null');
    const now = Date.now();
    // An entry from the future means the phone's clock moved: its age is unknown.
    return isKept(saved, catalog) && saved.at <= now && now - saved.at < KEPT_SEARCH_MS ? saved.foods : null;
  } catch {
    return null;
  }
}

/** Keeps a catalog's answer. One with no foods may be a failure, so it is not kept. */
export function keepSearch(userId: string, catalog: SearchCatalog, query: string, foods: Food[]): void {
  if (foods.length === 0) return;
  const words = [query, ...readWords(userId, catalog).filter((kept) => kept !== query)];
  const drop = (dropped: string[]) => dropped.forEach((kept) => globalThis.localStorage?.removeItem(foodsKey(userId, catalog, kept)));
  try {
    // The words go first: an entry missing from the list would never be dropped.
    globalThis.localStorage?.setItem(wordsKey(userId, catalog), JSON.stringify(words.slice(0, KEPT_SEARCH_LIMIT)));
    drop(words.slice(KEPT_SEARCH_LIMIT));
    globalThis.localStorage?.setItem(foodsKey(userId, catalog, query), JSON.stringify({ at: Date.now(), foods }));
  } catch {
    // Storage is full: give back what the searches held, and the catalogs are asked again.
    try {
      drop(words);
      globalThis.localStorage?.removeItem(wordsKey(userId, catalog));
    } catch { /* nothing more to give back */ }
  }
}
