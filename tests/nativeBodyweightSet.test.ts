import { describe, expect, it, vi } from 'vitest';

import * as decimalText from '@/lib/decimalText';
import { loadNativeModule } from './helpers/loadNativeModule';

// Train's Log set (native/src/app/(tabs)/train/index.tsx) needs a weight. A
// first-time bodyweight movement has none to fill in from last time, and it
// carries no load, so an empty weight logs as 0 there. A loaded movement still
// needs its weight.

const { isBodyweight, weightToLog, setNumbers } = loadNativeModule<{
  isBodyweight: (exercise: { equipment: string | null } | null | undefined) => boolean;
  setNumbers: (weight: string, reps: string, bodyweight?: boolean) => { issue: string | null };
  weightToLog: (text: string, bodyweight: boolean) => number | null;
}>('lib/setEntry.ts', {
  '~/lib/choices': { presentChoices: () => {} },
  '@/lib/decimalText': decimalText,
  'react-native': { ActionSheetIOS: { showActionSheetWithOptions: vi.fn() } },
  './haptics': { haptics: { tap: vi.fn(), select: vi.fn() } },
  zustand: { create: () => () => undefined },
});

describe('the weight a set logs', () => {
  it('is 0 when left empty on a bodyweight movement', () => {
    expect(weightToLog('', true)).toBe(0);
    expect(weightToLog('  ', true)).toBe(0);
  });

  it('is what was typed on a bodyweight movement, extra load included', () => {
    expect(weightToLog('25', true)).toBe(25);
    expect(weightToLog('12,5', true)).toBe(12.5);
  });

  it('is still needed on a loaded movement', () => {
    expect(weightToLog('', false)).toBeNull();
    expect(weightToLog('135', false)).toBe(135);
  });

  it('keeps typos out of live and past sets without blocking deliberate clears', () => {
    expect(setNumbers('0', '0')).toEqual({ weight: 0, reps: 0, issue: null });
    expect(setNumbers('-5', '3').issue).toContain('weight');
    expect(setNumbers('0', '-1').issue).toContain('reps');
    expect(setNumbers('8.0.5', '9').issue).toContain('weight');
    expect(setNumbers('81,5', '8.5').issue).toContain('reps');
    expect(setNumbers('81,5', '8')).toEqual({ weight: 81.5, reps: 8, issue: null });
    expect(setNumbers('', '')).toEqual({ weight: null, reps: null, issue: null });
    expect(setNumbers('', '10', true)).toEqual({ weight: 0, reps: 10, issue: null });
  });

  it('knows a bodyweight movement by its equipment, however it is written', () => {
    expect(isBodyweight({ equipment: 'bodyweight' })).toBe(true);
    expect(isBodyweight({ equipment: 'Bodyweight' })).toBe(true);
    expect(isBodyweight({ equipment: 'Barbell' })).toBe(false);
    expect(isBodyweight({ equipment: null })).toBe(false);
    expect(isBodyweight(undefined)).toBe(false);
  });
});
