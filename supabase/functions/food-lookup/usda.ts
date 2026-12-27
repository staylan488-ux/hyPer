// How food-lookup asks USDA FoodData Central for a typed food search. Kept
// free of Deno and network imports so tests can run it (index.ts sends it).

const SEARCH_URL = 'https://api.nal.usda.gov/fdc/v1/foods/search';

/** What a typed search reads: generic foods, never branded products. */
export const SEARCH_DATA_TYPES = ['Foundation', 'SR Legacy', 'Survey (FNDDS)'] as const;
export const SEARCH_PAGE_SIZE = 10;

/** Shared by the barcode fallback and the app. An explicit zero is usable. */
export function usdaCalories(nutrients: unknown): number | null {
  if (!Array.isArray(nutrients)) return null;
  let kj: number | null = null;
  let unlabelled: number | null = null;
  for (const entry of nutrients) {
    if (!entry || typeof entry.value !== 'number' || !Number.isFinite(entry.value) || entry.value < 0) continue;
    const energy = String(entry.nutrientName ?? '').toLowerCase() === 'energy';
    const unit = String(entry.unitName ?? '').toUpperCase();
    if (unit === 'KCAL' && (energy || [1008, 2047, 2048].includes(entry.nutrientId) || entry.nutrientNumber === '208')) {
      return entry.value;
    }
    if (unit === 'KJ' && (energy || entry.nutrientId === 1062 || entry.nutrientNumber === '268')) kj ??= entry.value;
    if (!unit && energy) unlabelled ??= entry.value;
  }
  return kj === null ? unlabelled : kj / 4.184;
}

/**
 * A typed food search as a POST, with the words and the data types in a JSON
 * body and nothing of the search in the address.
 *
 * USDA documents the same search as a GET with everything in the address,
 * and that form is what the app showed as "The search failed" on a first try.
 * Two of the data types have a space in their names, and USDA's servers
 * answer about half of the GETs whose address carries a space with nginx's
 * "400 Bad Request" before any search runs, then accept the identical address
 * a moment later. Measured on 2026-11-13 by repeating one search: the GET
 * failed about every second time, the POST and a GET with no space never did.
 * So keep the search out of the address.
 */
export function usdaSearchRequest(query: string): { url: URL; init: RequestInit } {
  return {
    url: new URL(SEARCH_URL),
    init: {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, pageSize: SEARCH_PAGE_SIZE, dataType: SEARCH_DATA_TYPES }),
    },
  };
}
