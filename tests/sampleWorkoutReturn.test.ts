// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The landing page's sample workout, left for a page of the how-to guide and come back to.

const SITE = path.resolve(__dirname, '../site');
const page = readFileSync(path.join(SITE, 'index.html'), 'utf8');
const text = (id: string) => document.getElementById(id)?.textContent;

async function arrive(from: string) {
  vi.resetModules();
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(from);
  document.body.innerHTML = page.split(/<body[^>]*>/)[1].split('</body>')[0];
  await import('../site/assets/home.js');
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/?glass=off');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {} } as unknown as MediaQueryList));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Logs a set, changes the next one's figures, and opens the movement's page. */
async function logAndLeave() {
  document.getElementById('log-set')!.click();
  document.getElementById('pt-reps-plus')!.click();
  document.getElementById('set-name')!.dispatchEvent(new MouseEvent('click', { cancelable: true }));
}

it('has the logged set, the figures being changed and the rest still running on the way back', async () => {
  await arrive('');
  expect(text('set-count')).toBe('Set 2 of 4');
  await logAndLeave();
  const [count, reps] = [text('set-count'), text('fig-reps')];
  expect(count).toBe('Set 3 of 4');
  vi.advanceTimersByTime(30_000);
  await arrive(`${window.location.origin}/how-to/incline-dumbbell-bench-press/`);
  expect(text('set-count')).toBe(count);
  expect(text('fig-reps')).toBe(reps);
  vi.advanceTimersByTime(300);
  expect(document.getElementById('lock-caption')?.textContent).toBe('rest');
  expect(text('lock-time')).toMatch(/^(2:00|1:59)$/);
});

it('starts over for a fresh visit', async () => {
  await arrive('');
  await logAndLeave();
  await arrive('');
  expect(text('set-count')).toBe('Set 2 of 4');
});
