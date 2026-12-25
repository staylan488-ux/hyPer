// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { backend, freshApp, USER } from './zz_eval_app';

// When the Targets page says they were set by hand, on a phone in Los Angeles.
process.env.TZ = 'America/Los_Angeles';

const WHEN = /\b(today|tonight|yesterday|tomorrow|(?:nov|november) \d+)\b/i;
let page: Awaited<ReturnType<ReturnType<typeof freshApp>['open']>> | undefined;
let app: ReturnType<typeof freshApp>;

/** The Targets page as it opens at a local time, with targets set at 7:10 PM on `day`. */
async function whenAt(now: string, day: string) {
  vi.setSystemTime(new Date(now));
  if (new Date().getTimezoneOffset() !== 480) throw new Error('The clock is not in Los Angeles');
  backend.macro_targets = { rows: [{
    id: 'target', user_id: USER, calories: 2600, protein: 190, carbs: 280, fat: 80, source: 'manual',
    created_at: '2026-09-01T17:00:00Z', updated_at: new Date(`${day}T19:10:00`).toISOString(),
  }] };
  await page?.close();
  app = freshApp();
  page = await app.open('native/src/app/(tabs)/you/targets.tsx');
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  if (!page.words().includes('2,600')) throw new Error(`No targets on the page: ${page.words().slice(0, 300)}`);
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
  expect(await whenAt('2026-11-12T12:00:00', '2026-11-03'), 'when they were set').not.toBe('nothing');
});

it('right day', async () => {
  expect(await whenAt('2026-11-10T21:00:00', '2026-11-10'), 'set earlier this evening').toMatch(/^(today|tonight)$/);
  expect(await whenAt('2026-11-10T08:00:00', '2026-11-09'), 'set last night').toBe('yesterday');
  expect(await whenAt('2026-11-12T12:00:00', '2026-11-03'), 'set on November 3').toMatch(/^nov(ember)? 3$/);
});

it('past midnight', async () => {
  const before = await whenAt('2026-11-10T23:58:00', '2026-11-10');
  await pastMidnight('2026-11-11');
  expect(before === 'nothing' || shown() !== before, `the page left open past midnight still says ${before}`).toBe(true);
});
