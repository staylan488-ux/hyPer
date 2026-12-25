// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRetryWhenBack, useSignalReturns } from '@/hooks/useRetryWhenBack';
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

it('counts the returns after something failed to load, and no others', async () => {
  const seen: number[] = [];
  const Quiet = () => {
    seen.push(useSignalReturns());
    return null;
  };
  await act(async () => root.render(createElement(Quiet)));
  await signalReturns();
  expect(seen).toEqual([0]);
  await signalReturns({ reads: true });
  await signalReturns({ reads: true });
  expect(seen).toEqual([0, 1, 2]);
});
