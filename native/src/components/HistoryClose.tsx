import { format, getDaysInMonth, parseISO } from 'date-fns';
import { useEffect, useEffectEvent, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View, type AccessibilityActionEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { resolveActivityTitle } from '@/lib/activitySessions';
import { historyWorkoutTitle } from '@/lib/historyMonth';
import type { NewRecord } from '@/lib/movementHistory';
import { getWorkoutDurationMs } from '@/lib/workoutSessions';
import { announce, speak } from '~/lib/accessibility';
import { formatMinutes } from '~/lib/format';
import { activityDetail } from '~/lib/historyDay';
import { FLICK, flickTo, held, letGo, REACH, step, type ShelfMotion } from '~/lib/historyMotion';
import { bestWords, closeSize, closeStage, GUTTER, monthTitle, stripCenter, stripDays, type Places, type Stop } from '~/lib/historyShelves';
import { editorial, useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { Rule } from './DailyPage';
import { HoldTap, menuAccessibility, type MenuAction } from './HoldMenu';
import { MonthArrow } from './MonthCalendar';

/** The words of the pieces this near the one in front are kept ready for a flick. */
const READY = 2;

type Words = { title: string; date: string; detail: string | null; best: string | null };

const dateOf = (day: string, today: string) => format(parseISO(day), day.slice(0, 4) === today.slice(0, 4) ? 'EEEE, MMMM d' : 'EEEE, MMMM d, yyyy');

/** What is written under a piece up close. */
function wordsOf(stop: Stop, bests: readonly NewRecord[], today: string): Words {
  const date = dateOf(stop.day, today);
  if (stop.kind === 'empty') return { title: 'Nothing logged', date, detail: null, best: null };
  if (stop.kind === 'activity') return { title: resolveActivityTitle(stop.activity), date, detail: activityDetail(stop.activity) || null, best: null };
  const done = stop.sets.filter((set) => set.completed).length, all = stop.sets.length;
  const sets = all === 0 ? 'No sets' : done === all ? `${all} ${all === 1 ? 'set' : 'sets'}` : `${done} of ${all} sets`;
  const ms = stop.live ? null : getWorkoutDurationMs(stop.workout);
  const length = ms && ms > 0 ? formatMinutes(Math.max(1, Math.round(ms / 60000))) : null;
  return { title: historyWorkoutTitle(stop.workout), date, detail: [stop.live ? 'In progress' : length, sets].filter(Boolean).join(' · '), best: bestWords(bests) };
}

const spoken = ({ title, date, detail, best }: Words) => speak([title, date, detail, best].filter(Boolean).join(', '));

/**
 * One piece filling the screen: its words under it, and the month along the
 * bottom. The glass is drawn behind this by the page. Flick sideways for the
 * next, slide along the strip to jump, pull down to put it back, tap it to
 * open it and hold it for what else can be done.
 */
export function HistoryClose({ open, motion, veil, stage, stops, base, front, month, today, named, places, status, hasNext, maxText, actionsOf, onTurn, onShut, onRetry }: {
  open: boolean;
  motion: ShelfMotion;
  veil: SharedValue<number>;
  stage: ReturnType<typeof closeStage>;
  stops: readonly Stop[];
  base: number;
  front: number;
  month: Date;
  today: string;
  named: ReadonlyMap<string, NewRecord[]>;
  places: Places;
  status: 'loading' | 'failed' | 'ready';
  hasNext: boolean;
  maxText: number;
  actionsOf: (stop: Stop) => { open: () => void; menu: MenuAction[] };
  onTurn: (side: -1 | 1) => void;
  onShut: () => void;
  onRetry: () => void;
}) {
  const c = useBlanc();
  const { width } = useWindowDimensions();
  const { open: openness, at, pullX, pullY } = motion;
  const last = base + stops.length - 1;
  const stop = stops[front - base] ?? null;
  const from = useSharedValue(0), axis = useSharedValue(0);

  const drag = Gesture.Pan()
    .minDistance(8)
    .onStart((event) => {
      axis.set(Math.abs(event.translationX) >= Math.abs(event.translationY) ? 1 : 2);
      from.set(at.get());
    })
    .onUpdate(({ translationX: x, translationY: y }) => {
      if (axis.get() === 1) at.set(held(from.get() - x / REACH, base, last));
      else {
        pullY.set(y > 0 ? y : y * 0.2);
        pullX.set(x * 0.5);
      }
    })
    .onEnd(({ translationX: x, translationY: y, velocityX, velocityY }) => {
      if (axis.get() === 2) {
        if (y + velocityY * 0.1 > 110) scheduleOnRN(onShut);
        else letGo(motion);
        return;
      }
      const to = flickTo(from.get(), x, velocityX, base, last);
      if (to < base) scheduleOnRN(onTurn, -1);
      else if (to > last && hasNext) scheduleOnRN(onTurn, 1);
      else at.set(withSpring(Math.min(to, last), { ...FLICK, velocity: -velocityX / REACH }));
    })
    .onFinalize((_, finished) => { if (!finished) letGo(motion); });

  const go = (slot: number) => at.set(withSpring(Math.max(base, Math.min(last, slot)), FLICK));
  // Along the strip, whatever stands nearest the finger.
  const middles = stops.map((each) => {
    const [left, , wide] = places.get(each.id)?.strip ?? [stripCenter(parseISO(each.day).getDate(), month, width), 0, 0];
    return left + wide / 2;
  });
  const aim = useSharedValue(-1);
  const scrub = (x: number) => {
    'worklet';
    const nearest = middles.reduce((best, middle, index) => (Math.abs(middle - x) < Math.abs(middles[best] - x) ? index : best), 0);
    if (middles.length === 0 || aim.get() === nearest) return;
    aim.set(nearest);
    at.set(withSpring(base + nearest, FLICK));
  };
  const along = Gesture.Pan().minDistance(0)
    .onBegin(({ x }) => { aim.set(-1); scrub(x); })
    .onUpdate(({ x }) => scrub(x));

  const stripStyle = useAnimatedStyle(() => ({ opacity: step(0.55, 0.98, openness.get()) * veil.get() }));
  const day = stop ? parseISO(stop.day).getDate() : null;
  const size = stop ? closeSize(stop, stage.fit) : { width: 0, height: 0 };
  const target = Math.max(size.width, 236);
  const words = stop ? wordsOf(stop, named.get(stop.id) ?? [], today) : null;
  const actions = stop ? actionsOf(stop) : null;
  const more = menuAccessibility(actions?.menu.filter((action) => action.title !== 'Open') ?? []);
  const onAction = ({ nativeEvent: { actionName } }: AccessibilityActionEvent) => {
    const side = actionName === 'next' ? 1 : actionName === 'previous' ? -1 : 0, to = stops[front - base + side];
    if (side === 0) more.run(actionName);
    else if (to) {
      go(front + side);
      announce(spoken(wordsOf(to, named.get(to.id) ?? [], today)));
    }
  };

  // What was lifted is said once: its page took the shelves' place.
  const sayLifted = useEffectEvent(() => { if (words) announce(spoken(words)); });
  useEffect(() => { if (open) sayLifted(); }, [open]);

  return (
    <View pointerEvents={open ? 'box-none' : 'none'} style={StyleSheet.absoluteFill} accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
      <GestureDetector gesture={drag}>
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, height: stage.month }}>
          {stops.map((each, index) => (Math.abs(base + index - front) <= READY ? (
            <StopWords key={each.id} slot={base + index} here={base + index === front} motion={motion} veil={veil} top={stage.words}>
              <WordsUnder words={each.id === stop?.id && words ? words : wordsOf(each, named.get(each.id) ?? [], today)} hasPiece={each.kind !== 'empty'} live={each.kind === 'workout' && each.live} maxText={maxText}
                action={each.kind === 'empty' ? { title: 'Add activity', run: actionsOf(each).open } : null} />
            </StopWords>
          ) : null))}
          {open && stops.length === 0 ? (
            <Animated.View key={status} entering={FadeIn.delay(status === 'loading' ? 500 : 0).duration(200)} style={{ position: 'absolute', top: stage.words, left: GUTTER, right: GUTTER, alignItems: 'center' }}>
              <WordsUnder
                words={{ title: status === 'loading' ? 'Loading…' : status === 'failed' ? "Couldn't load this month" : 'Nothing logged', date: format(month, 'MMMM yyyy'), detail: null, best: null }}
                hasPiece={false} live={false} maxText={maxText} action={status === 'failed' ? { title: 'Try again', run: onRetry } : null} />
            </Animated.View>
          ) : null}
          {/* A tap beside it goes to the piece standing there. */}
          {[-1, 1].map((side) => (stops[front - base + side] ? (
            <Pressable key={side} accessible={false} onPress={() => go(front + side)}
              style={{ position: 'absolute', top: stage.floor - 190, height: 200, width: (width - target) / 2, ...(side < 0 ? { left: 0 } : { right: 0 }) }} />
          ) : null))}
          {stop && words && actions && stop.kind !== 'empty' ? (
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={spoken(words)}
              accessibilityHint={stop.kind === 'activity' ? 'Opens the activity' : stop.live ? 'Opens Train' : 'Opens the workout'}
              accessibilityActions={[
                ...(front < last ? [{ name: 'next', label: 'Next' }] : []),
                ...(front > base ? [{ name: 'previous', label: 'Previous' }] : []),
                ...more.actions,
              ]}
              onAccessibilityAction={onAction}
              onAccessibilityTap={actions.open}
              style={{ position: 'absolute', left: (width - target) / 2, width: target, top: stage.floor - size.height, bottom: 0 }}>
              {/* Its menu is this piece's alone, and goes with it when another comes to the front. */}
              <HoldTap key={stop.id} style={{ flex: 1 }} actions={actions.menu} onPress={actions.open} />
            </View>
          ) : null}
        </View>
      </GestureDetector>

      <Animated.View style={[{ position: 'absolute', top: stage.month, left: 0, right: 0 }, stripStyle]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
          <MonthArrow small symbol="chevron.left" label="Previous month" onPress={() => onTurn(-1)} />
          <BlancText variant="secondary" weight="500" maxFontSizeMultiplier={1.3} style={{ minWidth: 92, textAlign: 'center' }}>{monthTitle(month, today)}</BlancText>
          <MonthArrow small symbol="chevron.right" label="Next month" disabled={!hasNext} onPress={() => onTurn(1)} />
        </View>
      </Animated.View>
      <GestureDetector gesture={along}>
        <Animated.View
          accessible={stops.length > 0}
          accessibilityRole="adjustable"
          accessibilityLabel={format(month, 'MMMM')}
          accessibilityValue={{ text: stop && words ? [words.title, words.date, stop.kind === 'activity' && words.detail].filter(Boolean).join(', ') : '' }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent }) => go(front + (nativeEvent.actionName === 'increment' ? 1 : -1))}
          style={[{ position: 'absolute', top: stage.month + 40, height: stage.strip - stage.month - 40 + 26, left: 0, right: 0 }, stripStyle]}>
          <View style={{ position: 'absolute', top: stage.strip - stage.month - 40, left: GUTTER, right: GUTTER }}><Rule /></View>
          {stripDays(day, getDaysInMonth(month)).map((each) => (
            <BlancText key={each} variant="footnote" size={11} maxFontSizeMultiplier={1.2} spoken={false} tone={each === day ? 'ink' : 'upcoming'} weight={each === day ? '600' : '400'}
              style={{ position: 'absolute', top: stage.strip - stage.month - 40 + 6, left: stripCenter(each, month, width) - 16, width: 32, textAlign: 'center', color: each === day ? c.ink : c.upcoming, fontVariant: ['tabular-nums'] }}>
              {String(each)}
            </BlancText>
          ))}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** Words that travel with their piece, and give way to the next one's. */
function StopWords({ slot, here, motion: { open, at, pullY }, veil, top, children }: { slot: number; here: boolean; motion: ShelfMotion; veil: SharedValue<number>; top: number; children: ReactNode }) {
  const style = useAnimatedStyle(() => {
    const away = slot - at.get();
    const seen = Math.max(0, 1 - Math.abs(away) * 2.3) * step(0.8, 1, open.get()) * (1 - Math.min(1, Math.max(0, pullY.get()) / 120)) * veil.get();
    return { opacity: seen, transform: [{ translateX: away * 70 }] };
  });
  return (
    <Animated.View pointerEvents={here ? 'box-none' : 'none'} accessibilityElementsHidden={!here} importantForAccessibility={here ? 'auto' : 'no-hide-descendants'}
      style={[{ position: 'absolute', top, left: GUTTER, right: GUTTER, alignItems: 'center' }, style]}>
      {children}
    </Animated.View>
  );
}

function WordsUnder({ words: { title, date, detail, best }, hasPiece, live, maxText, action }: { words: Words; hasPiece: boolean; live: boolean; maxText: number; action: { title: string; run: () => void } | null }) {
  const c = useBlanc();
  const line = { textAlign: 'center' } as const;
  // The piece above says all this to VoiceOver as one.
  return (
    <>
      <View accessibilityElementsHidden={hasPiece} importantForAccessibility={hasPiece ? 'no-hide-descendants' : 'auto'} style={{ alignItems: 'center', gap: 2 }}>
        <BlancText variant="title" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={maxText} style={[editorial.headline(29), line]}>{title}</BlancText>
        <BlancText variant="secondary" tone="graphite" maxFontSizeMultiplier={maxText} style={line}>{date}</BlancText>
        {detail ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {live ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.live }} /> : null}
            <BlancText variant="secondary" tone="graphite" maxFontSizeMultiplier={maxText} style={line}>{detail}</BlancText>
          </View>
        ) : null}
        {best ? (
          <Animated.View entering={FadeIn.duration(260)}>
            <BlancText variant="secondary" weight="500" numberOfLines={2} maxFontSizeMultiplier={maxText} style={line}>{best}</BlancText>
          </Animated.View>
        ) : null}
      </View>
      {action ? <Capsule title={action.title} size="small" onPress={action.run} style={{ alignSelf: 'center', marginTop: 14 }} /> : null}
    </>
  );
}
