import { Host, HStack, Image, Menu, Button, Text as SwiftText, Toggle } from '@expo/ui/swift-ui';
import { accessibilityHidden, contentShape, font, foregroundStyle, frame, lineLimit, shapes } from '@expo/ui/swift-ui/modifiers';
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { router, Stack, useFocusEffect } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { Alert, Pressable, useWindowDimensions, View } from 'react-native';

import { useAdaptiveSplitScheduling } from '@/hooks/useAdaptiveSplitScheduling';
import { saveAdaptiveSplitScheduling } from '@/lib/adaptiveSplitScheduling';
import { onAppVisible } from '@/lib/appVisibility';
import { createScheduleResolver } from '@/lib/planSchedule';
import { plural, quickStartLine } from '@/lib/programSummary';
import { dayLabel } from '@/lib/splitDraft';
import type { VolumeSuggestion } from '@/lib/volumeSuggestions';
import { formatSetCount } from '@/lib/muscleVolume';
import { useAppStore } from '@/stores/appStore';
import { useSplitEditStore } from '@/stores/splitEditStore';
import type { FlexDayTemplate, Split } from '@/types';
import { announce, useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { presentChoices } from '~/lib/choices';
import { haptics } from '~/lib/haptics';
import {
  deleteProgram, editProgram, liveWorkoutDayId, newProgram, promptDayName, refuseRemovingLiveDay, renameQuickStart, setActiveProgram, startQuickStart,
  useDeletingPrograms,
} from '~/lib/program';
import { comingUp, programStops, quickStartStops, type PlanRow, type PlanStop } from '~/lib/programDays';
import { editInPlace, returnToProgram, saveProgramEdits, useLeftoverEdits, useProgramInPlace } from '~/lib/programEdits';
import { useTodayPlan } from '~/lib/today';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { Headline, pageInset, tap } from './DailyPage';
import type { MenuAction } from './HoldMenu';
import { PlanPage, usePlanPlace } from './PlanPage';
import { ProgramChange } from './ProgramChange';
import type { RowActions } from './ProgramDay';
import { ProgramWeek, SmallBody } from './ProgramWeek';
import { TabScroll, tabBarCover } from './TabScroll';
import { UndoBar } from './UndoBar';

type Options = NonNullable<ComponentProps<typeof Stack.Screen>['options']>;
type HeaderItems = Extract<ReturnType<NonNullable<Exclude<Options, (...args: never[]) => unknown>['unstable_headerRightItems']>>[number], { type: 'menu' }>['menu']['items'];

const store = useSplitEditStore.getState;
const symbol = (name: string) => ({ type: 'sfSymbol' as const, name: name as 'ellipsis' });

/**
 * Program: its days as blocks of glass, one in front and the rest in a row
 * under it, then the week they add up to. A movement is changed where it
 * stands, and the change saves itself. In flexible mode the quick starts
 * stand in the days' places.
 */
export function ProgramDays() {
  const splits = useAppStore((state) => state.splits);
  const mode = useAppStore((state) => state.workoutMode);
  const deleting = useDeletingPrograms((state) => state.ids);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    const app = useAppStore.getState();
    void Promise.all([app.fetchSplits(), app.fetchWorkoutMode(), app.fetchCurrentWorkout(), app.fetchFlexTemplates()]);
    // An assistant may have changed one while the app was away.
    return onAppVisible(() => void app.fetchSplits());
  }, []);

  // A program just made is the one to look at.
  const ids = splits.map((split) => split.id).join();
  const [known, setKnown] = useState(ids);
  if (known !== ids) {
    const before = known.split(',').filter(Boolean), added = splits.filter((split) => !before.includes(split.id));
    setKnown(ids);
    if (before.length > 0 && added.length === 1) setPicked(added[0].id);
  }

  if (mode === 'flexible') return <QuickStarts />;
  const shown = splits.filter((split) => !deleting.has(split.id));
  const split = shown.find((each) => each.id === picked) ?? shown.find((each) => each.is_active) ?? shown[0] ?? null;
  if (!split) return <NoPrograms />;
  return <Program key={split.id} split={split} programs={shown} onPick={setPicked} />;
}

// ── A program ─────────────────────────────────────────────────

/** When each of its days comes next, and which of them is next. Only the active program is on the calendar. */
function useComing(split: Split): { next: number | null; when: Map<string, string>; live: string | null } {
  const todayKey = useCurrentDayKey();
  const plan = useTodayPlan();
  const live = useAppStore((state) => liveWorkoutDayId(state.currentWorkout));
  const { hero, upNext, aheadKnown, schedule, scheduleWorkouts, adaptiveSchedulingEnabled } = plan;
  return useMemo(() => {
    const running = split.days.findIndex((day) => day.id === live);
    const index = running >= 0 ? running : upNext ? split.days.findIndex((day) => day.id === upNext.id) : -1;
    const next = !split.is_active ? 0 : index >= 0 ? index : upNext === undefined && hero.kind !== 'resume' ? null : 0;
    if (!split.is_active || !schedule || !aheadKnown) return { next, when: new Map(), live };
    const done = hero.kind === 'done' || hero.kind === 'resume';
    const today = parseISO(todayKey);
    const first = done ? addDays(today, 1) : today;
    return { next, live, when: comingUp(split.days.length, createScheduleResolver(split.days, schedule, 0, scheduleWorkouts, adaptiveSchedulingEnabled), first, today) };
  }, [todayKey, split, live, hero.kind, upNext, aheadKnown, schedule, scheduleWorkouts, adaptiveSchedulingEnabled]);
}

function Program({ split, programs, onPick }: { split: Split; programs: Split[]; onPick: (id: string) => void }) {
  const c = useBlanc();
  const { program: edited, failed, refreshFailed } = useProgramInPlace(split);
  const program = edited!;
  const leftover = useLeftoverEdits(split, program);
  const undo = useSplitEditStore((state) => (state.live && state.draft?.id === split.id ? state.undo : null));
  const covered = tabBarCover(useWorkoutBarShown((state) => state.shown));
  const stops = useMemo(() => programStops(program), [program]);
  const { next, when, live } = useComing(split);
  const place = usePlanPlace(stops.length + 1, next);
  const { front, go } = place;
  const mode = useModeItems();
  const scheduling = useSchedulingItem();
  const [activating, setActivating] = useState(false);
  // The movement being changed, on the day in front.
  const [changing, setChanging] = useState<{ slot: number; key: string } | null>(null);
  useFocusEffect(useCallback(() => returnToProgram(split.id), [split.id]));
  useAnnounce(failed ? 'Couldn’t save your changes' : refreshFailed ? 'Saved. Couldn’t reload the program.' : null);
  useEffect(() => { if (failed) haptics.error(); }, [failed]);

  const stop = stops[front] ?? null, day = program.days[front] ?? null;
  const chosen = changing?.slot === front ? changing.key : null;
  const row = chosen && stop && day ? day.exercises.find((each) => each.id === stop.rows.find((other) => other.key === chosen)?.id) ?? null : null;
  const close = () => { if (chosen) haptics.tap(); setChanging(null); };

  // ── What can be done ──────────────────────────────────────────
  /** The picker and the reorder sheet work on the open edit. */
  const edit = () => {
    const draft = editInPlace(split);
    if (!draft) Alert.alert('Unsaved changes', leftover
      ? 'Tap Unsaved changes to save or discard them before editing.'
      : 'Finish saving your other program first.');
    return draft;
  };
  const openOn = (href: Parameters<typeof router.push>[0]) => {
    if (!edit()) return;
    useSplitEditStore.setState({ child: 'route' });
    router.push(href);
  };
  const add = (dayId: string) => openOn({ pathname: '/swap', params: { program: 'add', day: dayId } });
  const removeRow = (dayId: string, id: string) => {
    const current = edit();
    if (!current) return;
    current.removeExercise(dayId, id);
    haptics.success();
    setChanging(null);
  };
  const actionsOf = ({ id: dayId, rows }: PlanStop, { id, key, name, partner }: PlanRow): RowActions => {
    const blocks = rows.filter((each, index) => !(each.partner && rows[index - 1]?.partner === each.name));
    const mine = blocks.findIndex((each) => each.key === key || each.partner === name), pair = partner !== null;
    const shift = (direction: -1 | 1) => {
      haptics.select();
      const current = edit();
      if (!current) return;
      current.reorderExercise(dayId, id, direction);
      announce(`${pair ? 'Superset' : name} moved ${direction < 0 ? 'earlier' : 'later'}`);
    };
    const change = () => {
      if (chosen === key) return close();
      haptics.tap();
      setChanging({ slot: front, key });
      announce(`${name}, sets and reps`);
    };
    return {
      press: change,
      hint: 'Changes its sets and reps',
      menu: [
        { title: 'Sets and reps', symbol: 'slider.horizontal.3', run: change },
        { title: 'Swap', symbol: 'arrow.left.arrow.right', run: () => openOn({ pathname: '/swap', params: { program: 'swap', day: dayId, id } }) },
        pair
          ? { title: 'Unlink superset', symbol: 'link.badge.minus', run: () => { haptics.select(); edit()?.clearExerciseSuperset(dayId, id); } }
          : { title: 'Add superset', symbol: 'link', run: () => openOn({ pathname: '/swap', params: { program: 'superset', day: dayId, id } }) },
        {
          title: '',
          inline: true,
          children: [
            { title: pair ? 'Move superset earlier' : 'Move earlier', symbol: 'arrow.up', disabled: mine <= 0, run: () => shift(-1) },
            { title: pair ? 'Move superset later' : 'Move later', symbol: 'arrow.down', disabled: mine >= blocks.length - 1, run: () => shift(1) },
          ],
        },
        { title: 'Remove', symbol: 'trash', destructive: true, run: () => removeRow(dayId, id) },
      ],
    };
  };

  /** What a day can do, for its hold menu and the page's own. */
  const dayMenu = (dayId: string, slot: number): MenuAction[] => {
    const at = program.days.findIndex((each) => each.id === dayId), each = program.days[at];
    if (!each) return [];
    const label = dayLabel(each, at);
    const shift = (direction: -1 | 1) => {
      haptics.select();
      const current = edit();
      if (!current) return;
      current.reorderDays(dayId, direction);
      if (slot === front) go(slot + direction);
      announce(`${label} moved ${direction < 0 ? 'earlier' : 'later'}`);
    };
    return [
      { title: 'Rename day', symbol: 'pencil', run: () => { if (edit()) promptDayName(dayId, each.day_name, at); } },
      { title: 'Add movements', symbol: 'plus', run: () => add(dayId) },
      { title: 'Reorder movements', symbol: 'arrow.up.arrow.down', disabled: each.exercises.length < 2, run: () => openOn({ pathname: '/program-reorder', params: { day: dayId } }) },
      { title: 'Move day earlier', symbol: 'arrow.left', disabled: at === 0, run: () => shift(-1) },
      { title: 'Move day later', symbol: 'arrow.right', disabled: at === program.days.length - 1, run: () => shift(1) },
      {
        title: 'Remove day',
        symbol: 'trash',
        destructive: true,
        disabled: program.days.length < 2 || dayId === live,
        run: () => {
          if (refuseRemovingLiveDay(dayId, label)) return;
          const current = edit();
          if (!current) return;
          current.removeDay(dayId);
          haptics.success();
        },
      },
    ];
  };
  const addDay = () => {
    const current = edit();
    if (!current) return;
    current.addDay('');
    haptics.success();
    go(program.days.length);
    announce(`Day ${program.days.length + 1} added`);
  };
  const fix = (suggestion: VolumeSuggestion) => {
    const current = edit();
    if (!current) return;
    current.applyVolumeSuggestion(suggestion);
    haptics.success();
    announce(`${suggestion.title}. ${suggestion.label} now ${formatSetCount(suggestion.setsAfter)} sets a week.`);
  };
  /** Another screen reads the program as it is saved. */
  const saved = async (then: () => void) => {
    if (await saveProgramEdits()) then();
    else if (store().undo) Alert.alert('Removal pending', 'Undo the removal or wait for it to save.');
  };
  const activate = async () => {
    if (activating) return;
    setActivating(true);
    const prompted = await setActiveProgram(split);
    setActivating(false);
    if (!prompted && useAppStore.getState().splits.some((each) => each.id === split.id && each.is_active)) announce(`${split.name} is active`);
  };

  const items: HeaderItems = [
    ...(stop && day ? [{ type: 'submenu' as const, label: stop.name, icon: symbol('square.stack.3d.up'), items: headerItems(dayMenu(day.id, front)) }] : []),
    { type: 'action', label: 'Add a day', icon: symbol('plus.square.on.square'), onPress: () => { haptics.tap(); addDay(); } },
    {
      type: 'submenu', label: '', inline: true, items: [
        // The program itself: its name, what it is for, and all its days in one list.
        { type: 'action', label: 'Edit program', icon: symbol('pencil'), onPress: () => { haptics.tap(); void saved(() => {
          const current = useAppStore.getState().splits.find((each) => each.id === split.id);
          if (current) editProgram(current);
        }); } },
        ...(split.is_active
          ? [{ type: 'action' as const, label: 'Schedule', icon: symbol('calendar'), onPress: () => { haptics.tap(); void saved(() => router.push('/schedule')); } }]
          : [{ type: 'action' as const, label: 'Set active', icon: symbol('checkmark.circle'), disabled: activating, onPress: () => { haptics.tap(); void saved(activate); } }]),
      ],
    },
    // Two choices, each with its own tick: a group of one choice would show only the first.
    { type: 'submenu', label: '', inline: true, multiselectable: true, items: [scheduling, mode] },
    { type: 'action', label: 'Delete program', icon: symbol('trash'), destructive: true, onPress: () => { haptics.tap(); void deleteProgram(split).then((deleted) => { if (deleted) announce(`${split.name} deleted`); }); } },
  ];

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: 'Program',
          headerLargeTitleEnabled: false,
          // iOS 26 lets a swipe anywhere go back, which a flick to the day before would. The edge still does.
          fullScreenGestureEnabled: false,
          headerTitle: () => <ProgramTitle split={split} name={program.name} programs={programs} onPick={(id) => void saved(() => onPick(id))} onNew={() => void saved(newProgram)} />,
          unstable_headerRightItems: () => (row
            ? [{ type: 'button', label: 'Done', icon: symbol('checkmark'), onPress: close }]
            : [{ type: 'menu', label: 'Program options', icon: symbol('ellipsis'), menu: { multiselectable: true, items } }]),
        }}
      />
      <PlanPage
        scene={split.id}
        stops={stops}
        place={place}
        week={{
          line: [plural(stops.length, 'day'), plural(stops.reduce((sum, each) => sum + each.sets, 0), 'set')].join(' · '),
          small: (height, active) => <SmallBody program={program} height={height} active={active} />,
          body: (at) => <WeekBody {...at} program={program} onFix={fix} />,
          link: <Quiet label="All muscles" onPress={() => void saved(() => router.push({ pathname: '/train/program-muscles', params: { id: split.id } }))} />,
        }}
        whenOf={(each) => (each.id === live ? 'In progress' : when.get(each.id) ?? null)}
        note={failed || refreshFailed ? (
          <Pressable accessibilityRole="button" hitSlop={10} onPress={() => tap(() => void saveProgramEdits())}>
            <BlancText variant="secondary" style={{ color: c.live }}>{refreshFailed ? 'Couldn’t reload. Tap to refresh.' : 'Couldn’t save. Tap to try again.'}</BlancText>
          </Pressable>
        ) : leftover ? (
          <Leftover savedAt={leftover.savedAt} changedSince={leftover.changedSince} onSave={leftover.save} onDiscard={leftover.discard} />
        ) : null}
        aside={split.is_active ? null : <Capsule title="Set active" size="small" variant="quiet" busy={activating} accessibilityLabel={`Set ${split.name} active`} onPress={() => void saved(activate)} />}
        actionsOf={actionsOf}
        menuOf={(each, slot) => dayMenu(each.id, slot)}
        under={(each) => <Quiet label={each.rows.length > 0 ? 'Add a movement' : 'Add movements'} plus onPress={() => add(each.id)} />}
        chosen={row ? chosen : null}
        panel={row && day && stop ? (
          <ProgramChange
            key={chosen}
            row={row}
            paired={Boolean(stop.rows.find((each) => each.key === chosen)?.partner)}
            onChange={(targets) => edit()?.updateExerciseTargets(day.id, row.id, targets)}
            onSwap={() => {
              setChanging(null);
              openOn({ pathname: '/swap', params: { program: 'swap', day: day.id, id: row.id } });
            }}
            onPair={() => {
              if (row.superset_group_id) edit()?.clearExerciseSuperset(day.id, row.id);
              else openOn({ pathname: '/swap', params: { program: 'superset', day: day.id, id: row.id } });
            }}
            onRemove={() => removeRow(day.id, row.id)}
          />
        ) : null}
        onClose={close}
        onRefresh={async () => { await useAppStore.getState().fetchSplits({ force: true }).catch(() => {}); }}
      />
      <UndoBar label={undo?.label ?? null} bottom={covered + 10} onUndo={() => store().undoRemoval()} />
    </View>
  );
}

function WeekBody(props: Omit<ComponentProps<typeof ProgramWeek>, 'width'>) {
  const { width } = useWindowDimensions();
  return <ProgramWeek {...props} width={width} />;
}

function Quiet({ label, plus, onPress }: { label: string; plus?: boolean; onPress: () => void }) {
  const c = useBlanc();
  const { fontScale } = useWindowDimensions(), size = Math.min(2, Math.max(1, fontScale));
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => tap(onPress)} style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, opacity: pressed ? 0.5 : 1 })}>
      {plus ? <SymbolView name="plus" size={12 * size} weight="medium" tintColor={c.graphite} /> : null}
      <BlancText variant="secondary" tone="graphite">{label}</BlancText>
      {plus ? null : <SymbolView name="chevron.right" size={10 * size} weight="semibold" tintColor={c.upcoming} />}
    </Pressable>
  );
}

/** Changes that never reached the account, from before the app was closed. */
function Leftover({ savedAt, changedSince, onSave, onDiscard }: { savedAt: number; changedSince: boolean; onSave: () => void; onDiscard: () => void }) {
  const todayKey = useCurrentDayKey();
  const ago = differenceInCalendarDays(parseISO(todayKey), savedAt);
  const when = ago === 0 ? format(savedAt, 'h:mm a') : ago === 1 ? 'yesterday' : format(savedAt, 'MMM d');
  const ask = () => presentChoices(
    {
      title: `Changes from ${when} weren’t saved`,
      message: changedSince ? 'The program has changed since. Saving these replaces that.' : undefined,
      options: ['Save them', 'Discard them', 'Cancel'],
      destructiveButtonIndex: 1,
      cancelButtonIndex: 2,
    },
    (index) => {
      if (index === 0) onSave();
      if (index === 1) onDiscard();
    },
  );
  return (
    <Pressable accessibilityRole="button" hitSlop={10} onPress={() => tap(ask)}>
      <BlancText variant="secondary" weight="500">{`Unsaved changes from ${when}`}</BlancText>
    </Pressable>
  );
}

/** The program's name in the bar. A tap offers the others, and a new one. */
function ProgramTitle({ split, name, programs, onPick, onNew }: { split: Split; name: string; programs: Split[]; onPick: (id: string) => void; onNew: () => void }) {
  const c = useBlanc();
  const label = (each: Split) => (each.is_active ? `${each.name} · active` : each.name);
  const pick = (id: string) => { haptics.select(); onPick(id); };
  // iOS's menu label keeps to one line and its own size, so large text asks in a sheet.
  if (useLargeText()) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${name}, change program`} style={{ minHeight: 44, maxWidth: 190, justifyContent: 'center' }} onPress={() => tap(() => presentChoices(
        { title: 'Programs', options: [...programs.map(label), 'New program', 'Cancel'], cancelButtonIndex: programs.length + 1 },
        (index) => {
          if (programs[index]) pick(programs[index].id);
          else if (index === programs.length) onNew();
        },
      ))}>
        <BlancText weight="600" numberOfLines={1} maxFontSizeMultiplier={1.4}>{name}</BlancText>
      </Pressable>
    );
  }
  return (
    // The bar needs its size before the menu has one: the same words, unseen, give it.
    <View style={{ height: 44, maxWidth: 220, justifyContent: 'center' }}>
      <BlancText weight="600" allowFontScaling={false} numberOfLines={1} spoken={false} accessibilityElementsHidden style={{ opacity: 0, paddingHorizontal: 14 }}>{name}</BlancText>
      <Host ignoreSafeArea="all" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
        <Menu label={
          <HStack spacing={5} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), contentShape(shapes.rectangle())]}>
            <SwiftText modifiers={[font({ size: 17, weight: 'semibold' }), foregroundStyle(c.ink), lineLimit(1)]}>{name}</SwiftText>
            <Image systemName="chevron.down" color={c.graphite} modifiers={[font({ size: 10, weight: 'bold' }), accessibilityHidden(true)]} />
          </HStack>
        }>
          {programs.map((each) => (
            <Toggle key={each.id} isOn={each.id === split.id} onIsOnChange={(on) => { if (on) pick(each.id); }}>
              <SwiftText>{each.name}</SwiftText>
              {each.is_active ? <SwiftText>Active</SwiftText> : null}
            </Toggle>
          ))}
          <Button label="New program" systemImage="plus" onPress={() => { haptics.tap(); onNew(); }} />
        </Menu>
      </Host>
    </View>
  );
}

// ── The page's menu ───────────────────────────────────────────

/** A hold menu's choices as the bar's menu lists them. */
const headerItems = (actions: MenuAction[]): HeaderItems => actions.map(({ title, symbol: name, run, disabled, destructive }) => ({
  type: 'action', label: title, disabled, destructive, ...(name ? { icon: symbol(name) } : {}), onPress: () => run?.(),
}));

/** How Train works. It keeps still while a workout is on. */
function useModeItems(): HeaderItems[number] {
  const mode = useAppStore((state) => state.workoutMode);
  const live = useAppStore((state) => Boolean(state.currentWorkout && !state.currentWorkout.completed));
  const change = (to: 'split' | 'flexible') => {
    if (to === mode) return;
    haptics.select();
    void saveProgramEdits()
      .then(async (saved) => {
        if (!saved) {
          if (useSplitEditStore.getState().undo) Alert.alert('Removal pending', 'Undo the removal or wait for it to save.');
          return;
        }
        const result = await useAppStore.getState().setWorkoutMode(to);
        if (!result.ok) Alert.alert('Mode not changed', result.reason ?? 'Try again.');
        else if (to === 'flexible') void useAppStore.getState().fetchFlexTemplates();
      });
  };
  return {
    type: 'submenu',
    label: live ? 'Training mode (after this workout)' : 'Training mode',
    icon: symbol('arrow.triangle.branch'),
    items: [
      { type: 'action', label: 'Program days', description: 'The days of a program, in order', state: mode === 'flexible' ? 'off' : 'on', disabled: live, onPress: () => change('split') },
      { type: 'action', label: 'Flexible', description: 'Build each session as you go', state: mode === 'flexible' ? 'on' : 'off', disabled: live, onPress: () => change('flexible') },
    ],
  };
}

function useSchedulingItem(): HeaderItems[number] {
  const enabled = useAdaptiveSplitScheduling();
  const toggle = () => {
    haptics.select();
    void saveAdaptiveSplitScheduling(!enabled).then(
      () => announce(`Adaptive schedule ${enabled ? 'off' : 'on'}`),
      () => {
        haptics.error();
        Alert.alert('Not changed', 'Couldn’t save this setting. Your previous choice is still active.');
      },
    );
  };
  return {
    type: 'action',
    // Adaptive scheduling, in as many words as a menu has room for.
    label: 'Adaptive schedule',
    description: enabled ? 'Days follow what you complete' : 'Days follow your saved schedule',
    icon: symbol('calendar.badge.clock'),
    state: enabled ? 'on' : 'off',
    onPress: toggle,
  };
}

// ── Nothing yet, and flexible ─────────────────────────────────

function Plain({ bar, title, line, action, items }: { bar: string; title: string; line: string; action?: { title: string; run: () => void }; items: HeaderItems }) {
  return (
    <>
      <Stack.Screen
        options={{
          title: bar,
          // In place of the program's name, which stays in the bar until something else is put there.
          headerTitle: bar,
          headerLargeTitleEnabled: false,
          fullScreenGestureEnabled: undefined,
          unstable_headerRightItems: () => [{ type: 'menu', label: 'Program options', icon: symbol('ellipsis'), menu: { multiselectable: true, items } }],
        }}
      />
      <TabScroll>
        <View style={[pageInset, { marginTop: 90, gap: 8, alignItems: 'center' }]}>
          <Headline center>{title}</Headline>
          <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', maxWidth: 290 }}>{line}</BlancText>
          {action ? <Capsule title={action.title} size="large" style={{ alignSelf: 'center', marginTop: 18 }} onPress={action.run} /> : null}
        </View>
      </TabScroll>
    </>
  );
}

function NoPrograms() {
  return <Plain bar="Program" title="Build your first program" line="Answer five questions, or start blank." action={{ title: 'Create program', run: newProgram }} items={[useModeItems()]} />;
}

/** Flexible: the sessions kept to start again stand where the days would. */
function QuickStarts() {
  const templates = useAppStore((state) => state.flexTemplates);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState<string | null>(null);
  const shown = useMemo(() => templates.filter((template) => !leaving.has(template.id)), [templates, leaving]);
  const stops = useMemo(() => quickStartStops(shown), [shown]);
  const place = usePlanPlace(stops.length, 0);
  const mode = useModeItems();
  if (stops.length === 0) return <Plain bar="Quick starts" title="No quick starts yet" line="Finish a flexible session and keep it as a quick start." items={[mode]} />;

  const start = async (template: FlexDayTemplate) => {
    if (starting) return;
    setStarting(template.id);
    await startQuickStart(template);
    setStarting(null);
  };
  // It folds away at once, and comes back if the delete did not take.
  const remove = async (template: FlexDayTemplate) => {
    setLeaving((current) => new Set(current).add(template.id));
    await useAppStore.getState().deleteFlexTemplate(template.id);
    const still = useAppStore.getState().flexTemplates.some((each) => each.id === template.id);
    if (still) {
      haptics.error();
      Alert.alert('Not deleted', 'Check your connection and try again.');
    } else {
      haptics.success();
      announce(`${template.label} deleted`);
    }
    setLeaving((current) => new Set([...current].filter((id) => id !== template.id)));
  };
  const menuOf = (id: string): MenuAction[] => {
    const template = shown.find((each) => each.id === id);
    return template ? [
      { title: 'Start', symbol: 'play', run: () => void start(template) },
      { title: 'Rename', symbol: 'pencil', run: () => renameQuickStart(template) },
      { title: 'Delete', symbol: 'trash', destructive: true, run: () => void remove(template) },
    ] : [];
  };
  const front = stops[place.front];
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: 'Quick starts',
          headerTitle: 'Quick starts',
          headerLargeTitleEnabled: false,
          fullScreenGestureEnabled: false,
          unstable_headerRightItems: () => [{
            type: 'menu', label: 'Quick start options', icon: symbol('ellipsis'),
            menu: { multiselectable: true, items: [{ type: 'submenu', label: front.name, inline: true, items: headerItems(menuOf(front.id)) }, mode] },
          }],
        }}
      />
      <PlanPage
        scene="quick-starts"
        stops={stops}
        place={place}
        week={null}
        whenOf={() => null}
        note={null}
        aside={null}
        actionsOf={null}
        menuOf={(stop) => menuOf(stop.id)}
        under={(stop) => {
          const template = shown.find((each) => each.id === stop.id);
          return template ? <Capsule title="Start" tone="effort" busy={starting === template.id} disabled={starting !== null} accessibilityLabel={`Start ${template.label}, ${quickStartLine(template)}`} style={{ alignSelf: 'flex-start' }} onPress={() => void start(template)} /> : null;
        }}
        chosen={null}
        panel={null}
        onClose={() => {}}
        onRefresh={async () => { await useAppStore.getState().fetchFlexTemplates({ force: true }).catch(() => {}); }}
      />
    </View>
  );
}
