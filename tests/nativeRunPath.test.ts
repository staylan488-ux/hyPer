import { describe, expect, it } from 'vitest';

import { besidePath, openStage, pathEdge, pathOf, pathStage, SPLIT_CHOICES, splitLine, stoneLength } from '../native/src/lib/runPath';
import { AUTO_LAP_OPTIONS } from '@/lib/runDisplay';

// The run ahead as a path of glass (native/src/lib/runPath.ts): what each
// choice makes of it, and where it stands on the screen.

describe('the path a run takes', () => {
  it('is whole for a long run, cut for splits, and only started when you cut it yourself', () => {
    expect(pathOf('free', '400', '').cut).toBe(0);
    expect(pathOf('intervals', '400', '').cut).toBe(1);
    expect(pathOf('intervals', 'off', '').cut).toBe(2);
  });

  it('has longer stones for longer splits, within what can be seen', () => {
    const lengths = [10, 100, 200, 400, 800, 1600, 5000, 100_000].map(stoneLength);
    for (let i = 1; i < lengths.length; i++) expect(lengths[i]).toBeGreaterThanOrEqual(lengths[i - 1]);
    expect(lengths[1]).toBeLessThan(lengths[2]);
    expect(lengths[3]).toBeLessThan(lengths[5]);
    expect(lengths[0]).toBeGreaterThan(0.5);
    expect(lengths[7]).toBeLessThanOrEqual(11);
  });

  it('follows the distance typed, and waits while it is only half typed', () => {
    expect(pathOf('intervals', 'custom', '800').stone).toBe(stoneLength(800));
    expect(pathOf('intervals', 'custom', '').stone).toBe(stoneLength(400));
    expect(pathOf('intervals', 'custom', '8').stone).toBe(stoneLength(400));
  });
});

describe('what the page says about it', () => {
  it('offers every length the older layout does', () => {
    expect(SPLIT_CHOICES.map((choice) => choice.value).sort()).toEqual(AUTO_LAP_OPTIONS.map((option) => option.value).sort());
  });

  it('says what the splits chosen do, and nothing for a distance that can’t be one', () => {
    expect(splitLine('400', '')).toBe('A new split every 400 m, hands free.');
    expect(splitLine('1600', '')).toBe('A new split every 1600 m, hands free.');
    expect(splitLine('custom', '12500')).toBe('A new split every 12,500 m, hands free.');
    expect(splitLine('off', '')).toBe('A new split each time you tap Split.');
    expect(splitLine('custom', '5')).toBeNull();
  });
});

describe('where it stands', () => {
  // Between the words over it and the choices under it, on the smallest and the largest iPhone.
  const screens = [[320, 170, 440], [375, 170, 540], [420, 196, 760], [440, 196, 800]] as const;

  it('reaches from under the words to your feet', () => {
    for (const [width, from, to] of screens) {
      const { horizon, feet, focal } = pathStage(width, from, to);
      expect(horizon).toBeGreaterThan(from);
      expect(horizon).toBeLessThan(feet);
      expect(feet).toBeGreaterThanOrEqual(to);
      expect(focal).toBeLessThanOrEqual(width);
    }
  });

  it('opens out past the bottom and the top of the screen once the run starts', () => {
    for (const [width, height, from, to] of [[375, 667, 170, 540], [402, 874, 190, 725], [420, 912, 196, 760]] as const) {
      const before = pathStage(width, from, to), open = openStage(height);
      expect(open.horizon).toBeLessThan(0);
      expect(open.feet).toBeGreaterThan(height);
      expect(open.focal).toBeGreaterThan(before.focal * 0.95);
    }
  });

  it('leaves the words beside it clear of its edge, and more room when they are larger', () => {
    for (const [width, from, to] of screens) {
      const stage = pathStage(width, from, to);
      const y = besidePath(stage), larger = besidePath(stage, 1.35);
      expect(larger).toBeLessThan(y);
      expect(y).toBeLessThan(stage.feet);
      expect(larger).toBeGreaterThan(stage.horizon);
      expect(pathEdge(width, y, stage)).toBeGreaterThan(80);
      expect(pathEdge(width, larger, stage)).toBeGreaterThan(pathEdge(width, y, stage));
    }
  });
});
