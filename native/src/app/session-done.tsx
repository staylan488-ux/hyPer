import { format, startOfWeek } from 'date-fns';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { loadPlanSchedule } from '@/lib/planSchedule';
import { estimatedMax, type NewRecord } from '@/lib/movementHistory';
import { supabase } from '@/lib/supabase';
import { weekSessionTarget } from '@/lib/todayModel';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { between, Headline, MainAction, Rule } from '~/components/DailyPage';
import { Label } from '~/components/Label';
import { Tally } from '~/components/Tally';
import { speak, useLargeText } from '~/lib/accessibility';
import { adaptive } from '~/lib/adaptive';
import { savedLine, useFinishedStore } from '~/lib/finished';
import { useTabBarExpand } from '~/lib/workoutBar';
import { formatMinutes, formatSet, formatWhole } from '~/lib/format';
import { space, useBlanc } from '~/theme/blanc';

/**
 * Where a tab page's large title sits below the safe area: under iOS 26's
 * 54 pt collapsed bar (TabScroll's 106 pt bar less its 52 pt large-title
 * row), the title's 41 pt line 3 pt into that row.
 */
const TITLE_TOP = 57;

/** A record's kind, named as the movement page's Records name it. */
const RECORD_KIND: Record<NewRecord['kind'], string> = { max: 'Est. max', heaviest: 'Heaviest', reps: 'Most reps' };

/** Sessions completed this Monday–Sunday training week. */
function useWeekCount(): number | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!userId) return;
    const weekStart = format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
    void supabase
      .from('workouts')
      .select('id')
      .eq('user_id', userId)
      .eq('completed', true)
      .gte('date', weekStart)
      .then(({ data, error }) => {
        if (!error) setCount(data?.length ?? 0);
      });
  }, [userId]);
  return count;
}

/** Sessions planned this week, as Today counts them: the schedule's training days when it has them. */
function usePlannedThisWeek(): number | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const activeSplit = useAppStore((state) => state.activeSplit);
  const workoutMode = useAppStore((state) => state.workoutMode);
  // The device copy: Today and Train read the schedule before any session.
  const schedule = useMemo(
    () => (userId && activeSplit ? loadPlanSchedule(userId, activeSplit.id) : null),
    [userId, activeSplit],
  );
  return weekSessionTarget(workoutMode, schedule, activeSplit);
}

export default function SessionDone() {
  const c = useBlanc();
  const large = useLargeText();
  const summary = useFinishedStore((state) => state.summary);
  const planned = usePlannedThisWeek();
  const weekCount = useWeekCount();

  const insets = useSafeAreaInsets();

  // One close: a quick second tap must not dismiss what is underneath.
  const closed = useRef(false);
  const done = () => {
    if (closed.current) return;
    closed.current = true;
    router.dismiss();
    router.navigate('/today');
    // The workout page had shrunk the tab bar; Today opens with every tab showing.
    useTabBarExpand.getState().expand();
  };

  if (!summary) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.gutter }}>
        <Capsule title="Back to Today" onPress={done} />
      </View>
    );
  }

  // A partial session is never called complete: it says how much was logged. Every set logged reads as complete,
  // as does a session without sets; a skipped movement's unlogged sets already leave the marks.
  const complete = summary.sets === summary.marks.length;
  const outcome = complete ? 'Session complete' : `${summary.sets} of ${summary.marks.length} sets`;
  const day = format(summary.startedAt, 'EEEE, MMMM d');
  const time = format(summary.startedAt, 'h:mm a');

  const records = summary.records ?? [];
  const bestIsRecord = records.some(
    (record) => summary.best && record.name === summary.best.name && record.set.weight === summary.best.weight && record.set.reps === summary.best.reps,
  );
  // Label, value, and what VoiceOver says for the value when it differs. The tally and the line under the title
  // already give the sets, and the beats lead the card, so neither takes a row.
  const rows: [string, string, string?][] = [
    // A bodyweight session moves no load: leave the zero out.
    ...(summary.volume > 0 ? [['Volume', `${formatWhole(summary.volume)} lb`] as [string, string]] : []),
    ['Time', formatMinutes(summary.minutes)],
    // A best set that is also a record is said once, with the records.
    ...(summary.best && !bestIsRecord
      ? [
          [
            'Best set',
            formatSet(summary.best.weight, summary.best.reps),
            // With the movement's name from the line under the rows.
            `${formatSet(summary.best.weight, summary.best.reps)}, ${summary.best.name}`,
          ] as [string, string, string],
        ]
      : []),
  ];
  const tally = summary.marks.length > 0;
  // With set targets, how many were hit (the tally already gives the sets, so
  // no "of"); without any, the sets that beat last time. Only when some did: no zero.
  const targets = summary.targets && summary.targets.total > 0 ? summary.targets : null;
  const beats = targets
    ? targets.hit > 0
      ? `${targets.hit} ${targets.hit === 1 ? 'target' : 'targets'} hit`
      : null
    : summary.beat > 0
      ? `${summary.beat} ${summary.beat === 1 ? 'set' : 'sets'} beat last time`
      : null;
  const lead = tally || beats || records.length > 0;

  return (
    <>
      <ScrollView showsVerticalScrollIndicator={false}
        style={{ backgroundColor: c.ground }}
        contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + (adaptive ? 6 : TITLE_TOP), paddingBottom: insets.bottom + 16 }}>
        {/* Top-anchored like every other screen; Done keeps the foot. */}
        <View style={{ flex: 1, paddingBottom: 32 }}>
          {/* The outcome is the first thing VoiceOver reads: the day, then how it ended and when. */}
          <View
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${summary.dayName}. ${outcome}, ${day}, ${time}`}
            style={{ paddingHorizontal: space.gutter }}>
            {adaptive ? (
              <>
                <View style={[between, { minHeight: 52 }, large && { flexWrap: 'wrap' }]}>
                  <BlancText variant="headline">{outcome}</BlancText>
                  <BlancText variant="secondary" tone="graphite">{format(summary.startedAt, 'EEE, MMM d')}</BlancText>
                </View>
                <Rule />
                <View style={{ marginTop: 36, gap: 8 }}>
                  <Headline>{summary.dayName}</Headline>
                  <BlancText tone="graphite">
                    {[complete && tally ? `${summary.sets} ${summary.sets === 1 ? 'set' : 'sets'}` : null, `Started at ${time}`].filter(Boolean).join(' · ')}
                  </BlancText>
                </View>
              </>
            ) : (
              <>
                <BlancText variant="title" size={34} dynamicTypeRamp="largeTitle" style={{ lineHeight: 41 }}>
                  {summary.dayName}
                </BlancText>
                <BlancText variant="secondary" tone="graphite" style={{ marginTop: 2 }}>
                  {`${outcome} · ${day} · ${time}`}
                </BlancText>
              </>
            )}
          </View>

          {/* A standard block: the 18-point padding every Label keeps, so its text sits on the app's shared 16 pt edge. */}
          <Label style={{ marginTop: 22, paddingLeft: 18, paddingRight: 16, paddingTop: lead ? 18 : 10, paddingBottom: 18 }}>
            {/* A session without sets has no tally, as on Today. */}
            {tally ? (
              <Tally
                marks={summary.marks}
                current={null}
                height={22}
                drawIn
                accessibilityLabel={`${summary.sets} of ${summary.marks.length} sets logged`}
              />
            ) : null}
            {/* The reward leads the facts, in ink. */}
            {beats ? (
              <BlancText variant={adaptive ? 'headline' : 'body'} style={{ marginTop: tally ? 20 : 0 }}>
                {beats}
              </BlancText>
            ) : null}

            {/* Records broken: the heading in ink, then each movement and the set that did it. */}
            {records.length > 0 ? (
              <View style={{ marginTop: beats ? 14 : tally ? 20 : 0 }}>
                <BlancText variant={adaptive ? 'headline' : 'body'} accessibilityElementsHidden importantForAccessibility="no">
                  {records.length === 1 ? 'New record' : `${records.length} new records`}
                </BlancText>
                {records.map((record) => {
                  const set = formatSet(record.set.weight, record.set.reps);
                  const max = record.kind === 'max' ? estimatedMax(record.set) : null;
                  const value = max === null ? `${RECORD_KIND[record.kind]} · ${set}` : `Est. max · ${formatWhole(max)} lb`;
                  const spoken = max === null ? `${RECORD_KIND[record.kind].toLowerCase()}, ${set}` : `estimated max ${formatWhole(max)} lb from ${set}`;
                  return (
                    // One fact for VoiceOver: "New record, Bench Press, heaviest, 102.5 pounds × 6".
                    <View
                      key={record.exerciseId}
                      accessible
                      accessibilityLabel={speak(`New record, ${record.name}, ${spoken}`)}
                      style={{ flexDirection: large ? 'column' : 'row', justifyContent: 'space-between', paddingTop: 6, gap: large ? 2 : 12 }}>
                      <BlancText variant="secondary" tone="graphite" style={large ? undefined : { flexShrink: 1 }}>
                        {record.name}
                      </BlancText>
                      <View style={{ alignItems: large ? 'flex-start' : 'flex-end' }}>
                        <BlancText variant="secondary" weight="500" style={{ fontVariant: ['tabular-nums'] }}>
                          {value}
                        </BlancText>
                        {max !== null && record.set.reps > 1 ? (
                          <BlancText variant="footnote" tone="graphite" style={{ marginTop: 2, fontVariant: ['tabular-nums'] }}>
                            From {set}
                          </BlancText>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {lead ? <View style={{ height: 0.5, backgroundColor: c.hairline, marginTop: 20 }} /> : null}
            <View style={{ paddingVertical: 10 }}>
              {rows.map(([label, value, spoken]) => (
                // One fact for VoiceOver: "Volume, 12,400 pounds".
                <View
                  key={label}
                  accessible
                  accessibilityLabel={speak(`${label}, ${spoken ?? value}`)}
                  // At the accessibility text sizes the value moves under its label when both don't fit.
                  style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, ...(large ? { flexWrap: 'wrap', columnGap: 12 } : { gap: 12 }) }}>
                  <BlancText variant="secondary" tone="graphite">
                    {label}
                  </BlancText>
                  <BlancText variant="secondary" weight="500" style={{ fontVariant: ['tabular-nums'] }}>
                    {value}
                  </BlancText>
                </View>
              ))}
              {summary.best && !bestIsRecord ? (
                // Read with the Best set row above.
                <BlancText
                  variant="footnote"
                  tone="graphite"
                  numberOfLines={large ? undefined : 1}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  style={{ textAlign: 'right', marginTop: -2 }}>
                  {summary.best.name}
                </BlancText>
              ) : null}
            </View>
            <View style={{ height: 0.5, backgroundColor: c.hairline }} />
            <BlancText variant="footnote" tone="graphite" style={{ marginTop: 14 }}>
              {savedLine(weekCount, planned, summary.savedQuickStart)}
            </BlancText>
          </Label>
        </View>

        <View style={{ marginHorizontal: space.inset }}>
          {adaptive ? <MainAction title="Done" onPress={done} /> : <Capsule title="Done" size="large" fill onPress={done} />}
        </View>
      </ScrollView>
    </>
  );
}
