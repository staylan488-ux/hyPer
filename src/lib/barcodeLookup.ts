// What a scanned or typed food barcode resolves to.
import { applyPortion, selectPortionFromDetail } from '@/lib/usdaSearch';
import { resolveBarcodeByPriority } from '@/lib/barcodePriority';
import { findSavedFoodByBarcode } from '@/lib/savedBarcodeFoods';
import type { BarcodeProvider } from '@/lib/saveNutritionEntry';
import * as usdaClient from '@/lib/usdaClient';
import type { Food } from '@/types';

export type BarcodeLookup =
  | { status: 'found'; food: Food; provider: BarcodeProvider }
  | { status: 'miss' }
  // a newer lookup started (or the scan screen was left); apply nothing
  | { status: 'stale' };

function getCompositeResolver(): typeof usdaClient.resolveBarcodeSecure | null {
  try {
    return typeof usdaClient.resolveBarcodeSecure === 'function' ? usdaClient.resolveBarcodeSecure : null;
  } catch {
    // Partial test mocks of '@/lib/usdaClient' that only stub the 3 legacy leg helpers.
    return null;
  }
}

/**
 * The owner's saved catalog first (a rescan of a saved product makes no
 * provider calls), then the composite `resolve-barcode` endpoint (falling back
 * to the 3 legacy actions against older deployments or mocks), taking the
 * answer in fixed priority: FatSecret, USDA branded, Open Food Facts. A failing
 * source counts as a miss. A USDA product without a serving label gets its
 * portion from the detail record. `isCurrent` is checked after every await.
 */
export async function lookupBarcode(barcode: string, isCurrent: () => boolean = () => true): Promise<BarcodeLookup> {
  let food = await findSavedFoodByBarcode(barcode);
  let provider: BarcodeProvider = 'saved';
  if (!isCurrent()) return { status: 'stale' };

  if (!food) {
    let resolved = false;
    const resolveComposite = getCompositeResolver();
    if (resolveComposite) {
      const composite = await resolveComposite(barcode).catch((): { supported: false } => ({ supported: false }));
      if (!isCurrent()) return { status: 'stale' };
      if (composite.supported) {
        resolved = true;
        if (composite.found) {
          food = composite.found.food;
          provider = composite.found.provider;
        }
      }
    }
    if (!resolved) {
      const external = await resolveBarcodeByPriority([
        ['fatsecret', () => usdaClient.searchFatSecretByBarcodeSecure(barcode)],
        ['usda', () => usdaClient.searchUsdaFoodByBarcodeSecure(barcode)],
        ['open_food_facts', () => usdaClient.searchOpenFoodFactsByBarcodeSecure(barcode)],
      ] as const);
      if (!isCurrent()) return { status: 'stale' };
      if (external) {
        food = external.value;
        provider = external.provider;
      }
    }
  }
  if (!food) return { status: 'miss' };

  if (food.fdc_id && !food.serving_label) {
    const detail = await usdaClient.fetchUsdaFoodDetailSecure(food.fdc_id);
    if (!isCurrent()) return { status: 'stale' };
    const portion = selectPortionFromDetail(detail);
    if (portion) food = applyPortion(food, portion);
  }
  return { status: 'found', food, provider };
}

/** Where a barcode product's numbers came from, for the review line. */
export function barcodeProviderLabel(provider: BarcodeProvider): string {
  if (provider === 'open_food_facts') return 'Open Food Facts';
  if (provider === 'saved') return 'from your saved foods';
  if (provider === 'fatsecret') return 'FatSecret';
  return 'USDA branded record';
}
