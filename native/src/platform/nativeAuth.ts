// Replaces ../src/lib/nativeAuth.ts (see metro.config.js).
//
// Apple sign-in uses iOS's native Sign in with Apple sheet
// (expo-apple-authentication) + supabase.auth.signInWithIdToken, then hands
// Apple's short-lived authorization code to apple-auth-token so account
// deletion can revoke it later (Guideline 5.1.1(v)).
//
// Google sign-in opens in iOS's web-authentication sheet
// (ASWebAuthenticationSession, through expo-web-browser). The callback is
// checked by the shared parser, then exchanged for a session with PKCE.
import type { Provider } from '@supabase/supabase-js';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';

import {
  exchangeNativeAppleCode,
  formatAppleFullName,
  saveAppleDisplayNameIfEmpty,
} from '@/lib/appleSignIn';
import { parseNativeOAuthCallback } from '@/lib/nativeOAuthCallback';
import { supabase } from '@/lib/supabase';

import { runningBundleIdentifier } from '../../modules/hyper-keychain/bundle';
import { NATIVE_AUTH_REDIRECT_URL } from './nativeBridge';

export type HyperOAuthProvider = Extract<Provider, 'google' | 'apple'>;

/** The message for a sheet the person closed; screens show nothing for it. */
export const SIGN_IN_CANCELLED = 'Sign-in was cancelled.';

export function getAuthRedirectTo(): string | undefined {
  return NATIVE_AUTH_REDIRECT_URL;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function isAppleCancelError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ERR_REQUEST_CANCELED';
}

async function signInWithAppleNative(): Promise<{ error: Error | null }> {
  const available = await AppleAuthentication.isAvailableAsync();
  if (!available) return { error: new Error('Sign in with Apple is not available on this device.') };

  // Apple puts the SHA-256 hex digest inside the signed identity token;
  // Supabase hashes the raw nonce we pass and verifies they match.
  const rawNonce = bytesToHex(await Crypto.getRandomBytesAsync(32));
  const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);

  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });
  } catch (appleError) {
    if (isAppleCancelError(appleError)) return { error: new Error(SIGN_IN_CANCELLED) };
    return {
      error: appleError instanceof Error ? appleError : new Error('Unable to complete Sign in with Apple.'),
    };
  }

  if (!credential.identityToken) {
    return { error: new Error('Apple did not return an identity token.') };
  }

  const { data, error } = await supabase.auth.signInWithIdToken({
    provider: 'apple',
    token: credential.identityToken,
    nonce: rawNonce,
  });
  if (error) return { error: new Error(error.message) };

  // Exchange the single-use code for a refresh token in the background so
  // Delete account can revoke it with Apple later (never blocks sign-in).
  void exchangeNativeAppleCode(credential.authorizationCode, runningBundleIdentifier());

  // Apple sends fullName only on the very first sign-in; save it before
  // returning so the initial profile read reflects the user's name.
  if (formatAppleFullName(credential.fullName)) {
    await saveAppleDisplayNameIfEmpty(data.user?.id, credential.fullName);
  }

  return { error: null };
}

let signingIn = false;

export async function signInWithOAuthProvider(
  provider: HyperOAuthProvider,
): Promise<{ error: Error | null }> {
  // One sheet at a time, as the HyperAuth plugin enforced.
  if (signingIn) return { error: new Error('Another sign-in is already in progress.') };
  signingIn = true;
  try {
    if (provider === 'apple') {
      return await signInWithAppleNative();
    }

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: NATIVE_AUTH_REDIRECT_URL, skipBrowserRedirect: true },
    });
    if (error) return { error: new Error(error.message) };
    if (!data?.url) return { error: new Error('The sign-in provider did not return a login URL.') };

    const result = await WebBrowser.openAuthSessionAsync(data.url, NATIVE_AUTH_REDIRECT_URL, {
      preferEphemeralSession: false,
    });
    if (result.type === 'cancel' || result.type === 'dismiss') return { error: new Error(SIGN_IN_CANCELLED) };
    if (result.type !== 'success') return { error: new Error('Unable to complete sign-in.') };

    const { code } = parseNativeOAuthCallback(result.url);
    const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
    return { error: exchangeError ? new Error(exchangeError.message) : null };
  } catch (signInError) {
    return {
      error: signInError instanceof Error ? signInError : new Error('Unable to complete sign-in.'),
    };
  } finally {
    signingIn = false;
  }
}
