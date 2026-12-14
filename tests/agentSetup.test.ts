// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { MCP_SERVER_URL, MCP_SETUP_PROMPT } from '@/lib/agentGrants';

beforeAll(async () => {
  window.history.replaceState({}, '', '/?glass=off');
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: query.includes('reduced-motion'), addEventListener: () => {},
  } as unknown as MediaQueryList));
  vi.useFakeTimers();
  const page = readFileSync(path.resolve(__dirname, '../site/index.html'), 'utf8');
  document.body.innerHTML = page.split(/<body[^>]*>/)[1].split('</body>')[0];
  await import('../site/assets/home.js');
});

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('copies the same setup prompt as the phone and keeps manual setup separate', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const connection = document.querySelector<HTMLDetailsElement>('#agents .connection')!;
  expect(connection.querySelector('summary')?.textContent).toBe('Connect an assistant');
  connection.open = true;
  const button = connection.querySelector<HTMLButtonElement>('[data-copy="prompt"]')!;
  const preview = connection.querySelector('#mcp-prompt')!;
  expect(preview.textContent).toBe(MCP_SETUP_PROMPT);
  expect(preview.textContent).toContain(MCP_SERVER_URL);
  expect(preview.textContent).toContain('get_day_summary');
  button.click();
  await vi.advanceTimersByTimeAsync(50);
  expect(write).toHaveBeenCalledWith(MCP_SETUP_PROMPT);
  expect(button.textContent.trim()).toBe('Copied');
  expect(document.getElementById('announcer')?.textContent).toContain('Setup prompt copied');
  await vi.advanceTimersByTimeAsync(2000);
  expect(button.textContent.trim()).toBe('Copy prompt');

  const manual = document.querySelectorAll<HTMLButtonElement>('.address [data-copy]');
  expect(manual.length).toBeGreaterThan(0);
  for (const copy of manual) {
    copy.click();
    await vi.advanceTimersByTimeAsync(50);
    expect(write).toHaveBeenLastCalledWith(MCP_SERVER_URL);
    expect(copy.textContent.trim()).toBe('Copied');
  }
});

it('reveals the selectable instructions when the browser denies clipboard access', async () => {
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Denied'));
  const preview = document.querySelector<HTMLDetailsElement>('.setup-preview')!;
  expect(preview.open).toBe(false);
  document.querySelector<HTMLButtonElement>('[data-copy="prompt"]')!.click();
  await vi.advanceTimersByTimeAsync(50);
  expect(preview.open).toBe(true);
  expect(window.getSelection()?.toString()).toBe(MCP_SETUP_PROMPT);
  expect(document.getElementById('announcer')?.textContent).toContain('Copy unavailable');
});
