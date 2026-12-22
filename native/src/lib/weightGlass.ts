// Body weight's trend as You's glass draws it: a level from 0 to 1 for each calendar day.
import { kgToUnit, type WeightUnit } from '@/lib/weightDisplayCore';
import type { WeightChartWindow } from '@/lib/weightHistory';

import { sparklineDomain } from './weightChartScale';

/** A day without a weigh-in of its own. */
const NONE = -1;

/**
 * The same days, line and range as the small chart's: every weigh-in fits
 * (mis-reads are left out), and a steady weight stays nearly level instead of
 * having its smallest changes blown up. Days the line skips are drawn straight
 * across. With no weigh-ins, and with one, it lies level.
 */
export function weightGlass({ series }: Pick<WeightChartWindow, 'series'>, unit: WeightUnit): { line: number[]; marks: number[] } {
  if (series.length === 0) return { line: [0.5], marks: [NONE] };
  const days = series.map((point) => ({
    slot: point.slot - series[0].slot,
    trend: kgToUnit(point.ewmaKg, unit),
    weighed: point.observedKg != null && !point.isOutlier ? kgToUnit(point.observedKg, unit) : null,
  }));
  const [low, high] = sparklineDomain(days.flatMap(({ trend, weighed }) => (weighed === null ? [trend] : [trend, weighed])), unit === 'lb' ? 1 : 0.5);
  const level = (value: number) => (value - low) / (high - low);
  const count = days[days.length - 1].slot + 1;
  const line: number[] = [];
  const marks = new Array<number>(count).fill(NONE);
  days.forEach(({ slot, trend, weighed }, index) => {
    const before = days[index - 1];
    for (let day = line.length; day < slot; day += 1) {
      line.push(level(before.trend + ((trend - before.trend) * (day - before.slot)) / (slot - before.slot)));
    }
    line.push(level(trend));
    if (weighed !== null) marks[slot] = level(weighed);
  });
  return { line, marks };
}
