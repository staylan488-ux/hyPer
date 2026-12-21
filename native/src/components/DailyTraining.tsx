import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { estimatedMax } from '@/lib/movementHistory';
import { useFinishedStore } from '~/lib/finished';
import type { SplitDay } from '@/types';
import { useLargeText, speak } from '~/lib/accessibility';
import { formatClock, formatLoad, formatMinutes, formatRepRange, formatSet, formatWhole } from '~/lib/format';
import { blockExit, rowEnter } from '~/lib/motion';
import { openTrain } from '~/lib/openTrain';
import { restLeft, useRestStore } from '~/lib/rest';
import type { SessionModel } from '~/lib/session';
import type { FinishedToday } from '~/lib/today';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { ActionLine, between, Headline, MainAction, moveActions, pageInset, row, Rule, tap, type MoveActions } from './DailyPage';
import { useSecondClock } from './LiveClock';

type Action = { title: string; accessibilityLabel?: string; onPress: () => void; busy?: boolean };

export function dayLine(day: Pick<SplitDay, 'exercises'>): string {
  const movements = day.exercises.length;
  const sets = day.exercises.reduce((sum, exercise) => sum + exercise.target_sets, 0);
  return `${movements} ${movements === 1 ? 'movement' : 'movements'} · ${sets} ${sets === 1 ? 'set' : 'sets'}`;
}

function Cover({ label, title, detail, actions, onPress, action, live, complete, result }: {
  label?: string;
  title: string;
  detail?: string | null;
  actions?: MoveActions;
  onPress?: () => void;
  action?: Action | null;
  live?: boolean;
  complete?: boolean;
  result?: React.ReactNode;
}) {
  const c = useBlanc();
  return (
    <Animated.View entering={FadeIn.duration(220)} style={[pageInset, { paddingVertical: 36, gap: 18 }]}>
      <ActionLine
        stack={title.length > 22}
        action={action ? (
          <MainAction
            {...action}
            tone={complete ? 'neutral' : 'effort'}
            symbol={action.title === 'Start' ? 'play.fill' : undefined}
          />
        ) : null}>
        <Pressable
          accessibilityRole={onPress ? 'button' : 'header'}
          accessibilityLabel={speak([label, title, detail].filter(Boolean).join(', '))}
          accessibilityHint={onPress ? complete ? 'Opens the summary' : live ? 'Opens the live workout' : 'Opens the workout' : undefined}
          {...moveActions(actions)}
          onPress={onPress ? () => tap(onPress) : undefined}
          style={({ pressed }) => ({ opacity: pressed && onPress ? 0.6 : 1, gap: 7, minHeight: 44 })}>
          {label ? (
            <View style={row}>
              {live ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.live }} /> : null}
              {complete ? <SymbolView name="checkmark" size={14} tintColor={c.ink} /> : null}
              <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>{label}</BlancText>
            </View>
          ) : null}
          <View style={row}>
            <View style={{ flexShrink: 1 }}><Headline>{title}</Headline></View>
            {onPress && !complete && !live ? <SymbolView name="chevron.right" size={13} tintColor={c.graphite} /> : null}
          </View>
          {detail ? <BlancText variant="secondary" tone="graphite">{detail}</BlancText> : null}
        </Pressable>
      </ActionLine>
      {result}
    </Animated.View>
  );
}

export function LiveCover({ session, title, line, action, actions }: {
  session: SessionModel;
  title: string;
  line: string;
  action: Action;
  actions?: MoveActions;
}) {
  const rest = useRestStore((state) => state.session?.workoutId === session.workoutId && state.session.status !== 'completed' ? state.session : null);
  const now = useSecondClock(rest?.status === 'running');
  const left = restLeft(rest, now);
  const progress = session.sets.length ? ' · ' + session.doneCount + ' of ' + session.sets.length + ' sets' : '';
  return (
    <Cover
      live
      label={session.dayName + progress}
      actions={actions}
      title={title}
      detail={rest && left !== null ? (rest.status === 'paused' ? 'Paused · ' : 'Rest · ') + formatClock(left) : line}
      onPress={openTrain}
      action={action}
    />
  );
}

function TrainingLink({ label, value }: { label: string; value: string }) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speak(label + ', ' + value)}
      accessibilityHint="Opens Train"
      onPress={() => tap(openTrain)}
      style={({ pressed }) => [pageInset, between, { minHeight: 44, marginBottom: 20, opacity: pressed ? 0.6 : 1 }, large && { flexWrap: 'wrap' }]}>
      <BlancText variant="secondary" tone="graphite">{label}</BlancText>
      <View style={[row, { flexShrink: 1 }]}>
        <BlancText style={{ flexShrink: 1, textAlign: large ? 'left' : 'right' }}>{value}</BlancText>
        <SymbolView name="chevron.right" size={12} tintColor={c.graphite} />
      </View>
    </Pressable>
  );
}

export function WorkoutPlan({ day, place, title, detail, action, actions, rest, next }: {
  day?: SplitDay;
  next: string | null;
  place: 'today' | 'train';
  title: string;
  detail: string | null;
  action: Action | null;
  actions?: MoveActions;
  rest: boolean;
}) {
  const today = place === 'today';
  const suffix = day ? ' · ' + day.day_name : '';
  const when = rest && day && next?.endsWith(suffix) ? next.slice(0, -suffix.length) : null;
  const preview = day && !today;
  const first = today && !rest ? day?.exercises[0]?.exercise?.name : null;
  return (
    <>
      <Cover
        actions={actions}
        label={preview && rest ? when ?? 'Next workout' : undefined}
        title={preview ? day.day_name : title}
        detail={rest && !preview ? next : day ? dayLine(day) : detail}
        onPress={today ? openTrain : undefined}
        action={action && day && !rest ? { ...action, title: 'Start', accessibilityLabel: 'Start workout' } : action}
      />
      {first ? <TrainingLink label="First up" value={first} /> : null}
      {preview ? <Movements day={day} /> : null}
    </>
  );
}

// On a completed day, checking the next session never starts it or
// changes the schedule. The movement links still open their histories.
export function NextWorkout({ day, next }: { day: SplitDay; next: string | null }) {
  const [open, setOpen] = useState(false);
  const c = useBlanc();
  const suffix = ' · ' + day.day_name;
  const when = next?.endsWith(suffix) ? next.slice(0, -suffix.length) : null;
  return (
    <View>
      <View style={pageInset}>
        <Rule />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => tap(() => setOpen(!open))}
          style={({ pressed }) => [between, { paddingVertical: 24, opacity: pressed ? 0.6 : 1 }]}>
          <View style={{ flex: 1, gap: 6 }}>
            <BlancText variant="secondary" tone="graphite">{when ?? 'Next workout'}</BlancText>
            <BlancText variant="section" weight="500">{day.day_name}</BlancText>
            <BlancText variant="secondary" tone="graphite">{dayLine(day)}</BlancText>
          </View>
          <SymbolView name={open ? 'chevron.down' : 'chevron.right'} size={13} tintColor={c.graphite} />
        </Pressable>
      </View>
      {open ? <Animated.View entering={rowEnter} exiting={blockExit}><Movements day={day} /></Animated.View> : null}
    </View>
  );
}

function Movements({ day }: { day: SplitDay }) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <View style={pageInset}>
      {day.exercises.map((item) => {
        const name = item.exercise?.name || 'Movement';
        const count = item.target_sets;
        const range = formatRepRange(item.target_reps_min, item.target_reps_max);
        const sets = count + (count === 1 ? ' set' : ' sets');
        const line = [sets, range, item.superset_group_id ? 'Superset' : null].filter(Boolean).join(' · ');
        return (
          <View key={item.id}>
            <Rule />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={speak(`${name}, ${line}`)}
              accessibilityHint="Shows movement history"
              onPress={() => tap(() => router.push({ pathname: '/train/exercise', params: { id: item.exercise_id, name } }))}
              style={({ pressed }) => [between, { minHeight: 54, paddingVertical: 10, opacity: pressed ? 0.6 : 1 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <BlancText>{name}</BlancText>
                {large || item.superset_group_id ? <BlancText variant="secondary" tone="graphite">{line}</BlancText> : null}
              </View>
              {!large && !item.superset_group_id ? <BlancText variant="secondary" tone="graphite">{line}</BlancText> : null}
              <SymbolView name="chevron.right" size={13} weight="medium" tintColor={c.graphite} />
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

export function FinishedCover({ record, actions, next, open }: {
  record: FinishedToday;
  actions?: MoveActions;
  next: string | null;
  open: () => void;
}) {
  const summary = useFinishedStore((state) => state.summary);
  // Only claim a record if the saved set still exists after corrections.
  const best = summary?.workoutId === record.id && summary.sets === record.sets
    ? summary.records.find((pr) => record.logged?.some((set) =>
      set.exercise_id === pr.exerciseId && Number(set.weight) === pr.set.weight && set.reps === pr.set.reps))
    : null;
  const max = best?.kind === 'max' ? estimatedMax(best.set) : null;
  const readout = best && (max !== null ? formatWhole(max) : best.kind === 'reps' ? String(best.set.reps) : formatLoad(best.set.weight));
  const count = record.sets < record.marks.length
    ? record.sets + ' of ' + record.marks.length + ' sets'
    : record.sets + (record.sets === 1 ? ' set' : ' sets');
  const minutes = record.minutes ? formatMinutes(record.minutes) : null;
  return (
    <>
      <Cover
        complete
        label="Workout complete"
        result={best ? (
          <View style={{ gap: 4 }}>
            <View style={[row, { flexWrap: 'wrap' }]}>
              <BlancText variant="secondary">{max !== null ? 'New estimated max' : best.kind === 'reps' ? 'New rep record' : 'New record'}</BlancText>
              <BlancText variant="secondary" weight="500">{readout}</BlancText>
              {best.kind !== 'reps' ? <BlancText variant="secondary">lb</BlancText> : null}
            </View>
            <BlancText variant="secondary" tone="graphite">{best.name} · {formatSet(best.set.weight, best.set.reps)}</BlancText>
          </View>
        ) : null}
        actions={actions}
        title={record.title}
        detail={[count, minutes].filter(Boolean).join(' · ')}
        onPress={open}
        action={{ title: 'View summary', onPress: open }}
      />
      {next ? <TrainingLink label="Next workout" value={next} /> : null}
    </>
  );
}
