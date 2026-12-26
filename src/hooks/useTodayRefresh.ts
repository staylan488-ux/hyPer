import { useEffect, useState } from 'react';
import { isAppVisible, onAppVisible } from '@/lib/appVisibility';
import { msUntilNextLocalDay, shouldRefreshToday, todayKey, type TodayLoad } from '@/lib/todayRefresh';

export interface TodayRefreshState {
  /** True only until the first load finishes; refreshes update in place. */
  loading: boolean;
  /** Local day (yyyy-MM-dd) the on-screen data was loaded for. */
  dayKey: string;
  /** When the account last refreshed, used to reload the day and week. */
  refreshedAt: number;
}

/**
 * Loads Today on mount, then again when the app returns to the foreground on a
 * new day or after TODAY_REFRESH_INTERVAL_MS, and at local midnight while the
 * screen stays open. One load at a time; a request made during a load runs
 * once it finishes. `load` throws when it could not read the day, which keeps
 * the old day on screen until the next successful read.
 */
export function useTodayRefresh(load: (dayKey: string) => Promise<void>): TodayRefreshState {
  const [state, setState] = useState<TodayRefreshState>(() => {
    const dayKey = todayKey(new Date());
    return { loading: true, dayKey, refreshedAt: Date.now() };
  });

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;
    let queued = false;
    let lastLoad: TodayLoad | null = null;
    let midnightTimer: ReturnType<typeof setTimeout> | undefined;

    const run = async (initial: boolean) => {
      if (cancelled) return;
      if (inFlight) {
        queued = true;
        return;
      }
      const now = new Date();
      const dayKey = todayKey(now);
      if (!initial && !shouldRefreshToday(now.getTime(), dayKey, lastLoad)) return;
      inFlight = true;
      queued = false;
      let loaded = false;
      try {
        await load(dayKey);
        if (cancelled) return;
        lastLoad = { dayKey, at: Date.now() };
        loaded = true;
        setState({ loading: false, dayKey, refreshedAt: lastLoad.at });
      } catch (error) {
        // Keep what is on screen; the next request tries again. A failed first
        // load still ends the shimmer, leaving the empty defaults as before.
        console.error('Error loading Today:', error);
        if (initial && !cancelled) setState((previous) => ({ ...previous, loading: false }));
      } finally {
        inFlight = false;
      }
      // Run a request that arrived during the load, or catch a midnight the
      // load straddled. Never loops: a failure only reruns for a new request.
      const straddled = loaded && todayKey(new Date()) !== dayKey;
      if ((queued || straddled) && isAppVisible()) void run(false);
    };

    // Background timers can be suspended, so re-aim at the real midnight on
    // every foreground as well as after each firing.
    const armMidnight = () => {
      clearTimeout(midnightTimer);
      midnightTimer = setTimeout(() => {
        if (isAppVisible()) void run(false);
        armMidnight();
      }, msUntilNextLocalDay(new Date()));
    };

    const initialTimer = setTimeout(() => { void run(true); }, 0);
    armMidnight();
    const stopWatching = onAppVisible(() => {
      void run(false);
      armMidnight();
    });
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearTimeout(midnightTimer);
      stopWatching();
    };
  }, [load]);

  return state;
}
