import { parseISO } from 'date-fns';
import { router, Stack, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';

import type { MovementSession } from '@/lib/movementHistory';
import { BestMark } from '~/components/BestMark';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Headline, pageInset, pageTop } from '~/components/DailyPage';
import type { MenuAction } from '~/components/HoldMenu';
import { Label } from '~/components/Label';
import { LiftHero } from '~/components/LiftHero';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { SwipeRow } from '~/components/SwipeRow';
import { TabScroll } from '~/components/TabScroll';
import { useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { showWorkoutInHistory } from '~/lib/history';
import { confirmRemoveMovement } from '~/lib/historyActions';
import { useHistoryBase } from '~/lib/historyRoutes';
import { step } from '~/lib/historyMotion';
import { rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { recordRows, sessionDate, setsLine } from '~/lib/movementLines';
import { useMovementHistory } from '~/lib/records';
import { useBlanc } from '~/theme/blanc';

/** iOS's bar under the clock. The page starts below it. */
const TOP = pageTop + 54;
/** The sessions listed before the rest are asked for: about three months of a lift done weekly. */
const RECENT = 12;

/**
 * One lift over time, with the latest session's figure over the glass every
 * session made. Under it, the records and every finished session, newest first.
 * A session opens its workout. A swipe takes this lift out of that workout and
 * leaves the rest of it alone, for one logged under the wrong name.
 */
export default function MovementHistoryScreen() {
  const c = useBlanc();
  const large = useLargeText();
  const base = useHistoryBase();
  const { id, name } = useLocalSearchParams<{ id: string; name?: string }>();
  const { history, loading, failed, refreshing, refresh } = useMovementHistory(id);
  const todayKey = useCurrentDayKey();
  const focused = useIsFocused();
  const here = useRef(true);
  useEffect(() => {
    here.current = focused;
    return () => {
      here.current = false;
    };
  }, [focused]);
  const [all, setAll] = useState(false);
  // Workouts this lift is on its way out of.
  const [removing, setRemoving] = useState<string[]>([]);
  const scrollY = useSharedValue(-TOP);
  const nameHeight = useSharedValue(40);
  const title = name || 'Movement';

  const sessions = history?.sessions ?? [];
  // One session is its own record: the figure over the glass already says it.
  const records = history && sessions.length > 1 ? recordRows(history.records, todayKey) : [];
  const best = history?.mode === 'load' ? { row: 'max', workoutId: history.records.estMax?.workoutId } : { row: 'reps', workoutId: history?.records.mostReps?.workoutId };
  const shown = all ? sessions : sessions.slice(0, RECENT);
  // A read that fails over a page already drawn keeps it, and says so.
  const refreshFailed = failed && history ? 'Couldn’t refresh this history. Pull down to try again.' : null;
  useAnnounce(refreshFailed);

  const openSession = (session: MovementSession) => {
    // The workout screen reads History's month, so History holds the session's day first.
    showWorkoutInHistory(session.workoutId, parseISO(session.day));
    router.push({ pathname: `${base}/past`, params: { id: session.workoutId } });
  };
  const removeSession = async (session: MovementSession) => {
    if (removing.includes(session.workoutId)) return;
    const when = session.day === todayKey ? 'today' : sessionDate(session.day, todayKey);
    await confirmRemoveMovement({
      workoutId: session.workoutId,
      exerciseId: id,
      name: title,
      when,
      stillHere: () => here.current,
      onConfirmed: () => setRemoving((current) => (current.includes(session.workoutId) ? current : [...current, session.workoutId])),
    });
    setRemoving((current) => current.filter((item) => item !== session.workoutId));
  };

  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerLargeTitleEnabled: false,
          headerTitle: () => <BarTitle title={title} scrollY={scrollY} height={nameHeight} />,
        }}
      />
      <TabScroll
        onScrollY={(y) => { 'worklet'; scrollY.set(y); }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <View style={[pageInset, { paddingTop: 6 }]} onLayout={({ nativeEvent }) => nameHeight.set(nativeEvent.layout.height)}>
          <Headline center>{title}</Headline>
        </View>
        {!history ? (
          loading ? (
            <ActivityIndicator color={c.graphite} style={{ marginTop: 40 }} accessibilityLabel="Loading history" />
          ) : (
            <View style={[pageInset, { marginTop: 24, gap: 14, alignItems: 'center' }]}>
              <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>
                History couldn’t load.
              </BlancText>
              <Capsule title="Retry" variant="quiet" onPress={() => void refresh()} />
            </View>
          )
        ) : (
          <>
            {sessions.length === 0 ? (
              <BlancText variant="secondary" tone="graphite" style={{ ...pageInset, marginTop: 10, textAlign: 'center' }}>
                No sessions yet. Finish a workout with it and it shows here.
              </BlancText>
            ) : null}
            {refreshFailed ? (
              <BlancText variant="footnote" tone="live" style={{ ...pageInset, marginTop: 6, textAlign: 'center' }}>
                {refreshFailed}
              </BlancText>
            ) : null}
            {/* Sessions of nothing but holds and misses have no figure, and no line to draw. */}
            {sessions.length === 0 || history.trend.length > 0 ? <LiftHero history={history} todayKey={todayKey} /> : null}

            {records.length > 0 ? (
              <Section title="Records" style={{ marginTop: 8 }}>
                <Label>
                  {records.map((record, index) => (
                    <View key={record.key}>
                      {index > 0 ? <Hairline /> : null}
                      <Row title={record.title} value={record.value} detail={record.detail} detailMark={record.key === best.row && !large ? <BestMark /> : undefined} />
                    </View>
                  ))}
                </Label>
              </Section>
            ) : null}

            {sessions.length > 0 ? (
              <Section title="Sessions" style={records.length > 0 ? undefined : { marginTop: 8 }}>
                <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
                  {shown.map((session, index) => (
                    <Animated.View key={session.workoutId} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
                      {index > 0 ? <Hairline /> : null}
                      <SessionRow
                        date={sessionDate(session.day, todayKey)}
                        sets={setsLine(session.sets)}
                        best={sessions.length > 1 && session.workoutId === best.workoutId}
                        disabled={removing.includes(session.workoutId)}
                        onOpen={() => openSession(session)}
                        onRemove={() => void removeSession(session)}
                      />
                    </Animated.View>
                  ))}
                  {sessions.length > shown.length ? (
                    <Animated.View layout={rowLayout}>
                      <Hairline />
                      <Row title={`Show all ${sessions.length} sessions`} quiet onPress={() => setAll(true)} />
                    </Animated.View>
                  ) : null}
                </Label>
              </Section>
            ) : null}
          </>
        )}
      </TabScroll>
    </>
  );
}

/** One session: tap to open its workout, swipe to take this lift out of it (asks first), hold for both. */
function SessionRow({ date, sets, best, disabled, onOpen, onRemove }: {
  date: string;
  sets: string;
  best: boolean;
  disabled: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const large = useLargeText();
  const menu: MenuAction[] = [
    { title: 'Open workout', symbol: 'arrow.up.right.square', run: onOpen },
    { title: 'Remove from workout', symbol: 'trash', destructive: true, run: onRemove },
  ];
  return (
    <SwipeRow name={date} actions={disabled ? [] : [{ label: 'Remove', destructive: true, onPress: onRemove }]}>
      <View>
        <Row
          title={date}
          detail={sets}
          detailMark={best && !large ? <BestMark /> : undefined}
          accessibilityLabel={[date, best ? 'all-time best' : null, sets].filter(Boolean).join(', ')}
          chevron
          disabled={disabled}
          onPress={onOpen}
          menu={menu}
        />
      </View>
    </SwipeRow>
  );
}

/** The lift's name in the bar, once its own heading has scrolled under it. */
function BarTitle({ title, scrollY, height }: { title: string; scrollY: SharedValue<number>; height: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({ opacity: step(height.get() - 12, height.get() + 6, scrollY.get() + TOP) }));
  return (
    <Animated.View style={[style, { maxWidth: 230 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <BlancText weight="600" numberOfLines={1} maxFontSizeMultiplier={1.2}>{title}</BlancText>
    </Animated.View>
  );
}
