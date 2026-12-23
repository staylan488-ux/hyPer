import { format, parseISO } from 'date-fns';
import { router, Stack } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { overTargetWord, warnsOverTarget } from '@/lib/fuelSummary';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { BlancText } from '~/components/BlancText';
import { BrandMark, HEADER_MARK_SIZE, headerMarkSlot } from '~/components/BrandMark';
import { Capsule } from '~/components/Capsule';
import { DragList } from '~/components/DragList';
import { Label } from '~/components/Label';
import { LiveClock } from '~/components/LiveClock';
import { PlanCard, SessionCard } from '~/components/PlanCard';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { closeOpenSwipeRow } from '~/components/SwipeRow';
import { scrolledFromRest, TabScroll } from '~/components/TabScroll';
import { Track } from '~/components/Track';
import { WeekCheckInRow } from '~/components/WeekCheckInRow';
import { speak, useLargeText } from '~/lib/accessibility';
import { useAccountRefresh, useCurrentDayKey, useWorkoutsRevision } from '~/lib/accountData';
import { markAtRest, useIntroRise } from '~/lib/brand';
import { useFinishWorkout } from '~/lib/finishWorkout';
import { formatSet, formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { today, todayTotalsShown, useFuelStore } from '~/lib/fuel';
import { figureLayout } from '~/lib/motion';
import { usePreviousHistory, usePreviousStarts, useSessionModel, type SessionModel } from '~/lib/session';
import { sessionTargets, setTargetFor } from '~/lib/setTargets';
import { useTodayPlan } from '~/lib/today';
import { moveTodaySection, useTodayOrder, type TodaySection } from '~/lib/todayOrder';
import { figureLead, restingFigure, space, useBlanc } from '~/theme/blanc';
import { openTrain } from '~/lib/openTrain';
import { loadWeekCheckIn, useWeekCheckIn } from '~/lib/weekCheckIn';
import { isCheckInToday } from '~/lib/weekCheckInDay';
import { adaptive } from '~/lib/adaptive';
import { Masthead, pageInset, Rule } from '~/components/DailyPage';
import { DailyFuel, WeekLine } from '~/components/DailyFuel';
import { LiveCover } from '~/components/DailyTraining';

/**
 * The Fuel block's height at the standard text size, held while the saved
 * target is read: 2 above the 56 pt figure's 60 pt line, 8 and the 3 pt
 * line, 16 and the protein meter (a 20 pt line, 8 and its 3 pt line), 16 below.
 */
const FUEL_BLOCK_HEIGHT = 136;

/** A group inside the list, which sets the space between groups itself. */
const FLUSH = { marginTop: 0 };

export default function TodayScreen() {
  const session = useSessionModel();
  const plan = useTodayPlan();
  const target = useAppStore((state) => state.macroTarget);
  // Until the saved target is read, no target is not yet "set one in You".
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const targetRead = useAppStore((state) => userId !== null && state.macroTargetLoadedForUserId === userId);
  const targetFailed = useAppStore((state) => Boolean(state.macroTargetLoadFailed));
  // Yesterday's totals never show as today's after a failed new-day read.
  const totals = useFuelStore(todayTotalsShown);
  const kcalLeft = target ? target.calories - totals.calories : null;
  const setTarget = <Row title="Set a calorie target" chevron onPress={() => router.push('/you/targets')} />;
  // Bulking, calories past target read as extra, never red.
  const goal = useAppStore((state) => state.nutritionProfile?.goal);
  const over = overTargetWord(goal);
  const rise = useIntroRise();
  // Mondays look back at the week before; past midnight into Monday it reads then.
  const todayKey = useCurrentDayKey();
  const monday = isCheckInToday(todayKey);
  const workoutsRevision = useWorkoutsRevision((state) => state.revision);
  const lastWeek = useWeekCheckIn(todayKey);
  useEffect(() => {
    if (monday && userId) void loadWeekCheckIn(todayKey);
  }, [monday, todayKey, userId, workoutsRevision]);
  const { refreshing, refresh } = useAccountRefresh();
  const large = useLargeText();
  const c = useBlanc();
  // The groups in the order the person arranged them: hold one and drag it.
  const order = useTodayOrder(userId, adaptive && plan.hero.kind === 'rest' && !session);
  const [dragging, setDragging] = useState(false);
  // VoiceOver moves a group from its heading, as a drag does by sight.
  const moves = (key: TodaySection) => {
    const at = order.indexOf(key);
    return [
      ...(at > 0 ? [{ label: 'Move up', run: () => moveTodaySection(userId, key, at - 1, order) }] : []),
      ...(at < order.length - 1 ? [{ label: 'Move down', run: () => moveTodaySection(userId, key, at + 1, order) }] : []),
    ];
  };

  // Today opens again at rest (after a sign-out and back in): its corner P with it.
  useEffect(
    () => () => {
      markAtRest.value = 1;
    },
    [],
  );

  // Scrolled past the large title, the corner P steps back with it on the UI thread.
  const onScrollY = (y: number) => {
    'worklet';
    const scrolled = scrolledFromRest(y);
    markAtRest.set(Math.max(0, Math.min(1, 1 - (scrolled - 8) / 36)));
  };

  const openFuel = () => {
    const diary = useFuelStore.getState();
    const day = today();
    if (diary.selected !== day) diary.select(day);
    router.navigate('/fuel', { __internal__popToNavigator: true } as Parameters<typeof router.navigate>[1]);
  };
  const showFuel = target || (targetRead && (totals.calories > 0 || totals.protein > 0));
  const fuelLabel = !showFuel ? '' : speak(target && kcalLeft !== null
    ? `${formatWhole(totals.calories)} / ${formatWhole(target.calories)} kcal eaten, ${formatWhole(Math.abs(kcalLeft))} kcal ${kcalLeft >= 0 ? 'left' : over}. Protein ${formatWhole(totals.protein)} / ${formatWhole(target.protein)} g`
    : `${formatWhole(totals.calories)} kcal eaten, ${formatWhole(totals.protein)} g protein`,
  );
  const logFood = () => router.push({ pathname: '/log-food', params: { day: today() } });
  const checkIn = monday && lastWeek.checkIn && !lastWeek.hidden ? <WeekCheckInRow checkIn={lastWeek.checkIn} todayKey={todayKey} /> : null;

  // Each group's heading sits close over its content; the list sets the groups apart.
  const groups: Record<TodaySection, ReactNode> = {
    training: session ? (
      <SessionLabel session={session} actions={moves('training')} />
    ) : (
      <PlanCard hero={plan.hero} next={plan.next} upNext={plan.upNext} fixedDays={plan.schedule?.mode === 'fixed'} place="today" seeded={plan.seeded} top={0} actions={moves('training')} />
    ),
    fuel: adaptive && showFuel ? (
      <>
        <DailyFuel
          scope={userId + ':' + todayKey}
          totals={totals}
          target={target}
          goal={goal}
          spoken={fuelLabel}
          actions={moves('fuel')}
          open={openFuel}
          log={logFood}
        />
        {!target ? <Label>{setTarget}</Label> : null}
      </>
    ) : (
      <>
      {/* The day's food under its heading; the block opens Fuel, its chevron says so. */}
      <Section page title="Fuel" style={adaptive ? { marginTop: 16, marginBottom: 16 } : FLUSH} actions={moves('fuel')} action={{ title: 'Log food', symbol: 'plus', onPress: logFood }}>
        {showFuel ? (
          <Label style={{ overflow: 'hidden' }}>
            {/* The day's figures open Fuel, where they come from. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={fuelLabel}
              accessibilityHint="Opens Fuel"
              onPress={() => {
                // The touch that lifted the group is not a tap on it.
                if (closeOpenSwipeRow()) return;
                haptics.tap();
                // The figures are for today even if Fuel was left on a past day
                // or its History page. Return to the diary those figures describe.
                openFuel();
              }}
              // Text on the gutter; the right edge is the gutter too, as a row's chevron and a rule's end.
              // The figure's line box carries its own room above the digits, so the top is small.
              style={({ pressed }) => ({ paddingLeft: space.labelPad, paddingRight: space.gutter, paddingTop: 2, paddingBottom: 16, backgroundColor: pressed ? c.pressed : 'transparent' })}>
              {/* The chevron on the figure's line, as You's weight has it. */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                {/* At the accessibility text sizes the figure stops growing and the words wrap below it. */}
                <View style={{ flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: 8, ...(large ? { flexWrap: 'wrap', rowGap: 0 } : null) }}>
                  <RollingText variant="figure" size={56} spoken={false} style={{ ...restingFigure, letterSpacing: -1.25, marginLeft: figureLead(formatWhole(totals.calories), 56, { tabular: false }) }}>
                    {formatWhole(totals.calories)}
                  </RollingText>
                  <Animated.View layout={figureLayout} style={{ flexShrink: 1 }}>
                    <BlancText variant="secondary" tone="graphite" spoken={false}>
                      {target ? `of ${formatWhole(target.calories)} kcal` : `kcal · ${formatWhole(totals.protein)} g protein`}
                    </BlancText>
                  </Animated.View>
                </View>
                <SymbolView name="chevron.right" size={13} weight="semibold" tintColor={c.upcoming} />
              </View>
              {/* The day's food as Fuel shows it: the figure eaten, the line filling toward the target. */}
              {target ? (
                <>
                  <View style={{ marginTop: 8 }}>
                    <Track progress={totals.calories / target.calories} warnOver={warnsOverTarget('calories', goal)} />
                  </View>
                  <View style={{ marginTop: 16 }}>
                    <Meter label="Protein" value={formatWhole(totals.protein)} of={`${formatWhole(target.protein)} g`} progress={totals.protein / target.protein} warnOver={warnsOverTarget('protein', goal)} />
                  </View>
                </>
              ) : null}
            </Pressable>
            {!target ? <><Hairline />{setTarget}</> : null}
          </Label>
        ) : !targetRead ? (
          targetFailed ? (
            <Label
              style={{
                minHeight: 78,
                paddingLeft: space.labelPad,
                paddingRight: space.gutter,
                paddingVertical: 14,
                flexDirection: large ? 'column' : 'row',
                alignItems: large ? 'stretch' : 'center',
                gap: 12,
              }}>
              <BlancText variant="headline" style={large ? undefined : { flex: 1 }}>
                Couldn’t load targets
              </BlancText>
              <Capsule title="Retry" variant="quiet" onPress={() => void useAppStore.getState().fetchMacroTarget()} />
            </Label>
          ) : (
            // Holds the block's place (the 56 pt figure, its line and the protein meter) until the target is read.
            <Label style={{ height: FUEL_BLOCK_HEIGHT }} />
          )
        ) : (
          <Label>{setTarget}</Label>
        )}
      </Section>
      </>
    ),
    progress: adaptive ? (
      <>
        <WeekLine dates={plan.weekDates} weekdays={plan.schedule?.mode === 'fixed' ? plan.schedule.weekdays : undefined} value={weekFigure(plan.weekDone, plan.weekTarget)} actions={moves('progress')} />
        {checkIn ? <Label>{checkIn}</Label> : null}
      </>
    ) : (
      <>
      {/* Named for the screen it opens. Its rows read as You's do: a name, one quiet figure, a chevron. */}
      <Section page title="Progress" style={FLUSH} actions={moves('progress')}>
        <Label>
          {/* The week so far in one figure; each muscle's sets are one tap away, on Progress. */}
          <Row title="This week" value={weekFigure(plan.weekDone, plan.weekTarget)} chevron onPress={() => router.push('/today/progress')} />
          {checkIn}
        </Label>
      </Section>
      </>
    ),
  };

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Today',
          headerShown: !adaptive,
          // Register exactly one landing point for the launch mark. A
          // hidden native header cannot give the intro a window position.
          unstable_headerLeftItems: adaptive ? undefined : () => [
            {
              type: 'custom',
              element: <BrandMark size={HEADER_MARK_SIZE} anchor fadesWithScroll style={headerMarkSlot} />,
              hidesSharedBackground: true,
            },
          ],
        }}
      />
      <TabScroll
        masthead={adaptive}
        // A lifted group has the touch: the page holds still under it.
        scrollEnabled={!dragging}
        onScrollY={adaptive ? undefined : onScrollY}
        refresh={{ refreshing, refresh }}>
        {/* Measure the mark at its final position while the content rises. */}
        {adaptive ? <Masthead title="Today" /> : null}
        <Animated.View style={rise}>
          {!adaptive ? (
            <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 2 }}>
              {format(parseISO(todayKey), 'EEEE, MMMM d')}
            </BlancText>
          ) : null}

          {/* Hold a group and glass cards come in behind them all; drag it into place, and the cards fade once it is set down. */}
          <View style={{ marginTop: adaptive ? 0 : 18 }}>
            <DragList
              cards
              gap={adaptive ? 0 : space.group}
              items={order.map((key, index) => ({
                key,
                node: adaptive && index > 0 ? <><View style={pageInset}><Rule /></View>{groups[key]}</> : groups[key],
              }))}
              enabled
              onMove={(key, index) => moveTodaySection(userId, key as TodaySection, index, order)}
              onDragging={setDragging}
            />
          </View>
        </Animated.View>
      </TabScroll>
    </>
  );
}

function SessionLabel({ session, actions }: { session: SessionModel; actions?: { label: string; run: () => void }[] }) {
  const current = session.current;
  // A flexible session starts empty: nothing to finish yet, as on Train,
  // which asks for its first movement.
  const empty = session.movements.length === 0;
  const { finish, closing } = useFinishWorkout(session);
  const openWorkout = openTrain;
  const title = current ? current.movement.name : empty ? 'No movements yet' : session.sets.length > 0 ? 'All sets logged' : 'Nothing left to log';
  // The set's target, as Train fills it in, while the set holds no numbers of its own.
  const history = usePreviousHistory(session.workoutId);
  const starts = usePreviousStarts(session.workoutId);
  const target = current && current.set.weight === null && current.set.reps === null
    ? setTargetFor(current.set, current.movement.sets, sessionTargets(session, history, starts))
    : null;
  const line = current
    ? target
      ? `Set ${current.setNumber} of ${current.movement.sets.length} · ${target.why.kind === 'first_time' ? 'start' : 'target'} ${formatSet(target.weight, target.reps)}`
      : setLine(current.setNumber, current.movement.sets.length, current.set.weight, current.set.reps)
    : empty
      ? 'Add your first movement in Train'
      : 'Finish to save the session';

  if (adaptive) {
    return (
      <LiveCover
        session={session}
        actions={actions}
        title={title}
        line={line}
        action={current || empty ? { title: 'Resume', onPress: openWorkout } : { title: 'Finish workout', busy: closing, onPress: finish }}
      />
    );
  }
  return (
    <SessionCard
      top={0}
      day={session.dayName}
      daySpoken={`${session.dayName} · In progress`}
      // The workout's clock, as Train and the workout bar keep it.
      aside={<LiveClock startedAt={session.startedAt} />}
      tally={empty ? null : { marks: session.sets.map((set) => set.completed), current: current?.index ?? null, label: `${session.doneCount} of ${session.sets.length} sets done` }}
      title={title}
      line={line}
      actions={actions}
      action={
        current || empty ? (
          <Capsule title="Resume" tone="effort" onPress={openWorkout} />
        ) : (
          // Every set is logged: Finish finishes here, as it does on Train.
          <Capsule title="Finish" tone="effort" busy={closing} onPress={finish} />
        )
      }
      onPress={openWorkout}
    />
  );
}

function Meter({ label, value, of, progress, warnOver }: { label: string; value: string; of: string; progress: number; warnOver: boolean }) {
  // At the accessibility text sizes the meters stack (see the caller) and the value wraps under its label.
  const large = useLargeText();
  return (
    <View style={large ? undefined : { flex: 1 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', ...(large ? { flexWrap: 'wrap', columnGap: 8 } : null) }}>
        <BlancText variant="secondary" tone="graphite" spoken={false}>
          {label}
        </BlancText>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', ...(large ? { flexWrap: 'wrap' } : null) }}>
          {/* A figure reads in regular weight: bold is for headings. */}
          <RollingText variant="secondary" spoken={false} style={{ fontVariant: ['tabular-nums'], textAlign: 'right' }}>
            {value}
          </RollingText>
          <BlancText variant="secondary" tone="graphite" spoken={false} style={{ fontVariant: ['tabular-nums'] }}>
            {` of ${of}`}
          </BlancText>
        </View>
      </View>
      <View style={{ marginTop: 8 }}>
        <Track progress={progress} warnOver={warnOver} />
      </View>
    </View>
  );
}

/** "Set 2 of 3", with the load only once it is known. */
function setLine(setNumber: number, sets: number, weight: number | null, reps: number | null): string {
  const base = `Set ${setNumber} of ${sets}`;
  const load = formatSet(weight, reps);
  return load ? `${base} · ${load}` : base;
}

/** "3 of 4 sessions", "2 sessions" without a weekly target, or nothing yet. */
function weekFigure(done: number | null, target: number | null | undefined): string | undefined {
  if (done !== null && target) return `${done} of ${target} sessions`;
  if (done) return `${done} ${done === 1 ? 'session' : 'sessions'}`;
  return undefined;
}
