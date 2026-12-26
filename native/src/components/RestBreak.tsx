import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Pressable, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';

import { MAX_REST_INPUT_SECONDS, type RestTimerSession } from '@/lib/restTimer';
import { announce, speak, spokenClock, useLargeText, useReduceMotion } from '~/lib/accessibility';
import { formatClock, formatSet } from '~/lib/format';
import { GLASS_HEIGHT } from '~/lib/pourModel';
import { adjustRest, pauseRest, restLeft, restSecondsFor, resumeRest, stopRest, useRestStore } from '~/lib/rest';
import { REST_CONTROL_EXTEND_SECONDS as step } from '~/lib/restControls';
import type { Movement, SessionModel } from '~/lib/session';
import { answerRestAlerts, canOfferRestAlerts, scheduleRestEndNotification } from '~/platform/restNotifications';
import { editorial, useBlanc } from '~/theme/blanc';
import { roleScale } from '~/theme/textSize';

import { BlancText } from './BlancText';
import { CapsuleGroup } from './Capsule';
import { between, MainAction, pageInset, row, Rule, tap, TextAction, usePageHeight } from './DailyPage';
import { useSecondClock } from './LiveClock';
import { isCustomRest, RestLengthTrack, SaveRestLength, unsavedRestLength } from './RestLength';
import { RollingText } from './RollingText';
import { SkipAction } from './SkipAction';
import { WorkoutGlass } from './WorkoutGlass';

export type SetMoment = { id: string; weight: number; reps: number; text: string };

export function speakTime(prefix = '') {
  const left = restLeft(useRestStore.getState().session, Date.now());
  if (left !== null) announce(`${prefix}${spokenClock(left)} left`);
}

export function toggleRest() {
  const status = useRestStore.getState().session?.status;
  if (status === 'running') {
    pauseRest();
    speakTime('Rest paused, ');
  } else if (status === 'paused') {
    resumeRest();
    speakTime('Rest resumed, ');
  }
}

function useRestClock(rest: RestTimerSession) {
  const paused = rest.status === 'paused';
  const now = useSecondClock(!paused);
  // The shared second tick can predate a resume by a fraction of a second.
  const left = Math.min(rest.remainingSeconds, restLeft(rest, now) ?? 0);
  return { paused, left, time: formatClock(left) };
}

/** Only the return control ticks while a movement is being dragged. */
export function BackToRest({ rest, back }: { rest: RestTimerSession; back: () => void }) {
  const c = useBlanc();
  const { paused, left, time } = useRestClock(rest);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Back to rest, ${paused ? 'paused, ' : ''}${spokenClock(left)} left`}
      onPress={() => tap(back)}
      style={({ pressed }) => [row, { minHeight: 44, flexShrink: 1, flexWrap: 'wrap', alignContent: 'center', opacity: pressed ? 0.6 : 1 }]}>
      <SymbolView name="chevron.left" size={15} weight="medium" tintColor={c.ink} />
      <BlancText weight="500" size={19}>{paused ? 'Paused' : 'Rest'}</BlancText>
      <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>{time}</BlancText>
    </Pressable>
  );
}

function Countdown({ rest }: { rest: RestTimerSession }) {
  const { width, fontScale } = useWindowDimensions();
  const c = useBlanc();
  const { paused, left, time } = useRestClock(rest);
  const size = Math.floor(Math.min(42, (width - 48) / (time.length * 0.57 * roleScale('figure', fontScale))));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${paused ? 'Rest paused' : 'Rest'}, ${spokenClock(left)} left`}
      accessibilityHint={paused ? 'Resume rest' : 'Pause rest'}
      onPress={() => tap(toggleRest)}
      style={({ pressed }) => ({ alignItems: 'center', gap: 5, opacity: pressed ? 0.6 : 1 })}>
      <BlancText variant="secondary" tone="graphite">{paused ? 'Paused' : 'Rest'}</BlancText>
      <View style={[row, { gap: 14 }]}>
        <SymbolView name={paused ? 'play.fill' : 'pause.fill'} size={17} tintColor={c.graphite} />
      <RollingText
        variant="figure"
        tone={paused ? 'graphite' : 'ink'}
        style={[editorial.figure(size), { textAlign: 'center' }]}
        spoken={false}>
        {time}
      </RollingText>
      </View>
    </Pressable>
  );
}

export function RestAdjustment({ rest, size = 'regular' }: { rest: RestTimerSession; size?: 'regular' | 'large' }) {
  const c = useBlanc();
  const { left } = useRestClock(rest);
  const button = (subtract: boolean) => {
    const disabled = subtract ? left <= step : left === 0 || rest.durationSeconds + step > MAX_REST_INPUT_SECONDS;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${subtract ? 'Subtract' : 'Add'} ${step} seconds`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => tap(() => {
          adjustRest(subtract ? -step : step);
          speakTime();
        })}
        style={({ pressed }) => ({
          minHeight: 44, width: 46, flexGrow: size === 'large' ? 1 : 0,
          alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1,
        })}>
        <SymbolView name={subtract ? 'minus' : 'plus'} size={16} weight="medium" tintColor={disabled ? c.upcoming : c.ink} />
      </Pressable>
    );
  };
  return (
    <CapsuleGroup size={size}>
      {button(true)}
      <BlancText accessible={false} variant="headline" size={size === 'large' ? 17 : 16} weight="500" style={{ alignSelf: 'center', paddingVertical: 10 }}>
        {step} s
      </BlancText>
      {button(false)}
    </CapsuleGroup>
  );
}

/**
 * The movement's saved length, under the controls that change only this rest.
 * It opens the lengths in its own place, as the effort rating does under Log
 * set. Once − or + leaves this rest at another length, Save keeps that one.
 */
function SavedLength({ rest, name, upNext }: {
  rest: RestTimerSession;
  /** The movement this rest follows; null for a rest that follows none. */
  name: string | null;
  /** The same movement is up next, so the page already names it. */
  upNext: boolean;
}) {
  const c = useBlanc();
  const { width, fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const prefs = useRestStore((state) => state.prefs);
  const chosen = useRestStore((state) => state.chosen);
  const exerciseId = rest.exerciseId ?? null;
  const length = restSecondsFor(exerciseId, prefs, chosen);
  const unsaved = unsavedRestLength(rest, length);
  // On one line a long name gives way, so Save never moves the page. Larger text wraps instead.
  const wrap = width < 360 || fontScale > 1.18;
  const save = unsaved !== null ? (
    <SaveRestLength exerciseId={exerciseId} name={name} seconds={unsaved} onSaved={() => setOpen(false)} />
  ) : null;

  if (open) {
    const title = isCustomRest(length) ? `${name ?? 'Rest length'} · ${formatClock(length)}` : name ? `${name} rest` : 'Rest length';
    return (
      <Animated.View entering={FadeIn.duration(150)}>
        <View style={[between, wrap && { flexWrap: 'wrap' }]}>
          <BlancText variant="secondary" tone="graphite" accessibilityRole="header" numberOfLines={wrap ? undefined : 1} style={{ flexShrink: 1 }}>{title}</BlancText>
          <View style={row}>
            {save}
            <TextAction label="Close rest lengths" symbol="xmark" iconOnly onPress={() => setOpen(false)} />
          </View>
        </View>
        <RestLengthTrack exerciseId={exerciseId} name={name} length={length} onChosen={() => setOpen(false)} />
      </Animated.View>
    );
  }
  const time = formatClock(length);
  const lead = upNext ? null : name ?? 'Rest length';
  const splits = lead !== null && !wrap;
  return (
    <View style={[row, { justifyContent: 'center' }, wrap && { flexWrap: 'wrap' }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name ? `Rest after each ${name} set` : 'Rest length'}, ${spokenClock(length)}`}
        accessibilityHint="Shows other lengths"
        accessibilityState={{ expanded: false }}
        onPress={() => tap(() => setOpen(true))}
        style={({ pressed }) => [row, { gap: 6, minHeight: 44, flexShrink: 1, justifyContent: 'center', paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 }]}>
        <View style={{ flexDirection: 'row', flexShrink: 1 }}>
          {/* Its own text on one line, so a long name is cut short and the time never is. */}
          {splits ? (
            <BlancText variant="secondary" tone="graphite" spoken={false} numberOfLines={1} style={{ flexShrink: 1 }}>{lead}</BlancText>
          ) : null}
          <BlancText variant="secondary" tone="graphite" spoken={false} style={{ fontVariant: ['tabular-nums'], textAlign: 'center', flexShrink: splits ? 0 : 1 }}>
            {splits ? ` · ${time}` : lead ? `${lead} · ${time}` : `${time} after each set`}
          </BlancText>
        </View>
        <SymbolView name="chevron.down" size={10} tintColor={c.graphite} />
      </Pressable>
      {save ? <Animated.View entering={FadeIn.duration(150)}>{save}</Animated.View> : null}
    </View>
  );
}

/** What the rest page holds besides the glass: the header, the timer with its controls and saved length, and what's next. */
const AROUND_GLASS = 478;

/** A rest belongs to the live workout, including changes from the lock screen. */
export function RestBreak({ rest, session, next, moment, showList, skip }: {
  rest: RestTimerSession;
  session: SessionModel;
  next: string;
  moment: SetMoment | null;
  showList: () => void;
  skip: (movement: Movement) => void;
}) {
  const c = useBlanc();
  const reduced = useReduceMotion();
  const large = useLargeText();
  const room = usePageHeight() - AROUND_GLASS;
  // Large text needs the room, and the timer comes first.
  const glassHeight = large ? 132 : Math.round(Math.max(116, Math.min(GLASS_HEIGHT, room)));
  const glass = <WorkoutGlass session={session} rest={rest} height={glassHeight} />;
  const logged = rest.loggedSetId ? session.sets.find((set) => set.id === rest.loggedSetId && set.completed) : null;
  const movement = logged ? session.movements.find((item) => item.exerciseId === logged.exercise_id) : null;
  const position = logged && movement ? movement.sets.findIndex((set) => set.id === logged.id) + 1 : 0;
  const outcome = logged && moment && logged.id === moment.id && logged.weight === moment.weight && logged.reps === moment.reps
    ? moment.text : 'Logged';
  const current = session.current;
  const label = current ? `Set ${current.setNumber} of ${current.movement.sets.length}` : 'Workout';
  const name = current?.movement.name ?? (session.movements.length ? 'All sets logged' : 'Add a movement');
  return (
    <Animated.View exiting={FadeOut.duration(100)} style={[pageInset, { flexGrow: 1, gap: 14, paddingBottom: 12 }]}>
      <View style={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: large ? 20 : 12, paddingVertical: 12 }}>
        {large ? null : glass}
        {logged && movement ? (
          <Animated.View entering={FadeIn.delay(reduced ? 0 : 145).duration(170)} style={{ maxWidth: '100%' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={speak('Edit ' + movement.name + ', set ' + position + ', ' + formatSet(logged.weight, logged.reps) + ', ' + outcome)}
              onPress={() => tap(() => router.push({ pathname: '/movement', params: { id: movement.exerciseId, edit: logged.id } }))}
              style={({ pressed }) => [row, { minHeight: 44, opacity: pressed ? 0.6 : 1 }]}>
              <SymbolView name="checkmark" size={15} tintColor={c.ink} />
              <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>
                {movement.exerciseId === current?.movement.exerciseId ? 'Set ' + position : movement.name} · {formatSet(logged.weight, logged.reps)}
              </BlancText>
              <SymbolView name="chevron.right" size={12} tintColor={c.graphite} />
            </Pressable>
            {outcome !== 'Logged' ? (
              <BlancText variant="secondary" weight="500" spoken={false} accessibilityElementsHidden style={{ textAlign: 'center' }}>{outcome}</BlancText>
            ) : null}
          </Animated.View>
        ) : null}
        <Animated.View
          entering={reduced ? FadeIn.duration(150) : FadeInDown.delay(95).duration(285)}
          style={{ width: '100%', alignItems: 'center', gap: large ? 24 : 18 }}>
          <Countdown rest={rest} />
          <View style={{ width: '100%', gap: 4 }}>
            <View style={[row, { flexWrap: 'wrap', columnGap: 14, justifyContent: 'center' }]}>
              <RestAdjustment rest={rest} />
              <MainAction title="End rest" onPress={() => {
                stopRest();
                announce('Rest ended');
              }} />
            </View>
            <SavedLength
              rest={rest}
              name={session.movements.find((item) => item.exerciseId === rest.exerciseId)?.name ?? null}
              upNext={!!rest.exerciseId && rest.exerciseId === current?.movement.exerciseId}
            />
          </View>
        </Animated.View>
        <RestAlerts />
        {large ? glass : null}
      </View>
      <Animated.View entering={FadeIn.delay(reduced ? 0 : 135).duration(195)}>
        <Rule />
        <View style={[between, { minHeight: 100, paddingVertical: large ? 14 : 8, columnGap: 16, alignItems: 'flex-start' }, large && { flexDirection: 'column' }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={speak([current && 'Next', name, label, next].filter(Boolean).join(', '))}
            accessibilityHint={current ? 'Shows sets, note and swap' : 'Shows movements'}
            onPress={() => tap(current ? () => router.push({ pathname: '/movement', params: { id: current.movement.exerciseId } }) : showList)}
            style={({ pressed }) => [
              { minHeight: 44, gap: 5, opacity: pressed ? 0.6 : 1 },
              // Its first line sits level with Reorder's.
              large ? { width: '100%' } : { flex: 1, paddingTop: 11 },
            ]}>
            <View style={row}>
              <BlancText weight="500" style={{ flexShrink: 1 }}>{current ? 'Next · ' : ''}{name}</BlancText>
              <SymbolView name="chevron.right" size={11} tintColor={c.graphite} />
            </View>
            {current ? <BlancText variant="secondary" tone="graphite">{[label, next].filter(Boolean).join(large ? '\n' : ' · ')}</BlancText> : null}
          </Pressable>
          {current ? (
            <View style={{ alignItems: large ? 'flex-start' : 'flex-end' }}>
              <TextAction label={session.movements.length > 1 ? 'Reorder' : 'Workout'} symbol="list.bullet" onPress={showList} />
              <SkipAction movement={current.movement} onSkip={skip} trailing />
            </View>
          ) : null}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

function RestAlerts() {
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    let active = true;
    void canOfferRestAlerts().then((show) => { if (active) setOffer(show); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const answer = (allow: boolean) => {
    setOffer(false);
    void answerRestAlerts(allow).then((granted) => {
      const rest = useRestStore.getState().session;
      if (granted && rest?.status === 'running') {
        return scheduleRestEndNotification(rest.endsAt, rest.nextUpLabel);
      }
    }).catch(() => {});
  };
  if (!offer) return null;
  return (
    <Animated.View entering={FadeIn.duration(150)} style={{ alignItems: 'center' }}>
      <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>Get a rest alert when your phone is locked?</BlancText>
      <View style={[row, { gap: 24, flexWrap: 'wrap', justifyContent: 'center' }]}>
        <TextAction label="Not now" onPress={() => answer(false)} />
        <TextAction label="Enable alerts" onPress={() => answer(true)} />
      </View>
    </Animated.View>
  );
}
