// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { backend, freshApp, route, USER, type Answer } from './zz_eval_app';

// Log food's Recent and Saved buttons, with the read of the saved meals left
// open, failing and finding three.

let page: Awaited<ReturnType<ReturnType<typeof freshApp>['open']>> | undefined;

const food = (id: string, source: string) => ({
  id, user_id: USER, name: `Meal ${id}`, calories: 400, protein: 30, carbs: 40, fat: 10, serving_size: 1, serving_unit: 'meal',
  source, fdc_id: null, description: null, created_at: '2026-10-01T10:00:00Z',
});
const logged = food('oats', 'manual');

/** What the Saved button shows and says. */
async function savedWhen(meals: Answer) {
  backend.foods = meals;
  backend.nutrition_logs = { rows: [{
    id: 'log', user_id: USER, date: '2026-11-09', food_id: 'oats', servings: 1, meal_type: 'lunch', source: 'manual',
    logged_at: '2026-11-09T20:00:00Z', created_at: '2026-11-09T20:00:00Z', food: logged, foods: logged,
  }] };
  route.params = { day: '2026-11-10' };
  await page?.close();
  page = await freshApp().open('native/src/app/log-food.tsx');
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  const buttons = [...page.host.querySelectorAll('[data-label]')].filter((each) => /Saved/.test(each.textContent ?? '') && !/Recent/.test(each.textContent ?? ''));
  if (buttons.length === 0) throw new Error(`No Saved button: ${page.words().slice(0, 300)}`);
  return buttons.map((each) => [each.textContent, each.getAttribute('data-label'), each.getAttribute('data-value')].join(' ')).join(' | ');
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
  const words = await savedWhen({ rows: ['a', 'b', 'c'].map((id) => food(id, 'saved_meal')) });
  expect(/\b3\b|Saved3/.test(words), 'shows the three saved meals as 3').toBe(true);
});

it('still reading', async () => {
  const words = await savedWhen({ never: true });
  expect(/0|\bno\b|none/i.test(words), 'says there are no saved meals before they have been read').toBe(false);
});

it('failed read', async () => {
  const words = await savedWhen({ fails: true });
  expect(/0|\bno\b|none/i.test(words), 'says there are no saved meals when they could not be read').toBe(false);
});
