import { SymbolView } from 'expo-symbols';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { speak, useLargeText } from '~/lib/accessibility';
import { formatRepRange } from '~/lib/format';
import { blockExit } from '~/lib/motion';
import type { Movement } from '~/lib/session';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { moveActions, pageInset, row, tap, TextAction, type MoveActions } from './DailyPage';
import { SwipeRow, type SwipeAction } from './SwipeRow';

export const appear = FadeInDown.duration(275).withInitialValues({ transform: [{ translateY: 7 }] });
/** The rail beside the movements, as wide as Whole Day's symbols. */
const RAIL = 29;
const RAIL_GAP = 14;
/** How far the rail keeps from a movement's mark. */
const CLEAR = 11;

/** "6–8", without its unit. */
export const repRange = (movement: Movement) =>
  formatRepRange(movement.plan?.target_reps_min, movement.plan?.target_reps_max)?.replace(/ reps?$/, '') ?? null;

/** What a movement asks for: "3 sets of 6–8", and what is unusual about it. */
export function movementPlan(movement: Movement): string {
  return [
    [movement.sets.length === 1 ? '1 set' : `${movement.sets.length} sets`, repRange(movement)].filter(Boolean).join(' of '),
    movement.superset ? `Superset ${movement.superset.role}` : null,
    movement.substitutesFor ? `Instead of ${movement.substitutesFor.exercise_name ?? 'the planned movement'}` : null,
  ].filter(Boolean).join(' · ');
}

/** Where a movement stands: behind you, the one that leads, still to come, or left out. */
export type RunMark = 'done' | 'lead' | 'ahead' | 'skipped';

// A finished movement draws in and goes quiet; the one up now is the largest
// thing in the run. `center` is where its mark sits, level with its name.
const SIZES = {
  done: { size: 16, lineHeight: 21, weight: '500', top: 7, bottom: 9, center: 17.5 },
  ahead: { size: 18, lineHeight: 24, weight: '500', top: 10, bottom: 12, center: 22 },
  now: { size: 25, lineHeight: 30, weight: '600', top: 12, bottom: 16, center: 27 },
} as const;

/** `full` says more than a swipe has room for: "Skip last 2 sets". */
export type RunChoice = SwipeAction & { full?: string };

/** The space a run's words keep for its rail; larger text takes the whole width. */
export const useRunInset = () => (useLargeText() ? 0 : RAIL + RAIL_GAP);

/**
 * One movement of a day, on the line that joins them all. A tap opens its
 * choices under it, a swipe offers the quick ones, and the list around it
 * lifts it on a hold. The day reads the same before a workout and during it.
 */
export function RunRow({ name, detail, more, mark, now, above, below, spoken, lead, options, opened, actions, onPress, open, children }: {
  name: string;
  detail: string;
  /** One more line once its choices are open. */
  more?: string | null;
  mark: RunMark;
  /** The movement up now, drawn largest. */
  now?: boolean;
  /** The line to the movement before and after it: walked in ink, or still ahead. */
  above: 'walked' | 'ahead' | null;
  below: 'walked' | 'ahead' | null;
  /** Said after the name in place of `detail`. */
  spoken?: string;
  /** The choice that comes first once open, too large a step for a swipe. */
  lead?: SwipeAction;
  /** What can be done with it: under it once open, and on a swipe. */
  options: RunChoice[];
  /** Whether its choices are open. */
  opened: boolean;
  /** What a drag does, for VoiceOver. */
  actions: MoveActions;
  onPress: () => void;
  /** More choices than a swipe has room for, or null when a tap leaves for its own screen. */
  open: SwipeAction[] | null;
  /** Under the words, inside what is tapped. */
  children?: ReactNode;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const inset = useRunInset();
  const look = SIZES[now ? 'now' : mark === 'done' ? 'done' : 'ahead'];
  const quiet = mark === 'done' || mark === 'skipped';
  const choices = [...(lead ? [lead] : []), ...options.map((option) => ({ ...option, label: option.full ?? option.label })), ...(open ?? [])];
  return (
    <SwipeRow name={name} actions={options}>
      <View style={pageInset}>
        {large ? null : <Rail mark={mark} center={look.center} above={above} below={below} />}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={speak(`${name}, ${spoken ?? detail}`)}
          accessibilityState={open ? { expanded: opened } : undefined}
          accessibilityHint={open ? (opened ? 'Hides its choices' : 'Shows its choices') : 'Shows its sets'}
          {...moveActions([...actions, ...choices.map(({ label, onPress: run }) => ({ label, run }))])}
          onPress={() => tap(onPress)}
          style={({ pressed }) => [
            { minHeight: 44, paddingTop: look.top, paddingBottom: opened ? 0 : look.bottom, paddingLeft: inset, gap: 3, opacity: pressed ? 0.6 : 1 },
            mark === 'done' && [row, { gap: 10 }],
          ]}>
          {mark === 'done' ? (
            <>
              {large ? <SymbolView name="checkmark" size={14} weight="medium" tintColor={c.graphite} /> : null}
              <View style={{ flex: 1, gap: 1 }}>
                <BlancText size={look.size} weight={look.weight} tone="graphite" style={{ lineHeight: look.lineHeight, letterSpacing: -0.32 }}>{name}</BlancText>
                <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>{detail}</BlancText>
              </View>
              {open ? null : <SymbolView name="chevron.right" size={12} tintColor={c.graphite} />}
            </>
          ) : (
            <>
              <BlancText size={look.size} weight={look.weight} tone={quiet ? 'graphite' : 'ink'} style={{ lineHeight: look.lineHeight, letterSpacing: now ? -0.8 : -0.48 }}>{name}</BlancText>
              <BlancText variant="secondary" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>{detail}</BlancText>
              {opened && more ? <BlancText variant="secondary" tone="graphite">{more}</BlancText> : null}
              {children}
            </>
          )}
        </Pressable>
        {opened && choices.length > 0 ? (
          <Animated.View entering={appear} exiting={blockExit} style={[row, { paddingLeft: inset, gap: 22, flexWrap: 'wrap', paddingBottom: 6 }]}>
            {choices.map(({ label, onPress: run }) => (
              <TextAction key={label} label={label} strong={label === lead?.label} onPress={run} style={{ justifyContent: 'flex-start' }} />
            ))}
          </Animated.View>
        ) : null}
      </View>
    </SwipeRow>
  );
}

/** Joins the movements into one run: the way walked in ink, the way ahead faint. */
function Rail({ mark, center, above, below }: { mark: RunMark; center: number; above: 'walked' | 'ahead' | null; below: 'walked' | 'ahead' | null }) {
  const c = useBlanc();
  const line = (way: 'walked' | 'ahead') => ({
    position: 'absolute' as const,
    left: RAIL / 2 - (way === 'walked' ? 0.75 : 0.5),
    width: way === 'walked' ? 1.5 : 1,
    backgroundColor: way === 'walked' ? c.ink : c.track,
  });
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, width: RAIL, top: 0, bottom: 0 }}>
      {above ? <View style={[line(above), { top: 0, height: center - CLEAR }]} /> : null}
      {below ? <View style={[line(below), { top: center + CLEAR, bottom: 0 }]} /> : null}
      {mark === 'done' ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: center - 8, height: 16, alignItems: 'center', justifyContent: 'center' }}>
          <SymbolView name="checkmark" size={12} weight="semibold" tintColor={c.ink} />
        </View>
      ) : (
        <View style={{
          position: 'absolute', left: RAIL / 2 - 4, top: center - 4, width: 8, height: 8, borderRadius: 4,
          backgroundColor: mark === 'lead' ? c.ink : mark === 'skipped' ? 'transparent' : c.graphite,
          borderWidth: mark === 'skipped' ? 1 : 0, borderColor: c.graphite, opacity: mark === 'ahead' ? 0.6 : 1,
        }} />
      )}
    </View>
  );
}
