// The months a screen has read or read ahead, so going to one shows it at once
// while it is read again.
import { getAccountScopeGeneration } from '@/lib/accountScope';

// Half a year back and forth. A month of food or training is a few hundred rows.
const KEPT_MONTHS = 6;
// Each change made here ends what was read ahead. Reading it all again after every
// one would cost more than the wait it saves.
const AHEAD_EVERY_MS = 5 * 60_000;

/**
 * `stamp` counts what the app itself has changed. A month is good only while
 * the count is what it was when the month's read began, so nothing logged,
 * edited or deleted here can come back or go missing. What another device
 * changed shows when the read behind lands.
 */
export function createKeptMonths<T>(stamp: () => string) {
  const months = new Map<string, { at: string; value: T }>();
  const ahead = new Map<string, { at: string; read: Promise<T | null> }>();
  const lastAhead = new Map<string, number>();

  /** Now, to pass to `keep` for a read that starts here. */
  const now = () => `${getAccountScopeGeneration()}:${stamp()}`;

  const get = (month: string): T | null => {
    const kept = months.get(month);
    return kept?.at === now() ? kept.value : null;
  };

  const keep = (month: string, value: T, at: string | null) => {
    if (at !== now()) return;
    months.delete(month);
    months.set(month, { at, value });
    if (months.size > KEPT_MONTHS) months.delete(months.keys().next().value!);
  };

  return {
    now,
    get,
    keep,
    drop: (month: string) => { months.delete(month); },
    clear: () => {
      months.clear();
      ahead.clear();
      lastAhead.clear();
    },
    /** Reads a month quietly before it is asked for, once in a few minutes. A failed read is only a month not kept. */
    prepare: (month: string, read: () => Promise<T | null>, visible = false) => {
      const at = now();
      if (get(month) || ahead.get(month)?.at === at) return;
      // Only speculative reads can wait. A visible week may need fresh marks after an edit.
      if (!visible && Date.now() - (lastAhead.get(month) ?? -AHEAD_EVERY_MS) < AHEAD_EVERY_MS) return;
      lastAhead.set(month, Date.now());
      const entry = {
        at,
        read: read().catch(() => null).then((value) => {
          if (ahead.get(month) === entry) ahead.delete(month);
          if (value) keep(month, value, at);
          else lastAhead.delete(month);
          return get(month);
        }),
      };
      ahead.set(month, entry);
    },
    /** The quiet read of a month still on its way, if there is one. */
    coming: (month: string): Promise<T | null> | null => {
      const entry = ahead.get(month);
      return entry?.at === now() ? entry.read : null;
    },
  };
}
