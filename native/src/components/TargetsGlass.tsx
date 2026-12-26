import { format, isToday, isYesterday } from 'date-fns';
import { router, Stack, useIsFocused } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, ReduceMotion, useAnimatedStyle, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { goalLine } from '@/lib/nutritionWizard';
import { getPhotoWorkerSettings } from '@/lib/photoAnalysis';
import { baseTargets, carbShare, expenditureSummary, targetModeLabel, type TargetDraft } from '@/lib/settingsUx';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { announce, speak, useAnnounce, useLargeText, useReduceMotion } from '~/lib/accessibility';
import { presentChoices } from '~/lib/choices';
import { formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import {
  beginTargetChange, changeTargets, currentTargets, discardTargetEdits, pendingTargets, saveOverNewerTargets, saveTargetEdits, undoTargetEdit, useTargetEdits, useTargetsInPlace, type Held,
} from '~/lib/targetEdits';
import {
  HEAD, LABEL, labelPlaces, layerAt, layerTops, MACRO_NAMES, MACROS, pulledTo, orbRadius, sharesOf, stepTarget, targetReason, undoneWords, unevenKcal, type Macro, type Target,
} from '~/lib/targetGlass';
import { resumeAdaptiveTargets } from '~/lib/targetResume';
import { loadTargets, loadWeights, useAnalysisModeStore, usePullRefresh, useTargetsStore, useWeightStore } from '~/lib/you';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { isPreviewActive } from '~/platform/previewFlag';
import { figureLead, restingFigure, space, useBlancTheme } from '~/theme/blanc';

import { HyperSharesView } from '../../modules/hyper-glass-field';
import { ActionNoticeRow } from './ActionNoticeRow';
import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { Headline, pageTop, tap } from './DailyPage';
import { Label } from './Label';
import { LeaderLine } from './LeaderLine';
import { RollingText } from './RollingText';
import { tabBarCover } from './TabScroll';
import { TargetChange } from './TargetChange';
import { TargetChangeRow, useShownTargetChange } from './TargetChangeRow';
import { useWeightNudge, WeightNudgeRow } from './WeightNudgeRow';

/** iOS's bar under the clock. The page starts below it. */
const TOP = pageTop + 54;
const GUTTER = space.gutter;
/** The light around the orb reaches this far past it. */
const GLOW = 104;
/** The words beside the orb stop growing here. Past it they go under it. */
const WORDS_MAX = 1.35;

const appear = FadeIn.duration(170).reduceMotion(ReduceMotion.Never);
const leave = FadeOut.duration(90).reduceMotion(ReduceMotion.Never);
const symbol = (name: string) => ({ type: 'sfSymbol' as const, name: name as 'ellipsis' });

/**
 * Targets: what a full day is. The orb Fuel fills through the day stands here
 * full, in cool glass, with protein, carbs and fat as its layers. One is
 * changed where it lies, the others make room for it, and it saves itself.
 */
export function TargetsGlass() {
  const { width, height, fontScale } = useWindowDimensions();
  const large = useLargeText();
  const reduceMotion = useReduceMotion();
  const target = useAppStore((state) => state.macroTarget);
  const profile = useAppStore((state) => state.nutritionProfile);
  const userId = useAuthStore((state) => state.user?.id ?? null);
  // Not the phone's own copy of an earlier launch, which must not be saved over newer ones.
  const read = useAppStore((state) => userId !== null && state.macroTargetLoadedForUserId === userId);
  const status = useTargetsStore((state) => state.status);
  const latestKg = useWeightStore((state) => state.history[0]?.kilograms);
  const unit = useWeightStore((state) => state.unit);
  const neverWeighed = useWeightStore((state) => state.historySince === null);
  const { targets, pending, held, undo } = useTargetsInPlace();
  const failed = held === 'failed';
  const { refreshing, refresh } = usePullRefresh(loadTargets);
  const covered = tabBarCover(useWorkoutBarShown((state) => state.shown));
  const [chosen, setChosen] = useState<Target | null>(null);
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    if (resuming) return;
    setResuming(true);
    void resumeAdaptiveTargets().finally(() => setResuming(false));
  };

  useEffect(() => {
    void loadTargets();
    useTargetsStore.setState({ message: null });
  }, []);
  // Protein is weighed against the latest weigh-in.
  useEffect(() => { if (neverWeighed) void loadWeights(); }, [neverWeighed]);
  useAnnounce(failed ? 'Your targets couldn’t be saved' : held === 'conflict' ? 'Your targets were changed somewhere else' : null);
  useEffect(() => { if (failed) haptics.error(); }, [failed]);

  const ready = status === 'ready' || target !== null;
  // A change kept on this phone is shown even when the saved ones could not be read.
  const set = pending || (ready && target !== null), lost = status === 'error' && !target && !pending;
  // Until then they are only shown, and say nothing about changing them.
  const changeable = set && read;
  const kilograms = latestKg == null ? null : Number(latestKg);
  const burn = expenditureSummary(profile).kcal, adapts = Boolean(profile?.adaptive_enabled);
  const mode = targets.source === 'manual' ? null
    : profile?.adaptive_enabled ? goalLine(profile, kilograms) : targetModeLabel(targets.source, profile?.adaptive_enabled);

  // ── Changing one ──────────────────────────────────────────────
  // The split carbs and fat keep, and where a drag began: both hold while one of them is being changed.
  const split = useRef(0.6), pulling = useRef<TargetDraft | null>(null);
  const editing = chosen !== null, macro = chosen === 'calories' ? null : chosen;
  const open = (which: Target) => {
    if (!changeable || which === chosen) return;
    haptics.select();
    // What the last thing done here came to has been read.
    useTargetsStore.setState({ message: null });
    split.current = carbShare(currentTargets());
    beginTargetChange();
    setChosen(which);
  };
  const close = () => {
    if (!editing) return;
    haptics.tap();
    setChosen(null);
  };
  const step = (by: 1 | -1) => {
    const next = chosen ? stepTarget(currentTargets(), chosen, by, split.current) : null;
    if (!next) return false;
    haptics.select();
    changeTargets(next);
    return true;
  };
  const pull = (down: number | null) => {
    if (down === null) pulling.current = null;
    else if (macro) {
      if (pulling.current === null) pulling.current = currentTargets();
      const next = pulledTo(pulling.current, macro, down, split.current);
      if (next[macro] === currentTargets()[macro]) return;
      haptics.select();
      changeTargets(next);
    }
  };
  const can = (by: 1 | -1) => chosen !== null && stepTarget(targets, chosen, by, split.current) !== null;

  // ── Where everything stands ───────────────────────────────────
  const text = Math.max(1, Math.min(fontScale, WORDS_MAX)), free = height - TOP - covered;
  const radius = orbRadius(width, free, text, large);
  // Where the page is longer than the screen (large text, a small phone), it moves to keep both the orb and what changes it in view.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [head, setHead] = useState(HEAD), [tall, setTall] = useState(0);
  const over = Math.max(0, tall - free), long = over > 1;
  useEffect(() => {
    if (long) scroll.current?.scrollTo({ y: (editing ? Math.min(over, head) : 0) - TOP, animated: !reduceMotion });
  }, [long, over, editing, head, reduceMotion]);

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Targets',
          headerLargeTitleEnabled: false,
          unstable_headerRightItems: () => (editing
            ? [{ type: 'button', label: 'Done', icon: symbol('checkmark'), onPress: close }]
            : set ? [{
                type: 'menu', label: 'Target options', icon: symbol('ellipsis'), menu: {
                  items: [
                    { type: 'action', label: 'Type exact numbers', icon: symbol('keyboard'), onPress: () => { haptics.tap(); void saveTargetEdits(); router.push('/targets-edit'); } },
                    ...(profile ? [{ type: 'action' as const, label: 'Daily burn', icon: symbol('flame'), onPress: () => { haptics.tap(); router.push('/you/adaptation'); } }] : []),
                    ...(adapts && targets.source === 'manual' ? [{ type: 'action' as const, label: 'Let them adapt', icon: symbol('arrow.trianglehead.2.clockwise'), disabled: resuming, onPress: () => { haptics.tap(); resume(); } }] : []),
                  ],
                },
              }] : []),
        }}
      />
      <ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        onContentSizeChange={(_width, now) => setTall(now)}
        // A drag on the glass moves its layers.
        scrollEnabled={long || !editing}
        style={{ flex: 1 }}
        contentContainerStyle={{ minHeight: free }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        {/* Anywhere that is not a layer or its number is done with them. */}
        {editing ? <Pressable accessible={false} onPress={close} style={fill} /> : null}
        <View pointerEvents="box-none" style={{ flexGrow: 1 }} onAccessibilityEscape={editing ? close : undefined}>
          <View pointerEvents="box-none" style={{ zIndex: 1, minHeight: HEAD }} onLayout={({ nativeEvent }) => setHead(Math.ceil(nativeEvent.layout.height))}>
            {lost ? (
              <Nothing title="Targets not loaded" line="Check your connection and try again." />
            ) : set || !ready ? (
              <Day targets={targets} shown={set} changeable={changeable} faded={macro !== null} editing={editing} reason={targetReason(targets.calories, burn, mode)} known={profile !== null} large={large} onPress={() => open('calories')} />
            ) : (
              <Nothing title="No targets yet" line="Work them out from your body and goal, or set your own." />
            )}
          </View>
          <Orb targets={set ? targets : null} chosen={chosen} radius={radius} text={text} large={large} changeable={changeable} onOpen={open} onPull={pull} onClose={close} />
          {large && set && !editing ? <Rows targets={targets} changeable={changeable} onOpen={open} /> : null}
          <View pointerEvents="box-none" style={{ flexGrow: 1 }}>
            {chosen ? (
              <Animated.View key="change" entering={appear} exiting={leave} style={{ marginTop: large ? 12 : 24 }}>
                <TargetChange targets={targets} target={chosen} burn={burn} kilograms={kilograms} unit={unit} scrolled={long} canStep={can} onStep={step} />
              </Animated.View>
            ) : (
              <Animated.View key="rest" entering={appear} exiting={leave} pointerEvents="box-none" style={{ flexGrow: 1, justifyContent: 'space-between', gap: 20, paddingTop: 8, paddingBottom: 20 }}>
                {set ? <Notice targets={targets} held={held} undo={undo} resuming={resuming} onResume={resume} /> : <View />}
                <Ways set={set} lost={lost} ready={ready} large={large} />
              </Animated.View>
            )}
          </View>
        </View>
      </ScrollView>
    </>
  );
}

const fill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

function Nothing({ title, line }: { title: string; line: string }) {
  return (
    <View style={{ marginHorizontal: GUTTER, paddingTop: 18, gap: 6 }}>
      <Headline>{title}</Headline>
      <BlancText variant="secondary" tone="graphite">{line}</BlancText>
    </View>
  );
}

/** The day's calories, and under them why they are what they are. */
function Day({ targets, shown, changeable, faded, editing, reason, known, large, onPress }: {
  targets: TargetDraft;
  shown: boolean;
  changeable: boolean;
  faded: boolean;
  editing: boolean;
  reason: string[];
  /** There is a profile, so there is a burn to read about. */
  known: boolean;
  large: boolean;
  onPress: () => void;
}) {
  const { c } = useBlancTheme();
  const calories = formatWhole(targets.calories);
  return (
    <View pointerEvents="box-none" style={{ paddingHorizontal: GUTTER, paddingTop: 12, opacity: faded ? 0.3 : 1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={shown ? speak(`${calories} kcal a day`) : 'Calories'}
        accessibilityHint={changeable ? 'Changes them' : undefined}
        accessibilityState={changeable ? undefined : { disabled: true }}
        disabled={!changeable}
        onPress={onPress}
        style={({ pressed }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'baseline', gap: 6, opacity: pressed ? 0.5 : 1, ...(large ? { flexWrap: 'wrap', rowGap: 0 } : null) })}>
        <RollingText variant="figure" size={64} style={{ ...restingFigure, marginLeft: figureLead(calories, 64, { tabular: false }) }}>{shown ? calories : ' '}</RollingText>
        {shown ? <BlancText variant="secondary" tone="graphite">kcal a day</BlancText> : null}
      </Pressable>
      {/* While they are changed, the page says this under them instead. */}
      {shown && reason.length > 0 ? (
        <Pressable
          accessibilityRole={known ? 'button' : 'text'}
          accessibilityLabel={speak(reason.join('. '))}
          accessibilityHint={known ? 'Opens your daily burn' : undefined}
          accessibilityElementsHidden={editing}
          disabled={!known || editing}
          hitSlop={{ top: 4, bottom: 10, right: 20 }}
          onPress={() => tap(() => router.push('/you/adaptation'))}
          style={({ pressed }) => ({ alignSelf: 'flex-start', opacity: editing && !faded ? 0 : pressed ? 0.5 : 1 })}>
          {reason.map((line, index) => (
            <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <BlancText variant="secondary" tone="graphite" spoken={false} style={{ flexShrink: 1 }}>{line}</BlancText>
              {known && !editing && !large && index === reason.length - 1 ? <SymbolView name="chevron.right" size={10} weight="semibold" tintColor={c.upcoming} /> : null}
            </View>
          ))}
        </Pressable>
      ) : null}
    </View>
  );
}

/** The day in glass, with each layer's number beside it. A layer opens to a tap, and its edge follows a finger. */
function Orb({ targets, chosen, radius, text, large, changeable, onOpen, onPull, onClose }: {
  targets: TargetDraft | null;
  chosen: Target | null;
  radius: number;
  text: number;
  large: boolean;
  changeable: boolean;
  onOpen: (macro: Macro) => void;
  onPull: (down: number | null) => void;
  /** Done with the one being changed, if one is. */
  onClose: () => void;
}) {
  const { dark, contrast } = useBlancTheme();
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const shares = targets ? sharesOf(targets) : [0, 0, 0], tops = layerTops(shares);
  const across = large ? width / 2 : width - GUTTER - radius, down = radius + 12;
  const places = labelPlaces(tops, radius, LABEL * text);
  const macro = chosen === 'calories' ? null : chosen;

  const press = (x: number, y: number) => {
    const right = x / radius - 1, up = 1 - y / radius;
    const layer = right * right + up * up <= 1.04 ? layerAt(up, tops) : null;
    // Beside the orb, or in the empty glass over its layers, is as good as beside the page's words.
    if (layer) onOpen(layer);
    else onClose();
  };
  const drag = Gesture.Pan()
    .enabled(macro !== null)
    .activeOffsetY([-4, 4])
    .onUpdate(({ translationY }) => { scheduleOnRN(onPull, translationY / radius); })
    .onFinalize(() => { scheduleOnRN(onPull, null); });
  const touch = Gesture.Tap().enabled(changeable).onEnd(({ x, y }) => { scheduleOnRN(press, x, y); });

  return (
    <View pointerEvents="box-none" style={{ height: radius * 2 + 28 }}>
      {HyperSharesView ? (
        <HyperSharesView
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, top: down - radius - GLOW, width, height: (radius + GLOW) * 2 }}
          shares={shares}
          chosen={chosen === null ? -1 : macro ? MACROS.indexOf(macro) : 3}
          orb={[across, radius + GLOW, radius]}
          active={focused}
          light={!dark}
          contrast={contrast}
        />
      ) : null}
      {/* VoiceOver has the numbers beside it. */}
      <GestureDetector gesture={Gesture.Exclusive(drag, touch)}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: across - radius, top: down - radius, width: radius * 2, height: radius * 2 }} />
      </GestureDetector>
      {targets && !large ? MACROS.map((each, index) => (
        <LayerLabel
          key={each}
          macro={each}
          grams={targets[each]}
          y={down + places[index]}
          edge={across - Math.sqrt(Math.max(0, radius * radius - (places[index] - 9 * text) ** 2))}
          text={text}
          chosen={chosen === each}
          changeable={changeable}
          faded={macro !== null && macro !== each}
          onPress={() => onOpen(each)}
        />
      )) : null}
    </View>
  );
}

const SETTLE = { mass: 1, stiffness: 300, damping: 27 };

function LayerLabel({ macro, grams, y, edge, text, chosen, changeable, faded, onPress }: {
  macro: Macro;
  grams: number;
  /** The middle of it, and where the orb begins beside its number. */
  y: number;
  edge: number;
  text: number;
  chosen: boolean;
  changeable: boolean;
  faded: boolean;
  onPress: () => void;
}) {
  const [room, setRoom] = useState(58);
  const tall = LABEL * text;
  // With its layer, on the glass's own spring.
  const move = useAnimatedStyle(() => ({ transform: [{ translateY: withSpring(y - tall / 2, SETTLE) }] }));
  return (
    <Animated.View pointerEvents="box-none" style={[{ position: 'absolute', top: 0, left: 0, right: 0, height: tall, opacity: faded ? 0.34 : 1 }, move]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={speak(`${MACRO_NAMES[macro]}, ${formatWhole(grams)} g`)}
        accessibilityState={{ selected: chosen, disabled: !changeable }}
        accessibilityHint={changeable ? 'Changes it' : undefined}
        disabled={!changeable}
        onPress={onPress}
        style={({ pressed }) => ({ height: tall, width: Math.max(44, edge), paddingLeft: GUTTER, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
        <View style={{ alignSelf: 'flex-start' }} onLayout={({ nativeEvent }) => setRoom(nativeEvent.layout.width)}>
          <RollingText variant="figure" size={23} weight="400" maxFontSizeMultiplier={WORDS_MAX} spoken={false} style={{ letterSpacing: -0.5 }}>{`${formatWhole(grams)} g`}</RollingText>
        </View>
        <BlancText variant="secondary" size={15} tone={chosen ? 'ink' : 'graphite'} maxFontSizeMultiplier={WORDS_MAX} spoken={false}>{MACRO_NAMES[macro]}</BlancText>
      </Pressable>
      <LeaderLine from={GUTTER + room + 8} to={edge} y={tall / 2 - 9 * text} end={tall / 2 - 9 * text} strong={chosen} />
    </Animated.View>
  );
}

/** At the largest text sizes: the numbers under the orb, a line each. */
function Rows({ targets, changeable, onOpen }: { targets: TargetDraft; changeable: boolean; onOpen: (macro: Macro) => void }) {
  return (
    <View style={{ paddingHorizontal: GUTTER, paddingTop: 8 }}>
      {MACROS.map((macro) => (
        <Pressable key={macro} accessibilityRole="button" accessibilityHint={changeable ? 'Changes it' : undefined} accessibilityState={changeable ? undefined : { disabled: true }} accessibilityLabel={speak(`${MACRO_NAMES[macro]}, ${formatWhole(targets[macro])} g`)} disabled={!changeable} onPress={() => onOpen(macro)}
          style={({ pressed }) => ({ minHeight: 56, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 16, paddingVertical: 8, opacity: pressed ? 0.5 : 1 })}>
          <BlancText>{MACRO_NAMES[macro]}</BlancText>
          <BlancText tone="graphite">{`${formatWhole(targets[macro])} g`}</BlancText>
        </Pressable>
      ))}
    </View>
  );
}

const inFull = ({ calories, protein, carbs, fat }: TargetDraft) =>
  `${formatWhole(calories)} kcal with ${formatWhole(protein)} g protein, ${formatWhole(carbs)} g carbs and ${formatWhole(fat)} g fat`;

/** The saved targets were changed somewhere else after a change here that never reached them: which ones stay, as a program's leftover changes ask. */
function askWhichTargets() {
  const mine = pendingTargets(), { macroTarget, nutritionProfile } = useAppStore.getState();
  if (!mine) return;
  const now = macroTarget ? baseTargets(macroTarget) : null, at = useTargetEdits.getState().changedAt;
  const when = isToday(at) ? format(at, 'h:mm a') : isYesterday(at) ? 'yesterday' : format(at, 'MMM d');
  const stops = nutritionProfile?.adaptive_enabled && mine.source === 'manual' && now !== null && now.source !== 'manual';
  haptics.tap();
  presentChoices(
    {
      title: `Your change from ${when} wasn’t saved`,
      message: [
        now ? `Your targets have changed since, to ${inFull(now)}.` : 'Your saved targets have been removed since.',
        `Yours are ${inFull(mine)}.${stops ? ' Saving them stops the weekly update.' : ''}`,
      ].join('\n\n'),
      options: ['Keep the newer targets', 'Save my change', 'Cancel'],
      cancelButtonIndex: 2,
    },
    (index) => {
      // Saved or replaced while the question was up: it was about that change only.
      if (pendingTargets() !== mine) return;
      if (index === 0) {
        discardTargetEdits();
        announce('Kept the newer targets');
      }
      if (index === 1) void saveOverNewerTargets();
    },
  );
}

/** The one thing to know about them now: a change, what can be taken back, or how they are kept. */
function Notice({ targets, held, undo, resuming, onResume }: { targets: TargetDraft; held: Held | null; undo: boolean; resuming: boolean; onResume: () => void }) {
  const profile = useAppStore((state) => state.nutritionProfile);
  const status = useTargetsStore((state) => state.status);
  const message = useTargetsStore((state) => state.message);
  const change = useShownTargetChange();
  const nudge = useWeightNudge();
  const [earlier] = useState(message);
  useEffect(() => { if (message && message !== earlier) announce(message.text); }, [message, earlier]);
  const uneven = unevenKcal(targets), manual = targets.source === 'manual', adapts = Boolean(profile?.adaptive_enabled);

  const takeBack = () => {
    const from = currentTargets(), back = undoTargetEdit();
    useTargetsStore.setState({ message: null });
    if (back) announce(undoneWords(from, back, adapts));
  };
  const again = (run: () => void) => ({ title: 'Try again', accessibilityLabel: 'Try again', onPress: run });

  if (held === 'conflict') {
    return <Row title="Changed somewhere else" line="Your change here isn’t saved. Choose which targets to keep." action={{ title: 'Choose', accessibilityLabel: 'Choose which targets to keep', onPress: askWhichTargets }} />;
  }
  if (held) return <Row title="Not saved yet" line="Your numbers are kept here. Check your connection." action={again(() => void saveTargetEdits())} />;
  const undoing = undo ? { title: 'Undo', accessibilityLabel: 'Undo this change', onPress: takeBack } : null;
  if (message && message !== earlier) {
    const [title, ...rest] = message.text.split('. ');
    return <Row title={title.replace(/\.$/, '')} line={rest.join('. ')} action={message.alert ? again(onResume) : undoing} />;
  }
  if (undoing) return <Row title={manual ? 'Set by hand' : 'Changed'} line={adapts && manual ? 'These stay put until you let them adapt.' : 'These are your daily targets now.'} action={undoing} />;
  if (status === 'error') return <Row title="Couldn’t refresh your targets" line="These are the last ones loaded." action={again(() => void loadTargets())} />;
  if (change) return <Label><TargetChangeRow /></Label>;
  if (nudge) return <Label><WeightNudgeRow /></Label>;
  if (uneven !== null) return <Row title={`Your macros add up to ${formatWhole(uneven)}`} line={`Change one and the others make it ${formatWhole(targets.calories)}.`} action={null} />;
  if (manual) {
    if (adapts) return <Row title="Set by hand" line="They stay put. They can follow your logs and weigh-ins instead." action={{ title: 'Let them adapt', accessibilityLabel: 'Resume adaptive targets', busy: resuming, onPress: onResume }} />;
    return <Row title="Set by hand" line={profile ? 'They stay put until you change them.' : 'Calculate them once and they can adapt to your logs.'} action={null} />;
  }
  return adapts ? <Row title="Adapts on Mondays" line="From your food logs and weigh-ins." action={null} /> : null;
}

function Row(props: { title: string; line: string; action: Parameters<typeof ActionNoticeRow>[0]['action'] }) {
  return <Label><ActionNoticeRow {...props} /></Label>;
}

/** The ways to new numbers. With none yet, typing them is one as well. */
function Ways({ set, lost, ready, large }: { set: boolean; lost: boolean; ready: boolean; large: boolean }) {
  // The coach is the AI chosen in Food analysis: Gemini needs nothing set
  // up, the Mac worker needs its address.
  const analysis = useAnalysisModeStore((state) => state.mode);
  const coach = analysis === 'gemini' || isPreviewActive() || Boolean(getPhotoWorkerSettings().url);
  const to = (href: '/targets-calculate' | '/targets-coach' | '/targets-edit') => () => { void saveTargetEdits(); router.push(href); };
  if (!ready && !lost) return null;
  return (
    <View style={{ marginHorizontal: GUTTER, gap: 10 }}>
      {lost ? <Capsule title="Try again" size="large" fill onPress={() => void loadTargets()} /> : null}
      <View style={{ flexDirection: large ? 'column' : 'row', gap: 10 }}>
        <View style={large ? undefined : { flex: 1 }}><Capsule title="Calculate for me" size="large" variant={set || lost ? 'quiet' : 'primary'} fill onPress={to('/targets-calculate')} /></View>
        {coach ? <View style={large ? undefined : { flex: 1 }}><Capsule title="Ask the coach" size="large" variant="quiet" fill onPress={to('/targets-coach')} /></View> : null}
      </View>
      {!set && !lost ? (
        <Pressable accessibilityRole="button" onPress={() => tap(to('/targets-edit'))} style={({ pressed }) => ({ alignSelf: 'center', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
          <BlancText variant="secondary" weight="500" tone="graphite">Set my own numbers</BlancText>
        </Pressable>
      ) : null}
    </View>
  );
}
