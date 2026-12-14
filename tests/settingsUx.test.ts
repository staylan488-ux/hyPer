import { describe, expect, it } from 'vitest';
import { targetModeLabel } from '@/lib/settingsUx';

describe('truthful nutrition target mode labels', () => {
  it.each([true, false, undefined])('does not present missing targets as saved (adaptive=%s)', (enabled) => {
    expect(targetModeLabel(undefined, enabled)).toBe('Not set');
  });

  it.each([true, false, undefined])('manual targets stay manual regardless of profile adaptive setting (%s)', (enabled) => {
    expect(targetModeLabel('manual', enabled)).toBe('Set by hand');
  });

  it('distinguishes a calculation eligible to adapt from an existing adaptive target', () => {
    expect(targetModeLabel('calculated', true)).toBe('Calculated · can adapt');
    expect(targetModeLabel('adaptive', true)).toBe('Adaptive');
  });

  it.each(['calculated', 'adaptive'] as const)('does not promise automatic updates for %s without an enabled profile', (source) => {
    expect(targetModeLabel(source, false)).toBe('Calculated · not adapting');
    expect(targetModeLabel(source, undefined)).toBe('Calculated · not adapting');
  });
});
