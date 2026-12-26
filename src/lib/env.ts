// Build-time and test environment access for shared code in src/.
//
// Expo's Metro/Babel/Noxcturnal transforms statically replace literal
// `process.env.EXPO_PUBLIC_*` and `process.env.EXPO_OS` member expressions
// (never dynamic `process.env[key]` lookups). Vitest and Node scripts supply
// `VITE_*` variables instead, so each getter prefers `EXPO_PUBLIC_*` and falls
// back to `VITE_*`.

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
