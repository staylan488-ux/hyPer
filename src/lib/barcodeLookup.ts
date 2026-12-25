// What a scanned or typed food barcode resolves to.
import { applyPortion, selectPortionFromDetail } from '@/lib/usdaSearch';
import { resolveBarcodeByPriority } from '@/lib/barcodePriority';
import { forgetKeptBarcode, keepBarcode, readKeptBarcode, type CatalogProvider } from '@/lib/keptBarcodes';
import { findSavedFoodByBarcode } from '@/lib/savedBarcodeFoods';
import type { BarcodeProvider } from '@/lib/saveNutritionEntry';
import { getSessionUserId } from '@/lib/sessionUser';
import * as usdaClient from '@/lib/usdaClient';
import type { Food } from '@/types';

type NoProduct =
  | { status: 'miss' }
  // no answer came, so nothing is known about the product: never a miss
  | { status: 'failed'; reason: usdaClient.FoodLookupFailure }
  // a newer lookup started (or the scan screen was left); apply nothing
  | { status: 'stale' };

export type BarcodeLookup = { status: 'found'; food: Food; provider: BarcodeProvider } | NoProduct;

function getCompositeResolver(): typeof usdaClient.resolveBarcodeSecure | null {
  try {
    return typeof usdaClient.resolveBarcodeSecure === 'function' ? usdaClient.resolveBarcodeSecure : null;
  } catch {
    // Partial test mocks of '@/lib/usdaClient' that only stub the 3 legacy leg helpers.
    return null;
  }
}

/**
 * The composite `resolve-barcode` endpoint (falling back to the 3 legacy
 * actions against older deployments or mocks), taking the answer in fixed
 * priority: FatSecret, USDA branded, Open Food Facts. A failing source counts
 * as a miss. A USDA product without a serving label gets its portion from the
 * detail record. `isCurrent` is checked after every await.
 */
async function askCatalogs(
  barcode: string,
  isCurrent: () => boolean,
): Promise<{ status: 'found'; food: Food; provider: CatalogProvider } | NoProduct> {
  let found: { food: Food; provider: CatalogProvider } | null = null;
  let resolved = false;
  const resolveComposite = getCompositeResolver();
  if (resolveComposite) {
    const composite = await resolveComposite(barcode).catch((): { supported: false } => ({ supported: false }));
    if (!isCurrent()) return { status: 'stale' };
    if (composite.supported) {
      if (composite.failure) return { status: 'failed', reason: composite.failure };
      resolved = true;
      found = composite.found;
    }
  }
  if (!resolved) {
    const external = await resolveBarcodeByPriority([
      ['fatsecret', () => usdaClient.searchFatSecretByBarcodeSecure(barcode)],
      ['usda', () => usdaClient.searchUsdaFoodByBarcodeSecure(barcode)],
      ['open_food_facts', () => usdaClient.searchOpenFoodFactsByBarcodeSecure(barcode)],
    ] as const);
    if (!isCurrent()) return { status: 'stale' };
    if (external) found = { food: external.value, provider: external.provider };
  }
  if (!found) return { status: 'miss' };

  let { food } = found;
  if (food.fdc_id && !food.serving_label) {
    const detail = await usdaClient.fetchUsdaFoodDetailSecure(food.fdc_id);
    if (!isCurrent()) return { status: 'stale' };
    const portion = selectPortionFromDetail(detail);
    if (portion) food = applyPortion(food, portion);
  }
  return { status: 'found', food, provider: found.provider };
}

/** The person's own product for a barcode: null when they have none, undefined when the read got no answer. */
const ownProduct = (barcode: string, owner: string) => findSavedFoodByBarcode(barcode, owner).catch(() => undefined);

/**
 * What a barcode is, from the person's own saved products, then the catalog
 * answer this phone keeps from an earlier scan, then the catalogs.
 *
 * The person's own product always wins, also one saved a moment ago on
 * another phone. So the kept answer waits for the read of their saved
 * products (one short request) and is used only when that says they have
 * none; with no answer to it, the kept one is not used at all.
 */
export async function lookupBarcode(barcode: string, isCurrent: () => boolean = () => true): Promise<BarcodeLookup> {
  const owner = await getSessionUserId();
  if (!isCurrent()) return { status: 'stale' };
  if (!owner) return askCatalogs(barcode, isCurrent);

  const foundOwn = (food: Food): BarcodeLookup => {
    forgetKeptBarcode(owner, barcode);
    return { status: 'found', food, provider: 'saved' };
  };

  const own = await ownProduct(barcode, owner);
  if (!isCurrent()) return { status: 'stale' };
  if (own) return foundOwn(own);

  // "None" counts for the account that asked: after a switch it is another's.
  const kept = own === null ? readKeptBarcode(owner, barcode) : null;
  if (kept) {
    const sameAccount = (await getSessionUserId()) === owner;
    if (!isCurrent()) return { status: 'stale' };
    if (sameAccount) return { status: 'found', ...kept };
  }

  const answer = await askCatalogs(barcode, isCurrent);
  if (answer.status === 'stale' || answer.status === 'failed') return answer;

  // The read of the person's own product got no answer, yet the connection
  // works after all: ask again before a catalog's numbers stand in for theirs.
  if (own === undefined) {
    const late = await ownProduct(barcode, owner);
    if (!isCurrent()) return { status: 'stale' };
    if (late) return foundOwn(late);
  }

  // A USDA product whose portion could not be read is not kept as it is.
  if (answer.status === 'found' && !(answer.food.fdc_id && !answer.food.serving_label)) {
    const sameAccount = (await getSessionUserId()) === owner;
    if (!isCurrent()) return { status: 'stale' };
    if (sameAccount) keepBarcode(owner, barcode, answer.food, answer.provider);
  }
  return answer;
}

/** Where a barcode product's numbers came from, for the review line. */
export function barcodeProviderLabel(provider: BarcodeProvider): string {
  if (provider === 'open_food_facts') return 'Open Food Facts';
  if (provider === 'saved') return 'from your saved foods';
  if (provider === 'fatsecret') return 'FatSecret';
  return 'USDA branded record';
}
