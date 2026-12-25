import { format, parseISO, subDays } from 'date-fns';
import { router, Stack } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, SectionList, View } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';

import { averageLoggedDays, fetchWeeklyNutrition, lastNutritionDays, type DailyNutrition } from '@/hooks/useWeeklyNutrition';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { makeGlassScrollStir } from '~/components/GlassField';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { dismissOpenSwipeRow } from '~/components/SwipeRow';
import { tabBarCover } from '~/components/TabScroll';
import { speak, useAnnounce } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { formatWhole } from '~/lib/format';
import { useFuelStore } from '~/lib/fuel';
import { historySpan, historyWeeks, historyWeekTitle, lastFirstLoggedDay, readFirstLoggedDay } from '~/lib/fuelHistory';
import { scrollRoomExtra } from '~/lib/scrollRoom';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { space, useBlanc } from '~/theme/blanc';

/** Weeks read at first, and added by each Show earlier weeks. */
const PAGE_WEEKS = 12;
const END_SPACE = 48;
const NAV_BAR_WITH_LARGE_TITLE = 106;
const windowInsets = initialWindowMetrics?.insets ?? { top: 59, bottom: 34 };

type HistorySection = {
  start: string;
  title: string;
  note?: string;
  first: boolean;
  data: DailyNutrition[];
};

/** A day's or a week's figures: "2,870 kcal · 135 g", leaving out a macro with nothing logged. */
function figures(calories: number, protein: number) {
  return [calories > 0 ? `${formatWhole(calories)} kcal` : null, protein > 0 ? `${formatWhole(protein)} g` : null].filter(Boolean).join(' · ');
}

/** Opens a past day in Fuel, to see or change what was eaten. */
function openDay(day: string) {
  useFuelStore.getState().select(day);
  router.back();
}

/** Appends a newly loaded older slice onto existing days without duplicating dates. */
function mergeDays(existing: DailyNutrition[], incoming: DailyNutrition[]): DailyNutrition[] {
  if (incoming.length === 0) return existing;
  const byDate = new Map<string, DailyNutrition>();
  for (const day of existing) byDate.set(day.date, day);
  for (const day of incoming) byDate.set(day.date, day);
  return [...byDate.values()];
}

const FuelHistoryRow = memo(function FuelHistoryRow({ day, divided }: { day: DailyNutrition; divided: boolean }) {
  const summary = figures(day.calories, day.protein);
  const parsed = parseISO(day.date);
  return (
    <Label style={{ overflow: 'hidden' }}>
      {divided ? <Hairline /> : null}
      <Row
        title={format(parsed, 'EEE, MMM d')}
        value={summary}
        chevron
        accessibilityLabel={speak(`${format(parsed, 'EEEE, MMMM d')}, ${summary}`)}
        onPress={() => openDay(day.date)}
      />
    </Label>
  );
});

/**
 * Fuel's history (from the clock beside Log food): the days with food logged,
 * newest first, as weeks headed by their daily averages. Only logged days are
 * listed and counted, so a day without entries is simply not there. Today is
 * Fuel's own page and still under way, so the list starts yesterday. A day
 * opens in Fuel.
 */
export default function FuelHistoryScreen() {
  const c = useBlanc();
  const todayKey = useCurrentDayKey();
  const [stir] = useState(makeGlassScrollStir);
  const accessory = useWorkoutBarShown((state) => state.shown);
  const [extra, setExtra] = useState(0);
  const appliedExtra = useRef(0);
  const viewportHeight = useRef(0);
  const contentHeight = useRef(0);
  useLayoutEffect(() => {
    appliedExtra.current = extra;
  }, [extra]);

  const updateScrollRoom = useCallback(
    (viewport: number, rawContent: number, hasAccessory: boolean) => {
      const next =
        Platform.OS === 'ios'
          ? scrollRoomExtra({
              viewport,
              content: rawContent,
              endSpace: END_SPACE,
              insetTop: windowInsets.top + NAV_BAR_WITH_LARGE_TITLE,
              insetBottom: tabBarCover(hasAccessory),
            })
          : 0;
      setExtra((current) => (current === next ? current : next));
    },
    [],
  );

  useEffect(() => {
    updateScrollRoom(viewportHeight.current, contentHeight.current, accessory);
  }, [accessory, updateScrollRoom]);

  const [loadedWeeks, setLoadedWeeks] = useState(PAGE_WEEKS);
  // Opened again, the weeks last read show at once while they are read again.
  const [last] = useState(() => {
    const span = historySpan(todayKey, PAGE_WEEKS);
    return lastNutritionDays(span.lastKey, span.days);
  });
  const [loadedFirstKey, setLoadedFirstKey] = useState<string | null>(last?.firstKey ?? null);
  const [days, setDays] = useState<DailyNutrition[] | null>(last?.weeklyNutrition ?? null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // The first day ever logged, so Show earlier weeks stops where the logging began.
  const [firstLogged, setFirstLogged] = useState<string | null | undefined>(lastFirstLoggedDay);
  const latest = useRef(0);
  const firstLoggedRead = useRef(0);

  useEffect(() => {
    const initialSpan = historySpan(todayKey, PAGE_WEEKS);
    const read = (latest.current += 1);
    const firstRead = (firstLoggedRead.current += 1);
    setBusy(true);
    void readFirstLoggedDay().then((first) => {
      if (firstRead === firstLoggedRead.current) setFirstLogged(first);
    });
    void fetchWeeklyNutrition(initialSpan.lastKey, initialSpan.days).then((result) => {
      if (read !== latest.current) return;
      setBusy(false);
      setRefreshing(false);
      if (result) {
        setDays(result.weeklyNutrition);
        setLoadedFirstKey(initialSpan.firstKey);
        setLoadedWeeks(PAGE_WEEKS);
        setFailed(false);
      } else {
        setFailed(true);
      }
    });
    return () => {
      latest.current += 1;
      firstLoggedRead.current += 1;
    };
  }, [todayKey]);

  const loadEarlier = async () => {
    if (busy) return;
    const currentFirst = loadedFirstKey ?? historySpan(todayKey, PAGE_WEEKS).firstKey;
    const sliceLast = subDays(parseISO(currentFirst), 1);
    const sliceDays = PAGE_WEEKS * 7;
    const nextFirstKey = format(subDays(sliceLast, sliceDays - 1), 'yyyy-MM-dd');
    const read = (latest.current += 1);
    setBusy(true);
    const result = await fetchWeeklyNutrition(format(sliceLast, 'yyyy-MM-dd'), sliceDays);
    if (read !== latest.current) return;
    setBusy(false);
    if (result) {
      setDays((existing) => mergeDays(existing ?? [], result.weeklyNutrition));
      setLoadedFirstKey(nextFirstKey);
      setLoadedWeeks((value) => value + PAGE_WEEKS);
      setFailed(false);
    } else {
      setFailed(true);
    }
  };

  const readAgain = async () => {
    const span = historySpan(todayKey, loadedWeeks);
    const read = (latest.current += 1);
    const firstRead = (firstLoggedRead.current += 1);
    setBusy(true);
    void readFirstLoggedDay().then((first) => {
      if (firstRead === firstLoggedRead.current) setFirstLogged(first);
    });
    const result = await fetchWeeklyNutrition(span.lastKey, span.days);
    if (read !== latest.current) return;
    setBusy(false);
    setRefreshing(false);
    if (result) {
      setDays(result.weeklyNutrition);
      setLoadedFirstKey(span.firstKey);
      setFailed(false);
    } else {
      setFailed(true);
    }
  };

  const refresh = () => {
    setRefreshing(true);
    return readAgain();
  };
  // Not over a read that is out already, such as earlier weeks.
  useRetryWhenBack(failed && !busy, readAgain);

  const failure = days ? 'Couldn’t refresh your history. Pull down to try again.' : 'Couldn’t load your history. Pull down to try again.';
  useAnnounce(failed && !busy ? failure : null);

  const grouped = useMemo(() => historyWeeks(days ?? []), [days]);
  const sections = useMemo<HistorySection[]>(
    () =>
      grouped.map((week, index) => ({
        start: week.start,
        title: historyWeekTitle(week.start, todayKey),
        // One logged day is its own figure: an average of it would only repeat its row.
        note:
          week.days.length > 1
            ? `Avg ${figures(averageLoggedDays(week.days, 'calories'), averageLoggedDays(week.days, 'protein'))}`
            : undefined,
        first: index === 0,
        data: week.days,
      })),
    [grouped, todayKey],
  );
  const firstKey = loadedFirstKey ?? historySpan(todayKey, PAGE_WEEKS).firstKey;
  const more = firstLogged === undefined ? grouped.length > 0 : firstLogged !== null && firstLogged < firstKey;

  const renderSectionHeader = useCallback(
    ({ section }: { section: HistorySection }) => (
      <Section title={section.title} note={section.note} style={section.first ? { marginTop: 12 } : undefined}>
        {null}
      </Section>
    ),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: DailyNutrition; index: number }) => <FuelHistoryRow day={item} divided={index > 0} />,
    [],
  );

  const keyExtractor = useCallback((day: DailyNutrition) => day.date, []);

  return (
    <>
      <Stack.Screen options={{ title: 'History' }} />
      <SectionList
        sections={days === null ? [] : sections}
        keyExtractor={keyExtractor}
        renderSectionHeader={renderSectionHeader}
        renderItem={renderItem}
        stickySectionHeadersEnabled={false}
        contentInsetAdjustmentBehavior="automatic"
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        initialNumToRender={20}
        maxToRenderPerBatch={15}
        windowSize={7}
        onScroll={stir}
        onScrollBeginDrag={dismissOpenSwipeRow}
        onLayout={(event) => {
          viewportHeight.current = event.nativeEvent.layout.height;
          updateScrollRoom(viewportHeight.current, contentHeight.current, accessory);
        }}
        onContentSizeChange={(_width, height) => {
          contentHeight.current = Math.max(0, height - END_SPACE - appliedExtra.current);
          updateScrollRoom(viewportHeight.current, contentHeight.current, accessory);
        }}
        contentContainerStyle={{ paddingBottom: END_SPACE + extra }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        ListHeaderComponent={
          days !== null && failed ? (
            <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 12 }}>
              {failure}
            </BlancText>
          ) : undefined
        }
        ListEmptyComponent={
          days === null ? (
            failed ? (
              <BlancText variant="secondary" tone="live" style={{ marginHorizontal: space.gutter, marginTop: 24 }}>
                {failure}
              </BlancText>
            ) : (
              <View style={{ height: 160, alignItems: 'center', justifyContent: 'center' }}>
                <ActivityIndicator color={c.graphite} accessibilityLabel="Loading history" />
              </View>
            )
          ) : (
            <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 24 }}>
              Days you log show here once they’re over.
            </BlancText>
          )
        }
        ListFooterComponent={
          days !== null && more ? (
            <View style={{ alignItems: 'center', marginTop: 24 }}>
              <Capsule title="Show earlier weeks" variant="quiet" busy={busy} disabled={busy} onPress={() => void loadEarlier()} />
            </View>
          ) : undefined
        }
      />
    </>
  );
}
