// A lift's glass: the shape its sessions make, where its best and each session
// are along it, and the words over it.
import { readFileSync } from 'node:fs';
import { addDays, format } from 'date-fns';
import { describe, expect, it, vi } from 'vitest';

import { buildMovementHistory, type MovementSetRow } from '@/lib/movementHistory';

vi.mock('@/lib/supabase', () => ({ supabase: {} }));

import { bestPoint, movementGlass, sessionAt, TREND_ENDS } from '../native/src/lib/movementGlass';
import { liftLine, liftWords } from '../native/src/lib/movementLines';
import { loadNativeModule } from './helpers/loadNativeModule';

const { historyBase } = loadNativeModule<{ historyBase: (segments: string[]) => string }>('lib/historyRoutes.ts', { 'expo-router': {} });

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const START = new Date(2026, 6, 6);
const TODAY = '2026-12-23';

/** Sessions `[day from the start, weight, reps]`, as the app reads them. */
const sessions = (...list: Array<[day: number, weight: number, reps: number]>) =>
  buildMovementHistory(list.map(([day, weight, reps], index): MovementSetRow => {
    const date = format(addDays(START, day), 'yyyy-MM-dd');
    return { workout_id: `w${index}`, exercise_id: 'incline', set_number: 1, weight, reps, completed: true, workout: { date, created_at: `${date}T18:00:00`, completed: true } };
  }), { now: new Date(2026, 11, 23) });
const highest = (line: number[]) => line.indexOf(Math.max(...line));

describe("a lift's glass", () => {
  it('lies level and unmarked with no session, and level with one', () => {
    expect(movementGlass(sessions())).toEqual({ line: [0.5], marks: [-1], positions: [], peak: -1, best: -1 });
    expect(movementGlass(sessions([0, 60, 8]))).toEqual({ line: [0.5], marks: [0.5], positions: [1], peak: -1, best: 0 });
  });

  it('has no line for sessions of nothing but holds and misses', () => {
    const history = sessions([0, 0, 0], [7, 0, 0]);
    expect(history.sessions).toHaveLength(2);
    expect(movementGlass(history)).toMatchObject({ line: [0.5], positions: [], peak: -1 });
  });

  it('rises from the first of two to the second, with level glass before the first', () => {
    const { line, positions, peak } = movementGlass(sessions([0, 60, 8], [19, 70, 8]));
    expect(positions[0]).toBeGreaterThan(0.04);
    expect(positions[1]).toBe(1);
    expect(peak).toBe(1);
    const first = Math.round(positions[0] * (line.length - 1));
    expect(new Set(line.slice(0, first + 1)).size).toBe(1);
    line.slice(1).forEach((level, index) => expect(level).toBeGreaterThanOrEqual(line[index] - 1e-9));
  });

  it('goes through every session and never past the higher of two', () => {
    const history = sessions([0, 60, 8], [5, 64, 8], [9, 62, 8], [16, 70, 6], [30, 66, 8], [44, 68, 8]);
    const { line, marks, positions, peak, best } = movementGlass(history);
    const slots = positions.map((at) => Math.round(at * (line.length - 1)));
    slots.forEach((slot) => expect(marks[slot]).toBeCloseTo(line[slot], 6));
    expect(marks.filter((mark) => mark >= 0)).toHaveLength(6);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(peak).toBe(positions[best]);
    expect(highest(line)).toBe(slots[best]);
    expect(Math.max(...line)).toBeLessThanOrEqual(1);
    expect(Math.min(...line)).toBeGreaterThanOrEqual(0);
  });

  it('spaces sessions by the days between, but neither stacks two of a day nor lets a long break take the glass', () => {
    const { positions } = movementGlass(sessions([0, 60, 8], [0, 62, 8], [10, 64, 8], [200, 66, 8], [210, 68, 8]));
    const gaps = positions.slice(1).map((at, index) => at - positions[index]);
    expect(gaps[0]).toBeGreaterThan(0.02);
    expect(gaps[1]).toBeGreaterThan(gaps[0]);
    expect(gaps[2]).toBeGreaterThan(gaps[1]);
    // 190 days is drawn as three weeks: the ten days after it still have room.
    expect(gaps[2] / gaps[3]).toBeLessThan(2.3);
  });

  it('keeps a mis-logged session in range, as the peak, so it can be found', () => {
    const history = sessions([0, 60, 8], [10, 62, 8], [28, 135, 8], [40, 66, 8], [50, 70, 6]);
    const { line, peak, positions, best } = movementGlass(history);
    expect(best).toBe(2);
    expect(peak).toBe(positions[2]);
    expect(Math.max(...line)).toBeLessThanOrEqual(1);
    expect(highest(line)).toBe(Math.round(positions[2] * (line.length - 1)));
  });

  it('measures bodyweight work by reps, and leaves a steady lift nearly level', () => {
    const pullUps = sessions([0, 0, 8], [7, 0, 11], [14, 0, 10]);
    expect(pullUps.mode).toBe('reps');
    expect(bestPoint(pullUps)).toBe(1);
    expect(movementGlass(pullUps).peak).toBe(movementGlass(pullUps).positions[1]);
    const { line } = movementGlass(sessions([0, 100, 5], [7, 101, 5]));
    expect(Math.max(...line) - Math.min(...line)).toBeLessThan(0.2);
  });

  it('draws years of sessions as their trend, still exact at the best and the latest', () => {
    const history = sessions(...Array.from({ length: 170 }, (_, index): [number, number, number] => [index * 3, 60 + index * 0.2 + (index % 3 === 0 ? 8 : 0) + (index === 160 ? 25 : 0), 5]));
    const { line, marks, positions, best } = movementGlass(history);
    expect(line).toHaveLength(240);
    expect(positions).toHaveLength(170);
    expect(best).toBe(160);
    expect(marks.every((mark) => mark === -1)).toBe(true);
    const turns = line.slice(2).filter((level, index) => (level - line[index + 1]) * (line[index + 1] - line[index]) < -1e-6).length;
    expect(turns).toBeLessThan(40);
    expect(highest(line)).toBe(Math.round(positions[160] * 239));
    line.forEach((level) => expect(level >= 0 && level <= 1).toBe(true));
  });

  it('copes with more sessions than it has places', () => {
    const { line, positions } = movementGlass(sessions(...Array.from({ length: 300 }, (_, index): [number, number, number] => [index, 60 + (index % 7), 5])));
    expect(line).toHaveLength(240);
    expect(line.every(Number.isFinite)).toBe(true);
    expect(positions.every((at) => at >= 0 && at <= 1)).toBe(true);
  });

  it('finds the session under a finger, on the scale the glass draws to', () => {
    const { positions } = movementGlass(sessions([0, 60, 8], [10, 62, 8], [20, 64, 8]));
    expect(sessionAt(positions, 0, 400)).toBe(0);
    expect(sessionAt(positions, 400 * TREND_ENDS * positions[1] + 3, 400)).toBe(1);
    expect(sessionAt(positions, 399, 400)).toBe(2);
    expect(sessionAt([], 10, 400)).toBe(-1);
    expect(sessionAt(positions, NaN, 400)).toBe(-1);
    expect(sessionAt(positions, 10, 0)).toBe(-1);
    const swift = read('native/modules/hyper-glass-field/ios/HyperTrendModule.swift');
    expect(swift).toContain(`Double(shown.count), ${TREND_ENDS}, clock`);
    expect(swift).toContain('private static let most = 240');
  });
});

describe('the native side of it', () => {
  const swift = read('native/modules/hyper-glass-field/ios/HyperTrendModule.swift');
  const shader = read('native/modules/hyper-glass-field/ios/TrendShaders.swift');

  it('leaves Body weight as it was: nothing new is drawn unless it is asked for', () => {
    expect(swift).toContain('Prop("peak", -1)');
    expect(swift).toContain('Prop("selected", -1)');
    expect(swift).toContain('value.isFinite && value >= 0 ? min(1, value) : -1');
    expect(read('native/src/components/WeightHero.tsx')).not.toMatch(/\b(peak|selected)=/);
  });

  it('passes the shader its numbers in the order the shader reads them', () => {
    const struct = shader.slice(shader.indexOf('struct Trend {'), shader.indexOf('struct Day'));
    const names = [...struct.matchAll(/^\s*float ([^;]+);/gm)].flatMap(([, list]) => list.split(',').map((name) => name.trim()));
    expect(names).toEqual(['width', 'height', 'scale', 'count', 'ends', 'time', 'light', 'contrast', 'glow', 'flare', 'hidden', 'crest', 'crestGlow', 'picked', 'held']);
    expect(swift).toMatch(/\[size\.width, size\.height, scale, Double\(shown\.count\), 0\.9, clock, light \? 1 : 0, contrast \? 1 : 0, glow \* \(1 - 0\.35 \* held\), flare, hidden, crest, crestGlow, picked, held\]/);
  });
});

describe('the words over it', () => {
  const history = sessions([28, 60, 6], [100, 70, 8], [170, 70, 6]);
  const best = bestPoint(history);

  it('say the latest session at rest, and how far it has come', () => {
    const latest = liftWords(history, best, null, TODAY)!;
    expect(latest).toMatchObject({ figure: '84', unit: 'lb', parts: ['Est. max', '70 lb × 6', 'Today'] });
    expect(latest.line).toMatch(/^\+\d+ lb since Aug 3$/);
    expect(latest.best).toBe(false);
  });

  it('call the latest the new best on the day, and the all-time best after it', () => {
    const rising = sessions([28, 60, 6], [170, 70, 6]);
    expect(liftWords(rising, bestPoint(rising), null, TODAY)).toMatchObject({ line: expect.stringMatching(/^New best · \+\d+ lb since Aug 3$/), best: true });
    expect(liftWords(rising, bestPoint(rising), null, '2026-12-24')!.line).toMatch(/^All-time best · /);
  });

  it('turn round for an earlier session: what has changed since', () => {
    expect(liftWords(history, best, 0, TODAY)).toMatchObject({ figure: '72', parts: ['Est. max', '60 lb × 6', 'Mon, Aug 3'], line: '+12 lb since then', best: false });
    expect(liftWords(history, best, 1, TODAY)).toMatchObject({ line: 'All-time best', best: true });
    expect(liftWords(history, best, 2, TODAY)).toMatchObject({ line: 'Latest session' });
  });

  it('do not call a single an estimate, repeat bodyweight reps, or compare one session with itself', () => {
    const single = sessions([170, 225, 1]);
    expect(liftWords(single, 0, null, TODAY)).toEqual({ figure: '225', unit: 'lb', parts: ['225 lb × 1', 'Today'], line: '', best: false });
    const pullUps = sessions([163, 0, 12], [170, 0, 14]);
    expect(liftWords(pullUps, 1, null, TODAY)).toMatchObject({ figure: '14', unit: 'reps', parts: ['Most reps', 'Today'], line: 'New best · +2 reps since Dec 16' });
    expect(liftWords(sessions(), -1, null, TODAY)).toBeNull();
  });
});

describe("a lift's line in the list", () => {
  const lift = {
    latestTopLoad: { weight: 70, reps: 6 }, latestEstMax: 84, latestTopReps: null,
    trainedToday: true, sessionCount: 14, lastDay: TODAY,
  };

  it('says how often for one trained today, and when for the rest', () => {
    expect(liftLine(lift, TODAY)).toEqual({ figure: { figure: '84', unit: 'lb', what: 'Est. max' }, detail: '70 lb × 6 · 14 sessions' });
    expect(liftLine({ ...lift, sessionCount: 1 }, TODAY).detail).toBe('70 lb × 6 · First session');
    expect(liftLine({ ...lift, trainedToday: false, lastDay: '2026-12-22' }, TODAY).detail).toBe('70 lb × 6 · Dec 22');
    expect(liftLine({ ...lift, trainedToday: false, lastDay: '2025-12-22' }, TODAY).detail).toBe('70 lb × 6 · Dec 22, 2025');
  });

  it('has no figure without a counted rep', () => {
    expect(liftLine({ ...lift, latestTopLoad: null, latestEstMax: null, trainedToday: false, lastDay: '2026-12-01' }, TODAY)).toEqual({ figure: null, detail: 'Dec 1' });
  });

  it('uses the actual latest session for mixed weighted/bodyweight or zero-rep days and preserves fractional singles', () => {
    const bwToday = liftLine({
      ...lift,
      latestTopLoad: null,
      latestEstMax: null,
      latestTopReps: { weight: 0, reps: 14 },
      trainedToday: true,
      lastDay: TODAY,
    }, TODAY);
    expect(bwToday).toEqual({ figure: { figure: '14', unit: 'reps', what: 'Most reps' }, detail: '14 sessions' });

    const zeroRepToday = liftLine({
      ...lift,
      latestTopLoad: null,
      latestEstMax: null,
      latestTopReps: null,
      trainedToday: true,
      lastDay: TODAY,
    }, TODAY);
    expect(zeroRepToday).toEqual({ figure: null, detail: '14 sessions' });

    const fractionalSingle = liftLine({
      ...lift,
      latestTopLoad: { weight: 102.5, reps: 1 },
      latestEstMax: 102.5,
      latestTopReps: null,
      trainedToday: true,
      lastDay: TODAY,
    }, TODAY);
    expect(fractionalSingle).toEqual({ figure: { figure: '102.5', unit: 'lb', what: 'Est. max' }, detail: '102.5 lb × 1 · 14 sessions' });

    expect(liftWords(sessions([170, 102.5, 1]), 0, null, TODAY)).toEqual({
      figure: '102.5', unit: 'lb', parts: ['102.5 lb × 1', 'Today'], line: '', best: false,
    });
  });

  it('preserves a distinct all-time best peak in 300-session histories even right beside the latest session', () => {
    const many: Array<[number, number, number]> = [];
    for (let i = 0; i < 298; i += 1) many.push([i * 2, 135, 5]);
    many.push([298 * 2, 225, 5]); // session 299: all-time best
    many.push([299 * 2, 135, 5]); // session 300: latest drop back down
    const glass = movementGlass(sessions(...many));
    expect(glass.best).toBe(298);
    expect(glass.peak).toBeLessThan(glass.positions[299]);
    const peakSlot = Math.round(glass.peak * (glass.line.length - 1));
    const latestSlot = Math.round(glass.positions[299] * (glass.line.length - 1));
    expect(peakSlot).not.toBe(latestSlot);
    expect(glass.line[peakSlot]).toBeGreaterThan(glass.line[latestSlot] + 0.5);
  });
});

describe('where History is open', () => {
  it('is the tab on screen, and Train from anywhere else', () => {
    expect(historyBase(['(tabs)', 'you', 'history'])).toBe('/you');
    expect(historyBase(['(tabs)', 'train', 'past'])).toBe('/train');
    expect(historyBase(['activity'])).toBe('/train');
    for (const page of ['history', 'exercise', 'past', 'activity-view']) {
      expect(read(`native/src/app/(tabs)/you/${page}.tsx`)).toContain(`export { default } from '../train/${page}';`);
    }
  });
});

describe('the copper of an all-time best', () => {
  const { palettes, copper } = loadNativeModule<{ palettes: Record<string, { ground: string; label: string }>; copper: Record<string, string> }>('theme/blanc.ts', {
    'react-native': { Platform: { OS: 'web' }, Appearance: {} },
    '~/lib/accessibility': {},
  });
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };

  it('can be told from the page in every appearance', () => {
    for (const [name, { ground, label }] of Object.entries(palettes)) {
      expect(contrast(copper[name], ground), name).toBeGreaterThanOrEqual(3);
      expect(contrast(copper[name], label), name).toBeGreaterThanOrEqual(3);
    }
  });
});
