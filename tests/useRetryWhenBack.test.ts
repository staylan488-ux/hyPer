// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { signalReturns } from './helpers/signalReturns';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const Page = ({ failed, retry }: { failed: boolean; retry: () => void }) => {
  useRetryWhenBack(failed, retry);
  return null;
};
const show = (failed: boolean, retry: () => void) => act(async () => root.render(createElement(Page, { failed, retry })));

beforeEach(() => {
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
});

it('tries again when the signal is back, only while the page says it failed, with the retry it has then', async () => {
  const first = vi.fn(), latest = vi.fn();
  await show(false, first);
  await signalReturns();
  expect(first).not.toHaveBeenCalled();
  await show(true, first);
  await show(true, latest);
  await signalReturns();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
});

it('asks for nothing once the page is gone', async () => {
  const retry = vi.fn();
  await show(true, retry);
  await act(async () => root.render(null));
  await signalReturns();
  expect(retry).not.toHaveBeenCalled();
});
