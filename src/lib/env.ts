// Build-time and test environment access for shared code in src/.
//
// Expo's Metro/Babel/Noxcturnal transforms statically replace literal
// `process.env.EXPO_PUBLIC_*` and `process.env.EXPO_OS` member expressions
// (never dynamic `process.env[key]` lookups). Vitest and Node scripts supply
// `VITE_*` variables instead, so each getter prefers `EXPO_PUBLIC_*` and falls
// back to `VITE_*`.
//
// CRITICAL: Native builds NEVER treat React Native's `__DEV__` as local web
// dev mode. The retired Vite Babel plugin intentionally hardcoded `DEV = false`
// on native so iOS dev builds never target `http://127.0.0.1:8788` (which is
// the iPhone itself, not the Mac photo worker) and never emit web dev logs.

function pickEnv(primary: string | undefined, fallback: string | undefined): string {
  const first = primary?.trim();
  if (first) return first;
  return fallback?.trim() ?? '';
}

/** True when running inside the React Native (iOS / Android) app bundle. */
export function isNativeRuntime(): boolean {
  const os = typeof process !== 'undefined' ? process.env.EXPO_OS : undefined;
  if (os === 'ios' || os === 'android') return true;
  return typeof (globalThis as { HermesInternal?: unknown }).HermesInternal !== 'undefined';
}

/** True when running under Vitest / Node test mode. */
export function isTestRuntime(): boolean {
  return typeof process !== 'undefined' && (process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST));
}

/**
 * True only in non-native non-production runtimes (local Node/Vitest) — NEVER
 * on React Native (even when `__DEV__` is true) and NEVER in production.
 * Mirrors the retired Vite env shim's `DEV: false` guardrail on native.
 */
export function isLocalDev(): boolean {
  if (isNativeRuntime()) return false;
  if (typeof process === 'undefined') return false;
  return process.env.NODE_ENV !== 'production';
}

/**
 * True only when a local non-native dev runtime should fall back to the
 * localhost photo worker (`http://127.0.0.1:8788`). Always false on native.
 */
export function isLocalPhotoWorkerDev(): boolean {
  return isLocalDev();
}

export function getSupabaseUrl(): string {
  const primary = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_SUPABASE_URL : undefined;
  const fallback = typeof process !== 'undefined' ? process.env.VITE_SUPABASE_URL : undefined;
  return pickEnv(primary, fallback);
}

export function getSupabaseAnonKey(): string {
  const primary = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY : undefined;
  const fallback = typeof process !== 'undefined' ? process.env.VITE_SUPABASE_ANON_KEY : undefined;
  return pickEnv(primary, fallback);
}

export function getPhotoWorkerUrl(): string {
  const primary = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_PHOTO_WORKER_URL : undefined;
  const fallback = typeof process !== 'undefined' ? process.env.VITE_PHOTO_WORKER_URL : undefined;
  return pickEnv(primary, fallback);
}

/**
 * Default food analysis mode when no device preference is stored.
 * On native, defaults to `'gemini'` unless `EXPO_PUBLIC_FOOD_ANALYSIS_MODE`
 * explicitly selects `'worker'`; outside native, defaults to `'worker'` unless
 * `VITE_FOOD_ANALYSIS_MODE` / `EXPO_PUBLIC_FOOD_ANALYSIS_MODE` is `'gemini'`.
 */
export function getDefaultFoodAnalysisMode(): 'worker' | 'gemini' {
  const primary = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_FOOD_ANALYSIS_MODE : undefined;
  const fallback = typeof process !== 'undefined' ? process.env.VITE_FOOD_ANALYSIS_MODE : undefined;
  const configured = pickEnv(primary, fallback);
  if (configured === 'gemini') return 'gemini';
  if (configured === 'worker') return 'worker';
  return isNativeRuntime() ? 'gemini' : 'worker';
}
