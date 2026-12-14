import { router, Stack } from 'expo-router';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, RefreshControl, SectionList, View } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';

import type { BodyWeightMeasurement } from '@/lib/healthWeights';
import { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';
import { weighInsByMonth } from '@/lib/weightHistory';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { makeGlassScrollStir } from '~/components/GlassField';
import type { MenuAction } from '~/components/HoldMenu';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { dismissOpenSwipeRow, SwipeRow } from '~/components/SwipeRow';
import { tabBarCover } from '~/components/TabScroll';
import { measuredLabel } from '~/components/WeighInRows';
import { announce, speak, useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { haptics } from '~/lib/haptics';
import { scrollRoomExtra } from '~/lib/scrollRoom';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { deleteWeighIn, loadWeights, useAllWeighIns, usePullRefresh, useWeightStore } from '~/lib/you';
import { space } from '~/theme/blanc';

const readAll = () => loadWeights({ all: true });

// Years of weigh-ins are virtualized through SectionList: the screen opens
// with about a screenful of rows (each manual row carries a swipe and hold
// menu, and iOS waits for the first draw before sliding the screen in) and
// recycles offscreen rows as the person scrolls.
const INITIAL_ROWS = 16;
const BATCH_ROWS = 16;
const WINDOW_SIZE = 7;
const END_SPACE = 48;
const NAV_BAR_WITH_LARGE_TITLE = 106;
const windowInsets = initialWindowMetrics?.insets ?? { top: 59, bottom: 34 };

type WeighInSection = {
  key: string;
  title: string;
  note?: string;
  first: boolean;
  data: BodyWeightMeasurement[];
};

/**
 * All weigh-ins: every one, newest first, by month, each month with its
 * average. A typed weigh-in swipes to delete (a full swipe deletes) or holds
 * for the same; Apple Health's stay in Health.
 */
export default function WeighInsScreen() {
  const everything = useAllWeighIns();
  const unit = useWeightStore((state) => state.unit);
  const loading = useWeightStore((state) => state.loading);
  const failed = useWeightStore((state) => state.failed);
  const all = useWeightStore((state) => state.all);
  const allFailed = useWeightStore((state) => state.allFailed);
  const todayKey = useCurrentDayKey();
  const large = useLargeText();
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

  const months = useMemo(() => weighInsByMonth(everything ?? [], todayKey), [everything, todayKey]);
  const { refreshing, refresh } = usePullRefresh(readAll);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());

  const remove = useCallback((entry: BodyWeightMeasurement) => {
    setLeaving((current) => new Set(current).add(entry.id));
    void deleteWeighIn(entry).then((deleted) => {
      if (deleted) {
        haptics.success();
        // The row folds away from under VoiceOver's focus.
        announce('Weigh-in deleted');
      } else {
        haptics.error();
        Alert.alert('Not deleted', 'Check your connection and try again.');
      }
      setLeaving((current) => {
        const next = new Set(current);
        next.delete(entry.id);
        return next;
      });
    });
  }, []);

  // Only older weigh-ins are missing when the full read failed; a failed refresh keeps the list.
  const note = allFailed
    ? all
      ? 'Couldn’t refresh your weigh-ins. Earlier ones are kept.'
      : 'Couldn’t load your older weigh-ins. Pull down to try again.'
    : null;
  useAnnounce(note);
  // Older weigh-ins may be all there is: a failed full read isn't "none yet".
  const notLoaded = failed || (allFailed && !all);

  useEffect(() => {
    void readAll();
  }, []);

  // A month's average is always its whole month's; rows mid-deletion drop immediately.
  const sections = useMemo<WeighInSection[]>(() => {
    const list: WeighInSection[] = [];
    for (const month of months) {
      const data = leaving.size === 0 ? month.entries : month.entries.filter((entry) => !leaving.has(entry.id));
      if (data.length === 0) continue;
      list.push({
        key: month.key,
        title: month.title,
        // Kept on one line: "avg 172.4 lb" never breaks inside.
        note: month.averageKg === null ? undefined : `avg\u00a0${formatWeight(month.averageKg, unit)}\u00a0${unit}`,
        first: list.length === 0,
        data,
      });
    }
    return list;
  }, [months, leaving, unit]);

  const renderSectionHeader = useCallback(
    ({ section }: { section: WeighInSection }) => (
      <Section title={section.title} note={section.note} style={section.first ? { marginTop: 12 } : undefined}>
        {null}
      </Section>
    ),
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: BodyWeightMeasurement; index: number }) => (
      <WeighInItem entry={item} divided={index > 0} unit={unit} todayKey={todayKey} large={large} onRemove={remove} />
    ),
    [unit, todayKey, large, remove],
  );

  const keyExtractor = useCallback((entry: BodyWeightMeasurement) => entry.id, []);

  return (
    <>
      <Stack.Screen
        options={{
          title: 'All weigh-ins',
          unstable_headerRightItems: () => [
            {
              type: 'button',
              label: 'Log weight',
              icon: { type: 'sfSymbol', name: 'plus' },
              onPress: () => {
                haptics.tap();
                router.push('/log-weight');
              },
            },
          ],
        }}
      />
      <SectionList
        sections={everything === null ? [] : sections}
        keyExtractor={keyExtractor}
        renderSectionHeader={renderSectionHeader}
        renderItem={renderItem}
        stickySectionHeadersEnabled={false}
        initialNumToRender={INITIAL_ROWS}
        maxToRenderPerBatch={BATCH_ROWS}
        windowSize={WINDOW_SIZE}
        contentInsetAdjustmentBehavior="automatic"
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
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
          note ? (
            <BlancText variant="footnote" tone="live" style={{ marginTop: 12, paddingHorizontal: space.gutter }} accessibilityRole="alert">
              {note}
            </BlancText>
          ) : undefined
        }
        ListEmptyComponent={
          everything === null ? (
            // The first full read; a failed one shows the recent weigh-ins instead.
            <ActivityIndicator style={{ marginTop: 40 }} />
          ) : (
            <Label style={{ marginTop: 12, padding: 18, paddingRight: 16, gap: 14 }}>
              <View style={{ gap: 2 }}>
                <BlancText variant="headline">{notLoaded ? 'Weight not loaded' : 'No weigh-ins yet'}</BlancText>
                <BlancText variant="secondary" tone="graphite">
                  {notLoaded ? 'Your earlier weigh-ins are kept.' : 'Regular weigh-ins show your trend and help adaptive targets.'}
                </BlancText>
              </View>
              {notLoaded ? (
                <Capsule title="Try again" fill busy={loading} onPress={() => void readAll()} />
              ) : (
                <Capsule title="Log weight" size="large" fill onPress={() => router.push('/log-weight')} />
              )}
            </Label>
          )
        }
      />
    </>
  );
}

/** One virtualized weigh-in row, matching WeighInRows' layout, swipe and hold actions. */
const WeighInItem = memo(function WeighInItem({
  entry,
  divided,
  unit,
  todayKey,
  large,
  onRemove,
}: {
  entry: BodyWeightMeasurement;
  divided: boolean;
  unit: WeightUnit;
  todayKey: string;
  large: boolean;
  onRemove: (entry: BodyWeightMeasurement) => void;
}) {
  const title = `${formatWeight(Number(entry.kilograms), unit)} ${unit}`;
  const when = measuredLabel(entry, todayKey);
  const manual = entry.source === 'manual';
  const actions: { menu?: MenuAction[] } = manual
    // Delete lives in the swipe and the hold; a plain tap doesn't open a sheet whose only choice is Delete.
    ? { menu: [{ title: 'Delete weigh-in', symbol: 'trash', destructive: true, removes: true, run: () => onRemove(entry) }] }
    : {};
  const label = `${title}, ${when}`;
  const row = large ? (
    // Stacked at the accessibility sizes, so neither the weight nor when is cut short.
    <Row title={title} detail={when} {...actions} />
  ) : (
    <WeighInLine title={title} when={when} label={label} {...actions} />
  );
  return (
    <Label style={{ overflow: 'hidden' }}>
      {divided ? <Hairline /> : null}
      {manual ? (
        <SwipeRow name={title} actions={[{ label: 'Delete', destructive: true, onPress: () => onRemove(entry) }]}>
          {row}
        </SwipeRow>
      ) : (
        row
      )}
    </Label>
  );
});

/**
 * One weigh-in on one 52 pt line. A typed one is a button (Row speaks it as
 * one stop); one from Apple Health is grouped here, since the weight beside
 * Row's text would otherwise be a second stop.
 */
function WeighInLine({ title, when, label, menu }: { title: string; when: string; label: string; menu?: MenuAction[] }) {
  const row = (
    <Row
      title={when}
      quiet
      accessibilityLabel={label}
      trailing={
        // The measurement leads the line; its date recedes in graphite.
        <BlancText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
          {title}
        </BlancText>
      }
      menu={menu}
    />
  );
  // A typed weigh-in's row speaks for itself with its hold actions; one from Apple Health is grouped here.
  return menu ? (
    row
  ) : (
    <View accessible accessibilityLabel={speak(label)}>
      {row}
    </View>
  );
}
