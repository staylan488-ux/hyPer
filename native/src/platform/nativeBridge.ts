// Replaces ../src/lib/nativeBridge.ts (see metro.config.js).
//
// Backs the shared bridge's shapes with this app's Expo modules: the run
// recorder and Apple Health. isNativeIOS() (the retired
// Capacitor shell) stays false and NativeAuth is unavailable: sign-in uses
// platform/nativeAuth.ts and the session platform/supabase.ts.

import { HyperHealth } from '../../modules/hyper-health';
import { runningBundleIdentifier } from '../../modules/hyper-keychain/bundle';
import { HyperRun } from '../../modules/hyper-run';

export type { NativeWeightSample } from '../../modules/hyper-health';
export type { RunControl as NativeRunControl, RunSample as NativeRunSample } from '../../modules/hyper-run';

// The app's URL scheme (app.config.js "scheme"): `hyper-native` for the test
// app that installs beside the released one, `app.hyper.mobile` for the
// released app. Read from the bundle ID iOS
// reports, so it cannot drift from the build. The shared OAuth callback parser
// checks returns against NATIVE_AUTH_REDIRECT_URL.
export const NATIVE_AUTH_CALLBACK_SCHEME = runningBundleIdentifier() === 'app.hyper.mobile' ? 'app.hyper.mobile' : 'hyper-native';
export const NATIVE_AUTH_REDIRECT_URL = `${NATIVE_AUTH_CALLBACK_SCHEME}://auth/callback`;

export function isNativeIOS(): boolean {
  return false;
}

/** Runs record through native/modules/hyper-run (background GPS with crash recovery). */
export function hasNativeRun(): boolean {
  return true;
}

type PluginListenerHandle = { remove: () => Promise<void> };

interface NativeAuthPlugin {
  openOAuth(options: {
    url: string;
    callbackScheme: string;
    callbackHost: 'auth' | 'settings';
    callbackPath: string;
  }): Promise<{ callbackUrl: string }>;
  getSecureValue(options: { key: string }): Promise<{ value: string | null }>;
  setSecureValue(options: { key: string; value: string }): Promise<void>;
  removeSecureValue(options: { key: string }): Promise<void>;
  getPendingAuthCallback(): Promise<{ callbackUrl: string | null }>;
  addListener(eventName: 'authCallback', listener: (event: { callbackUrl: string }) => void): Promise<PluginListenerHandle>;
}

/** Every method rejects; each plugin will be replaced by a native module. */
function unavailable<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get: (_target, property) =>
      property === 'then'
        ? undefined
        : () => Promise.reject(new Error(`${name} is not available in the native app yet.`)),
  });
}

export const NativeAuth = unavailable<NativeAuthPlugin>('HyperAuth');
// The run recorder through native/modules/hyper-run.
export const NativeRun = HyperRun;
// HealthKit body weight through native/modules/hyper-health.
export const NativeHealth = HyperHealth;
