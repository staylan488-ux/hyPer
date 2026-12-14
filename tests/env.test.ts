import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getDefaultFoodAnalysisMode,
  getPhotoWorkerUrl,
  getSupabaseAnonKey,
  getSupabaseUrl,
  isLocalDev,
  isLocalPhotoWorkerDev,
  isNativeRuntime,
  isTestRuntime,
} from '@/lib/env';
import { getPhotoWorkerSettings } from '@/lib/photoAnalysis';

const ENV_KEYS = [
  'EXPO_OS',
  'NODE_ENV',
  'VITEST',
  'EXPO_PUBLIC_SUPABASE_URL',
  'VITE_SUPABASE_URL',
  'EXPO_PUBLIC_SUPABASE_ANON_KEY',
  'VITE_SUPABASE_ANON_KEY',
  'EXPO_PUBLIC_PHOTO_WORKER_URL',
  'VITE_PHOTO_WORKER_URL',
  'EXPO_PUBLIC_FOOD_ANALYSIS_MODE',
  'VITE_FOOD_ANALYSIS_MODE',
] as const;

type EnvKey = (typeof ENV_KEYS)[number];
const savedEnv: Partial<Record<EnvKey, string | undefined>> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

function setEnv(overrides: Partial<Record<EnvKey, string | undefined>>) {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const original = savedEnv[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  delete (globalThis as { __DEV__?: unknown }).__DEV__;
  delete (globalThis as { HermesInternal?: unknown }).HermesInternal;
  vi.unstubAllGlobals();
});

describe('src/lib/env', () => {
  it('never enables local dev or localhost photo worker on native, even when __DEV__ is true', () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    setEnv({
      EXPO_OS: 'ios',
      NODE_ENV: 'development',
      VITEST: undefined,
      EXPO_PUBLIC_PHOTO_WORKER_URL: undefined,
      VITE_PHOTO_WORKER_URL: '',
    });

    expect(isNativeRuntime()).toBe(true);
    expect(isLocalDev()).toBe(false);
    expect(isLocalPhotoWorkerDev()).toBe(false);
    expect(getPhotoWorkerSettings().url).toBe('');
  });

  it('also recognizes Hermes without EXPO_OS and keeps local dev off', () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    (globalThis as { HermesInternal?: object }).HermesInternal = {};
    setEnv({
      EXPO_OS: undefined,
      NODE_ENV: 'development',
      VITEST: undefined,
      EXPO_PUBLIC_PHOTO_WORKER_URL: undefined,
      VITE_PHOTO_WORKER_URL: '',
    });

    expect(isNativeRuntime()).toBe(true);
    expect(isLocalDev()).toBe(false);
    expect(isLocalPhotoWorkerDev()).toBe(false);
    expect(getPhotoWorkerSettings().url).toBe('');
  });

  it('allows localhost photo worker fallback only in non-native local dev', () => {
    setEnv({
      EXPO_OS: undefined,
      NODE_ENV: 'development',
      VITEST: undefined,
      EXPO_PUBLIC_PHOTO_WORKER_URL: undefined,
      VITE_PHOTO_WORKER_URL: '',
    });

    expect(isNativeRuntime()).toBe(false);
    expect(isLocalDev()).toBe(true);
    expect(isLocalPhotoWorkerDev()).toBe(true);
    expect(getPhotoWorkerSettings().url).toBe('http://127.0.0.1:8788');
  });

  it('keeps local dev off in production and flags test runtime under Vitest', () => {
    setEnv({ EXPO_OS: undefined, NODE_ENV: 'test', VITEST: 'true' });
    expect(isTestRuntime()).toBe(true);
    expect(isLocalDev()).toBe(true);

    setEnv({ EXPO_OS: undefined, NODE_ENV: 'production', VITEST: undefined });
    expect(isTestRuntime()).toBe(false);
    expect(isLocalDev()).toBe(false);
    expect(isLocalPhotoWorkerDev()).toBe(false);
    expect(getPhotoWorkerSettings().url).toBe('');
  });

  it('prefers EXPO_PUBLIC_* and falls back to VITE_* for Supabase and photo worker settings', () => {
    setEnv({
      EXPO_PUBLIC_SUPABASE_URL: 'https://expo.example',
      VITE_SUPABASE_URL: 'https://vite.example',
      EXPO_PUBLIC_SUPABASE_ANON_KEY: 'expo-anon',
      VITE_SUPABASE_ANON_KEY: 'vite-anon',
      EXPO_PUBLIC_PHOTO_WORKER_URL: 'https://worker-expo.example',
      VITE_PHOTO_WORKER_URL: 'https://worker-vite.example',
    });
    expect(getSupabaseUrl()).toBe('https://expo.example');
    expect(getSupabaseAnonKey()).toBe('expo-anon');
    expect(getPhotoWorkerUrl()).toBe('https://worker-expo.example');

    setEnv({
      EXPO_PUBLIC_SUPABASE_URL: '  ',
      EXPO_PUBLIC_SUPABASE_ANON_KEY: undefined,
      EXPO_PUBLIC_PHOTO_WORKER_URL: '',
    });
    expect(getSupabaseUrl()).toBe('https://vite.example');
    expect(getSupabaseAnonKey()).toBe('vite-anon');
    expect(getPhotoWorkerUrl()).toBe('https://worker-vite.example');
  });

  it('defaults food analysis mode to gemini on native unless explicitly overridden', () => {
    setEnv({
      EXPO_OS: 'ios',
      EXPO_PUBLIC_FOOD_ANALYSIS_MODE: undefined,
      VITE_FOOD_ANALYSIS_MODE: '',
    });
    expect(getDefaultFoodAnalysisMode()).toBe('gemini');

    setEnv({ EXPO_PUBLIC_FOOD_ANALYSIS_MODE: 'worker' });
    expect(getDefaultFoodAnalysisMode()).toBe('worker');

    setEnv({
      EXPO_OS: undefined,
      EXPO_PUBLIC_FOOD_ANALYSIS_MODE: undefined,
      VITE_FOOD_ANALYSIS_MODE: '',
    });
    expect(getDefaultFoodAnalysisMode()).toBe('worker');

    setEnv({ VITE_FOOD_ANALYSIS_MODE: 'gemini' });
    expect(getDefaultFoodAnalysisMode()).toBe('gemini');
  });

  it('inlines EXPO_OS and EXPO_PUBLIC_* cleanly through babel-preset-expo without babel.config.js', () => {
    const nativeRequire = createRequire(path.resolve('native/package.json'));
    const babel = nativeRequire('@babel/core') as {
      transformSync: (
        code: string,
        options: Record<string, unknown>,
      ) => { code?: string | null } | null;
    };
    const preset = nativeRequire('babel-preset-expo');
    const source = readFileSync(path.resolve('src/lib/env.ts'), 'utf8');

    setEnv({
      EXPO_PUBLIC_SUPABASE_URL: 'https://inlined.example',
      EXPO_PUBLIC_SUPABASE_ANON_KEY: 'inlined-key',
      EXPO_PUBLIC_PHOTO_WORKER_URL: 'https://inlined-worker.example',
      EXPO_PUBLIC_FOOD_ANALYSIS_MODE: 'gemini',
    });

    const transformed = babel.transformSync(source, {
      filename: path.resolve('src/lib/env.ts'),
      babelrc: false,
      configFile: false,
      presets: [[preset, { jsxRuntime: 'automatic' }]],
      caller: {
        name: 'metro',
        bundler: 'metro',
        platform: 'ios',
        isDev: false,
        isServer: false,
      },
    })?.code ?? '';

    expect(transformed).toContain('"ios"');
    expect(transformed).toContain('"https://inlined.example"');
    expect(transformed).toContain('"inlined-key"');
    expect(transformed).toContain('"https://inlined-worker.example"');
    expect(transformed).not.toContain('EXPO_PUBLIC_SUPABASE_URL');
    expect(transformed).not.toContain('import.meta');
  });
});
