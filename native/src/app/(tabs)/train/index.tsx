import { router, Stack } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { differenceInCalendarWeeks, parseISO } from 'date-fns';
import { memo, useCallback, useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState, type ComponentProps, type ComponentRef, type Dispatch, type ReactNode, type Ref, type SetStateAction } from 'react';
import { Alert, Keyboard, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { Pressable as KeyPress } from 'react-native-gesture-handler';
import { KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller';
import Animated, { FadeIn, LayoutAnimationConfig, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { createStore, useStore, type StoreApi } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { captureAccountScope } from '@/lib/accountScope';
import { heldMovement, moveMovementBlock, movementBlocks } from '@/lib/movementOrder';
import { quickStartLine, visibleTemplateItems } from '@/lib/programSummary';
import { previousSetTarget, type PreviousWorkoutSetMap } from '@/lib/setAutofill';
import { isBarbellMovement, offersWarmup } from '@/lib/warmupPlates';
import { hasPendingSetSaves } from '@/lib/workoutFinish';
import { TRAINING_WEEK } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import type { UnsavedSet } from '@/stores/workoutSlice';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Chip } from '~/components/Chip';
import { DragList } from '~/components/DragList';
import { FigureInput } from '~/components/FigureInput';
import { FormNote, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { LiveClock } from '~/components/LiveClock';
import { PlanCard } from '~/components/PlanCard';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { SwipeRow, type SwipeAction } from '~/components/SwipeRow';
import { scrolledFromRest, TabScroll, tabBarCover } from '~/components/TabScroll';
import { COMPACT_RISE, Tally } from '~/components/Tally';
import { UndoBar } from '~/components/UndoBar';
import { announce, screenReaderRunning, speak, spokenClock, useAnnounce, useLargeText } from '~/lib/accessibility';
import { useAccountDay, useAccountRefresh } from '~/lib/accountData';
import { gainOnLastTime } from '~/lib/beatLastTime';
import { LARGE_TITLE_FOLD, type HeadingSpan } from '~/lib/barTitle';
import { useFinishWorkout, useLeaving } from '~/lib/finishWorkout';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { formatLoad, formatRepRange, formatSet, formatTarget } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { rowLayout } from '~/lib/motion';
import { confirmRemoveMovement, errorMessage, renameSession, reorderMovements, setSkipped } from '~/lib/movement';
import { restLeft, restSecondsFor, startRest, stopRest, useRestStore } from '~/lib/rest';
import { liveSessionModel, useFocusStore, usePreviousHistory, usePreviousNotes, usePreviousStarts, usePreviousTargets, useSessionModel, useStartSession, type SessionModel } from '~/lib/session';
import { afterLoggedSet } from '~/lib/sessionModel';
import { chooseRpe, effortChip, isBodyweight, parseNumber, setNumbers, useEffortScaleStore } from '~/lib/setEntry';
import { suggestedDraft, unsavedDraft, type SetDraft } from '~/lib/setDraft';
import { FIRST_TIME, firstTimeHint, isLastSet, sessionTargets, setTargetFor, targetFigures, targetLabel, targetLine, targetMoment, type SessionTargets } from '~/lib/setTargets';
import { useFinishedToday, useTodayPlan } from '~/lib/today';
import { useWeekFitLookup } from '~/lib/weekFit';
import { useBarWeight } from '~/lib/warmup';
import { useEarlyAccess } from '~/lib/earlyAccess';
import { devScrollTrace } from '~/platform/devLaunch';
import { usePageHeight } from '~/components/DailyPage';
import { adaptive } from '~/lib/adaptive';
import { dayLine } from '~/components/DailyTraining';
import { NextDay, PlanLinks, StartDay } from '~/components/StartDay';
import { TrainMasthead, TrainingHeader } from '~/components/TrainingChrome';
import { EffortChoices, FinishStage, WORKING_HEIGHT, WorkingSet, WorkoutStage } from '~/components/WorkoutStage';
import { WorkoutNumbers, type SetField } from '~/components/WorkoutNumbers';
import { SetSaveNotice } from '~/components/SetSaveNotice';
import { SkipAction } from '~/components/SkipAction';
import { WorkoutDay } from '~/components/WorkoutDay';
import { RestBreak, toggleRest, type SetMoment } from '~/components/RestBreak';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

type Current = NonNullable<SessionModel['current']>;
type Movement = SessionModel['movements'][number];
type Draft = SetDraft;
type SetDrafts = Record<string, Draft | undefined>;
/** Whether something came after a set was done: another set, or a rest the person started, over or not. */
function isOvertaken(setId: string): boolean {
  const { session: rest, lastStartedAt } = useRestStore.getState();
  const sets = useAppStore.getState().currentWorkout?.sets ?? [];
  const doneAt = Date.parse(sets.find((set) => set.id === setId)?.completed_at ?? '');
  return sets.some((set) => set.id !== setId && set.completed && Date.parse(set.completed_at ?? '') > doneAt)
    || [rest?.startedAt, lastStartedAt].some((startedAt) => Date.parse(startedAt ?? '') > doneAt);
}

const draftKey = (set: Current['set']) => `${set.exercise_id}:${set.id}`;
/** The last logged set, when it reached its target or, with no target, beat last time. */
type Beat = SetMoment & { key: number; movement: string; setNumber: number; mark: 'up' | 'check'; fresh: boolean };
/** Imperative controls exposed by CurrentSetCard so KeyBar and Magic Tap never couple keystrokes to LiveWorkout. */
type SetCardHandle = {
  cancel: () => void;
  bump: (field: 'weight' | 'reps', delta: number) => void;
  focusReps: () => void;
  magicLog: () => void;
  /** Saves the set by itself if it failed and is still as it was logged. Whether it did. */
  resend: () => boolean;
};

/** Whether a set's fields still hold the numbers it was logged with. */
function isAsLogged(draft: Draft | undefined, logged: Pick<UnsavedSet, 'weight' | 'reps' | 'rpe'>, bodyweight: boolean): boolean {
  if (!draft) return true;
  const { weight, reps } = setNumbers(draft.weight, draft.reps, bodyweight);
  return weight === logged.weight && reps !== null && Math.round(reps) === logged.reps && draft.rpe === logged.rpe;
}

/** Sets, note and swap for one movement. */
function openMovement(exerciseId: string) {
  router.push({ pathname: '/movement', params: { id: exerciseId } });
}

function addMovement() {
  router.push({ pathname: '/swap', params: { mode: 'add' } });
}

/** How long "Target hit" or "Beat last time" holds in the card after the set is logged. */
const BEAT_MOMENT_MS = 4000;
/** The card can be on the next set at once, so the second touch of a double tap must not log that one too. */
const DOUBLE_TAP_MS = 600;
/**
 * How long the set page keeps a set that was just logged while its save is on
 * its way. Its rest usually takes the page well within this, and the next set
 * would only flash by in between. Long enough for a phone with no signal to
 * fail both tries (SET_SAVE_RETRY_PAUSE_MS), so that set never leaves either.
 */
const HOLD_LOGGED_MS = 1_200;
/** The set page as it was when its set was logged. */
type LoggedPage = { session: SessionModel; current: Current; targets: SessionTargets };
/** How long Undo stays after a skip, as in the program editor. */
const UNDO_MS = 5000;
/** With VoiceOver, which takes a few swipes to reach the bar at the foot. */
const UNDO_MS_SCREEN_READER = 20000;
/** Each skip's own token, so Undo and a failed save only ever clear their own skip. */
let skipCount = 0;
const nextSkipKey = () => (skipCount += 1);

/**
 * Runs `work` and tells whether it finished without throwing. The try lives
 * out here because the React Compiler can't yet compile a component whose
 * own code branches inside a try.
 */
async function succeeds(work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs `work` and surfaces any thrown error without a try/catch inside a
 * component, so the React Compiler still compiles the caller.
 */
async function runCatching<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** A field's value isn't last time's figure (or the field is empty), so last time's caption under it says something new. */
function differsFromLast(text: string, last: number): boolean {
  const value = parseNumber(text);
  return value === null || Math.abs(value - last) > 1e-6;
}

/** The set card's figures at their largest: the row keeps this height whatever size they step down to. */
const FIGURE_SIZE = 72;
const COMPACT_FIGURE_SIZE = 64;

/**
 * The weight and reps share one size, stepping down as their digits add up,
 * so "102.5 × 10" still fits the card beside its units.
 */
function figureSize(weight: string, reps: string): number {
  const length = Math.max(1, weight.length) + Math.max(1, reps.length);
  return length <= 5 ? FIGURE_SIZE : length <= 6 ? 64 : length <= 7 ? 56 : length <= 8 ? 50 : 44;
}

/** Runs on the UI thread: updates the card header opacity and crosses to JS only on title threshold flips. */
function syncHeaderScroll(
  offsetY: number,
  span: HeadingSpan | null,
  headerShown: SharedValue<number>,
  pastHeader: SharedValue<boolean>,
  onThreshold: (past: boolean) => void,
) {
  'worklet';
  const scrolled = scrolledFromRest(offsetY);
  let shown = 1;
  if (span) {
    const meets = span.top + LARGE_TITLE_FOLD;
    const passed = span.bottom + LARGE_TITLE_FOLD;
    shown = scrolled >= passed ? 0 : scrolled <= meets ? 1 : (passed - scrolled) / (passed - meets);
  }
  headerShown.set(shown);
  const past = shown === 0;
  if (past !== pastHeader.get()) {
    pastHeader.set(past);
    scheduleOnRN(onThreshold, past);
  }
}

function logScrollTrace(offsetY: number) {
  console.log(`[scroll] ${offsetY.toFixed(1)}`);
}

export default function TrainScreen() {
  const live = useSessionModel();
  // Just finished: it stays up until its finished block has faded in over it.
  const session = useLeaving(({ page }) => live ?? page?.session ?? null);
  if (!session) return <StartWorkout />;
  // Open on the first set immediately. Switching movements still fades in.
  return (
    <LayoutAnimationConfig key={session.workoutId} skipEntering={!adaptive}>
      <LiveWorkout session={session} />
    </LayoutAnimationConfig>
  );
}

function LiveWorkout({ session }: { session: SessionModel }) {
  const c = useBlanc();
  const large = useLargeText();
  const previous = usePreviousTargets(session.workoutId);
  // Each movement's targets today, from the same read as last time.
  const history = usePreviousHistory(session.workoutId);
  // Where a movement never trained before starts, once the wider read lands.
  const starts = usePreviousStarts(session.workoutId);
  const targets = useMemo(() => sessionTargets(session, history, starts), [session, history, starts]);
  // Local to this workout. Skipping, undoing or switching movements can
  // unmount the editor, but must not lose a half-entered set.
  const [drafts] = useState(() => createStore<SetDrafts>(() => ({})));
  // A store, so it changes in the same frame as the workout it covers.
  const [loggedPage] = useState(() => createStore<{ held: LoggedPage | null }>(() => ({ held: null })));
  const held = useStore(loggedPage, (state) => state.held);
  const holdLogged = useCallback((page: LoggedPage) => loggedPage.setState({ held: page }), [loggedPage]);
  const releaseLogged = useCallback((setId: string) => {
    const page = loggedPage.getState().held;
    // An older save landing late says nothing about the set now up.
    if (page?.current.set.id !== setId) return;
    loggedPage.setState({ held: null });
    // Its numbers stayed in their fields; the workout has them now.
    const key = draftKey(page.current.set);
    drafts.setState({ [key]: undefined });
  }, [drafts, loggedPage]);
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => releaseLogged(held.current.set.id), HOLD_LOGGED_MS);
    return () => clearTimeout(timer);
  }, [held, releaseLogged]);
  // A set that saved by itself gave no warning, and what follows it has its
  // buttons where Retry was: a tap already on its way must not reach them.
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (!settling || held) return;
    const timer = setTimeout(() => setSettling(false), DOUBLE_TAP_MS);
    return () => clearTimeout(timer);
  }, [settling, held]);
  // The week around this workout, kept ready for the Add list.
  useWeekFitLookup(session);
  const focus = useFocusStore((state) => state.focus);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollOffset = useSharedValue(0);
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const headerRef = useRef<ComponentRef<typeof View>>(null);
  const setCardRef = useRef<SetCardHandle>(null);
  const insets = useSafeAreaInsets();

  // After switching movement, scroll only if the workout card is hidden under
  // the navigation bar, and only enough to show it. Forcing a scroll to the
  // top fought the large title (and short pages, which cannot scroll), and
  // made the screen twitch.
  const revealCard = () => {
    requestAnimationFrame(() => {
      headerRef.current?.measureInWindow((_x, y) => {
        const visibleTop = insets.top + 56;
        if (y >= visibleTop) return;
        scroll.current?.scrollTo({ y: scrollOffset.get() - (visibleTop + 12 - y), animated: true });
      });
    });
  };
  const current = session.current;
  // Whatever brought the next movement up (its last set logged, a skip, a
  // swap, one brought back or tapped in the list): its card shows with its
  // name, rather than staying scrolled under the bar from typing or the list.
  const currentId = current?.movement.exerciseId ?? null;
  const currentSeen = useRef(currentId);
  const onCurrentChange = useEffectEvent(() => revealCard());
  useEffect(() => {
    if (currentSeen.current === currentId) return;
    currentSeen.current = currentId;
    if (currentId) onCurrentChange();
  }, [currentId]);

  const [editing, setEditing] = useState<'weight' | 'reps' | null>(null);
  const [list, setList] = useState(false);
  const timer = useRestStore((state) => adaptive && state.session?.workoutId === session.workoutId && state.session.status !== 'completed' ? state.session : null);
  const lastRest = useLeaving(({ page }) => (page?.session.workoutId === session.workoutId ? page.rest : null));
  const rest = timer ?? lastRest;
  const chooseMovement = useCallback((id: string) => {
    focus(id);
    setList(false);
  }, [focus]);
  // iOS's automatic keyboard adjustment pulls the focused figure right up
  // to the navigation bar, hiding the set and its cues even after Done.
  // Keep just the bottom of the set (including Log set) above the key bar.
  // For a stacked card, let iOS follow the individual field instead.
  const revealLogButton = useCallback((keyboardTop: number) => {
    cardRef.current?.measureInWindow((_x, y, _width, height) => {
      const overlap = y + height + KEY_BAR_HEIGHT - keyboardTop;
      if (overlap <= 1) return;
      // Don't leave the large title halfway through its fade.
      const folded = LARGE_TITLE_FOLD * 2 - scrolledFromRest(0);
      scroll.current?.scrollTo({ y: Math.max(folded, scrollOffset.get() + overlap), animated: true });
    });
  }, [scrollOffset]);
  // The last logged set, when it reached its target or, with no target, beat
  // last time. Its line borrows the figures' empty caption for a moment,
  // and stays on "All sets logged".
  const [beat, setBeat] = useState<Beat | null>(null);
  useEffect(() => {
    if (!beat?.fresh) return;
    const timer = setTimeout(() => setBeat((latest) => (latest?.key === beat.key ? { ...latest, fresh: false } : latest)), BEAT_MOMENT_MS);
    return () => clearTimeout(timer);
  }, [beat]);
  // The latest skip, to take back from the bar at the foot for a few seconds.
  const [undo, setUndo] = useState<{ key: number; exerciseId: string; name: string; wasCurrent: boolean; endedEarly: boolean } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(
      () => setUndo((latest) => (latest?.key === undo.key ? null : latest)),
      screenReaderRunning() ? UNDO_MS_SCREEN_READER : UNDO_MS,
    );
    return () => clearTimeout(timer);
  }, [undo]);

  const { workoutId, dayName, flexible } = session;

  // Skip a movement for this workout only: the next one in turn comes up at
  // once, and Undo (or a tap on its row) brings it back. Callers give the tap.
  // With a set logged it ends early instead: the logged sets stay and count,
  // the rest are dropped when the workout finishes.
  const skip = useCallback(
    (movement: Movement) => {
      Keyboard.dismiss();
      const wasCurrent = movement.exerciseId === currentId;
      const key = nextSkipKey();
      // The Undo bar announces "<name> skipped" (or "ended early") as it appears.
      setUndo({ key, exerciseId: movement.exerciseId, name: movement.name, wasCurrent, endedEarly: movement.done > 0 });
      void setSkipped(workoutId, movement, true).then((saved) => {
        if (saved) return;
        setUndo((latest) => (latest?.key === key ? null : latest));
        if (wasCurrent && useFocusStore.getState().exerciseId === null) focus(movement.exerciseId);
      });
    },
    [currentId, focus, workoutId],
  );

  /** Brings a skipped movement back; `next` makes it the one up now. */
  const bringBack = useCallback(
    (movement: Pick<Movement, 'exerciseId' | 'name'>, next: boolean) => {
      setUndo((latest) => (latest?.exerciseId === movement.exerciseId ? null : latest));
      if (next) focus(movement.exerciseId);
      void setSkipped(workoutId, movement, false);
      announce(`${movement.name} brought back${next ? ', up now' : ''}`);
    },
    [focus, workoutId],
  );

  // The undo bar sits above whatever covers the foot: the workout bar only shows here during a rest.
  const workoutBar = useWorkoutBarShown((state) => state.shown);
  const { finish, closing } = useFinishWorkout(session);

  // Magic Tap (a two-finger double tap) logs the set that's ready, exactly
  // as Log set does, and otherwise says why it can't.
  const magicLog = () => {
    if (closing || (settling && !held)) return;
    if (rest) {
      haptics.tap();
      toggleRest();
      return;
    }
    if (held) {
      announce('Saving the set');
      return;
    }
    if (!current) {
      announce(session.movements.length === 0 ? 'Add a movement first' : session.sets.length > 0 ? 'All sets logged' : 'Nothing left to log');
      return;
    }
    setCardRef.current?.magicLog();
  };

  // The header is built once per name and state, never per keystroke or
  // clock tick, so its buttons are not re-sent to iOS under the finger.
  const [titleIsMovement, setTitleIsMovement] = useState(false);
  const barTitle = titleIsMovement && current ? current.movement.name : dayName;

  // Scrolled up, the bar names the movement being logged. The card's whole
  // header block (its name, the set line and the note under them) fades as
  // it crosses under the collapsed bar, and the bar takes the name only once
  // all of it is gone, so no line of it reads under the bar's title (iOS 26's
  // soft edge leaves the page legible under the bar). Where the block sits is
  // measured on the page, so a two-line name, a note, a wrapped tally above
  // or a larger text size moves the point with it.
  const page = useRef<ComponentRef<typeof View>>(null);
  const headerSpan = useSharedValue<HeadingSpan | null>(null);
  const headerShown = useSharedValue(1);
  const pastHeader = useSharedValue(false);
  const headerStyle = useAnimatedStyle(() => ({ opacity: headerShown.get() }));
  const traceScroll = typeof __DEV__ !== 'undefined' && __DEV__ && devScrollTrace.enabled;
  const onScrollY = (y: number) => {
    'worklet';
    scrollOffset.set(y);
    syncHeaderScroll(y, headerSpan.get(), headerShown, pastHeader, setTitleIsMovement);
    if (traceScroll) scheduleOnRN(logScrollTrace, y);
  };
  // Again whenever the block or the card moves or resizes: a new movement, a
  // longer name, a note arriving or giving way to "Beat last time", the tally above wrapping.
  const measureHeader = useCallback(() => {
    if (!headerRef.current || !page.current) return;
    headerRef.current.measureLayout(page.current, (_x, y, _width, height) => {
      const next = { top: y, bottom: y + height };
      headerSpan.set(next);
      scheduleOnUI(() => {
        'worklet';
        syncHeaderScroll(scrollOffset.get(), next, headerShown, pastHeader, setTitleIsMovement);
      });
    });
  }, [headerSpan, scrollOffset, headerShown, pastHeader]);
  // Finish stays quiet glass beside Log set while sets are left (to end early).
  // Once nothing is left, the card's own Finish workout is the one finish
  // action, so this one goes: two finish buttons on one screen only repeat.
  const finishOnCard = session.movements.length > 0 && !current;
  const headerOptions = useMemo(
    () =>
      ({
        title: barTitle,
        unstable_headerRightItems: () => [
          ...(finishOnCard
            ? []
            : [
                {
                  type: 'button' as const,
                  label: closing ? 'Saving…' : 'Finish',
                  variant: 'plain' as const,
                  tintColor: c.ink,
                  disabled: closing,
                  onPress: () => {
                    haptics.tap();
                    finish();
                  },
                },
              ]),
          {
            // Rest without logging a set, or change a movement's rest length.
            type: 'button',
            label: 'Rest timer',
            icon: { type: 'sfSymbol', name: 'timer' },
            disabled: closing,
            onPress: () => {
              haptics.tap();
              router.push('/rest');
            },
          },
          // A flexible session is named by the person; it can be renamed.
          ...(flexible
            ? [
                {
                  type: 'button' as const,
                  label: 'Rename workout',
                  icon: { type: 'sfSymbol' as const, name: 'pencil' as const },
                  disabled: closing,
                  onPress: () => {
                    haptics.tap();
                    renameWorkout(workoutId, dayName);
                  },
                },
              ]
            : []),
        ],
      }) satisfies ComponentProps<typeof Stack.Screen>['options'],
    [workoutId, dayName, barTitle, closing, c.ink, flexible, finish, finishOnCard],
  );

  // Sets that were logged and are not on the server: still saving after a
  // couple of seconds, or failed. A failed one is unlogged again, so it comes
  // back up with its numbers and Retry; one the person has already moved on
  // from is named in a notice instead.
  const unsaved = useAppStore((state) => state.unsavedSets);
  const loggedUnsaved = session.movements.flatMap((movement) => movement.sets.flatMap((set, index) => {
    const failed = unsaved[set.id]?.failed;
    // A failed one that reads as logged reached the server after all.
    return failed === undefined || failed === set.completed ? [] : [{ movement, set, failed, name: `${movement.name}, set ${index + 1}` }];
  }));
  const shown = held ?? { session, current, targets };
  const onCard = !list && !(adaptive && rest) ? shown.current : null;
  const notSaved = loggedUnsaved.filter(({ set, failed }) => failed && set.id !== onCard?.set.id);
  const slow = loggedUnsaved.filter(({ failed }) => !failed).at(-1);
  useAnnounce(slow ? `Still saving ${slow.name}` : null);
  const logSet = useAppStore((state) => state.logSet);
  const retrySaves = () => notSaved.forEach(({ set, name }) => {
    const key = draftKey(set);
    const bodyweight = isBodyweight(set.exercise);
    const draft = drafts.getState()[key] ?? unsavedDraft(unsaved[set.id]!, bodyweight);
    const { weight, reps } = setNumbers(draft.weight, draft.reps, bodyweight);
    // Its numbers were changed since and are not complete: finish them on its card.
    if (weight === null || reps === null) return chooseMovement(set.exercise_id);
    void succeeds(() => logSet(set.id, weight, Math.round(reps), draft.rpe ?? undefined)).then((saved) => {
      if (saved) {
        drafts.setState({ [key]: undefined });
        haptics.success();
      } else haptics.error();
      announce(saved ? `${name} saved` : `${name} not saved. Your numbers are kept; try again.`);
    });
  });
  // With the signal back they go up by themselves, as they were logged. One
  // whose numbers were changed since waits for its own Retry.
  useRetryWhenBack(!closing && loggedUnsaved.some(({ failed }) => failed), () => {
    notSaved.forEach(({ set, name }) => {
      const key = draftKey(set);
      const { weight, reps, rpe } = unsaved[set.id]!;
      if (weight === null || reps === null || !isAsLogged(drafts.getState()[key], unsaved[set.id]!, isBodyweight(set.exercise))) return;
      // Up, but behind a rest or the list: what follows it comes up instead, as after a tap.
      const wasUp = liveSessionModel()?.current?.set.id === set.id;
      const save = logSet(set.id, weight, reps, rpe ?? undefined);
      const next = wasUp ? afterLoggedSet(session, set, useAppStore.getState().currentWorkout?.sets ?? []).nextExerciseId : null;
      if (next) focus(next);
      const movedOnTo = useFocusStore.getState();
      void succeeds(() => save).then((saved) => {
        if (!saved) {
          if (next && useFocusStore.getState() === movedOnTo) focus(set.exercise_id);
          return;
        }
        drafts.setState({ [key]: undefined });
        announce(`${name} saved`);
      });
    });
    // Last, since a superset's B waits for its A. The set that is up may be
    // about to be tapped, so its page is held for it.
    if (setCardRef.current?.resend()) setSettling(true);
  });
  const saveNotice = (
    // On the set page, the last set's own line says it is still saving.
    <SetSaveNotice saving={slow && !(adaptive && onCard) ? slow.name : null} failed={notSaved.map(({ name }) => name)} retry={retrySaves} />
  );

  const editor = shown.current ? (
    <CurrentSetCard
      ref={setCardRef}
      session={shown.session}
      current={shown.current}
      previous={previous}
      history={history}
      drafts={drafts}
      targets={shown.targets}
      saving={held !== null}
      onHold={holdLogged}
      onRelease={releaseLogged}
      beat={beat}
      cardRef={cardRef}
      headerRef={headerRef}
      headerStyle={headerStyle}
      onMeasureHeader={measureHeader}
      onBeat={setBeat}
      onEditingChange={setEditing}
      onSkip={skip}
      editing={editing}
    />
  ) : null;
  const movements = !adaptive && session.movements.length > 0 ? (
    <WorkoutMovementList
      drafts={drafts}
      workoutId={workoutId}
      flexible={flexible}
      movements={session.movements}
      resting={!!rest}
      currentExerciseId={currentId}
      currentSetNumber={current?.setNumber ?? null}
      previous={previous}
      targets={targets}
      onSkip={skip}
      onBringBack={bringBack}
      onFocus={focus}
    />
  ) : null;
  const undoBar = (
    <UndoBar
      label={undo && !closing ? `${undo.name} ${undo.endedEarly ? 'ended early' : 'skipped'}` : null}
      bottom={tabBarCover(workoutBar) + 8}
      onUndo={() => {
        if (undo) bringBack(undo, undo.wasCurrent);
      }}
    />
  );

  if (adaptive) {
    const showList = () => {
      Keyboard.dismiss();
      setList(true);
    };
    // The figures the set up now opens with, for the rest before it and the day's list.
    const opening = (rest || list) && current
      ? drafts.getState()[draftKey(current.set)] ?? suggestedDraft(current, previous, targets, isBodyweight(current.set.exercise), unsaved[current.set.id])
      : null;
    const next = opening ? formatSet(parseNumber(opening.weight), parseNumber(opening.reps)) : '';
    const savedMoment = beat ? <BeatLine key={beat.key} text={beat.text} mark={beat.mark} /> : null;
    return (
      <>
        <Stack.Screen options={{ title: dayName, headerShown: false }} />
        <View style={{ flex: 1 }} pointerEvents={closing || held || settling ? 'none' : 'auto'} accessibilityElementsHidden={closing}>
          <WorkoutStage
            session={shown.session}
            list={list}
            resting={!!rest}
            header={
              <>
                <TrainingHeader
                  session={session}
                  list={list}
                  rest={rest}
                  showList={showList}
                  back={() => setList(false)}
                  finish={finishOnCard && !list && !rest ? undefined : finish}
                  rename={() => renameWorkout(workoutId, dayName)}
                />
                {saveNotice}
              </>
            }
            unsaved={unsaved}
            showList={showList}
            editing={editing}
            magic={magicLog}
            next={() => setCardRef.current?.focusReps()}
            cancel={() => setCardRef.current?.cancel()}>
            {list ? (
              <Animated.View entering={FadeIn.duration(180)}>
                {session.movements.length > 0 ? (
                  <WorkoutDay
                    session={session}
                    resting={!!rest}
                    next={next}
                    drafts={drafts.getState()}
                    previous={previous}
                    targets={targets}
                    onChoose={chooseMovement}
                    onSkip={skip}
                    onBringBack={(movement) => bringBack(movement, false)}
                  />
                ) : <Capsule title="Add your first movement" fill onPress={addMovement} style={{ margin: 16 }} />}
              </Animated.View>
            ) : rest ? (
              <RestBreak
                rest={rest}
                session={session}
                moment={beat}
                next={next}
                showList={showList}
                skip={skip}
              />
            ) : editor ?? (
              <FinishStage session={session} message={savedMoment} closing={closing} finish={finish} add={addMovement} />
            )}
          </WorkoutStage>
        </View>
        {undoBar}
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={headerOptions} />
      <TabScroll
        ref={scroll}
        // The page itself, to measure where the card's name sits on it.
        innerViewRef={page}
        // Once Finish is confirmed, its saved summary must not race new edits.
        pointerEvents={closing ? 'none' : 'auto'}
        accessibilityElementsHidden={closing}
        onMagicTap={magicLog}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        // iOS's adjusted top inset gives valid negative offsets. Clamping
        // them to zero on a keyboard change hides the movement header.
        scrollToOverflowEnabled
        automaticallyAdjustKeyboardInsets
        onScrollY={onScrollY}>
        {/* The session's tally and its clock share one line under the title; at the accessibility sizes they stack. */}
        <View
          style={
            large
              ? { marginHorizontal: space.gutter, marginTop: 2, gap: 10 }
              : { marginHorizontal: space.gutter, marginTop: 6, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }
          }>
          {/* An empty session has no marks to draw. */}
          {session.sets.length > 0 ? (
            <Tally
              marks={session.sets.map((set) => set.completed)}
              current={current?.index ?? null}
              height={20}
              style={large ? undefined : { flexShrink: 1 }}
              accessibilityLabel={`${session.doneCount} of ${session.sets.length} sets done${current ? `, set ${current.index + 1} next` : ''}`}
            />
          ) : (
            <View />
          )}
          <LiveClock startedAt={session.startedAt} variant="secondary" />
        </View>
        {saveNotice}

        {editor ?? (session.movements.length === 0 ? (
          // A flexible session starts empty and is built as it goes.
          <Capsule
            title="Add your first movement"
            size="large"
            fill
            onPress={addMovement}
            style={{ marginHorizontal: space.inset, marginTop: 18 }}
          />
        ) : (
          <Label style={{ marginTop: 18, padding: 18, paddingRight: 16, gap: 14 }}>
            <View style={{ gap: 4 }}>
              {/* Everything left was skipped when nothing was logged. */}
              <BlancText variant="headline">{session.sets.length > 0 ? 'All sets logged' : 'Nothing left to log'}</BlancText>
              {beat ? <BeatLine key={beat.key} text={beat.text} mark={beat.mark} /> : null}
            </View>
            <Capsule title="Finish workout" tone="effort" size="large" fill busy={closing} onPress={finish} />
          </Label>
        ))}

        {movements}
      </TabScroll>

      {undoBar}

      {editing && !closing ? (
        <KeyboardStickyView style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
          <KeyBar
            onShow={revealLogButton}
            step={editing === 'weight' ? '5 lb' : '1'}
            spokenStep={editing === 'weight' ? '5 pounds' : '1 rep'}
            onMinus={() => setCardRef.current?.bump(editing, editing === 'weight' ? -5 : -1)}
            onPlus={() => setCardRef.current?.bump(editing, editing === 'weight' ? 5 : 1)}
            onNext={editing === 'weight' ? () => setCardRef.current?.focusReps() : undefined}
          />
        </KeyboardStickyView>
      ) : null}
    </>
  );
}

/**
 * The active set card: owns the typed weight, reps and effort draft and the
 * save path so typing never re-renders LiveWorkout or the movement list below.
 */
function CurrentSetCard({
  saving,
  onHold,
  onRelease,
  editing,
  ref,
  session,
  current,
  previous,
  history,
  drafts,
  targets,
  beat,
  cardRef,
  headerRef,
  headerStyle,
  onMeasureHeader,
  onBeat,
  onEditingChange,
  onSkip,
}: {
  /** Logged, and kept up until its rest starts. */
  saving: boolean;
  /** Keeps this page up after its set is logged, until that set is released. */
  onHold: (page: LoggedPage) => void;
  onRelease: (setId: string) => void;
  ref?: Ref<SetCardHandle>;
  editing: SetField | null;
  session: SessionModel;
  current: Current;
  previous: PreviousWorkoutSetMap;
  history: ReturnType<typeof usePreviousHistory>;
  drafts: StoreApi<SetDrafts>;
  targets: SessionTargets;
  beat: Beat | null;
  cardRef: Ref<ComponentRef<typeof View>>;
  headerRef: Ref<ComponentRef<typeof View>>;
  headerStyle: ComponentProps<typeof Animated.View>['style'];
  onMeasureHeader: () => void;
  onBeat: Dispatch<SetStateAction<Beat | null>>;
  onEditingChange: (next: 'weight' | 'reps' | null | ((field: 'weight' | 'reps' | null) => 'weight' | 'reps' | null)) => void;
  onSkip: (movement: Movement) => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const previousNotes = usePreviousNotes(session);
  const effortScale = useEffortScaleStore((state) => state.scale);
  const logSet = useAppStore((state) => state.logSet);
  const focus = useFocusStore((state) => state.focus);
  const hold = useFocusStore((state) => state.hold);

  // An untouched set follows targets as they load. Once edited, only its
  // own values win, including when coming back from a different movement.
  const key = draftKey(current.set);
  const [ratingFor, setRatingFor] = useState<string | null>(null);
  const edited = useStore(drafts, (state) => state[key]);
  const exercise = current.movement.sets.find((set) => set.exercise)?.exercise ?? current.set.exercise ?? null;
  const bodyweight = isBodyweight(exercise);
  // Logged, and the save failed: the card offers Retry with the same numbers.
  const unsaved = useAppStore((state) => state.unsavedSets[current.set.id]);
  const failed = unsaved?.failed === true;
  const draft = edited ?? suggestedDraft(current, previous, targets, bodyweight, unsaved);
  // Once touched, this set and its figures stay while an earlier one is still
  // saving: were that save to fail, they would change under the finger.
  const holdWhileSaving = () => {
    if (!hasPendingSetSaves(session.workoutId)) return;
    hold(current.set.id);
    drafts.setState((state) => ({ [key]: state[key] ?? draft }));
  };
  const setDraft = (change: (entry: Draft) => Draft) => {
    if (saving) return;
    holdWhileSaving();
    drafts.setState((state) => ({ [key]: change(state[key] ?? draft) }));
  };
  const startEditing = (field: SetField) => {
    holdWhileSaving();
    onEditingChange(field);
  };
  const loggedAt = useRef(0);
  const beforeTyping = useRef<{ key: string; original?: Draft } | null>(null);
  useEffect(() => {
    if (!editing) beforeTyping.current = null;
  }, [editing]);
  const weightField = useRef<TextField>(null);
  const repsField = useRef<TextField>(null);
  // The movement's equipment, and the bar it is loaded on, for warm-ups and plates.
  const bar = useBarWeight(current.movement.exerciseId, exercise);

  // A movement switch replaces both inputs. iOS can remove the active
  // field without a blur event, leaving its +/− keys on the next keyboard.
  useEffect(() => () => onEditingChange(null), [onEditingChange, key]);

  // On a bodyweight movement an empty weight logs as 0: no "0" to type first.
  const { weight, reps, issue } = setNumbers(draft.weight, draft.reps, bodyweight);
  const ready = weight !== null && reps !== null;
  // The SE has about 306 pt between the collapsed title and the key bar.
  // Fit the entire set there without changing the spacing on keyboard show.
  const compact = useWindowDimensions().height < 740 && !large;
  const figure = Math.min(figureSize(draft.weight, draft.reps), compact ? COMPACT_FIGURE_SIZE : FIGURE_SIZE);
  const last = previousSetTarget(current.set, current.movement.sets, previous);
  // The set's target and its one line saying why.
  const target = setTargetFor(current.set, current.movement.sets, targets);
  // On the movement's last set the line opens "Target, or more": a target is a floor.
  const lastOfMovement = isLastSet(current.set, current.movement.sets);
  // A movement never trained before, with nothing to start from: how to pick its first weight.
  const firstHint = !target ? firstTimeHint(current.movement, targets, bodyweight) : null;
  const targetWord = target ? targetLabel(target, lastOfMovement) : bodyweight ? 'Bodyweight' : FIRST_TIME;
  const targetText = target
    ? targetLine(target, { scale: effortScale, lastSet: lastOfMovement })
    : bodyweight ? 'Bodyweight · Reps are enough' : firstHint;
  // Last time's note, only when it was written the last time this movement
  // was done: a note from months back ("Smith today") is not about today.
  const noteBefore = previousNotes[current.movement.exerciseId];
  const lastNote = noteBefore && noteBefore.note !== current.movement.note &&
    history[current.movement.exerciseId]?.[0]?.workoutId === noteBefore.workoutId ? noteBefore : undefined;
  // One quiet line under the set line: a note (the person's own words) takes
  // it from the target's why, which VoiceOver still hears with the name.
  const showTargetLine = Boolean(targetText && !current.movement.note && !lastNote);
  const lastLoad = last && typeof last.weight === 'number' && last.weight > 0 ? last.weight : null;
  const lastRepCount = last && typeof last.reps === 'number' && Number.isFinite(last.reps) ? last.reps : null;
  // Last time's figure shows under its field only while the field holds
  // another value: "last 80" under an 80 only repeats the figure, "last 8"
  // under a 9 says something. Hidden, it keeps its line, so nothing moves,
  // and it comes back as soon as the field is edited away from last time's.
  const lastWeight = lastLoad !== null && differsFromLast(draft.weight, lastLoad) ? formatLoad(lastLoad) : null;
  const lastReps = lastRepCount !== null && differsFromLast(draft.reps, lastRepCount) ? lastRepCount : null;
  // With a target the figures show the target or last time, never both: the
  // fields hold the target (its line already says how it relates to last
  // time), and a field edited away from it shows the target under it. On a
  // weight 10% or more away the target no longer applies ("target 100" under
  // 30 reads as a mistake), so nothing shows.
  const farFromTarget = Boolean(target && weight !== null && Math.abs(weight - target.weight) >= 0.1 * Math.max(weight, target.weight) && Math.abs(weight - target.weight) > 0.01);
  const targetWeight = target && !farFromTarget && target.weight > 0 && differsFromLast(draft.weight, target.weight) ? formatLoad(target.weight) : null;
  const targetReps = target && !farFromTarget && differsFromLast(draft.reps, target.reps) ? target.reps : null;
  // Under a field edited away from it, a first-time start reads "start", not "target".
  const [targetCaption, targetSpoken] = target?.why.kind === 'first_time' ? ['start', 'Start'] : ['target', 'Target'];
  const weightCaption = target
    ? targetWeight ? { text: `${targetCaption} ${targetWeight}`, spoken: `${targetSpoken}, ${targetWeight} pounds` } : null
    : lastWeight ? { text: `last ${lastWeight}`, spoken: `Last time, ${lastWeight} pounds` } : null;
  const repsCaption = target
    ? targetReps !== null ? { text: `${targetCaption} ${targetReps}`, spoken: `${targetSpoken}, ${targetReps} reps` } : null
    : lastReps !== null ? { text: `last ${lastReps}`, spoken: `Last time, ${lastReps} reps` } : null;
  // Ending a movement early with one set to go only skips that set: the quiet action says so.
  const lastSetLeft = current.movement.sets.length - current.movement.done === 1;
  // Beside Add RPE: the warm-up sets before a movement's first set, else the
  // plates for a barbell weight above the bar. Either opens the one sheet.
  const warmup = offersWarmup({ setNumber: current.setNumber, done: current.movement.done, working: weight, exercise, bar });
  const plates = isBarbellMovement(exercise) && weight !== null && weight > bar;
  const helper = warmup ? 'Warm-up' : plates ? 'Plates' : null;
  const openHelper = () => {
    haptics.tap();
    Keyboard.dismiss();
    router.push({ pathname: '/warm-up', params: { id: current.movement.exerciseId, weight: draft.weight } });
  };
  // "Set 2 of 4 · 8–10 reps" under the movement's name.
  const cardLine = [
    `Set ${current.setNumber} of ${current.movement.sets.length}`,
    current.movement.superset
      ? `superset with ${current.movement.superset.partnerName}`
      : current.movement.substitutesFor
        ? `instead of ${current.movement.substitutesFor.exercise_name ?? 'the planned movement'}`
        : null,
  ]
    .filter(Boolean)
    .join(' · ');

  // After a break or a load change today's target can sit outside the
  // program's range. Name the range so it doesn't read as a competing goal.
  const minReps = current.movement.plan?.target_reps_min;
  const maxReps = current.movement.plan?.target_reps_max;
  const range = formatRepRange(minReps, maxReps);
  const outsidePlan = target && ((minReps && target.reps < minReps) || (maxReps && target.reps > maxReps));
  const repTarget = range && outsidePlan ? `${range} planned` : range;

  const blocked = issue ?? current.blocked ?? null;
  // Why the set can't log yet (a superset's turn), as it appears.
  useAnnounce(failed ? null : blocked);

  /** Logs the set at a tap, or by itself with the time it was `done`. */
  const log = async (done?: Date) => {
    const tap = new Date();
    const tappedAt = tap.getTime();
    if (weight === null || reps === null || saving || (blocked && !done) || tappedAt - loggedAt.current < DOUBLE_TAP_MS) return;
    loggedAt.current = tappedAt;
    // By itself it is never being typed, and the keyboard may be another screen's.
    if (!done) {
      Keyboard.dismiss();
      onEditingChange(null);
    }
    // By itself it saves quietly: nobody touched anything.
    const feel = (touch: 'beat' | 'success' | 'error') => { if (!done) haptics[touch](); };
    const logged = current.set;
    const loggedReps = Math.round(reps);
    const loggedTarget = setTargetFor(logged, current.movement.sets, targets);
    const isCurrentAccount = captureAccountScope();
    // The set counts as logged now; the save runs behind it.
    const save = logSet(logged.id, weight, loggedReps, draft.rpe ?? undefined);
    // One line for VoiceOver per log: focus stays on Log set while the card
    // changes under it, so nothing else says the set saved.
    const spoken = [`Set ${current.setNumber} of ${current.movement.sets.length} ${done ? 'saved' : 'logged'}`];
    const after = afterLoggedSet(session, logged, useAppStore.getState().currentWorkout?.sets ?? []);
    // Its rest is a moment away: this set stays up until then, not the next
    // one. Otherwise the store has its numbers now, and gives back the latest
    // with Retry if it can't save.
    const stays = adaptive && (after.rest || done !== undefined);
    drafts.setState({ [key]: stays ? draft : undefined });
    if (stays) onHold({ session, current: { ...current, blocked: null }, targets });
    // The receipt already gives the result during a rest. Don't repeat
    // it beneath a different movement if that rest is ended right away.
    const result = {
      id: logged.id, weight, reps: loggedReps, key: tappedAt,
      movement: current.movement.name, setNumber: current.setNumber,
      fresh: !adaptive || !after.rest,
    };
    // Reaching the set's target gets a firmer haptic and a quiet line; a
    // missed target says nothing. A set with no target compares with last time.
    const moment = loggedTarget ? targetMoment({ weight, reps: loggedReps }, loggedTarget) : null;
    const gain = loggedTarget ? null : gainOnLastTime({ ...logged, weight, reps: loggedReps }, previous, current.movement.sets);
    if (moment) {
      feel('beat');
      onBeat({ ...result, text: moment, mark: moment === 'Target hit' ? 'check' : 'up' });
      spoken.push(moment.toLowerCase().replace(' · ', ', '));
    } else if (gain) {
      feel('beat');
      onBeat({ ...result, text: `Beat last time · ${gain}`, mark: 'up' });
      spoken.push(`beat last time, ${gain}`);
    } else {
      feel('success');
      onBeat(null);
    }
    // What comes next: a superset's partner for the same round, else more of
    // this movement, else the next in turn. A superset rests after B only.
    const chosen = useFocusStore.getState().exerciseId;
    if (after.nextExerciseId && (!chosen || chosen === logged.exercise_id)) focus(after.nextExerciseId);
    const movedOnTo = useFocusStore.getState();

    const saved = await succeeds(() => save);
    // Signed out, or the workout finished, discarded or replaced meanwhile.
    if (!isCurrentAccount() || useAppStore.getState().currentWorkout?.id !== session.workoutId) return;
    if (!saved) {
      loggedAt.current = 0;
      // Logged without an answer: an open question would keep it from saving by itself.
      setRatingFor((open) => (open === key ? null : open));
      feel('error');
      onBeat((latest) => (latest?.id === logged.id ? null : latest));
      // Nothing touched since: back to this set, with its numbers and Retry.
      if (useFocusStore.getState() === movedOnTo) focus(logged.exercise_id);
      onRelease(logged.id);
      if (!done) announce(`Set ${current.setNumber} not saved. Your numbers are kept; try again.`);
      return;
    }
    // The rest is this set's, counted from its tap, unless something came
    // after the set was done: another set, or a rest the person started. A
    // Retry keeps the time it was done, so it never repeats a rest since taken.
    if (!isOvertaken(logged.id)) {
      if (after.rest) {
        startRest(current.movement.exerciseId, adaptive ? logged.id : undefined, done ?? tap);
        const left = done ? restLeft(useRestStore.getState().session, new Date().getTime()) : restSecondsFor(current.movement.exerciseId);
        // A slow save can land while the next set is being typed. The rest takes
        // the page, and those numbers wait in their fields.
        if (adaptive && (!done || (left !== null && beforeTyping.current))) {
          Keyboard.dismiss();
          onEditingChange(null);
        }
        if (left !== null) spoken.push(`rest ${spokenClock(left)}`);
      } else if (useRestStore.getState().session?.workoutId === session.workoutId) {
        // The previous round's countdown no longer applies between A
        // and B, or after the last planned set.
        stopRest();
      }
    }
    onRelease(logged.id);
    if (!liveSessionModel()?.current) spoken.push('all sets logged');
    announce(spoken.join(', '));
  };

  const bump = (field: 'weight' | 'reps', delta: number) => {
    setDraft((existing) => {
      const value = parseNumber(existing[field]) ?? 0;
      // 12.7 − 5 is 7.7, not 7.699999999999999
      const next = Math.round(Math.max(0, value + delta) * 100) / 100;
      return { ...existing, [field]: String(next) };
    });
    haptics.select();
  };

  const pickRpe = () => chooseRpe((rpe) => setDraft((existing) => ({ ...existing, rpe })));

  useImperativeHandle(ref, () => ({
    cancel: () => {
      if (beforeTyping.current?.key === key) drafts.setState({ [key]: beforeTyping.current.original });
      Keyboard.dismiss();
    },
    bump,
    focusReps: () => repsField.current?.focus(),
    magicLog: () => {
      if (blocked) return announce(blocked);
      if (!ready) return announce(weight === null ? (reps === null ? 'Enter the weight and reps first' : 'Enter the weight first') : 'Enter the reps first');
      haptics.tap();
      void log();
    },
    resend: () => {
      // Being typed or rated, or changed since: it waits for its own Retry.
      if (!failed || saving || editing || ratingFor === key || !ready || !isAsLogged(edited, unsaved, bodyweight)) return false;
      // A superset's turn, as it is now: its partner may have just been sent.
      if (issue || liveSessionModel()?.current?.blocked) return false;
      void log(new Date(unsaved.completed_at ?? Date.now()));
      return true;
    },
  }));

  if (adaptive) {
    const startTyping = (field: SetField) => {
      setRatingFor(null);
      startEditing(field);
      if (beforeTyping.current?.key !== key) beforeTyping.current = { key, original: drafts.getState()[key] };
    };
    const open = () => {
      Keyboard.dismiss();
      openMovement(current.movement.exerciseId);
    };
    const line = [cardLine, outsidePlan ? repTarget : null].filter(Boolean).join(' · ');
    const note = [current.movement.note, lastNote ? `Last time · ${lastNote.note}` : null].filter(Boolean).join('\n');
    const cue = note || (showTargetLine && target?.why.kind !== 'repeat' ? targetText : null);
    return (
      <WorkingSet
        first={session.doneCount === 0}
        name={current.movement.name}
        line={line}
        spoken={speak([current.movement.name, line, targetText].filter(Boolean).join(', '))}
        open={open}
        editing={!!editing}
        numbers={
          <WorkoutNumbers
            bodyweight={bodyweight}
            step={targets.get(current.movement.exerciseId)?.step ?? 5}
            editing={editing}
            onFocus={startTyping}
            onBlur={(field) => onEditingChange((active) => active === field ? null : active)}
            weight={{
              ref: weightField,
              value: draft.weight,
              caption: weightCaption,
              onChange: (text) => setDraft((existing) => ({ ...existing, weight: text })),
              onNext: () => repsField.current?.focus(),
            }}
            reps={{
              ref: repsField,
              value: draft.reps,
              caption: repsCaption,
              onChange: (text) => setDraft((existing) => ({ ...existing, reps: text })),
            }}
          />
        }
        cue={ratingFor === key ? null : beat?.fresh ? (
          <BeatLine key={beat.key} text={beat.text} mark={beat.mark} />
        ) : cue ? (
          <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 3} style={{ textAlign: 'center' }}>{cue}</BlancText>
        ) : null}
        extras={ratingFor === key ? (
          <EffortChoices
            scale={effortScale}
            value={draft.rpe}
            choose={(rpe) => {
              setDraft((existing) => ({ ...existing, rpe }));
              setRatingFor(null);
            }}
            close={() => setRatingFor(null)}
          />
        ) : (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={effortChip(draft.rpe, effortScale).accessibilityLabel}
              onPress={() => { haptics.select(); setRatingFor(key); }}
              style={{ flexDirection: 'row', gap: 6, alignItems: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 }}>
              <BlancText variant="secondary" tone="graphite">{effortChip(draft.rpe, effortScale).label}</BlancText>
              <SymbolView name="chevron.down" size={10} tintColor={c.graphite} />
            </Pressable>
            {helper ? <Pressable style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 }} accessibilityRole="button"  accessibilityLabel={helper === 'Warm-up' ? 'Warm-up sets' : `Plates for ${weight} pounds`} onPress={openHelper}><BlancText variant="secondary" tone="graphite">{helper}</BlancText></Pressable> : null}
            <SkipAction movement={current.movement} onSkip={onSkip} />
          </>
        )}
        message={failed || blocked ? (
          <BlancText variant="footnote" tone={failed || issue ? 'live' : 'graphite'} style={{ textAlign: 'center' }}>
            {failed && !issue ? 'Not saved. Your numbers are kept. Try again.' : blocked}
          </BlancText>
        ) : null}
        saving={saving}
        failed={failed}
        ready={ready && !blocked}
        log={() => void log()}
      />
    );
  }
  return (
    <View ref={cardRef} collapsable={false} onLayout={onMeasureHeader}>
      <Label style={{ marginTop: 14, paddingLeft: 18, paddingRight: 16, paddingTop: 18, paddingBottom: compact ? 10 : 18 }}>
        {/* Keyed by movement so a switch fades the new movement in instead of jumping. */}
        <Animated.View key={current.movement.exerciseId} entering={FadeIn.duration(220)}>
          {/* The header block fades as it passes under the collapsed bar, which then names the movement. */}
          <Animated.View style={headerStyle}>
            <View ref={headerRef} collapsable={false} onLayout={onMeasureHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                {/* The name and its line open the movement's sets, note and swap, like ⋯. */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={speak([current.movement.name, cardLine, repTarget, targetText].filter(Boolean).join(', '))}
                  accessibilityHint="Opens its sets, note and swap"
                  onPress={() => {
                    haptics.tap();
                    openMovement(current.movement.exerciseId);
                  }}
                  onLongPress={() => {
                    haptics.select();
                    openMovement(current.movement.exerciseId);
                  }}
                  style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.55 : 1 })}>
                  <BlancText variant="title" numberOfLines={large ? undefined : 2}>
                    {current.movement.name}
                  </BlancText>
                  {/* Where the set stands, then what it asks for: the rep target in ink, the one instruction on the card. */}
                  <BlancText variant="secondary" tone="graphite" style={{ marginTop: 2 }}>
                    {cardLine}
                    {repTarget ? (
                      <BlancText variant="secondary" weight="500">
                        {cardLine ? ' · ' : ''}
                        {repTarget}
                      </BlancText>
                    ) : null}
                  </BlancText>
                  {/* The set's target: why the figures below hold what they do, in one quiet line. */}
                  {showTargetLine && targetText ? (
                    <BlancText variant="secondary" numberOfLines={large ? undefined : 2} style={{ marginTop: 6 }}>
                      <BlancText variant="secondary" weight="600">
                        {targetWord}
                      </BlancText>
                      {targetText.slice(targetWord.length)}
                    </BlancText>
                  ) : null}
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${current.movement.name}: sets, note and swap`}
                  onPress={() => {
                    haptics.tap();
                    openMovement(current.movement.exerciseId);
                  }}
                  // A full 44 pt target, the glyph kept on the card's trailing text edge.
                  style={({ pressed }) => ({ width: 44, height: 44, marginTop: -8, marginRight: -12, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
                  {/* The app's one in-content "more": a bare ellipsis in graphite. */}
                  <SymbolView name="ellipsis" size={17} weight="semibold" tintColor={c.graphite} />
                </Pressable>
              </View>
              {/* The card's notes are one quiet level with the set line: its size, in graphite. */}
              {current.movement.note ? (
                <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 2} style={{ marginTop: 6 }}>
                  {current.movement.note}
                </BlancText>
              ) : null}

              {lastNote ? (
                <Animated.View key="note" entering={FadeIn.duration(220)} style={{ marginTop: 4 }}>
                  {/* Labelled as the person's own note from last time, like the target's line. */}
                  <BlancText
                    variant="secondary"
                    tone="graphite"
                    numberOfLines={large ? undefined : 2}
                    accessibilityLabel={`Your note last time: ${lastNote.note}`}>
                    <BlancText variant="secondary" tone="graphite" weight="600">
                      Last time
                    </BlancText>
                    {` · ${lastNote.note}`}
                  </BlancText>
                </Animated.View>
              ) : null}
            </View>
          </Animated.View>

          <FigureRow
            compact={compact}
            size={figure}
            feedback={beat?.fresh && !weightCaption && !repsCaption ? (
              <BeatLine
                key={beat.key}
                text={`${beat.movement === current.movement.name ? `Set ${beat.setNumber}` : beat.movement} · ${beat.text}`}
                mark={beat.mark}
                caption
              />
            ) : null}
            weight={
              <BigValue
                ref={weightField}
                value={draft.weight}
                unit={bodyweight ? 'lb added' : 'lb'}
                size={figure}
                caption={weightCaption?.text}
                spokenCaption={weightCaption?.spoken}
                accessibilityLabel={bodyweight ? 'Added weight in pounds, optional' : 'Weight in pounds'}
                onNext={() => repsField.current?.focus()}
                onChange={(text) => setDraft((existing) => ({ ...existing, weight: text }))}
                onFocus={() => startEditing('weight')}
                onBlur={() => onEditingChange((field) => (field === 'weight' ? null : field))}
              />
            }
            reps={
              <BigValue
                ref={repsField}
                value={draft.reps}
                unit="reps"
                size={figure}
                integer
                caption={repsCaption?.text}
                spokenCaption={repsCaption?.spoken}
                accessibilityLabel="Reps"
                onChange={(text) => setDraft((existing) => ({ ...existing, reps: text }))}
                onFocus={() => startEditing('reps')}
                onBlur={() => onEditingChange((field) => (field === 'reps' ? null : field))}
              />
            }
          />

          {/* How hard the set was (RIR or RPE) is the one value to set beside the figures; Skip is a quiet word at the far side. */}
          <View
            style={
              large
                ? { alignItems: 'flex-start', gap: 6, marginTop: 12 }
                : { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: compact ? 4 : 12 }
            }>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Chip {...effortChip(draft.rpe, effortScale)} haptic={false} onPress={pickRpe} />
              {helper ? (
                <Chip
                  label={helper}
                  accessibilityLabel={helper === 'Warm-up' ? 'Warm-up sets' : `Plates for ${weight} pounds`}
                  accessibilityHint={helper === 'Warm-up' ? 'Lists warm-ups to tick off, and the plates to load' : 'Shows the plates to load on each side'}
                  haptic={false}
                  onPress={openHelper}
                />
              ) : null}
            </View>
            {/* For this workout only; the program keeps it. With a set logged it ends the movement early, keeping those
                sets; with one set left, that set is all it drops, so it says so. */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                current.movement.done === 0
                  ? `Skip ${current.movement.name}`
                  : lastSetLeft
                    ? `Skip the last set of ${current.movement.name}, keeping ${current.movement.done} of ${current.movement.sets.length} sets`
                    : `End ${current.movement.name} early, keeping ${current.movement.done} of ${current.movement.sets.length} sets`
              }
              accessibilityHint="For this workout only. Undo brings it back."
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
              onPress={() => {
                haptics.tap();
                onSkip(current.movement);
              }}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
              <BlancText variant="footnote" tone="graphite">
                {current.movement.done === 0 ? 'Skip movement' : lastSetLeft ? 'Skip last set' : 'End early'}
              </BlancText>
            </Pressable>
          </View>

          {failed && !issue ? (
            <BlancText variant="footnote" tone="live" style={{ marginTop: 14 }}>
              Not saved. Your numbers are kept; try again.
            </BlancText>
          ) : blocked ? (
            <BlancText variant="footnote" tone={issue ? 'live' : 'graphite'} style={{ marginTop: 14 }}>
              {blocked}
            </BlancText>
          ) : null}

          <Capsule
            title={failed ? 'Retry' : 'Log set'}
            tone="effort"
            size="large"
            fill
            disabled={!ready || Boolean(blocked)}
            onPress={() => void log()}
            style={{ marginTop: compact ? 10 : 16 }}
          />
        </Animated.View>
      </Label>
    </View>
  );
}

/**
 * The live workout's movement list: isolated from CurrentSetCard so typing
 * weight or reps never rebuilds DragList or any movement row.
 */
const WorkoutMovementList = memo(function WorkoutMovementList({
  drafts,
  workoutId,
  flexible,
  movements,
  resting,
  currentExerciseId,
  currentSetNumber,
  previous,
  targets,
  onSkip,
  onBringBack,
  onFocus,
}: {
  drafts: StoreApi<SetDrafts>;
  workoutId: string;
  flexible: boolean;
  movements: Movement[];
  resting: boolean;
  currentExerciseId: string | null;
  currentSetNumber: number | null;
  previous: PreviousWorkoutSetMap;
  targets: SessionTargets;
  onSkip: (movement: Movement) => void;
  onBringBack: (movement: Pick<Movement, 'exerciseId' | 'name'>, next: boolean) => void;
  onFocus: (exerciseId: string) => void;
}) {
  const c = useBlanc();
  // Subscribe only to the values on the other rows. Keystrokes on the
  // active set don't rebuild the list or interrupt a drag.
  const parked = useStore(drafts, useShallow((state) => Object.fromEntries(
    Object.entries(state).filter(([key, draft]) => draft && !key.startsWith(`${currentExerciseId}:`)),
  )));
  // A drop saves this session's order at once (never the program); while it
  // saves rows stay put, and a failed save puts the old order back.
  const [reordering, setReordering] = useState(false);
  const [orderRevision, setOrderRevision] = useState(0);
  // The movement under the finger: a pair lifts as one, but a hold on B opens B.
  const touchedMovement = useRef<string | null>(null);
  // Written through a callback: a ref written inline in the list would keep
  // the React Compiler from memoizing the list.
  const touchMovement = useCallback((id: string) => {
    touchedMovement.current = id;
  }, []);
  // Blocks: a superset pair moves as one.
  const blocks = movementBlocks(
    movements.map((movement) => ({ id: movement.exerciseId, name: movement.name, supersetGroupId: movement.superset?.groupId })),
  );
  const byId = new Map(movements.map((movement) => [movement.exerciseId, movement]));
  // `spoken`: what VoiceOver hears once a Move up or Move down saves (the
  // row moves under its focus without a word).
  const moveBlock = async (key: string, index: number, spoken?: string) => {
    if (reordering) return;
    const ids = moveMovementBlock(blocks, key, index);
    setReordering(true);
    const result = await runCatching(() => reorderMovements(workoutId, ids));
    if (result.ok) {
      announce(spoken);
    } else {
      haptics.error();
      setOrderRevision((value) => value + 1);
      Alert.alert('Order not saved', errorMessage(result.error, 'Check your connection and try again.'));
    }
    setReordering(false);
  };

  const movementRow = (movement: Movement, blockIndex: number) => {
    const isCurrent = movement.exerciseId === currentExerciseId;
    const complete = movement.done === movement.sets.length;
    const plan = movement.plan;
    const lastSet = previous[movement.exerciseId]?.[1];
    const lastLine = lastSet ? formatSet(lastSet.weight, lastSet.reps, { unit: false }) : '';
    // The target of its next set, in place of last time when it has one.
    const nextSet = movement.sets.find((set) => !set.completed);
    const edit = nextSet ? parked[draftKey(nextSet)] : null;
    const entered = edit
      ? formatSet(parseNumber(edit.weight), parseNumber(edit.reps))
      : formatSet(nextSet?.weight, nextSet?.reps);
    const nextTarget = nextSet && !edit && !entered ? setTargetFor(nextSet, movement.sets, targets) : null;
    const hasSetsLeft = movement.sets.some((set) => !set.completed);
    // Skipping a movement part way through ends it early.
    const skipLabel = movement.done > 0 ? 'End early' : 'Skip';
    // Swipe to swap or skip a movement with sets to go and, in a flexible
    // session or for a movement added to a planned one, to take it out (asks first).
    const swipe: SwipeAction[] = [
      ...(hasSetsLeft
        ? [{ label: 'Swap', onPress: () => router.push({ pathname: '/swap', params: { id: movement.exerciseId, from: 'train' } }) }]
        : []),
      ...(hasSetsLeft && !movement.skipped ? [{ label: skipLabel, onPress: () => onSkip(movement) }] : []),
      ...(flexible || movement.added
        ? [{ label: 'Remove', destructive: true, onPress: () => confirmRemoveMovement(workoutId, movement) }]
        : []),
    ];
    // What a hold, a swipe and a drag do, for VoiceOver.
    const actions = [
      { label: 'Sets, note and swap', run: () => openMovement(movement.exerciseId) },
      ...(hasSetsLeft && !movement.skipped ? [{ label: `${skipLabel} for this workout`, run: () => onSkip(movement) }] : []),
      ...(blockIndex > 0
        ? [{ label: 'Move up', run: () => void moveBlock(blocks[blockIndex][0], blockIndex - 1, `${movement.name} moved up`) }]
        : []),
      ...(blockIndex < blocks.length - 1
        ? [{ label: 'Move down', run: () => void moveBlock(blocks[blockIndex][0], blockIndex + 1, `${movement.name} moved down`) }]
        : []),
    ];
    // Each movement ends with its own tally, drawn as every tally is: logged
    // in ink, the next set taller in red on the row up now. A finished
    // movement recedes through its name only.
    // The tally keeps room on top for that stroke; the same below centres the strokes on the row.
    const tally = (
      <Tally
        compact
        marks={movement.sets.map((set) => set.completed)}
        current={isCurrent && currentSetNumber !== null ? currentSetNumber - 1 : null}
        accessibilityLabel={`${movement.done} of ${movement.sets.length} sets done`}
        style={{ marginBottom: COMPACT_RISE }}
      />
    );
    // Up now, the card above says the rest; later rows give the target (this
    // workout's set count) and last time.
    const detail = isCurrent
      ? (resting ? 'Next' : 'Now')
      : [
          movement.superset
            ? `Superset ${movement.superset.role}`
            : movement.substitutesFor
              ? `Instead of ${movement.substitutesFor.exercise_name ?? 'the planned movement'}`
              : plan && (plan.target_reps_min || plan.target_reps_max)
                ? formatTarget(movement.sets.length, plan.target_reps_min, plan.target_reps_max)
                : null,
          edit || entered ? (entered ? `next ${entered}` : 'In progress') : nextTarget ? `target ${targetFigures(nextTarget)}` : lastLine ? `last ${lastLine}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
    // VoiceOver hears the target with its units: "target 100 pounds × 11 reps".
    const spokenDetail = nextTarget && !isCurrent ? speak(detail.replace(`target ${targetFigures(nextTarget)}`, `target ${targetFigures(nextTarget, true)}`)) : detail;
    const row = movement.endedEarly ? (
      // Ended early: done with the sets logged, which stay and count. A tap
      // brings the rest back as the one up now.
      <Row
        quiet
        title={movement.name}
        value={`Ended early · ${movement.done} of ${movement.sets.length}`}
        accessibilityLabel={`${movement.name}, ended early, ${movement.done} of ${movement.sets.length} sets logged. Bring back`}
        onPress={() => onBringBack(movement, true)}
        actions={actions}
      />
    ) : movement.skipped ? (
      // Skipped for this workout; a tap brings it back as the one up now.
      <Row
        quiet
        title={movement.name}
        value="Skipped"
        accessibilityLabel={`${movement.name}, skipped. Bring back`}
        onPress={() => onBringBack(movement, true)}
        actions={actions}
      />
    ) : complete ? (
      // Finished movements open their sets, to correct one.
      <Row
        quiet
        title={movement.name}
        trailing={tally}
        accessibilityLabel={`${movement.name}, done, ${movement.done} sets. Show sets`}
        onPress={() => openMovement(movement.exerciseId)}
        actions={actions}
      />
    ) : (
      // Up now, a tap opens its sets; any other row becomes the one up next, in place.
      <Row
        title={movement.name}
        detail={detail || undefined}
        trailing={tally}
        accessibilityLabel={[movement.name, spokenDetail, `${movement.done} of ${movement.sets.length} sets done`].filter(Boolean).join(', ')}
        onPress={
          isCurrent
            ? () => openMovement(movement.exerciseId)
            : () => {
                onFocus(movement.exerciseId);
                // The card above changes; VoiceOver stays on this row.
                announce(`${movement.name}, ${resting ? 'up next' : 'up now'}`);
              }
        }
        actions={actions}
      />
    );
    // Always inside its SwipeRow (swipe off when it has no actions), so logging a
    // movement's last set doesn't remount the row and snap its tally.
    return (
      <SwipeRow name={movement.name} actions={swipe}>
        {row}
      </SwipeRow>
    );
  };

  return (
    <Section title="Movements">
      {/* Hold a movement to lift it and drag it into place; hold and let
          go for its sets, note and swap. */}
      <Label>
        <DragList
          items={blocks.map((block, blockIndex) => ({
            key: block[0],
            node: block.map((id, index) => {
              const movement = byId.get(id);
              return movement ? (
                <View key={id} onTouchStart={() => touchMovement(id)}>
                  {index > 0 ? <Hairline /> : null}
                  {movementRow(movement, blockIndex)}
                </View>
              ) : null;
            }),
          }))}
          enabled={!reordering}
          revision={orderRevision}
          // Rules start at the names, past each row's 16 pt mark.
          ruleInset={18}
          onMove={(key, index) => void moveBlock(key, index)}
          onHold={(key) => openMovement(heldMovement(blocks, key, touchedMovement.current))}
        />
        {/* Any session takes another movement; a planned one's program stays the same. */}
        <Animated.View layout={rowLayout}>
          <Hairline />
          <Row
            title="Add movement"
            leading={
              <Lead>
                <SymbolView name="plus" size={15} weight="semibold" tintColor={c.ink} />
              </Lead>
            }
            onPress={addMovement}
          />
        </Animated.View>
      </Label>
    </Section>
  );
});

/** A flexible session's name, asked for in place. */
function renameWorkout(workoutId: string, dayName: string) {
  Alert.prompt(
    'Workout name',
    undefined,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Save',
        onPress: (text?: string) => {
          const name = text?.trim().slice(0, 40);
          if (!name || name === dayName) return;
          renameSession(workoutId, name).then(
            () => haptics.success(),
            (error: unknown) => {
              haptics.error();
              Alert.alert('Not renamed', errorMessage(error, 'Could not save the workout name. Try again.'));
            },
          );
        },
      },
    ],
    'plain-text',
    dayName,
  );
}

/** The movement rows' one leading slot (a check, the skip mark or nothing), so every name starts on the same edge. */
function Lead({ children }: { children?: ReactNode }) {
  return <View style={{ width: 16, alignItems: 'center' }}>{children}</View>;
}

/** Use the space the figures already keep for captions. The next set's
 * fields and Log set must stay put when this appears and expires. */
function BeatLine({ text, mark, caption = false }: { text: string; mark: 'up' | 'check'; caption?: boolean }) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      pointerEvents="none"
      style={[{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1 }, caption && { position: 'absolute', left: 0, right: 0, bottom: 0 }]}>
      <SymbolView name={mark === 'check' ? 'checkmark' : 'arrow.up'} size={12} weight="bold" tintColor={c.ink} />
      <BlancText variant={caption ? 'meta' : 'secondary'} numberOfLines={large && !caption ? undefined : 1} adjustsFontSizeToFit={!large} minimumFontScale={0.8} style={{ flexShrink: 1, fontVariant: ['tabular-nums'] }}>
        {text}
      </BlancText>
    </Animated.View>
  );
}

/**
 * Weight × reps at the figures' shared `size`. It holds the largest figures'
 * height, so a step down in size never moves the card. At the accessibility
 * text sizes the capped figures and their grown units no longer fit side by
 * side, so "× reps" wraps under the weight when it must.
 */
function FigureRow({ weight, reps, size, feedback, compact }: { weight: ReactNode; reps: ReactNode; size: number; feedback: ReactNode; compact: boolean }) {
  // Weight and reps outgrow the card from the larger standard text sizes on;
  // the wrapping row looks the same while they still fit.
  const large = useWindowDimensions().fontScale > 1;
  // Include the caption and its gap. Otherwise more digits shrink the row
  // and move Log set upwards under the typing finger.
  const minHeight = Math.ceil((compact ? COMPACT_FIGURE_SIZE : FIGURE_SIZE) * 1.1) + CAPTION_HEIGHT + 5;
  const marginTop = compact ? 8 : 14;
  // The fields name themselves; the "×" is only drawn.
  const times = (
    <BlancText
      variant="figure"
      size={Math.round(size * 0.4)}
      tone="graphite"
      accessibilityElementsHidden
      importantForAccessibility="no"
      // Centred on the figures, above the captions under them.
      style={{ marginBottom: Math.round(size * 0.3) + CAPTION_HEIGHT + 5 }}>
      ×
    </BlancText>
  );
  return large ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 14, rowGap: 4, marginTop, minHeight }}>
      {weight}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14 }}>
        {times}
        {reps}
      </View>
      {feedback}
    </View>
  ) : (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 14, marginTop, minHeight }}>
      {weight}
      {times}
      {reps}
      {feedback}
    </View>
  );
}

function BigValue({
  ref,
  value,
  unit,
  size,
  onChange,
  onNext,
  onFocus,
  onBlur,
  accessibilityLabel,
  integer,
  caption,
  spokenCaption,
}: {
  ref: Ref<TextField>;
  value: string;
  unit: string;
  size: number;
  /** Written small under the figure: last time's value ("last 8"), only while the field holds another. Its line is kept when empty. */
  caption?: string;
  /** The caption in words; given and left out with it. */
  spokenCaption?: string;
  onChange: (text: string) => void;
  onNext?: () => void;
  onFocus: () => void;
  onBlur: () => void;
  accessibilityLabel: string;
  integer?: boolean;
}) {
  const c = useBlanc();
  const field = useRef<TextField>(null);
  const [focused, setFocused] = useState(false);
  useImperativeHandle(ref, () => field.current as TextField);
  return (
    <View>
    {/* The unit beside the number is part of the field: a tap there types too.
        The figure sits bare on the page (the owner, 2026-11-30: a ruled line
        under it read as a web form). Only while it is typed in does a soft
        fill come in behind it, as behind a chosen segment; the fill reaches
        into the gutter so the figure never moves. */}
    <Pressable
      accessible={false}
      onPress={() => field.current?.focus()}
      style={{
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: 6,
        // Hugs the figure and its unit: a longer caption below must not widen the fill.
        alignSelf: 'flex-start',
        marginHorizontal: -FIGURE_FILL_REACH,
        paddingHorizontal: FIGURE_FILL_REACH,
        borderRadius: 16,
        borderCurve: 'continuous',
        backgroundColor: focused ? c.fill : 'transparent',
      }}>
      <FigureInput
        ref={field}
        // The key bar below brings − / +, Next and Done; no system bar.
        returnKeyType="default"
        submitBehavior={onNext ? 'submit' : 'blurAndSubmit'}
        onSubmitEditing={onNext}
        value={value}
        fontSize={size}
        onChangeText={onChange}
        onFocus={() => {
          setFocused(true);
          onFocus();
        }}
        onBlur={() => {
          setFocused(false);
          onBlur();
        }}
        keyboardType={integer ? 'number-pad' : 'decimal-pad'}
        selectTextOnFocus
        maxLength={6}
        accessibilityLabel={accessibilityLabel}
      />
      {/* The field's label names the unit. React Native can't line a text
          field's baseline up with text beside it, so the unit is lifted onto
          the figure's baseline by the measured difference. */}
      <BlancText
        variant="secondary"
        tone="graphite"
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={{ transform: [{ translateY: -Math.round(size * 0.043 * 2) / 2 }] }}>
        {unit}
      </BlancText>
    </Pressable>
    {/* Last time under its own figure, as a paper log keeps the last session in the margin. */}
    <BlancText
      variant="meta"
      tone="graphite"
      accessibilityLabel={spokenCaption}
      accessibilityElementsHidden={!caption}
      importantForAccessibility={caption ? 'auto' : 'no-hide-descendants'}
      numberOfLines={1}
      style={{ marginTop: 5, minHeight: CAPTION_HEIGHT, opacity: caption ? 1 : 0 }}>
      {caption || ' '}
    </BlancText>
    </View>
  );
}

/** How far the typing fill reaches past the figure and its unit on each side. */
const FIGURE_FILL_REACH = 10;

/** The last-time caption's line under each figure (Menlo 12 on a 16 pt line), kept even when empty so the card doesn't move. */
const CAPTION_HEIGHT = 16;

/**
 * The key bar's text grows no further than this, like iOS's own bars above
 * the keyboard: its three keys must share one row at every text size.
 */
const KEY_BAR_MAX_SCALE = 2;
const KEY_BAR_HEIGHT = 52;

/** Quick steps that ride on the number pad, plus Next (weight to reps) or Done (the pad has no return key). */
function KeyBar({
  step,
  spokenStep,
  onShow,
  onMinus,
  onPlus,
  onNext,
}: {
  step: string;
  /** The step in words for VoiceOver: "5 pounds", "1 rep". */
  spokenStep: string;
  onShow: (keyboardTop: number) => void;
  onMinus: () => void;
  onPlus: () => void;
  onNext?: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const { height } = useWindowDimensions();
  const pad = useKeyboardState((state) => state.height);
  useEffect(() => {
    if (!large && pad > 0) onShow(height - pad);
  }, [height, large, onShow, pad]);
  // Use a native button for every tap, including a quick pair of +5s.
  const key = (label: string, onPress: () => void, accessibilityLabel: string) => (
    <KeyPress
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      // 36 points drawn, 44 or more to touch.
      hitSlop={{ top: 8, bottom: 8 }}
      style={({ pressed }) => ({
        ...(large ? { minHeight: 36, paddingVertical: 6 } : { height: KEY_BAR_HEIGHT - 16 }),
        paddingHorizontal: 14,
        borderRadius: 18,
        justifyContent: 'center',
        backgroundColor: pressed ? c.pressed : c.fill,
      })}>
      <BlancText variant="secondary" weight="600" maxFontSizeMultiplier={KEY_BAR_MAX_SCALE}>
        {label}
      </BlancText>
    </KeyPress>
  );
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: c.ground,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: c.hairline,
      }}>
      {key(`− ${step}`, onMinus, `Minus ${spokenStep}`)}
      {key(`+ ${step}`, onPlus, `Plus ${spokenStep}`)}
      <View style={{ flex: 1 }} />
      {onNext
        ? key(
            'Next',
            () => {
              haptics.tap();
              onNext();
            },
            'Next, reps',
          )
        : key(
            'Done',
            () => {
              haptics.tap();
              Keyboard.dismiss();
            },
            'Done',
          )}
    </View>
  );
}

/** No live workout: start today's planned day or any other, or a flexible session. */
function StartWorkout() {
  const mode = useAppStore((state) => state.workoutMode);
  return mode === 'flexible' ? <StartFlexible /> : <StartPlanned />;
}

/** Header items before a session: History, then the schedule and Program (programs, quick starts, training mode). */
function useStartHeader(title: string) {
  const mode = useAppStore((state) => state.workoutMode);
  const hasSplit = useAppStore((state) => Boolean(state.activeSplit));
  const early = useEarlyAccess();
  // Built once per mode, so typing on the screen never re-sends the header.
  const options = useMemo(
    () => ({
        title,
        unstable_headerRightItems: () => [
          {
            type: 'button',
            label: 'History',
            icon: { type: 'sfSymbol', name: 'clock.arrow.circlepath' },
            onPress: () => {
              haptics.tap();
              router.push('/train/history');
            },
          },
          {
            type: 'menu',
            label: 'Training options',
            icon: { type: 'sfSymbol', name: 'ellipsis' },
            menu: {
              items: [
                ...(mode === 'split' && hasSplit
                  ? [
                      {
                        type: 'action' as const,
                        label: 'Schedule',
                        icon: { type: 'sfSymbol' as const, name: 'calendar' as const },
                        onPress: () => {
                          haptics.tap();
                          router.push('/schedule');
                        },
                      },
                    ]
                  : []),
                {
                  // Programs, quick starts and how Train works.
                  type: 'action',
                  label: 'Program',
                  icon: { type: 'sfSymbol', name: 'list.bullet.rectangle' },
                  onPress: () => {
                    haptics.tap();
                    router.push('/train/program');
                  },
                },
                // GPS runs are an early feature until a real run is checked on the release build.
                ...(early
                  ? [
                      {
                        type: 'action' as const,
                        label: 'Run',
                        icon: { type: 'sfSymbol' as const, name: 'figure.run' as const },
                        onPress: () => {
                          haptics.tap();
                          router.push('/run');
                        },
                      },
                    ]
                  : []),
              ],
            },
          },
        ],
      }) satisfies ComponentProps<typeof Stack.Screen>['options'],
    [title, mode, hasSplit, early],
  );
  return <Stack.Screen options={adaptive ? { title, headerShown: false } : options} />;
}

/** Program mode: today's card by the schedule, then any other day to start instead. */
function StartPlanned() {
  const large = useLargeText();
  const split = useAppStore((state) => state.activeSplit);
  const { starting, start } = useStartSession();
  const plan = useTodayPlan();
  const header = useStartHeader('Train');
  // Another day looked at in place of today's: nothing starts until Start.
  const [chosen, setChosen] = useState<string | null>(null);
  const height = usePageHeight() - 12;
  const { refreshing, refresh } = useAccountRefresh();
  // The account's day, as the card below: the week moves on with it overnight.
  const dayKey = useAccountDay((state) => state.dayKey);
  const week = plan.schedule
    ? differenceInCalendarWeeks(parseISO(dayKey), parseISO(`${plan.schedule.startDate}T00:00:00`), TRAINING_WEEK) + 1
    : null;
  // How finishing another day moves the plan.
  const otherNote = !plan.schedule
    ? null
    : !plan.adaptiveSchedulingEnabled
      ? 'Your saved schedule stays as it is.'
      : plan.schedule.mode === 'fixed'
        ? 'Finishing a different day shifts the sessions after it.'
        : 'Finishing a different day moves the next session on from it.';
  // The day the card above offers, or shows as done today, is not offered again.
  const planned = plan.hero.kind === 'planned' ? plan.hero.day.id : null;
  const finished = useFinishedToday(plan.hero.kind === 'done');
  // While the plan, or History's read of today's workout, loads the list waits,
  // so a day is never offered and then taken back.
  const holding = plan.hero.kind === 'loading' || (plan.hero.kind === 'done' && finished === undefined);
  const otherDays = split && !holding ? split.days.filter((day) => day.id !== planned && day.id !== finished?.splitDayId) : [];

  if (adaptive) {
    const offered = plan.hero.kind === 'planned' ? plan.hero.day : plan.hero.kind === 'rest' ? plan.upNext : null;
    const other = split && !holding && chosen !== offered?.id ? split.days.find((day) => day.id === chosen) ?? null : null;
    const day = other ?? offered;
    const resting = !other && plan.hero.kind === 'rest';
    return (
      <>
        {header}
        <TabScroll masthead restoreTabsOnExit refresh={{ refreshing, refresh }}>
          {/* The page fills the screen, with the plan's own links at its foot. */}
          <View style={{ minHeight: height }}>
            <TrainMasthead scheduled={Boolean(split)} />
            {day ? (
              // As tall as the working set's page, so its first lift sits where Start puts it.
              <View style={{ minHeight: Math.min(height, WORKING_HEIGHT) - 60 }}>
                <StartDay
                  key={day.id}
                  day={day}
                  // "Tomorrow · Upper A" on a rest day; the day alone when it is today's.
                  label={resting && plan.next ? plan.next : day.day_name}
                  action={resting ? 'Start today' : 'Start'}
                  note={other ? otherNote : null}
                  back={other ? { title: offered ? `Back to ${offered.day_name}` : 'Back', onPress: () => setChosen(null) } : null}
                />
              </View>
            ) : (
              <View style={{ flexGrow: 1 }}>
                <PlanCard hero={plan.hero} next={plan.next} upNext={plan.upNext} fixedDays={plan.schedule?.mode === 'fixed'} place="train" seeded={plan.seeded} />
                {plan.hero.kind === 'done' && plan.upNext ? <NextDay key={plan.upNext.id} day={plan.upNext} when={nextWhen(plan)} /> : null}
              </View>
            )}
            <View style={{ flexGrow: 1 }} />
            {split ? <PlanLinks days={holding ? [] : split.days} shown={day?.id ?? null} planned={planned} choose={setChosen} /> : null}
          </View>
        </TabScroll>
      </>
    );
  }

  return (
    <>
      {header}
      <TabScroll refresh={{ refreshing, refresh }}>
        {/* Without a program the card below says so. */}
        {split ? (
          <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 2 }}>
            {[split.name, week && week >= 1 ? `week ${week}` : null].filter(Boolean).join(' · ')}
          </BlancText>
        ) : null}
        <PlanCard hero={plan.hero} next={plan.next} upNext={plan.upNext} fixedDays={plan.schedule?.mode === 'fixed'} place="train" seeded={plan.seeded} />
        {otherDays.length > 0 ? (
          // Arrives with the card's fade, once its rows are known.
          <Animated.View entering={FadeIn.duration(220)}>
            <Section page title="Other days">
              <Label>
                {otherDays.map((day, index) => {
                  const startButton = (
                    <Capsule
                      title={starting === day.id ? 'Starting' : 'Start'}
                      // Each day's button names its day.
                      accessibilityLabel={`${starting === day.id ? 'Starting' : 'Start'} ${day.day_name}`}
                      variant="quiet"
                      tone="effort"
                      busy={starting === day.id}
                      disabled={starting !== null}
                      onPress={() => void start(day.id)}
                    />
                  );
                  return (
                    <View key={day.id}>
                      {index > 0 ? <Hairline /> : null}
                      <Row title={day.day_name} detail={dayLine(day)} trailing={large ? undefined : startButton} />
                      {/* At the accessibility text sizes the button would squeeze the day's words: it goes under them. */}
                      {large ? <View style={{ paddingLeft: 18, paddingRight: 16, paddingBottom: 12 }}>{startButton}</View> : null}
                    </View>
                  );
                })}
              </Label>
              {otherNote ? <FormNote>{otherNote}</FormNote> : null}
            </Section>
          </Animated.View>
        ) : null}
      </TabScroll>
    </>
  );
}

/** When the next session is, on a fixed schedule: in order promises only which one it is. */
function nextWhen(plan: Pick<ReturnType<typeof useTodayPlan>, 'next' | 'upNext' | 'schedule'>): string | null {
  const suffix = plan.upNext ? ` · ${plan.upNext.day_name}` : '';
  return plan.schedule?.mode === 'fixed' && suffix && plan.next?.endsWith(suffix) ? plan.next.slice(0, -suffix.length) : null;
}

const FLEX_NAME_LIMIT = 40;

/** Flexible mode: name the session (or pick a quick start) and build it as you go. */
function StartFlexible() {
  const c = useBlanc();
  const templates = useAppStore((state) => state.flexTemplates);
  const fetchFlexTemplates = useAppStore((state) => state.fetchFlexTemplates);
  const startFlexibleWorkout = useAppStore((state) => state.startFlexibleWorkout);
  const header = useStartHeader('Train');
  const [name, setName] = useState('');
  // The field keeps its own text while typing (a controlled field can lose
  // keystrokes typed during a re-render); a quick start remounts it filled.
  const [field, setField] = useState({ key: 0, text: '' });
  // Picking the routine and naming today's copy are independent. A
  // one-off name must not silently drop the selected exercises.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const template = templates.find((entry) => entry.id === selectedId);
  const movements = template ? visibleTemplateItems(template).map((item) => item.exercise_name || 'Exercise').join(' · ') : '';
  const [starting, setStarting] = useState(false);
  const label = name.trim();
  const refreshTemplates = useCallback(() => fetchFlexTemplates({ force: true }), [fetchFlexTemplates]);
  const { refreshing, refresh } = useAccountRefresh(refreshTemplates);

  useEffect(() => {
    void fetchFlexTemplates();
  }, [fetchFlexTemplates]);

  const start = async (title = label) => {
    if (!title || starting) return;
    if (selectedId && !template) {
      setSelectedId(null);
      Alert.alert('Quick start unavailable', 'Choose another quick start or tap Start again for an empty session.');
      return;
    }
    Keyboard.dismiss();
    setStarting(true);
    const result = await runCatching(() => startFlexibleWorkout(title, template?.label ?? null));
    if (!result.ok) {
      haptics.error();
      Alert.alert('Could not start', errorMessage(result.error, 'Check your connection and try again.'));
    } else if (!result.value) {
      haptics.error();
      Alert.alert('Finish your other workout first', 'A program session from today is still open.');
    } else {
      haptics.success();
    }
    setStarting(false);
  };

  return (
    <>
      {header}
      <TabScroll
        masthead={adaptive}
        restoreTabsOnExit={adaptive}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        refresh={{ refreshing, refresh }}>
        {adaptive ? <TrainMasthead /> : null}
        <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: adaptive ? 24 : 2 }}>
          Flexible · build today as you go
        </BlancText>

        <Section title="What are you training?" style={{ marginTop: 18 }}>
          {/* The field fills the card's height, so a tap anywhere on it types. */}
          <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 3 }}>
            <TextInput
              key={field.key}
              defaultValue={field.text}
              onChangeText={setName}
              placeholder="Upper, push, arms…"
              placeholderTextColor={c.graphite}
              maxLength={FLEX_NAME_LIMIT}
              autoCorrect={false}
              returnKeyType="go"
              onSubmitEditing={({ nativeEvent }) => void start(nativeEvent.text.trim())}
              selectionColor={c.ink}
              accessibilityLabel="What are you training?"
              lineBreakModeIOS="tail"
              style={[typeScale.field, { color: c.ink, padding: 0, minHeight: 44 }]}
            />
          </Label>
        </Section>

        {templates.length > 0 ? (
          <Section title="Quick start">
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginHorizontal: space.inset }}>
              {templates.slice(0, 6).map((entry) => (
                <Chip
                  key={entry.id}
                  label={entry.label}
                  selected={selectedId === entry.id}
                  onPress={() => {
                    const chosen = selectedId === entry.id ? null : entry;
                    setSelectedId(chosen?.id ?? null);
                    // Keep a name the person typed, including when tapping
                    // the selected chip again to start with no movements.
                    if (label && label !== template?.label) return;
                    const text = chosen?.label ?? '';
                    setName(text);
                    setField((value) => ({ key: value.key + 1, text }));
                  }}
                />
              ))}
            </View>
          </Section>
        ) : null}

        <Capsule
          title={label ? `Start ${label}` : 'Start session'}
          tone="effort"
          size={adaptive ? 'regular' : 'large'}
          fill={!adaptive}
          busy={starting}
          disabled={!label}
          onPress={() => void start()}
          style={{ marginHorizontal: space.inset, marginTop: space.section, alignSelf: adaptive ? "center" : "stretch" }}
        />
        {template ? (
          <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 8 }}>
            {quickStartLine(template)}
            {movements ? `\n${movements}` : ''}
          </BlancText>
        ) : null}
      </TabScroll>
    </>
  );
}
