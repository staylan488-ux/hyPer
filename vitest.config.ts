import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    clearMocks: true,
    // Half the cores. By default the suite takes all but one, which has pushed
    // the Mac past a load of 100 beside a simulator or an Xcode build, for a
    // run only a few seconds shorter. --maxWorkers overrides it.
    maxWorkers: '50%',
    // Vitest's 5 s limit measures how busy the Mac is: tests that take 2 s
    // alone have failed on it in full runs, and stopped a TestFlight upload.
    testTimeout: 15_000,
    // Test-only values that always win over the private .env, so the suite
    // runs the same in a fresh clone or worktree. The .invalid host can never
    // resolve, so a test that forgets its fetch stub fails instead of reaching
    // the real backend.
    env: {
      VITE_SUPABASE_URL: 'https://hyper-test.invalid',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key',
      VITE_PHOTO_WORKER_URL: '',
      VITE_FOOD_ANALYSIS_MODE: '',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
