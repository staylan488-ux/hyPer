import { format } from 'date-fns';

import { getLogDate, getLogTimestamp } from '@/lib/nutritionLogUtils';
import { logMacro } from '@/lib/nutritionMacros';
import type { FoodLog } from '~/lib/fuel';
import { LATE_NIGHT_END_HOUR } from '~/lib/meals';

const periods = [
  { title: 'Evening', symbol: 'moon', from: 17 },
  { title: 'Afternoon', symbol: 'sun.max', from: 12 },
  { title: 'Morning', symbol: 'sunrise', from: LATE_NIGHT_END_HOUR },
  { title: 'Late night', symbol: 'moon.stars', from: 0 },
] as const;

// Time of eating, independent of the meal the user assigned or reordered.
// Undo can append an entry to the array. Use saved order for tied times so
// a restore or refresh never rearranges the recap.
export function dayPeriods(logs: FoodLog[]) {
  const buckets = periods.map((period) => ({ ...period, entries: [] as FoodLog[] }));
  const latest = [...logs].sort((a, b) =>
    getLogTimestamp(b) - getLogTimestamp(a)
    || (b.sort_order ?? 0) - (a.sort_order ?? 0)
    || (b.created_at ?? '').localeCompare(a.created_at ?? '')
    || b.id.localeCompare(a.id),
  );
  for (const log of latest) {
    const hour = getLogDate(log).getHours();
    const bucket = buckets.find(({ from }) => hour >= from) ?? buckets[1];
    bucket.entries.push(log);
  }
  // Match in descending clock order first. Late night closes the waking
  // day, so show it above Evening even though its clock starts at midnight.
  const lateNight = buckets.pop();
  if (lateNight) buckets.unshift(lateNight);
  return buckets.filter(({ entries }) => entries.length > 0);
}

export function periodHours(entries: FoodLog[]) {
  const first = getLogDate(entries[entries.length - 1]);
  const last = getLogDate(entries[0]);
  const start = format(first, 'h:mm a');
  const end = format(last, 'h:mm a');
  if (start === end) return start;
  return format(first, 'h:mm') + '–' + end;
}

// Drop serving/preparation qualifiers in the recap only. The full entry
// stays intact in the editor and in the list of foods under the recap.
export function recap(entries: FoodLog[]) {
  const visible = entries.length > 3 ? 2 : entries.length;
  // Rank the portion eaten, not a single serving. A stable sort preserves
  // newest-first ties and the original order used for editing and time ranges.
  const ranked = entries.map((log) => ({ log, kcal: logMacro(log, 'calories') ?? 0 }))
    .sort((a, b) => b.kcal - a.kcal);
  const names = ranked.slice(0, visible).map(({ log }, i) => {
    const full = log.food?.name.trim() || 'Food';
    const name = full.replace(/\s+\([^()]*\)$/, '').replace(/, (cooked|grilled|raw|nonfat)$/i, '') || full;
    // Preserve brands, acronyms and names like Coca-Cola.
    return i && /^[A-Z][a-z]+(?: [a-z]+)*$/.test(name) && log.food?.source === 'usda'
      ? name.toLowerCase() : name;
  });
  if (entries.length > visible) return names.join(', ') + ' and ' + (entries.length - visible) + ' more';
  if (names.length < 2) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
