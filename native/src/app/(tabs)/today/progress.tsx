import { format, parseISO, startOfWeek } from 'date-fns';
import { router, Stack } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { doneOfPlanned, weekLine, type MuscleProgressRow } from '@/lib/muscleProgress';
import { isMainMuscle, muscleLabel } from '@/lib/muscleVolume';
import { TRAINING_WEEK } from '@/lib/workoutSessions';
import { useAppStore } from '@/stores/appStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { DailyLink } from '~/components/DailyPage';
import { Label } from '~/components/Label';
import { MuscleFigure } from '~/components/MuscleFigure';
import { inWords, MuscleRow } from '~/components/MuscleRow';
import { HoursSection, NutritionSection, Waiting } from '~/components/ProgressCharts';
import { Hairline } from '~/components/Row';
import { Section } from '~/components/Section';
import { TabScroll } from '~/components/TabScroll';
import { WeekBody } from '~/components/WeekBody';
import { WeekNutrition } from '~/components/WeekOrbs';
import { useCurrentDayKey } from '~/lib/accountData';
import { adaptive } from '~/lib/adaptive';
import { useAnnounce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { openTrain } from '~/lib/openTrain';
import { hoursFailure, hoursLine, useTrainingHours } from '~/lib/trainingHours';
import { useWeekMuscles } from '~/lib/weekMuscles';

/**
 * Progress: this week's sets by muscle as done of planned, training time, and
 * eating over the days before today. The body and the orbs carry it; the charts
 * are pages of their own, except in the previous layout, which keeps them here.
 * The week says what is done and what is next, never what was missed.
 */
export default function ProgressScreen() {
  const week = useWeekMuscles({ includeUsual: !adaptive });
  const { dayKey, plan, done, planned, program, usual, rows, loaded: volumeRead, failed: musclesFailed, read: readMuscles, retry: retryVolume } = week;
  const time = useTrainingHours();
  const [open, setOpen] = useState<string | null>(null);
  // Pull to refresh reads everything again in place, keeping existing nutrition charts visible.
  const nutritionRef = useRef<{ refetch: () => Promise<void> }>(null);
  const [refreshing, setRefreshing] = useState(false);
  const active = useRef(true);
  const large = useLargeText();
  // The clock's day: past midnight the nutrition block reads again, for the seven days before the new one.
  const todayKey = useCurrentDayKey();

  useEffect(() => {
    active.current = true;
    void useAppStore.getState().fetchMacroTarget().catch(() => {});
    return () => {
      active.current = false;
    };
  }, []);

  // VoiceOver hears a failure it can't see happen.
  useAnnounce(hoursFailure(time));
  useAnnounce(musclesFailed ? 'Muscles couldn’t load.' : null);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([
      readMuscles(),
      time.load(),
      useAppStore.getState().fetchMacroTarget().catch(() => {}),
      nutritionRef.current?.refetch().catch(() => {}),
    ]);
    if (active.current) setRefreshing(false);
  };

  const muscles = useMemo(() => rows.map((row) => row.muscle), [rows]);

  const pick = (muscle: string | null) => {
    haptics.select();
    setOpen(muscle);
  };
  const chosen: MuscleProgressRow | null = open
    ? rows.find((row) => row.muscle === open) ?? {
        muscle: open,
        label: muscleLabel(open),
        done: done.get(open) ?? 0,
        planned: planned ? planned.get(open) ?? 0 : null,
        main: isMainMuscle(open),
      }
    : null;
  // What is done and what is next; never what was missed.
  const line = weekLine({ done: plan.weekDone, target: plan.weekTarget, next: plan.upNext?.day_name });
  // Sets count immediately, even before the first session is finished.
  const trained = rows.filter((row) => row.done > 0).length;
  const summary = trained ? `${trained} muscle ${trained === 1 ? 'group' : 'groups'} trained` : 'Nothing logged yet this week';
  const chosenSummary = chosen
    ? chosen.done === 0 && !(chosen.planned && chosen.planned > 0)
      ? 'nothing this week'
      : doneOfPlanned(chosen.done, chosen.planned)
    : null;
  const caption = chosen ? `${chosen.label} · ${chosenSummary}` : line ?? summary;

  return (
    <>
      <Stack.Screen options={{ title: 'Progress' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        {adaptive ? <WeekBody week={week} chosen={chosen} line={line} trained={trained} onPick={pick} /> : <Section title="Muscles" note={`Week of ${format(startOfWeek(parseISO(dayKey), TRAINING_WEEK), 'MMMM d')}`} style={{ marginTop: 6 }}>
          {!volumeRead ? (
            // In the figure card's place, with its padding: a spinner while the week is read, or what happened and a way to try again.
            <Label style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 15 }}>
              {musclesFailed ? (
                <View style={{ minHeight: FIGURE_SPACE, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                  <BlancText variant="secondary" tone="graphite">
                    Muscles couldn’t load.
                  </BlancText>
                  <Capsule title="Retry" variant="quiet" onPress={retryVolume} />
                </View>
              ) : (
                <Waiting height={FIGURE_SPACE} label="Loading muscles" />
              )}
            </Label>
          ) : rows.length === 0 ? (
            <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16, gap: 12 }}>
              <BlancText variant="headline">Nothing trained yet this week</BlancText>
              <BlancText variant="secondary" tone="graphite">
                Log a session and Progress counts each muscle&apos;s sets this week.
              </BlancText>
              <View style={{ alignSelf: 'flex-start' }}>
                <Capsule title="Start training" onPress={openTrain} />
              </View>
            </Label>
          ) : (
            <>
              <Label style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 15 }}>
                {/*
                  One line either way, so a tap on a muscle never moves the figure
                  (at the accessibility text sizes it wraps). No announcement when
                  the choice changes: VoiceOver chooses on the figure (which speaks
                  its new value) or on a muscle's row.
                */}
                <BlancText
                  variant="headline"
                  numberOfLines={large ? undefined : 1}
                  style={{ paddingHorizontal: 6, minHeight: 22 }}
                  accessibilityLabel={inWords(caption)}>
                  {caption}
                </BlancText>
                <MuscleFigure done={done} planned={planned} muscles={muscles} selected={open} onPick={pick} />
              </Label>

              {/* Each muscle's sets this week against the plan; a tap opens the program's week and the usual one. */}
              <Label style={{ overflow: 'hidden', marginTop: 12 }}>
                {rows.map((row, index) => (
                  <Animated.View key={row.muscle} layout={LinearTransition.duration(220)}>
                    {index > 0 ? <Hairline /> : null}
                    <MuscleRow
                      row={row}
                      program={program ? program.get(row.muscle) ?? 0 : null}
                      usual={usual?.sets.get(row.muscle)}
                      open={open === row.muscle}
                      onToggle={() => pick(open === row.muscle ? null : row.muscle)}
                    />
                  </Animated.View>
                ))}
              </Label>
            </>
          )}
        </Section>}

        {adaptive ? (
          <DailyLink
            title="Training time"
            value={time.hours ? hoursLine(time.hours, time.currentWeekKey) ?? 'Last 8 weeks' : time.failed ? 'Couldn’t load' : undefined}
            onPress={() => router.push('/today/training-time')}
          />
        ) : <HoursSection title="Training time" note="Last 8 weeks" time={time} />}

        {adaptive ? <WeekNutrition ref={nutritionRef} todayKey={todayKey} /> : <NutritionSection ref={nutritionRef} todayKey={todayKey} />}
      </TabScroll>
    </>
  );
}

/**
 * The figure card's space inside its padding: the caption's 22 pt line and
 * the 204 pt figure 6 pt under it (MuscleFigure's default height and head room).
 */
const FIGURE_SPACE = 232;
