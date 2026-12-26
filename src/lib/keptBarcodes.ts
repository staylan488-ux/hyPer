// Catalog products this phone has looked up by barcode, kept per account so
// scanning one again asks no catalog (docs/fatsecret.md lets the phone keep
// FatSecret's foods). lookupBarcode shows one only after the person's own
// saved products have been read and have none for the code.
//
// They are not in deviceFoods: logged food reads its numbers from there, so
// those stay for good. These are a short list that runs out.
import { normalizeFoodBarcode } from '@/lib/barcodes';
import { validateDetails } from '@/lib/deviceFoods';
import type { BarcodeProvider } from '@/lib/saveNutritionEntry';
import type { Food } from '@/types';

export type CatalogProvider = Exclude<BarcodeProvider, 'saved'>;

type KeptBarcode = { code: string; at: number; provider: CatalogProvider; food: Food; confirmedZero?: boolean };

/** How long an answer stands before the catalogs are asked again. */
export const KEPT_BARCODE_MS = 30 * 24 * 60 * 60 * 1000;
/** Products kept per account, the latest looked up first. */
export const KEPT_BARCODE_LIMIT = 200;

const PROVIDERS: readonly string[] = ['fatsecret', 'usda', 'open_food_facts'] satisfies CatalogProvider[];

const listKey = (userId: string) => `hyper:kept-barcodes:${userId}`;

/**
 * One code for a product however it is written: UPC-A, EAN-13 and GTIN-14
 * differ in leading zeros, and UPC-E expands to its UPC-A. Eight digits that
 * also read as an EAN-8 stay one, as food-lookup takes them, so two products
 * never share an entry.
 */
const codeFor = (barcode: string) => normalizeFoodBarcode(barcode)?.padStart(14, '0') ?? null;

function isKept(value: unknown): value is KeptBarcode {
  const entry = value as Partial<KeptBarcode> | null;
  return typeof entry?.code === 'string'
    && typeof entry.at === 'number'
    && PROVIDERS.includes(entry.provider as string)
    // Older USDA and Open Food Facts scans filled absent calories with zero.
    && (entry.food?.calories !== 0 || entry.provider === 'fatsecret' || entry.confirmedZero === true)
    && validateDetails((entry.food ?? null) as Record<string, unknown> | null) !== null;
}

function readList(userId: string): KeptBarcode[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(listKey(userId)) ?? '[]');
    const now = Date.now();
    // An entry from the future means the phone's clock moved: its age is unknown.
    return Array.isArray(saved) ? saved.filter((entry) => isKept(entry) && entry.at <= now && now - entry.at < KEPT_BARCODE_MS) : [];
  } catch {
    return [];
  }
}

function writeList(userId: string, list: KeptBarcode[]): void {
  try {
    globalThis.localStorage?.setItem(listKey(userId), JSON.stringify(list));
  } catch {
    // Storage is full: give back what the list held, and the catalogs are asked again.
    try {
      globalThis.localStorage?.removeItem(listKey(userId));
    } catch { /* nothing more to give back */ }
  }
}

/** The catalog's product this phone keeps for a barcode, or null to ask again. */
export function readKeptBarcode(userId: string, barcode: string): { food: Food; provider: CatalogProvider } | null {
  const code = codeFor(barcode);
  const kept = code ? readList(userId).find((entry) => entry.code === code) : undefined;
  return kept ? { food: kept.food, provider: kept.provider } : null;
}

/** Keeps a catalog's answer. Never call it with the person's own saved product. */
export function keepBarcode(userId: string, barcode: string, food: Food, provider: CatalogProvider): void {
  const code = codeFor(barcode);
  if (!code) return;
  const others = readList(userId).filter((entry) => entry.code !== code);
  writeList(userId, [{ code, at: Date.now(), provider, food, confirmedZero: food.calories === 0 }, ...others].slice(0, KEPT_BARCODE_LIMIT));
}

/** Drops what is kept for a barcode: the person has their own product for it now. */
export function forgetKeptBarcode(userId: string, barcode: string): void {
  const code = codeFor(barcode);
  const list = readList(userId);
  const others = list.filter((entry) => entry.code !== code);
  if (others.length < list.length) writeList(userId, others);
}
