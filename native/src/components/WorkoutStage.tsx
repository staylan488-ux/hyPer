import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Keyboard, Pressable, View, type ScrollView } from 'react-native';
import Animated, {
  Easing, FadeIn, FadeOut, makeMutable, ReduceMotion, useAnimatedStyle, useSharedValue, withDelay, withTiming,
  type EntryAnimationsValues, type ExitAnimationsValues, type SharedValue,
} from 'react-native-reanimated';

import { reduceMotionValue, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { GLASS_HEIGHT } from '~/lib/pourModel';
import type { SessionModel } from '~/lib/session';
import { afterLoggedSet } from '~/lib/sessionModel';
import { useTabBarExpand } from '~/lib/workoutBar';
import { effortSpoken, RIR_CHOICES, rirToRpe, RPE_CHOICES, type EffortScale } from '~/lib/setEntry';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { between, DisclosureTitle, Headline, MainAction, pageInset, pageTop, row, Rule, tap, TextAction, usePageHeight } from './DailyPage';
import { formatSet } from '~/lib/format';
import { tabBarCover, TabScroll } from './TabScroll';
import { Tally } from './Tally';
import { useKeyboardFrame } from './useKeyboardFrame';
import { WorkoutGlass } from './WorkoutGlass';
import type { SetField } from './WorkoutNumbers';

// Rest's compact preview is low on the page. The next movement rises out
// of it. The saved set contracts into the mouth of the glass, where it pours in.
function fromPreview(values: EntryAnimationsValues) {
  'worklet';
  const reduced = reduceMotionValue.get();
  const curve = { duration: 415, easing: Easing.inOut(Easing.cubic) };
  const y = reduced ? 0 : Math.max(0, values.windowHeight * 0.79 - values.targetGlobalOriginY - values.targetHeight / 2);
  return {
    initialValues: { opacity: 0, transform: [{ translateY: y }, { scale: reduced ? 1 : 0.56 }] },
    animations: {
      opacity: withDelay(reduced ? 0 : 30, withTiming(1, { duration: 125, reduceMotion: ReduceMotion.Never })),
      transform: [{ translateY: withTiming(0, curve) }, { scale: withTiming(1, curve) }],
    },
  };
}

/** How far below the header Start left the first lift, for the working set to take it from there. */
export const liftAtStart = makeMutable<number | null>(null);

// The same lift is on the page before the workout, so it moves the little way
// to its place instead of arriving. Opened any other way, it fades in.
function fromStart(values: EntryAnimationsValues) {
  'worklet';
  const from = liftAtStart.get();
  liftAtStart.set(null);
  const carried = from !== null && !reduceMotionValue.get();
  return {
    initialValues: { opacity: carried ? 1 : 0, transform: [{ translateY: carried ? from - values.targetOriginY : 0 }] },
    animations: {
      opacity: withTiming(1, { duration: 180, reduceMotion: ReduceMotion.Never }),
      transform: [{ translateY: withTiming(0, { duration: 300, easing: Easing.inOut(Easing.cubic) }) }],
    },
  };
}

function toGlass(values: ExitAnimationsValues) {
  'worklet';
  const reduced = reduceMotionValue.get();
  const curve = { duration: 310, easing: Easing.inOut(Easing.cubic) };
  const y = reduced ? 0 : Math.min(0, values.windowHeight * 0.2 - values.currentGlobalOriginY - values.currentHeight / 2);
  return {
    initialValues: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
    animations: {
      opacity: withDelay(reduced ? 0 : 110, withTiming(0, { duration: 170, reduceMotion: ReduceMotion.Never })),
      transform: [{ translateY: withTiming(y, curve) }, { scale: withTiming(reduced ? 1 : 0.3, curve) }],
    },
  };
}

/** The working set's page at its tallest: the controls stay near the set on a tall phone. */
export const WORKING_HEIGHT = 640;
const TOOL_HEIGHT = 52;
const PadProgress = createContext<SharedValue<number> | null>(null);

export function WorkoutStage({ session, unsaved, header, list, resting, editing, showList, magic, next, cancel, children }: {
  session: SessionModel;
  /** Logged sets whose save is slow or failed, by id. */
  unsaved: Readonly<Record<string, { failed: boolean } | undefined>>;
  header: ReactNode;
  list: boolean;
  resting: boolean;
  editing: SetField | null;
  showList: () => void;
  magic: () => void;
  next: () => void;
  cancel: () => void;
  children: ReactNode;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const available = usePageHeight() - 12;
  const cover = tabBarCover(false);
  const { height, progress } = useKeyboardFrame();
  const [lastField, setLastField] = useState<SetField | null>(null);
  if (editing && lastField !== editing) setLastField(editing);
  useEffect(() => {
    const hidden = Keyboard.addListener('keyboardDidHide', () => setLastField(null));
    return () => hidden.remove();
  }, []);
  // Use the keyboard's actual frame, including a cancelled interactive
  // dismissal. No guessed keyboard height or second scroll after it lands.
  // Keep the last set and the workout controls near the editor on tall
  // phones. Rest still hands off from the preview at the foot of the screen.
  const working = !list && !resting && !!session.current;
  const room = working && !large ? Math.min(available, WORKING_HEIGHT) : available;
  const stage = useAnimatedStyle(() => ({
    minHeight: room + (large ? 0 : Math.min(0, -height.get() + (cover - TOOL_HEIGHT + available - room) * progress.get())),
  }));
  const foot = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(1, progress.get() * 3),
    maxHeight: progress.get() ? (large ? 360 : 152) * (1 - progress.get()) : null,
  }));
  const tools = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: -height.get() }],
  }));
  const active = session.current;
  const previous = session.sets.reduce<(typeof session.sets)[number] | null>((latest, set) =>
    set.completed && (!latest || (set.completed_at ?? '') >= (latest.completed_at ?? '')) ? set : latest, null);
  const previousSaving = previous !== null && unsaved[previous.id]?.failed === false;
  const previousName = previous && previous.exercise_id !== active?.movement.exerciseId
    ? session.movements.find((movement) => movement.exerciseId === previous.exercise_id)?.name : null;
  // Reuse the actual logging order, including supersets and skips. A
  // change of station is useful here, another set of the same lift isn't.
  const nextId = working && active && !active.blocked
    ? afterLoggedSet(session, active.set, session.sets).nextExerciseId
    : null;
  const nextName = nextId && nextId !== active?.movement.exerciseId
    ? session.movements.find((movement) => movement.exerciseId === nextId)?.name
    : null;
  const page = list ? 'movements' : resting ? 'rest' : active?.set.id ?? 'finish';
  const last = useRef(page);
  const dragged = useRef(false);
  // Larger text can put the current action a full screen below its title.
  // The next movement and the timer both start at the heading, never at
  // the previous screen's scroll position. Pausing and adjusting stay in place.
  useLayoutEffect(() => {
    if (last.current === page) return;
    last.current = page;
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (dragged.current) {
      dragged.current = false;
      useTabBarExpand.getState().expand();
    }
  }, [page]);

  return (
    <>
      {/* Keep the way back and remaining rest in reach on a long list. */}
      {list ? <View style={{ paddingTop: pageTop }}>{header}</View> : null}
      {/* Only the list scrolls below a fixed header. Sharing its scroll
          view moves outgoing rows by the header height while they fade. */}
      <TabScroll
        key={list ? 'movements' : 'workout'}
        ref={scroll}
        masthead
        style={list ? { marginTop: 0 } : undefined}
        restoreTabsOnExit
        onScrollBeginDrag={() => { dragged.current = true; }}
        onMagicTap={list ? undefined : magic}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets={large}
        scrollToOverflowEnabled>
        <Animated.View style={list ? undefined : stage}>
          {list ? null : header}
          <PadProgress value={progress}>{children}</PadProgress>
          {!list && !resting ? (
            <Animated.View
              entering={FadeIn.delay(185).duration(150)}
              exiting={FadeOut.duration(110)}>
              <Animated.View
                pointerEvents={editing ? 'none' : 'auto'}
                accessibilityElementsHidden={!!editing}
                style={[pageInset, foot, { overflow: 'hidden' }]}>
                {active && previous ? (
                  <>
                    <Rule />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={'Edit last set, ' + (previousName ?? active.movement.name) + ', ' + formatSet(previous.weight, previous.reps) + (previousSaving ? ', still saving' : '')}
                      onPress={() => tap(() => router.push({ pathname: '/movement', params: { id: previous.exercise_id, edit: previous.id } }))}
                      style={({ pressed }) => [between, { minHeight: 60, opacity: pressed ? 0.6 : 1 }, large && { flexWrap: 'wrap' }]}>
                      <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>{previousName ?? 'Last set'}</BlancText>
                      <View style={[row, { flexShrink: 1 }]}>
                        {previousSaving
                          ? <BlancText variant="secondary" tone="graphite">Saving</BlancText>
                          : <SymbolView name="checkmark" size={14} tintColor={c.graphite} />}
                        <BlancText variant="secondary" style={{ flexShrink: 1 }}>{formatSet(previous.weight, previous.reps)}</BlancText>
                        <SymbolView name="chevron.right" size={12} tintColor={c.graphite} />
                      </View>
                    </Pressable>
                  </>
                ) : null}
                <Rule />
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint="Shows all movements"
                  accessibilityLabel={['Workout', nextName && 'Next, ' + nextName, session.sets.length > 0 && session.doneCount + ' of ' + session.sets.length + ' sets done'].filter(Boolean).join(', ')}
                  onPress={() => tap(showList)}
                  style={({ pressed }) => [between, { minHeight: 80, paddingVertical: 12, opacity: pressed ? 0.6 : 1 }, large && { flexWrap: 'wrap' }]}>
                  <View style={[{ gap: 5 }, !large && { flex: 1 }]}>
                    <View style={row}>
                      <SymbolView name="list.bullet" size={15} tintColor={c.ink} />
                      <BlancText weight="500">Workout</BlancText>
                    </View>
                    {nextName ? <BlancText variant="secondary" tone="graphite">Next · {nextName}</BlancText> : null}
                  </View>
                  {session.sets.length ? (
                    <Tally
                      marks={session.sets.map((set) => set.completed)}
                      current={active?.index ?? null}
                      height={18}
                      style={{ flexShrink: 1 }}
                      accessibilityLabel={session.doneCount + ' of ' + session.sets.length + ' sets done'}
                    />
                  ) : null}
                </Pressable>
              </Animated.View>
            </Animated.View>
          ) : null}
        </Animated.View>
      </TabScroll>
      {lastField && !list && !resting ? (
        <Animated.View
          pointerEvents={editing ? 'auto' : 'none'}
          accessibilityElementsHidden={!editing}
          style={[tools, between, { position: 'absolute', left: 0, right: 0, bottom: 0, minHeight: TOOL_HEIGHT, paddingHorizontal: 16, backgroundColor: c.ground, borderTopWidth: 1, borderTopColor: c.track }]}>
          <TextAction label="Cancel" symbol={large ? 'xmark' : undefined} iconOnly={large} onPress={cancel} />
          {!large ? (
            <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, alignItems: 'center' }}>
              <BlancText variant="secondary" tone="graphite">{lastField === 'weight' ? 'Weight · lb' : 'Reps'}</BlancText>
            </View>
          ) : null}
          <View style={[row, { gap: large ? 26 : 16 }]}>
            {lastField === 'weight' ? <TextAction label="Next" onPress={next} strong /> : null}
            <TextAction label="Done" onPress={Keyboard.dismiss} strong />
          </View>
        </Animated.View>
      ) : null}
    </>
  );
}

export function WorkingSet({ first, name, line, spoken, open, numbers, cue, extras, message, saving, failed, ready, log, editing }: {
  /** Nothing is logged yet: the lift is already on the page Start was on, so it stays put. */
  first?: boolean;
  name: string;
  line: string;
  spoken: string;
  open: () => void;
  numbers: ReactNode;
  cue: ReactNode;
  extras: ReactNode;
  message: ReactNode;
  saving: boolean;
  failed: boolean;
  ready: boolean;
  log: () => void;
  editing: boolean;
}) {
  const progress = useContext(PadProgress);
  const detailsHeight = useSharedValue(120);
  const details = useAnimatedStyle(() => {
    const p = progress?.get() ?? 0;
    return {
      opacity: 1 - Math.min(1, p * 2.5),
      // Clear the native size limit when the keyboard closes. Leaving the
      // last frame's limit in place clips the taller inline effort picker.
      maxHeight: p > 0 ? detailsHeight.get() * (1 - p) : null,
    };
  });
  const gap = useAnimatedStyle(() => ({ height: 20 - 12 * (progress?.get() ?? 0) }));

  return (
    <View collapsable={false} style={[pageInset, { flexGrow: 1, gap: 12 }]}>
      <View collapsable={false} style={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 8 }}>
        <Animated.View entering={first ? fromStart : fromPreview} exiting={toGlass}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={spoken}
            accessibilityHint="Opens sets, note and swap"
            onPress={() => tap(open)}
            style={({ pressed }) => ({ minHeight: 44, gap: 9, opacity: pressed ? 0.6 : 1 })}>
            <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>{line}</BlancText>
            <DisclosureTitle title={name} />
          </Pressable>
          <Animated.View style={gap} />
          {numbers}
        </Animated.View>
        <Animated.View
          pointerEvents={editing ? 'none' : 'auto'}
          accessibilityElementsHidden={editing}
          style={[details, { overflow: 'hidden' }]}>
          <Animated.View
            entering={FadeIn.delay(215).duration(180)}
            exiting={FadeOut.duration(100)}
            onLayout={(event) => detailsHeight.set(event.nativeEvent.layout.height)}
            style={{ flexShrink: 0, alignItems: 'center', gap: 10, paddingTop: 18, paddingBottom: 12 }}>
            {message}
            <MainAction title={failed ? 'Retry' : 'Log set'} tone="effort" busy={saving} disabled={!ready} onPress={log} />
            <View style={[row, { justifyContent: 'center', flexWrap: 'wrap' }]}>{extras}</View>
            {cue}
          </Animated.View>
        </Animated.View>
      </View>
    </View>
  );
}

/** The effort rating replaces the optional hints, leaving the set and Log in place. */
export function EffortChoices({ scale, value, choose, close }: {
  scale: EffortScale;
  value: number | null;
  choose: (rpe: number | null) => void;
  close: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const rir = scale === 'rir';
  const choices = rir ? RIR_CHOICES.map(rirToRpe) : RPE_CHOICES;
  return (
    <Animated.View entering={FadeIn.duration(150)} style={{ width: '100%', gap: 8 }}>
      <View style={[between, large && { flexWrap: 'wrap' }]}>
        <BlancText variant="secondary" tone="graphite" accessibilityRole="header" style={{ flexShrink: 1 }}>
          {rir ? 'How many reps were left?' : 'RPE · 10 means no reps left'}
        </BlancText>
        <View style={row}>
          {value !== null ? <TextAction label="Clear" onPress={() => choose(null)} /> : null}
          <TextAction label="Cancel" symbol="xmark" iconOnly onPress={close} />
        </View>
      </View>
      <View style={[row, { flexWrap: 'wrap', justifyContent: 'center' }]}>
        {choices.map((rpe) => {
          const selected = value === rpe;
          const label = rir ? rpe === 6 ? '4+' : String(10 - rpe) : String(rpe);
          return (
            <Pressable
              key={rpe}
              accessibilityRole="button"
              accessibilityLabel={effortSpoken(rpe, scale)}
              accessibilityState={{ selected }}
              onPress={() => {
                haptics.select();
                choose(rpe);
              }}
              style={({ pressed }) => ({
                flexBasis: large ? '29%' : '17%', alignItems: 'center', justifyContent: 'center',
                minHeight: 44, minWidth: 44, paddingHorizontal: 2, borderRadius: 24,
                backgroundColor: selected ? c.ink : c.fill, opacity: pressed ? 0.6 : 1,
              })}>
              <BlancText variant="bodyStrong" style={{ color: selected ? c.ground : c.ink }}>{label}</BlancText>
            </Pressable>
          );
        })}
      </View>
    </Animated.View>
  );
}

export function FinishStage({ session, message, closing, finish, add }: {
  session: SessionModel;
  message: ReactNode;
  closing: boolean;
  finish: () => void;
  add: () => void;
}) {
  const empty = !session.movements.length;
  const large = useLargeText();
  // The last set starts no rest, so its layer pours here, where the block is whole.
  const room = usePageHeight() - 340;
  const title = empty ? 'What’s first?' : session.sets.length ? 'All sets logged' : 'Nothing left to log';
  return (
    <Animated.View entering={FadeIn.duration(240)} style={[pageInset, { flexGrow: 1 }]}>
      <View style={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 20, paddingVertical: 40 }}>
        {session.doneCount > 0 ? <WorkoutGlass session={session} height={large ? 132 : Math.round(Math.max(116, Math.min(GLASS_HEIGHT, room)))} style={{ marginBottom: 6 }} /> : null}
        <Headline center>{title}</Headline>
        {message}
        {!empty ? <TextAction label="Add movement" symbol="plus" onPress={add} /> : null}
        <MainAction title={empty ? 'Add your first movement' : 'Finish workout'} tone="effort" onPress={empty ? add : finish} busy={closing} />
      </View>
    </Animated.View>
  );
}
