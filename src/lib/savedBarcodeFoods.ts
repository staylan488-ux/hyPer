import { supabase } from '@/lib/supabase';
import type { Food } from '@/types';
import { barcodeLookupCandidates } from '@/lib/barcodes';
import { forgetKeptBarcode } from '@/lib/keptBarcodes';
import {
  PERSONAL_BARCODE_SOURCE,
  RESOLVABLE_EXTERNAL_SOURCES,
  mapSavedBarcodeFood,
  pickSavedBarcodeFood,
  type SavedBarcodeFoodRow,
} from '@/lib/savedBarcodeCore';

export { PERSONAL_BARCODE_SOURCE };

/**
 * Owner-scoped exact-barcode lookup against the user's saved foods. Runs
 * before any external provider so a previously scanned or label-captured
 * product resolves from what the person saved. Null means they have none; a
 * read that got no answer throws, because only an answer may let a catalog's
 * numbers stand in for the person's own.
 */
export async function findSavedFoodByBarcode(barcode: string, userId: string): Promise<Food | null> {
  // Match any equivalent GTIN representation (a US product scanned as 12-digit
  // UPC-A on the retired web detector but 13-digit EAN-13 via the native
  // scanner), so a food saved under either form still resolves.
  const candidates = barcodeLookupCandidates(barcode);
  const lookupValues = candidates.length > 0 ? candidates : [barcode];

  const { data, error } = await supabase
    .from('foods')
    .select('id, user_id, name, calories, protein, carbs, fat, serving_size, serving_unit, source, fdc_id, external_source, external_id')
    .eq('user_id', userId)
    .in('external_id', lookupValues)
    .in('external_source', RESOLVABLE_EXTERNAL_SOURCES)
    .order('created_at', { ascending: false })
    .limit(5)
    // With no signal the client's own retries hold a scan for 7 s before it
    // can say so. lookupBarcode reads again once the connection works.
    .retry(false);

  if (error) {
    console.error('Saved barcode lookup failed:', error);
    throw new Error(`Saved barcode lookup failed: ${error.message}`);
  }

  const row = pickSavedBarcodeFood((data || []) as SavedBarcodeFoodRow[]);
  return row ? mapSavedBarcodeFood(row) : null;
}

/**
 * Binds an existing owner food row to a barcode so the next scan of that
 * code resolves from the personal catalog.
 */
export async function bindFoodToBarcode(userId: string, foodId: string, barcode: string): Promise<boolean> {
  // Whatever the answer below: a write whose answer is lost may still have landed.
  forgetKeptBarcode(userId, barcode);
  const { error } = await supabase
    .from('foods')
    .update({ external_source: PERSONAL_BARCODE_SOURCE, external_id: barcode })
    .eq('id', foodId)
    .eq('user_id', userId);

  if (error) {
    console.error('Could not bind food to barcode:', error);
    return false;
  }
  return true;
}
