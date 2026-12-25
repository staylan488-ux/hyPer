import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { fetchMovementSets, recordsOnTheDay, type NewRecord } from '@/lib/movementHistory';
import type { SplitDay, WorkoutSet } from '@/types';
import { speak, useLargeText } from '~/lib/accessibility';
import { recordWords, useFinishedStore } from '~/lib/finished';
import { formatClock, formatMinutes } from '~/lib/format';
import { loadHistoryBests, useHistoryStore } from '~/lib/history';
import { bestsOf, type UnnamedBest } from '~/lib/historyShelves';
import { useLineup } from '~/lib/lineup';
import { openTrain } from '~/lib/openTrain';
import { aheadOf, pourOf } from '~/lib/pourModel';
import { restLeft, useRestStore } from '~/lib/rest';
import type { SessionModel } from '~/lib/session';
import type { FinishedToday } from '~/lib/today';
import { useBlanc } from '~/theme/blanc';

import { HyperPourView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { ActionLine, Headline, MainAction, moveActions, pageInset, row, tap, type MoveActions } from './DailyPage';
import { DayScene, SceneTitle, useObjectSize } from './DayScene';
import { useSecondClock } from './LiveClock';
import { Glass, WorkoutGlass } from './WorkoutGlass';

export { SceneSpace } from './DayScene';

type Action = { title: string; accessibilityLabel?: string; onPress: () => void; busy?: boolean };

export function dayLine(day: Pick<SplitDay, 'exercises'>): string {
  const movements = day.exercises.length;
  const sets = day.exercises.reduce((sum, exercise) => sum + exercise.target_sets, 0);
  return `${movements} ${movements === 1 ? 'movement' : 'movements'} · ${sets} ${sets === 1 ? 'set' : 'sets'}`;
}

/** The same for a day as it will start: without what is skipped. */
export function lineupLine(session: Pick<SessionModel, 'movements' | 'sets'>): string {
  const movements = session.movements.filter((movement) => !movement.skipped).length;
  const sets = session.sets.length;
  return `${movements} ${movements === 1 ? 'movement' : 'movements'} · ${sets} ${sets === 1 ? 'set' : 'sets'}`;
}

function Words({ title, lines }: { title: string; lines: (Line | null)[] }) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <View style={{ gap: 5 }}>
      <SceneTitle>{title}</SceneTitle>
      {lines.map((line) => line ? (
        <View key={line.text} style={[row, { gap: 7 }]}>
          {line.live && !large ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.live }} /> : null}
          <BlancText variant="secondary" tone={line.strong ? 'ink' : 'graphite'} style={{ flexShrink: 1, fontVariant: ['tabular-nums'] }}>{line.text}</BlancText>
        </View>
      ) : null)}
    </View>
  );
}

type Line = { text: string; strong?: boolean; live?: boolean };

/** Today's training: what it is and what to do next, beside the workout's glass. */
function Scene({ title, lines, hint, actions, open, action, tone, glass }: {
  title: string;
  lines: (Line | null)[];
  hint: string;
  actions?: MoveActions;
  open: () => void;
  action: Action | null;
  tone?: 'neutral' | 'effort';
  glass: (height: number) => ReactNode;
}) {
  const size = useObjectSize();
  return (
    <Animated.View entering={FadeIn.duration(220)}>
      <DayScene
        words={<Words title={title} lines={lines} />}
        press={{
          accessibilityLabel: speak([title, ...lines.map((line) => line?.text)].filter(Boolean).join(', ')),
          accessibilityHint: hint,
          ...moveActions(actions),
          onPress: () => tap(open),
        }}
        action={action ? <MainAction {...action} tone={tone} symbol={action.title === 'Start' ? 'play.fill' : undefined} style={{ alignSelf: 'flex-start' }} /> : null}
        object={HyperPourView ? glass(size) : null}
      />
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
    <Scene
      title={title}
      lines={[
        { text: rest && left !== null ? (rest.status === 'paused' ? 'Paused · ' : 'Rest · ') + formatClock(left) : line },
        { text: session.dayName + progress, live: true },
      ]}
      hint="Opens the live workout"
      actions={actions}
      open={openTrain}
      action={action}
      tone="effort"
      glass={(height) => <WorkoutGlass today session={session} rest={rest} height={height} />}
    />
  );
}

export function WorkoutPlan({ day, place, title, detail, action, actions, rest, next, reading }: {
  day?: SplitDay;
  next: string | null;
  place: 'today' | 'train';
  title: string;
  detail: string | null;
  action: Action | null;
  actions?: MoveActions;
  rest: boolean;
  /** A finished day whose workout is still being read: its glass comes in beside these words. */
  reading: boolean;
}) {
  const today = place === 'today';
  // As it will start: with the changes made to it on Train.
  const session = useLineup(rest ? null : day)?.session;
  if (today && session?.sets.length) {
    const first = session.current?.movement.name;
    return (
      <Scene
        title={title}
        lines={[{ text: lineupLine(session) }, first ? { text: 'First up · ' + first } : null]}
        hint="Opens the workout"
        actions={actions}
        open={openTrain}
        action={action && { ...action, title: 'Start', accessibilityLabel: 'Start workout' }}
        tone="effort"
        // Empty, with the sets to do etched into it.
        glass={(height) => <Glass height={height} tones={[]} ahead={aheadOf(session)} total={session.sets.length} finished />}
      />
    );
  }
  if (reading) {
    return <Scene title={title} lines={[detail ? { text: detail } : null]} hint="Opens Train" actions={actions} open={openTrain} action={null} glass={() => null} />;
  }
  return <Notice title={title} detail={rest ? next : session ? lineupLine(session) : detail} action={action} actions={actions} open={today ? openTrain : undefined} />;
}

/** A day with no workout to show: rest, nothing planned yet, or a plan that could not be read. */
function Notice({ title, detail, action, actions, open }: {
  title: string;
  detail?: string | null;
  action: Action | null;
  actions?: MoveActions;
  open?: () => void;
}) {
  return (
    <Animated.View entering={FadeIn.duration(220)} style={[pageInset, { paddingVertical: 36 }]}>
      <ActionLine stack={title.length > 22} action={action ? <MainAction {...action} tone="effort" /> : null}>
        <Pressable
          accessibilityRole={open ? 'button' : 'header'}
          accessibilityLabel={speak([title, detail].filter(Boolean).join(', '))}
          accessibilityHint={open ? 'Opens the workout' : undefined}
          {...moveActions(actions)}
          onPress={open ? () => tap(open) : undefined}
          style={({ pressed }) => ({ opacity: pressed && open ? 0.6 : 1, gap: 7, minHeight: 44 })}>
          {open ? <SceneTitle>{title}</SceneTitle> : <Headline>{title}</Headline>}
          {detail ? <BlancText variant="secondary" tone="graphite">{detail}</BlancText> : null}
        </Pressable>
      </ActionLine>
    </Animated.View>
  );
}

function useTodayBests(record: FinishedToday, recent: NewRecord[] | undefined) {
  const workouts = useHistoryStore((state) => state.workouts);
  const historyBests = useHistoryStore((state) => state.bests[record.id]);
  const [own, setOwn] = useState<{ record: FinishedToday; bests: UnnamedBest[] } | null>(null);
  const inMonth = workouts.some((workout) => workout.id === record.id);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useRetryWhenBack(failed, () => setAttempt((value) => value + 1));
  useEffect(() => {
    if (recent || !record.logged.length) return;
    if (inMonth) {
      // A read replaces History's entire batch. Keep its other workouts too.
      void loadHistoryBests(workouts);
      return;
    }
    // History can be looking at a different month. Leave that month alone.
    let cancelled = false;
    const ids = [...new Set(record.logged.map((set) => set.exercise_id))];
    void fetchMovementSets(ids).catch(() => null).then((rows) => {
      if (cancelled) return;
      setFailed(!rows);
      if (rows) setOwn({ record, bests: recordsOnTheDay(rows).get(record.id) ?? [] });
    });
    return () => { cancelled = true; };
  }, [recent, record, workouts, inMonth, attempt]);
  // useFinishedToday retains the full History sets, including exercise names.
  return recent ?? bestsOf(record.logged as WorkoutSet[], inMonth ? historyBests : own?.record === record ? own.bests : undefined);
}

export function FinishedCover({ record, actions, next, open }: {
  record: FinishedToday;
  actions?: MoveActions;
  next: string | null;
  open: () => void;
}) {
  const summary = useFinishedStore((state) => state.summary);
  const just = summary?.workoutId === record.id && summary.sets === record.sets ? summary : null;
  const bests = useTodayBests(record, just?.records);
  const { sets, tones } = pourOf({ sets: record.logged, flexible: false });
  const byId = new Map(record.logged.map((set) => [set.id, set]));
  // Only claim a record if the saved set still exists after corrections.
  const layerOf = (pr: NewRecord) => sets.findIndex((id) => {
    const set = byId.get(id)!;
    return set.exercise_id === pr.exerciseId && Number(set.weight ?? 0) === pr.set.weight && Number(set.reps ?? 0) === pr.set.reps;
  });
  const records = bests.map((pr) => ({ pr, layer: layerOf(pr) })).filter(({ layer }) => layer >= 0);
  const best = records[0]?.pr;
  const count = record.sets < record.marks.length
    ? record.sets + ' of ' + record.marks.length + ' sets'
    : record.sets + (record.sets === 1 ? ' set' : ' sets');
  const minutes = record.minutes ? formatMinutes(record.minutes) : null;
  return (
    <Scene
      title={record.title}
      lines={[
        { text: ['Done', count, minutes].filter(Boolean).join(' · ') },
        best ? { text: recordWords(best), strong: true } : null,
        best ? { text: best.name } : null,
        // On set days it already says when: "Tomorrow · Lower A".
        next ? { text: next.includes(' · ') ? next : 'Next · ' + next } : null,
      ]}
      hint="Opens the workout"
      actions={actions}
      open={open}
      action={null}
      glass={(height) => tones.length > 0 ? <Glass height={height} tones={tones} total={tones.length} lit={records.map(({ layer }) => layer)} finished /> : null}
    />
  );
}
