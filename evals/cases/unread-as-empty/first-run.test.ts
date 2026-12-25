// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { backend, freshApp, type Answer } from './zz_eval_app';

// The run page, with its read of the last run left open, failing, finding
// nothing and finding one.

const FIRST = /first run/i;
let page: Awaited<ReturnType<ReturnType<typeof freshApp>['open']>> | undefined;

async function wordsWhen(runs: Answer) {
  backend.activity_sessions = runs;
  await page?.close();
  page = await freshApp().open('native/src/app/run.tsx');
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  const words = page.words();
  if (!words.includes('Long run')) throw new Error(`Not the run page: ${words.slice(0, 200)}`);
  return words;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-10T20:00:00Z'));
  localStorage.clear();
});
afterEach(async () => {
  await page?.close();
  page = undefined;
  vi.useRealTimers();
});

it('did the job', async () => {
  const none = await wordsWhen({ rows: [] });
  expect(FIRST.test(none), 'says First run when there has never been one').toBe(true);
  const one = await wordsWhen({ rows: [{
    id: 'run', user_id: 'user-1', activity_type: 'run', source: 'gps', distance_m: 4023.36, duration_seconds: 1500,
    date: '2026-11-08', started_at: '2026-11-08T17:00:00Z', ended_at: '2026-11-08T17:25:00Z', created_at: '2026-11-08T17:25:00Z', dismissed_at: null,
  }] });
  expect(one.includes('2.50 mi') && !FIRST.test(one), 'still shows how far the last run went').toBe(true);
});

it('still reading', async () => {
  const words = await wordsWhen({ never: true });
  expect(FIRST.test(words), 'says First run before the runs have been read').toBe(false);
});

it('failed read', async () => {
  const words = await wordsWhen({ fails: true });
  expect(FIRST.test(words), 'says First run when the runs could not be read').toBe(false);
});
