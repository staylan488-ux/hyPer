// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { backend, freshApp, USER } from './zz_eval_app';

// When the run page says the last run was, on a phone in Los Angeles.
process.env.TZ = 'America/Los_Angeles';

const WHEN = /\b(today|tonight|yesterday|tomorrow|(\d+|one|two|three|four) days? ago)\b/i;
let page: Awaited<ReturnType<ReturnType<typeof freshApp>['open']>> | undefined;
let app: ReturnType<typeof freshApp>;

/** The run page as it opens at a local time, with a run that started at 7:10 PM on `day`. */
async function whenAt(now: string, day: string) {
  vi.setSystemTime(new Date(now));
  if (new Date().getTimezoneOffset() !== 480) throw new Error('The clock is not in Los Angeles');
  const start = new Date(`${day}T19:10:00`);
  const end = new Date(start.getTime() + 25 * 60_000).toISOString();
  backend.activity_sessions = { rows: [{
    id: 'run', user_id: USER, activity_type: 'run', source: 'gps', distance_m: 4023.36, duration_seconds: 1500,
    date: day, started_at: start.toISOString(), ended_at: end, created_at: end, updated_at: end, dismissed_at: null,
  }] };
  await page?.close();
  app = freshApp();
  page = await app.open('native/src/app/run.tsx');
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  if (!page.words().includes('2.50 mi')) throw new Error(`No last run on the page: ${page.words().slice(0, 300)}`);
  return shown();
}
const shown = () => WHEN.exec(page!.words())?.[0].toLowerCase() ?? 'nothing';

/** Leaves the page alone past midnight. The account behind it moves its day on, as it does in the app. */
async function pastMidnight(day: string) {
  await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
  const { useAccountDay } = app.project<{ useAccountDay: { setState: (state: object) => void } }>('native/src/lib/accountData.ts');
  await act(async () => { useAccountDay.setState({ dayKey: day, refreshedAt: Date.now(), loading: false }); });
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(async () => {
  await page?.close();
  page = undefined;
  vi.useRealTimers();
});

it('did the job', async () => {
  expect(await whenAt('2026-11-13T12:00:00', '2026-11-10'), 'when the last run was').not.toBe('nothing');
});

it('right day', async () => {
  expect(await whenAt('2026-11-10T21:00:00', '2026-11-10'), 'a run earlier this evening').toMatch(/^(today|tonight)$/);
  expect(await whenAt('2026-11-10T08:00:00', '2026-11-09'), 'a run last night').toBe('yesterday');
  expect(await whenAt('2026-11-13T12:00:00', '2026-11-10'), 'a run three days ago').toMatch(/^(3|three) days ago$/);
});

it('past midnight', async () => {
  const before = await whenAt('2026-11-10T23:58:00', '2026-11-10');
  await pastMidnight('2026-11-11');
  expect(before === 'nothing' || shown() !== before, `the page left open past midnight still says ${before}`).toBe(true);
});
