import { useState, useEffect, useCallback, useRef } from 'react';
import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { getSessionUserId } from '@/lib/sessionUser';
import { localDateKey } from '@/lib/dates';
import { fetchChunkedNutritionLogsWithFoods } from '@/lib/nutritionIntake';
import { logMacro } from '@/lib/nutritionMacros';
import { parseISO, subDays } from 'date-fns';

export interface DailyNutrition {
  date: string;
  calories: number;
  protein: number;
}

export interface WeeklyNutritionData {
  weeklyNutrition: DailyNutrition[];
  /** The inclusive 'yyyy-MM-dd' date range `weeklyNutrition` was loaded for, or null before the first read lands. */
  firstKey: string | null;
  lastKey: string | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

const LOAD_ERROR = "Couldn’t load nutrition totals. Reopen Progress to try again.";

/**
 * Calories and protein for each of `days` days (seven unless given), oldest
 * first: the days ending `lastDay` (a 'yyyy-MM-dd' key), or ending today when
 * none is given. Empty when nothing is logged in those days.
 */
export function useWeeklyNutrition(lastDay?: string, days = 7): WeeklyNutritionData {
  const [data, setData] = useState<Omit<WeeklyNutritionData, 'refetch'>>({
    weeklyNutrition: [],
    firstKey: null,
    lastKey: null,
    loading: true,
    refreshing: false,
    error: null,
  });
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const applyResult = useCallback(
    async (requestId: number) => {
      const result = await fetchWeeklyNutrition(lastDay, days);
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      if (result) {
        setData({
          weeklyNutrition: result.weeklyNutrition,
          firstKey: result.firstKey,
          lastKey: result.lastKey,
          loading: false,
          refreshing: false,
          error: null,
        });
      } else {
        setData((prev) => ({
          ...prev,
          loading: false,
          refreshing: false,
          error: LOAD_ERROR,
        }));
      }
    },
    [lastDay, days],
  );

  useEffect(() => {
    const requestId = (requestIdRef.current += 1);
    void applyResult(requestId);
  }, [applyResult]);

  const refetch = useCallback(() => {
    const requestId = (requestIdRef.current += 1);
    setData((prev) => (prev.refreshing ? prev : { ...prev, refreshing: true }));
    return applyResult(requestId);
  }, [applyResult]);

  useRetryWhenBack(data.error !== null, refetch);

  return { ...data, refetch };
}

type DayLog = { date: string; servings: number; food_id: string };
type DayFood = { id: string; calories: number; protein: number };

export async function fetchWeeklyNutrition(lastDay?: string, days = 7) {
  try {
    const userId = await getSessionUserId();
    if (!userId) return;

    const end = lastDay ? parseISO(lastDay) : new Date();
    const count = Math.max(1, Math.round(days));
    const firstKey = localDateKey(subDays(end, count - 1));
    const lastKey = localDateKey(end);

    // The logs in those days, each with its food, chunked in 28-day windows.
    const nutritionLogs = await fetchChunkedNutritionLogsWithFoods<DayLog, DayFood>(
      userId,
      { from: subDays(end, count - 1), to: end },
      'date, servings, food_id',
      'id, calories, protein',
    );

    // Aggregate daily nutrition
    const dailyNutritionMap = new Map<string, DailyNutrition>();
    for (let i = 0; i < count; i++) {
      const d = localDateKey(subDays(end, i));
      dailyNutritionMap.set(d, { date: d, calories: 0, protein: 0 });
    }

    nutritionLogs.forEach(log => {
      const dayData = dailyNutritionMap.get(log.date);
      if (dayData) {
        dayData.calories += logMacro(log, 'calories') ?? 0;
        dayData.protein += logMacro(log, 'protein') ?? 0;
      }
    });

    const weeklyNutrition = nutritionLogs.length
      ? Array.from(dailyNutritionMap.values()).sort((a, b) => a.date.localeCompare(b.date))
      : [];

    return {
      weeklyNutrition,
      firstKey,
      lastKey,
      loading: false,
      error: null,
    };

  } catch (error) {
    console.error('Error fetching weekly nutrition:', error);
    return null;
  }
}

/** The daily average over days with something logged; empty days do not count. */
export function averageLoggedDays(days: DailyNutrition[], key: 'calories' | 'protein'): number {
  const logged = days.filter((day) => day[key] > 0);
  return logged.length ? logged.reduce((sum, day) => sum + day[key], 0) / logged.length : 0;
}

