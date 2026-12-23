import { Host, HStack, Image, Menu, Text as SwiftText, Toggle } from '@expo/ui/swift-ui';
import { accessibilityHidden, contentShape, font, foregroundStyle, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { heldMovement, moveMovementBlock, movementBlocks } from '@/lib/movementOrder';
import { describeTarget } from '@/lib/setTargets';
import type { SplitDay } from '@/types';
import { announce, speak, useLargeText } from '~/lib/accessibility';
import { presentChoices } from '~/lib/choices';
import { haptics } from '~/lib/haptics';
import { changeLineup, resetLineup, useLineup } from '~/lib/lineup';
import { joiner, reordered, restOfDay, withoutMovement, withSkip, withSwap } from '~/lib/lineupModel';
import { blockExit, rowEnter } from '~/lib/motion';
import { useStartSession, useUpcomingTraining, type Movement, type SessionModel } from '~/lib/session';
import { suggestedDraft } from '~/lib/setDraft';
import { isBodyweight, useEffortScaleStore } from '~/lib/setEntry';
import { firstTimeHint, sessionTargets, setTargetFor, targetLine } from '~/lib/setTargets';
import { useTabBarExpand } from '~/lib/workoutBar';
import { editorial, type as typeScale, useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { lineupLine } from './DailyTraining';
import { between, DisclosureTitle, MainAction, pageInset, row, Rule, tap, TextAction } from './DailyPage';
import { DragList } from './DragList';
import { appear, movementPlan, repRange, RunRow, useRunInset } from './RunRow';
import type { SwipeAction } from './SwipeRow';
import { liftAtStart } from './WorkoutStage';

const shift = LinearTransition.duration(300);
/** The working set's figures: Start leaves the numbers as they are. */
const FIGURE = 38;

const addTo = (day: SplitDay) => router.push({ pathname: '/swap', params: { lineup: day.id, mode: 'add' } });
const openHistory = (movement: Movement) => router.push({ pathname: '/train/exercise', params: { id: movement.exerciseId, name: movement.name } });

/**
 * A day before it starts, composed as the workout's first page: the lift that
 * comes first with what to aim for, Start, then the rest of the day in a
 * sentence. The sentence opens into the movements, where today's changes are
 * made in place.
 */
export function StartDay({ day, label, action = 'Start', note, back }: {
  day: SplitDay;
  /** What the day is called above its first lift: "Upper A", "Tomorrow · Upper A". */
  label: string;
  action?: string;
  /** One quiet line on what starting this day does to the plan. */
  note?: string | null;
  /** Leaves a day that was chosen in place of today's. */
  back?: { title: string; onPress: () => void } | null;
}) {
  const lineup = useLineup(day);
  const { starting, start } = useStartSession();
  const [open, setOpen] = useState(false);
  const page = useRef<ComponentRef<typeof View>>(null);
  const lift = useRef<ComponentRef<typeof View>>(null);
  if (!lineup) return null;
  const { session, changed } = lineup;
  return (
    <View ref={page} style={{ flexGrow: 1 }}>
      {/* With the movements open the first lift draws up, so a usual day fits the screen whole. */}
      <Animated.View layout={shift} style={[pageInset, { flexGrow: open ? 0 : 1, justifyContent: 'center', paddingTop: open ? 14 : 28, paddingBottom: open ? 26 : 32 }]}>
        <FirstLift day={day} session={session} label={label} place={lift}>
          <MainAction
            title={action}
            symbol="play.fill"
            tone="effort"
            accessibilityLabel={`${action}, ${day.day_name}`}
            busy={starting === day.id}
            onPress={() => {
              if (page.current) lift.current?.measureLayout(page.current, (_x, y) => liftAtStart.set(y));
              void start(day.id);
            }}
          />
        </FirstLift>
        {note ? <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', marginTop: 12 }}>{note}</BlancText> : null}
        {back ? <TextAction label={back.title} symbol="chevron.left" style={{ alignSelf: 'center' }} onPress={back.onPress} /> : null}
      </Animated.View>
      <Animated.View layout={shift}>
        <Rest day={day} session={session} changed={changed} open={open} setOpen={setOpen} />
      </Animated.View>
    </View>
  );
}

function FirstLift({ day, session, label, place, children }: {
  day: SplitDay;
  session: SessionModel;
  label: string;
  place: RefObject<ComponentRef<typeof View> | null>;
  children: ReactNode;
}) {
  const c = useBlanc();
  const training = useUpcomingTraining(day.id, session);
  const scale = useEffortScaleStore((state) => state.scale);
  const current = session.current;
  if (!current) {
    return (
      <View style={{ alignItems: 'center', gap: 18 }}>
        <BlancText weight="500">{label}</BlancText>
        <BlancText variant="secondary" tone="graphite">{session.movements.length > 0 ? 'Every movement is skipped' : 'No movements yet'}</BlancText>
      </View>
    );
  }
  const { movement, set } = current;
  const targets = sessionTargets(session, training.history, training.starts);
  const bodyweight = isBodyweight(set.exercise);
  const draft = suggestedDraft(current, training.targets, targets, bodyweight);
  const target = setTargetFor(set, movement.sets, targets);
  const range = repRange(movement);
  // Hold the figures' place until last time is read: a plan's range must not flash before a target.
  const ready = training.read.includes(movement.exerciseId);
  const reps = draft.reps || range || '';
  const count = movement.sets.length === 1 ? 'One set' : `First of ${movement.sets.length} sets`;
  const why = target
    ? target.why.kind === 'first_time' ? targetLine(target, { scale }) : `${count} · ${describeTarget(target, scale)}`
    : firstTimeHint(movement, targets, bodyweight) ?? (draft.reps ? `${count} · last time` : count);
  return (
    <View ref={place} style={{ alignItems: 'center' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={speak([label, `First, ${movement.name}`].join(', '))}
        accessibilityHint="Shows movement history"
        onPress={() => tap(() => openHistory(movement))}
        style={({ pressed }) => ({ minHeight: 44, gap: 9, opacity: pressed ? 0.6 : 1 })}>
        <BlancText weight="500" tone="ink" style={{ textAlign: 'center' }}>{label}</BlancText>
        <DisclosureTitle title={movement.name} />
      </Pressable>
      <Animated.View key={ready ? `${movement.exerciseId}:${draft.weight}:${reps}` : 'loading'} entering={appear}
        style={{ alignItems: 'center', minHeight: 60, marginTop: 20, marginBottom: 18, justifyContent: 'center' }}>
        {ready && reps ? (
          <View
            accessible
            accessibilityLabel={speak([draft.weight ? `${draft.weight} lb × ${reps} reps` : `${reps} reps`, why].join(', '))}
            style={[row, { gap: 10, flexWrap: 'wrap', justifyContent: 'center' }]}>
            {draft.weight ? (
              <>
                <Figure value={draft.weight} unit={bodyweight ? 'lb added' : 'lb'} />
                <BlancText variant="figure" size={22} tone="graphite" spoken={false}>×</BlancText>
              </>
            ) : null}
            <Figure value={reps} unit={reps === '1' ? 'rep' : 'reps'} />
          </View>
        ) : null}
      </Animated.View>
      {children}
      <Animated.View key={ready ? why : 'waiting'} entering={rowEnter} style={{ minHeight: 20, marginTop: 18 }}>
        {ready ? <BlancText variant="secondary" style={{ textAlign: 'center', color: c.graphite }}>{why}</BlancText> : null}
      </Animated.View>
    </View>
  );
}

function Figure({ value, unit }: { value: string; unit: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
      <BlancText variant="figure" spoken={false} style={editorial.figure(FIGURE)}>{value}</BlancText>
      <BlancText tone="graphite" weight="500" spoken={false} maxFontSizeMultiplier={1.5}>{unit}</BlancText>
    </View>
  );
}

/** The rest of the day: a sentence, or the movements it stands for. */
function Rest({ day, session, changed, open, setOpen }: {
  day: SplitDay;
  session: SessionModel;
  changed: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const large = useLargeText();
  const toggle = () => {
    setOpen(!open);
    // Closed, the page has nothing to scroll, which is what brings a collapsed tab bar back.
    if (open) useTabBarExpand.getState().expand();
  };
  return (
    <View>
      <View style={pageInset}>
        <Rule />
        <View style={[between, { minHeight: 60, paddingTop: open ? 6 : 16, alignItems: open ? 'center' : 'flex-start', gap: 14 }, large && { flexDirection: 'column', alignItems: 'flex-start', gap: 4 }]}>
          {open ? (
            <Animated.View key="count" entering={rowEnter} style={{ flexShrink: 1 }}>
              <BlancText variant="secondary" tone="graphite">{lineupLine(session)}</BlancText>
            </Animated.View>
          ) : (
            <Animated.View key="sentence" entering={rowEnter} style={{ flex: large ? undefined : 1 }}>
              <ThenSentence session={session} onPress={toggle} />
            </Animated.View>
          )}
          <View style={[row, { gap: 20 }]}>
            {open ? <TextAction label="Add" symbol="plus" onPress={() => addTo(day)} /> : null}
            <TextAction label={open ? 'Done' : 'Edit'} strong={open} onPress={toggle} style={{ marginTop: open || large ? 0 : -9, justifyContent: large ? 'flex-start' : 'flex-end' }} />
          </View>
        </View>
      </View>
      {open ? (
        <Animated.View entering={appear} exiting={blockExit}>
          <LineupList day={day} session={session} changed={changed} />
        </Animated.View>
      ) : null}
    </View>
  );
}

/** "Then Barbell Row, Lat Pulldown and Lateral Raise": the names read, the words between them recede. */
function ThenSentence({ session, onPress }: { session: SessionModel; onPress: () => void }) {
  const c = useBlanc();
  const large = useLargeText();
  const { then, skipped } = restOfDay(session);
  const names = (list: string[], color: string) => list.map((name, index) => (
    <Text key={`${name}:${index}`}>
      {joiner(index, list.length)}
      {/* A name keeps to one line unless it is too long for one. */}
      <Text style={{ color }}>{!large && name.length < 26 ? name.replace(/ /g, '\u00a0') : name}</Text>
    </Text>
  ));
  const spoken = [
    then.length ? `Then ${then.map((name, index) => joiner(index, then.length) + name).join('')}` : 'Nothing after it',
    skipped.length ? `Skipping ${skipped.map((name, index) => joiner(index, skipped.length) + name).join('')}` : null,
  ].filter(Boolean).join('. ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speak(spoken)}
      accessibilityHint="Shows every movement, to look over or change"
      onPress={() => tap(onPress)}
      style={({ pressed }) => ({ minHeight: 44, paddingBottom: 14, opacity: pressed ? 0.6 : 1 })}>
      <BlancText tone="graphite" size={18} spoken={false} lineBreakStrategyIOS="standard" style={{ lineHeight: 27, letterSpacing: -0.4 }}>
        {then.length ? 'Then ' : 'Nothing after it'}
        {names(then, c.ink)}
        {skipped.length ? '. Skipping ' : ''}
        {names(skipped, c.graphite)}
        {'.'}
      </BlancText>
    </Pressable>
  );
}

/** Every movement of the day, in order: tap one for its choices, hold to move it, swipe for the quick ones. */
function LineupList({ day, session, changed }: { day: SplitDay; session: SessionModel; changed: boolean }) {
  const c = useBlanc();
  const inset = useRunInset();
  const [chosen, setChosen] = useState<string | null>(null);
  // The movement under the finger: a pair lifts as one, but a hold on B opens B.
  const touched = useRef<string | null>(null);
  const touch = useCallback((id: string) => {
    touched.current = id;
  }, []);
  const active = session.movements.filter((movement) => !movement.skipped);
  const byId = new Map(session.movements.map((movement) => [movement.exerciseId, movement]));
  const blocks = movementBlocks(session.movements.map(({ exerciseId, name, superset }) => ({ id: exerciseId, name, supersetGroupId: superset?.groupId })));

  const move = (key: string, index: number, spoken?: string) => {
    const ids = moveMovementBlock(blocks, key, index);
    changeLineup(day, (items) => reordered(items, ids));
    announce(spoken);
  };
  const skip = (movement: Movement, on: boolean) => {
    haptics.select();
    setChosen(null);
    changeLineup(day, (items) => withSkip(items, movement.exerciseId, on));
    announce(on ? `Skipped ${movement.name}` : `${movement.name} is back`);
  };
  const remove = (movement: Movement) => {
    haptics.select();
    setChosen(null);
    changeLineup(day, (items) => withoutMovement(items, movement.exerciseId));
    announce(`Removed ${movement.name}`);
  };
  const switchBack = (movement: Movement) => {
    const planned = movement.substitutesFor;
    if (!planned) return;
    haptics.select();
    setChosen(null);
    changeLineup(day, (items) => withSwap(items, day, movement.exerciseId, { id: planned.exercise_id, name: planned.exercise_name ?? 'Movement' }));
    announce(`${planned.exercise_name ?? 'The planned movement'} is back`);
  };
  const swap = (movement: Movement) => {
    setChosen(null);
    router.push({ pathname: '/swap', params: { lineup: day.id, id: movement.exerciseId } });
  };

  const choices = (movement: Movement): SwipeAction[] => [
    ...(movement.skipped && !movement.added ? [{ label: 'Bring back', onPress: () => skip(movement, false) }] : []),
    { label: 'Swap', onPress: () => swap(movement) },
    ...(movement.substitutesFor ? [{ label: 'Switch back', onPress: () => switchBack(movement) }] : []),
    ...(movement.added
      ? [{ label: 'Remove', destructive: true, onPress: () => remove(movement) }]
      // One movement always stays: a workout needs something to start on.
      : !movement.skipped && active.length > 1 ? [{ label: 'Skip', onPress: () => skip(movement, true) }] : []),
  ];

  const movementRow = (movement: Movement, blockIndex: number, first: boolean, last: boolean) => (
    <View key={movement.exerciseId} onTouchStart={() => touch(movement.exerciseId)}>
      <RunRow
        name={movement.name}
        detail={movement.skipped ? 'Skipped for this workout' : movementPlan(movement)}
        mark={movement.skipped ? 'skipped' : movement.exerciseId === session.current?.movement.exerciseId ? 'lead' : 'ahead'}
        above={first ? null : 'ahead'}
        below={last ? null : 'ahead'}
        options={choices(movement)}
        open={[{ label: 'History', onPress: () => openHistory(movement) }]}
        opened={chosen === movement.exerciseId}
        actions={[
          ...(blockIndex > 0 ? [{ label: 'Move up', run: () => move(blocks[blockIndex][0], blockIndex - 1, `${movement.name} moved up`) }] : []),
          ...(blockIndex < blocks.length - 1 ? [{ label: 'Move down', run: () => move(blocks[blockIndex][0], blockIndex + 1, `${movement.name} moved down`) }] : []),
        ]}
        onPress={() => setChosen(chosen === movement.exerciseId ? null : movement.exerciseId)}
      />
    </View>
  );

  return (
    <View style={{ paddingBottom: 18 }}>
      <DragList
        rules={false}
        enabled
        onMove={(key, index) => move(key, index)}
        onHold={(key) => setChosen(heldMovement(blocks, key, touched.current))}
        items={blocks.map((block, blockIndex) => ({
          key: block[0],
          node: block.map((id, index) => {
            const movement = byId.get(id);
            return movement ? movementRow(movement, blockIndex, blockIndex === 0 && index === 0, blockIndex === blocks.length - 1 && index === block.length - 1) : null;
          }),
        }))}
      />
      <Animated.View layout={shift} style={[pageInset, { paddingLeft: inset }]}>
        <BlancText variant="footnote" style={{ color: c.graphite, marginTop: 6 }}>
          Hold to reorder. Changes are for this workout only.
        </BlancText>
        {changed ? (
          <TextAction label="Undo changes" style={{ alignSelf: 'flex-start' }} onPress={() => {
            setChosen(null);
            resetLineup(day.id);
            announce('Back to the day as planned');
          }} />
        ) : null}
      </Animated.View>
    </View>
  );
}

/** The session after today's: named quietly, its movements a tap away. */
export function NextDay({ day, when }: { day: SplitDay; when: string | null }) {
  const c = useBlanc();
  const [open, setOpen] = useState(false);
  const lineup = useLineup(day);
  if (!lineup) return null;
  const { session, changed } = lineup;
  const names = session.movements.filter((movement) => !movement.skipped).map((movement) => movement.name);
  const sentence = names.map((name, index) => joiner(index, names.length) + name).join('');
  return (
    <View>
      <View style={pageInset}>
        <Rule />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={speak([when ?? 'Next workout', day.day_name, sentence].join(', '))}
          onPress={() => tap(() => setOpen(!open))}
          style={({ pressed }) => [between, { paddingVertical: 22, gap: 14, opacity: pressed ? 0.6 : 1 }]}>
          <View style={{ flex: 1, gap: 5 }}>
            <BlancText variant="secondary" tone="graphite">{when ?? 'Next workout'}</BlancText>
            <BlancText variant="section" weight="500">{day.day_name}</BlancText>
            <BlancText tone="graphite" size={16} lineBreakStrategyIOS="standard" style={{ lineHeight: 23, letterSpacing: -0.22 }}>
              {open ? lineupLine(session) : sentence}
            </BlancText>
          </View>
          <SymbolView name={open ? 'chevron.down' : 'chevron.right'} size={13} tintColor={c.graphite} />
        </Pressable>
      </View>
      {open ? <Animated.View entering={appear} exiting={blockExit}><LineupList day={day} session={session} changed={changed} /></Animated.View> : null}
    </View>
  );
}

/** Where the plan itself lives, in one quiet line under the workout rather than as more rows of it. */
export function PlanLinks({ days, shown, planned, choose }: {
  days: SplitDay[];
  /** The day on the page. */
  shown: string | null;
  /** The day the schedule offers. */
  planned: string | null;
  choose: (dayId: string) => void;
}) {
  const large = useLargeText();
  return (
    <View style={[pageInset, large ? { gap: 4, marginTop: 24, alignItems: 'flex-start' } : [row, { justifyContent: 'center', gap: 26, minHeight: 52 }]]}>
      {days.length > 0 ? <OtherDays days={days} shown={shown} planned={planned} choose={choose} /> : null}
      <QuietLink label="Program" onPress={() => router.push('/train/program')} />
      <QuietLink label="Schedule" onPress={() => router.push('/schedule')} />
    </View>
  );
}

function QuietLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => tap(onPress)}
      style={({ pressed }) => ({ minHeight: 44, minWidth: 44, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
      <BlancText variant="secondary" tone="graphite" weight="500">{label}</BlancText>
    </Pressable>
  );
}

function OtherDays({ days, shown, planned, choose }: Parameters<typeof PlanLinks>[0]) {
  const c = useBlanc();
  const { fontScale } = useWindowDimensions();
  const name = (day: SplitDay) => (day.id === planned ? `${day.day_name} · planned` : day.day_name);
  // iOS's menu label keeps to one line and its own size, so large text lists the days on a page.
  if (useLargeText()) {
    return (
      <QuietLink label="Other days" onPress={() => presentChoices(
        { title: 'Other days', options: [...days.map(name), 'Cancel'], cancelButtonIndex: days.length },
        (index) => { if (days[index]) choose(days[index].id); },
      )} />
    );
  }
  return (
    <Host ignoreSafeArea="all" matchContents={{ horizontal: true }} style={{ height: 44 }}>
      <Menu label={
        <HStack spacing={5} modifiers={[frame({ height: 44 }), contentShape(shapes.rectangle())]}>
          <SwiftText modifiers={[font({ size: typeScale.secondary.fontSize * fontScale, weight: 'medium' }), foregroundStyle(c.graphite)]}>Other days</SwiftText>
          <Image systemName="chevron.up.chevron.down" color={c.upcoming} modifiers={[font({ size: 11, weight: 'semibold' }), accessibilityHidden(true)]} />
        </HStack>
      }>
        {days.map((day) => (
          <Toggle key={day.id} label={name(day)} isOn={day.id === shown} onIsOnChange={(on) => {
            if (!on) return;
            haptics.select();
            choose(day.id);
          }} />
        ))}
      </Menu>
    </Host>
  );
}
