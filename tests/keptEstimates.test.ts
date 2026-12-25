import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FOOD_ANALYSIS_VERSION, previewFoodTrialResult, type FoodTrialResult } from '@/lib/foodTrial';
import { forgetEstimate, KEPT_ESTIMATE_LIMIT, KEPT_ESTIMATE_MS, keepEstimate, readKeptEstimate } from '@/lib/keptEstimates';

const estimate = (name = 'Oats'): FoodTrialResult => ({
  ...previewFoodTrialResult,
  summary: 'Two foods.',
  items: [
    { ...previewFoodTrialResult.items[0], name, evidence: 'label', sourceIndexes: [1], amountConfirmed: true },
    { ...previewFoodTrialResult.items[0], name: 'Milk' },
  ],
  sources: [{ title: 'A', url: 'https://a.test/' }, { title: 'B', url: 'https://b.test/oats' }],
  usage: { ...previewFoodTrialResult.usage, raw: { much: 'detail' } },
});

let phone: Map<string, string>;
let full = false;
beforeEach(() => {
  phone = new Map();
  full = false;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T08:00:00Z') });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => phone.get(key) ?? null,
    setItem: (key: string, value: string) => { if (full) throw new Error('full'); phone.set(key, value); },
    removeItem: (key: string) => { phone.delete(key); },
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('kept estimates', () => {
  it('gives the same estimate for the same words on another day, whatever their capitals and spacing', () => {
    keepEstimate('user-1', 'Oats with  milk\n2 eggs', estimate());
    vi.setSystemTime(new Date('2026-12-28T07:00:00Z'));
    const kept = readKeptEstimate('user-1', ' oats with milk 2 Eggs ');
    expect(kept).toEqual({ ...estimate(), usage: { ...estimate().usage, raw: {} } });
  });

  it('asks again for other words, another account, after a month, and when the service changed', () => {
    keepEstimate('user-1', 'oats with milk', estimate());
    expect(readKeptEstimate('user-1', 'oats with milk, 2 cups')).toBeNull();
    expect(readKeptEstimate('user-1', '')).toBeNull();
    expect(readKeptEstimate('user-2', 'oats with milk')).toBeNull();
    const saved = phone.get('hyper:kept-estimates:user-1')!;
    phone.set('hyper:kept-estimates:user-1', saved.replace(FOOD_ANALYSIS_VERSION, 'older'));
    expect(readKeptEstimate('user-1', 'oats with milk')).toBeNull();
    phone.set('hyper:kept-estimates:user-1', saved);
    vi.setSystemTime(Date.now() + KEPT_ESTIMATE_MS - 1);
    expect(readKeptEstimate('user-1', 'oats with milk')).not.toBeNull();
    vi.setSystemTime(Date.now() + 1);
    expect(readKeptEstimate('user-1', 'oats with milk')).toBeNull();
    // The clock set back: the estimate's age is unknown.
    vi.setSystemTime(new Date('2026-12-24T08:00:00Z'));
    expect(readKeptEstimate('user-1', 'oats with milk')).toBeNull();
  });

  it('keeps no question and no empty answer, and drops an estimate that was not wanted', () => {
    keepEstimate('user-1', 'chicken', { ...estimate(), items: [], clarification: 'How much?' });
    keepEstimate('user-1', 'nothing', { ...estimate(), items: [] });
    expect(phone.size).toBe(0);
    keepEstimate('user-1', 'oats', estimate());
    keepEstimate('user-1', 'rice', estimate('Rice'));
    forgetEstimate('user-1', ' OATS');
    expect(readKeptEstimate('user-1', 'oats')).toBeNull();
    expect(readKeptEstimate('user-1', 'rice')?.items[0].name).toBe('Rice');
  });

  it('keeps the latest meals, one estimate each', () => {
    for (let i = 0; i <= KEPT_ESTIMATE_LIMIT; i += 1) keepEstimate('user-1', `meal ${i}`, estimate(`Food ${i}`));
    keepEstimate('user-1', 'meal 1', estimate('Newer'));
    expect(readKeptEstimate('user-1', 'meal 0')).toBeNull();
    expect(readKeptEstimate('user-1', 'meal 1')?.items[0].name).toBe('Newer');
    expect(JSON.parse(phone.get('hyper:kept-estimates:user-1')!)).toHaveLength(KEPT_ESTIMATE_LIMIT);
  });

  it('never trusts what it cannot read, and survives full storage', () => {
    for (const broken of ['{', 'null', '[null, 3, {"words":"oats"}]', JSON.stringify([{ words: 'oats', at: Date.now(), version: FOOD_ANALYSIS_VERSION, result: { ...estimate(), items: [{ name: 'Oats', calories: -5 }] } }])]) {
      phone.set('hyper:kept-estimates:user-1', broken);
      expect(readKeptEstimate('user-1', 'oats')).toBeNull();
    }
    full = true;
    expect(() => keepEstimate('user-1', 'oats', estimate())).not.toThrow();
    expect(phone.size).toBe(0);
  });
});
