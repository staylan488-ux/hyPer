import { describe, expect, it } from 'vitest';

import { normalizeDecimalText, parseDecimalField } from '@/lib/decimalText';

describe('typed decimals', () => {
  it('reads a comma as the decimal point', () => {
    expect(parseDecimalField('82,5')).toBe(82.5);
    expect(parseDecimalField('0,5')).toBe(0.5);
    expect(normalizeDecimalText(' 1,5 ')).toBe('1.5');
  });

  it('keeps point decimals, whole numbers and empty text as before', () => {
    expect(parseDecimalField('82.5')).toBe(82.5);
    expect(parseDecimalField('80')).toBe(80);
    expect(Number.isNaN(parseDecimalField(''))).toBe(true);
    expect(Number(normalizeDecimalText(''))).toBe(0);
  });
});
