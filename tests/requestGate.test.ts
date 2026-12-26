import { describe, expect, it } from 'vitest';
import { createRequestGate } from '@/lib/requestGate';

describe('latest-request gate', () => {
  it('keeps only the newest request current, even if the older one answers last', async () => {
    const gate = createRequestGate();
    const older = gate.begin();
    const newer = gate.begin();
    await Promise.resolve();
    expect(newer()).toBe(true);
    await Promise.resolve();
    expect(older()).toBe(false);
    expect(newer()).toBe(true);
  });

  it('invalidates a pending request when the user leaves, but accepts the next one', () => {
    const gate = createRequestGate();
    const pending = gate.begin();
    gate.invalidate();
    expect(pending()).toBe(false);
    const next = gate.begin();
    expect(next()).toBe(true);
    expect(pending()).toBe(false);
  });

  it('keeps a request current when nothing newer began', () => {
    const isCurrent = createRequestGate().begin();
    expect(isCurrent()).toBe(true);
    expect(isCurrent()).toBe(true);
  });
});
