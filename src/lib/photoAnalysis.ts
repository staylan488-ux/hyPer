import { isPreviewActive } from '@/preview/flag';
import { getPhotoWorkerUrl, isLocalPhotoWorkerDev } from '@/lib/env';
import { createRequestIdempotencyKey } from '@/lib/requestIdempotency';
import { patientPost } from '@/lib/patientFetch';
import { supabase } from '@/lib/supabase';

export type PhotoAnalysisProvider = 'openai' | 'anthropic';
export type PhotoAnalysisAngle = 'top' | 'side';

export interface PhotoAnalysisImage {
  angle: PhotoAnalysisAngle;
  imageBase64: string;
  mimeType: string;
}

export interface PhotoAnalysisItem {
  name: string;
  search_query: string;
  estimated_grams: number;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  confidence: number;
  notes: string;
}

export interface PhotoAnalysisResult {
  provider: PhotoAnalysisProvider;
  model: string;
  items: PhotoAnalysisItem[];
  summary: string;
}

export interface PhotoWorkerSettings {
  url: string;
  provider: PhotoAnalysisProvider;
}

const URL_KEY = 'hyper.photo-worker.url';
const PROVIDER_KEY = 'hyper.photo-worker.provider';
export const COACH_GOALS_KEY = 'hyper.coach.goals';
// account that owns the device-wide AI settings above
const AI_SETTINGS_OWNER_KEY = 'hyper.ai-settings.owner';
// Mirrors authStore's persisted early-access list so non-early-access accounts
// skip the boot-time auth.getUser() lookup for the Mac photo worker.
const EARLY_ACCESS_KEY = 'hyper.early-access';

function hasStoredEarlyAccess(storage: Pick<Storage, 'getItem'>, userId: string): boolean {
  try {
    const ids = JSON.parse(storage.getItem(EARLY_ACCESS_KEY) ?? '[]') as unknown;
    return Array.isArray(ids) && ids.includes(userId);
  } catch {
    return false;
  }
}
// Baked in at build time so phones/simulators reach the private worker without
// anyone typing a URL. Only non-native local dev falls back to localhost; on
// native (even __DEV__ builds) and production with no URL configured we return
// empty so callers surface the "set the worker URL" guard instead of silently
// hitting localhost on the phone.
function defaultPhotoWorkerUrl(): string {
  return getPhotoWorkerUrl() || (isLocalPhotoWorkerDev() ? 'http://127.0.0.1:8788' : '');
}

export function getPhotoWorkerSettings(): PhotoWorkerSettings {
  const storage = globalThis.localStorage;
  const storedProvider = storage?.getItem(PROVIDER_KEY);
  return {
    url: storage?.getItem(URL_KEY)?.trim() || defaultPhotoWorkerUrl(),
    provider: storedProvider === 'anthropic' ? 'anthropic' : 'openai',
  };
}

export function savePhotoWorkerSettings(settings: PhotoWorkerSettings): void {
  const normalizedUrl = settings.url.trim().replace(/\/+$/, '');
  globalThis.localStorage?.setItem(URL_KEY, normalizedUrl);
  globalThis.localStorage?.setItem(PROVIDER_KEY, settings.provider);
  // mirror to auth user metadata so the choice survives local storage loss
  // and app reinstalls; fire-and-forget — localStorage stays the
  // synchronous source of truth
  void supabase.auth.updateUser({
    data: { photo_worker_settings: { url: normalizedUrl, provider: settings.provider } },
  }).catch(() => {});
}

// user id whose metadata check succeeded (or is running) this run; later auth
// events for the same account (token refresh, foreground SIGNED_IN) skip the
// network lookup
let hydratedFor: string | null = null;
let hydratingFor: string | null = null;

// restores saved worker settings after local storage was lost (e.g. a
// reinstall). Local values always win — the mirror only fills in when the
// local copy is gone, so a saved choice holds until the user explicitly
// changes it.
export async function hydratePhotoWorkerSettings(
  userId?: string,
  options?: { force?: boolean },
): Promise<void> {
  const storage = globalThis.localStorage;
  if (!storage) return;
  // runs synchronously before any await, so a different account's goal text
  // is gone before the coach can read it. Sign-out alone keeps everything:
  // only a different account signing in resets the device settings.
  if (userId) {
    const owner = storage.getItem(AI_SETTINGS_OWNER_KEY);
    if (owner !== userId) {
      if (owner !== null) {
        storage.removeItem(URL_KEY);
        storage.removeItem(PROVIDER_KEY);
        storage.removeItem(COACH_GOALS_KEY);
        hydratedFor = null;
        hydratingFor = null;
      }
      storage.setItem(AI_SETTINGS_OWNER_KEY, userId);
    }
  }
  if (storage.getItem(PROVIDER_KEY) !== null || storage.getItem(URL_KEY) !== null) return;
  if (!options?.force && (!userId || !hasStoredEarlyAccess(storage, userId))) return;
  if (userId && (hydratedFor === userId || hydratingFor === userId)) return;
  if (userId) hydratingFor = userId;
  try {
    // the network lookup stays authoritative: a Keychain session can outlive
    // a localStorage eviction and carry stale metadata
    const { data, error } = await supabase.auth.getUser();
    // offline or signed out: the next auth event retries
    if (error || !data.user) return;
    if (userId && data.user.id !== userId) return;
    // a different account took over the device settings while this lookup
    // ran; its settings must not land in that account's storage
    if (userId && storage.getItem(AI_SETTINGS_OWNER_KEY) !== userId) return;
    if (userId) hydratedFor = userId;
    const stored = data.user.user_metadata?.photo_worker_settings as
      { url?: unknown; provider?: unknown } | undefined;
    if (!stored) return;
    if (typeof stored.url === 'string' && stored.url.trim()) {
      storage.setItem(URL_KEY, stored.url.trim());
    }
    if (stored.provider === 'anthropic' || stored.provider === 'openai') {
      storage.setItem(PROVIDER_KEY, stored.provider);
    }
  } catch {
    // offline boot: build defaults apply until the next auth event retries
  } finally {
    if (userId && hydratingFor === userId) hydratingFor = null;
  }
}

function normalizeItem(item: PhotoAnalysisItem): PhotoAnalysisItem {
  return {
    name: String(item.name || '').trim(),
    search_query: String(item.search_query || item.name || '').trim(),
    estimated_grams: Math.max(1, Number(item.estimated_grams) || 100),
    calories: Math.max(0, Number(item.calories) || 0),
    protein_g: Math.max(0, Number(item.protein_g) || 0),
    carbs_g: Math.max(0, Number(item.carbs_g) || 0),
    fat_g: Math.max(0, Number(item.fat_g) || 0),
    confidence: Math.max(0, Math.min(1, Number(item.confidence) || 0)),
    notes: String(item.notes || '').trim(),
  };
}

const PREVIEW_RESULT: PhotoAnalysisResult = {
  provider: 'openai',
  model: 'preview',
  summary: 'Three visible components. Oil is included as a separate low-confidence estimate.',
  items: [
    { name: 'Chicken breast, grilled', search_query: 'chicken breast grilled', estimated_grams: 155, calories: 256, protein_g: 48, carbs_g: 0, fat_g: 5.5, confidence: 0.91, notes: 'Skinless sliced chicken breast.' },
    { name: 'White rice, cooked', search_query: 'white rice cooked', estimated_grams: 190, calories: 247, protein_g: 5.1, carbs_g: 53.6, fat_g: 0.6, confidence: 0.86, notes: 'Approximately one heaped cup.' },
    { name: 'Olive oil', search_query: 'olive oil', estimated_grams: 8, calories: 71, protein_g: 0, carbs_g: 0, fat_g: 8, confidence: 0.48, notes: 'Visible sheen suggests added cooking oil; confirm or remove.' },
  ],
};

export async function analyzeFoodPhoto(input: {
  images: PhotoAnalysisImage[];
  hint?: string;
  accessToken: string;
  settings?: PhotoWorkerSettings;
}): Promise<PhotoAnalysisResult> {
  const settings = input.settings || getPhotoWorkerSettings();
  if (isPreviewActive()) return { ...PREVIEW_RESULT, provider: settings.provider };
  if (!settings.url) throw new Error('Set the photo worker URL in Settings before analyzing a photo.');
  if (input.images.length < 1 || input.images.length > 2) {
    throw new Error('Add a top photo and, optionally, one side photo.');
  }

  try {
    const requestBody = JSON.stringify({
      provider: settings.provider,
      images: input.images,
      hint: input.hint?.trim() || null,
    });
    // The key is a hash of the body, so retries inside patientPost re-attach to
    // the analysis the first attempt started rather than re-running the model.
    const idempotencyKey = await createRequestIdempotencyKey('photo', requestBody);
    const response = await patientPost({
      url: `${settings.url.replace(/\/+$/, '')}/analyze`,
      body: requestBody,
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': idempotencyKey,
      },
    });

    const payload = await response.json().catch(() => null) as (PhotoAnalysisResult & { error?: string }) | null;
    if (!response.ok) throw new Error(payload?.error || `Photo worker returned ${response.status}.`);
    const items = (payload?.items || []).map(normalizeItem).filter((item) => item.name);
    if (items.length === 0) throw new Error('The model did not identify any foods. Add a hint or retake the photo.');
    return {
      provider: payload?.provider === 'anthropic' ? 'anthropic' : 'openai',
      model: String(payload?.model || 'CLI default'),
      summary: String(payload?.summary || ''),
      items,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('Analysis kept running past every retry. The worker may be down - check Settings.');
    }
    throw error;
  }
}

export async function checkPhotoWorker(settings = getPhotoWorkerSettings()): Promise<{ ok: boolean; providers: string[]; authenticatedProviders: string[]; models: Record<string, string>; efforts: Record<string, string>; error?: string }> {
  try {
    const response = await fetch(`${settings.url.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(5_000) });
    const payload = await response.json() as { providers?: string[]; authenticatedProviders?: string[]; models?: Record<string, string>; efforts?: Record<string, string>; error?: string };
    return {
      ok: response.ok,
      providers: payload.providers || [],
      authenticatedProviders: payload.authenticatedProviders || [],
      models: payload.models || {},
      efforts: payload.efforts || {},
      error: payload.error,
    };
  } catch (error) {
    return { ok: false, providers: [], authenticatedProviders: [], models: {}, efforts: {}, error: error instanceof Error ? error.message : 'Worker unavailable' };
  }
}
