import { addMonths, endOfMonth, format, isAfter, isSameDay, isSameMonth, parseISO, startOfDay, startOfMonth } from 'date-fns';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { logMacro } from '@/lib/nutritionMacros';
import { getSessionUserId } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/appStore';
import { SheetHeader } from '~/components/SheetHeader';
import { adaptive } from '~/lib/adaptive';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { MonthCalendar } from '~/components/MonthCalendar';
import { DayMark } from '~/fuel/DayMark';
import { speak, useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { formatWhole } from '~/lib/format';
import { dayKey, keptFuelLogs, prepareFuelMonth, useFuelStore } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { useBlanc } from '~/theme/blanc';

/**
 * The days of `month` with food logged: null when they could not be read,
 * undefined when signed out. (Kept out of the sheet so the React Compiler,
 * which skips a component with a try, still compiles it.)
 */
async function readLoggedDays(month: Date): Promise<Set<string> | null | undefined> {
  try {
    const userId = await getSessionUserId();
    if (!userId) return undefined;
    const { data, error } = await supabase
      .from('nutrition_logs')
      .select('date')
      .eq('user_id', userId)
      .gte('date', dayKey(startOfMonth(month)))
      .lte('date', dayKey(endOfMonth(month)));
    if (error || !data) return null;
    return new Set((data as { date: string }[]).map((row) => row.date));
  } catch {
    return null;
  }
}

/** The loaded month's days with food, when `month` is the month Fuel has loaded. */
function loadedMonthDays(month: Date): Set<string> | null {
  const store = useFuelStore.getState();
  return store.loadedMonth === format(month, 'yyyy-MM') ? new Set(store.logs.map((log) => log.date)) : null;
}

/** The loaded month's kcal by day, for the marks, when `month` is the month Fuel has loaded. */
function loadedMonthKcal(month: Date): Map<string, number> | null {
  const store = useFuelStore.getState();
  if (store.loadedMonth !== format(month, 'yyyy-MM')) return null;
  const byDay = new Map<string, number>();
  for (const log of store.logs) byDay.set(log.date, (byDay.get(log.date) ?? 0) + (logMacro(log, 'calories') ?? 0));
  return byDay;
}

/** Keeps the dots already shown when they are the same days, so the sheet doesn't draw again for nothing. */
const sameDays = (next: Set<string>) => (shown: Set<string>) =>
  shown.size === next.size && [...next].every((key) => shown.has(key)) ? shown : next;

/** Keeps the marks already shown when every day's kcal is the same. */
const sameKcal = (next: Map<string, number> | null) => (shown: Map<string, number> | null) =>
  shown && next && shown.size === next.size && [...next].every(([key, kcal]) => shown.get(key) === kcal) ? shown : next;

/**
 * Jump to a day: a Monday-first month with a mark on days that have food (the
 * week strip's: how far toward the target in the month Fuel holds, a dot in
 * another month, whose dates alone are read).
 */
export default function FuelMonthSheet() {
  const c = useBlanc();
  const large = useLargeText();
  // Read once as the sheet opens: picking a day closes it.
  const [selected] = useState(() => new Date(`${useFuelStore.getState().selected}T12:00:00`));
  const [month, setMonth] = useState(() => startOfMonth(selected));
  // The loaded month's dots and marks are there from the first frame.
  const [logged, setLogged] = useState<Set<string>>(() => loadedMonthDays(month) ?? new Set());
  const [dayKcal, setDayKcal] = useState<Map<string, number> | null>(() => loadedMonthKcal(month));
  const target = useAppStore((state) => state.macroTarget);
  const kcalTarget = target && target.calories > 0 ? target.calories : null;
  const goal = useAppStore((state) => state.nutritionProfile?.goal);
  // A month whose dates could not be read says so, rather than looking empty.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useRetryWhenBack(failed, () => setAttempt((value) => value + 1));
  // The failure arrives after the sheet does.
  useAnnounce(failed && 'Couldn’t load this month.');
  const currentDay = useCurrentDayKey();
  const today = startOfDay(parseISO(currentDay));
  const showToday = !isSameDay(selected, today) || !isSameMonth(month, today);

  // The dots: the loaded month's entries when it is this month, else a light read of dates.
  useEffect(() => {
    let current = true;
    setFailed(false);
    const loadedDays = loadedMonthDays(month);
    if (loadedDays) {
      setLogged(sameDays(loadedDays));
      setDayKcal(sameKcal(loadedMonthKcal(month)));
      return;
    }
    const key = format(month, 'yyyy-MM');
    const kept = keptFuelLogs(key);
    setLogged(sameDays(new Set(kept?.map((log) => log.date))));
    setDayKcal(null);
    void readLoggedDays(month).then((read) => {
      if (!current || read === undefined) return;
      if (read) {
        setLogged(sameDays(read));
        // A day here may be chosen next: its food is read meanwhile.
        prepareFuelMonth(key);
      } else if (!kept) setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [month, attempt]);

  const canGoForward = !isAfter(startOfMonth(addMonths(month, 1)), today);

  const content = (
    <>
      {adaptive ? <SheetHeader title="Food diary" /> : null}
      <MonthCalendar
        variant="sheet"
        month={month}
        selectedKey={dayKey(selected)}
        todayKey={currentDay}
        hasNext={canGoForward}
        onStepMonth={(step) => setMonth((value) => addMonths(value, step))}
        onSelectDay={(_date, key) => {
          useFuelStore.getState().select(key);
          router.back();
        }}
        dayLabel={(cell) => {
          const kcal = dayKcal?.get(cell.key);
          return `${cell.today ? 'Today, ' : ''}${cell.label}${kcal !== undefined ? `, ${speak(`${formatWhole(kcal)} kcal`)}` : logged.has(cell.key) ? ', food logged' : ''}`;
        }}
        renderMark={(cell) => <DayMark logged={logged.has(cell.key)} kcal={dayKcal?.get(cell.key)} target={kcalTarget} goal={goal} />}
      />

      {showToday ? (
        <View style={{ alignItems: 'center', marginTop: 12 }}>
          <Capsule
            title="Today"
            variant="quiet"
            style={{ alignSelf: 'center' }}
            onPress={() => {
              useFuelStore.getState().select(currentDay);
              router.back();
            }}
          />
        </View>
      ) : null}

      {failed ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            haptics.tap();
            setAttempt((value) => value + 1);
          }}
          style={({ pressed }) => ({ alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, marginTop: 8, opacity: pressed ? 0.5 : 1 })}>
          <BlancText variant="footnote" tone="live">
            Couldn’t load this month. Tap to try again.
          </BlancText>
        </Pressable>
      ) : null}
    </>
  );

  // The sheet fits its content; at the accessibility sizes it scrolls if the content outgrows the screen.
  return large || adaptive ? (
    <ScrollView showsVerticalScrollIndicator={false} style={{ backgroundColor: c.ground }} contentContainerStyle={{ paddingBottom: 28 }}>
      {content}
    </ScrollView>
  ) : (
    <View style={{ backgroundColor: c.ground, paddingBottom: 28 }}>{content}</View>
  );
}
