import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, View } from 'react-native';

import { targetForWeekBefore } from '@/lib/targetChanges';
import { checkInWeekLabel, goalPaceKg, hasCheckIn, paceCall } from '@/lib/weekCheckIn';
import { formatWeight } from '@/lib/weightDisplayCore';
import { useAppStore } from '@/stores/appStore';
import { formatSetCount, muscleLabel } from '@/lib/muscleVolume';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { TabScroll } from '~/components/TabScroll';
import { TargetChangeRow, dayFromKey, useShownTargetChange } from '~/components/TargetChangeRow';
import { WeightNudgeRow, useWeightNudge } from '~/components/WeightNudgeRow';
import { useAnnounce } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { formatSet, formatWhole } from '~/lib/format';
import { loadWeekCheckIn, paceWeekLabel, recordDetail, signedWeight, useWeekCheckIn } from '~/lib/weekCheckIn';
import { useWeightStore } from '~/lib/you';
import { space, useBlanc } from '~/theme/blanc';

/**
 * Last week (from Monday's card on Today): the training week before this one,
 * Monday to Sunday. Body weight against the goal's pace, calories and protein
 * a day, sets per muscle and the records set, then this week's calorie
 * target change when Monday's update made one. Each section shows only when
 * there is something in it.
 */
export default function LastWeekScreen() {
  const todayKey = useCurrentDayKey();
  const { checkIn, loading, failed } = useWeekCheckIn(todayKey);
  const unit = useWeightStore((state) => state.unit);
  const target = useAppStore((state) => state.macroTarget);
  const profile = useAppStore((state) => state.nutritionProfile);
  const targetChange = useShownTargetChange();
  const weightNudge = useWeightNudge();
  // Last week is graded against the target that applied then, not one
  // Monday's update has since replaced.
  const recordedChange = useAppStore((state) => state.targetChange);
  const weekTarget = targetForWeekBefore(recordedChange, target, dayFromKey(todayKey));
  const [refreshing, setRefreshing] = useState(false);

  // Read again on opening, so an edit made in History since shows.
  useEffect(() => {
    void loadWeekCheckIn(todayKey);
  }, [todayKey]);
  useAnnounce(failed ? 'Last week couldn’t load.' : null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await loadWeekCheckIn(todayKey);
    setRefreshing(false);
  }, [todayKey]);

  const weight = checkIn?.weight ?? null;
  const paceKg = weight ? goalPaceKg(profile, weight.averageKg) : null;

  return (
    <>
      <Stack.Screen options={{ title: 'Last week' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        {!checkIn ? (
          <View style={{ marginTop: 24 }}>
            {failed ? <Failed onRetry={() => void loadWeekCheckIn(todayKey)} /> : loading ? <Waiting /> : null}
          </View>
        ) : !hasCheckIn(checkIn) ? (
          <Section title={checkInWeekLabel(checkIn.week)} style={{ marginTop: 6 }}>
            <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16 }}>
              <BlancText variant="secondary" tone="graphite">
                Nothing was logged that week.
              </BlancText>
            </Label>
          </Section>
        ) : (
          <>
            <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 2 }}>
              {checkInWeekLabel(checkIn.week)}
            </BlancText>

            {weight ? (
              // The call sits on the heading; each row is one figure.
              <Section title="Weight" note={weight.changeKg !== null && paceKg !== null ? capitalise(paceCall(weight.changeKg, paceKg)) : undefined}>
                <Label style={{ overflow: 'hidden' }}>
                  {weight.changeKg !== null ? (
                    <>
                      <Row title="Change" value={signedWeight(weight.changeKg, unit)} />
                      <Hairline />
                    </>
                  ) : null}
                  {paceKg !== null ? (
                    <>
                      <Row title="Pace" value={paceWeekLabel(paceKg, unit)} />
                      <Hairline />
                    </>
                  ) : null}
                  <Row title="Average" value={`${formatWeight(weight.averageKg, unit)} ${unit}`} />
                  <Hairline />
                  <Row title="Weigh-ins" value={`${weight.days} of 7 days`} />
                </Label>
              </Section>
            ) : null}

            {checkIn.eating ? (
              // Past target is never red here: averages say how the week went,
              // not a warning. Graded against the target that applied that week.
              <Section title="Fuel" note={`${checkIn.eating.days} of 7 days logged`}>
                <Label style={{ overflow: 'hidden' }}>
                  <Row title="Calories a day" value={weekTarget ? `${formatWhole(checkIn.eating.calories)} of ${formatWhole(weekTarget.calories)} kcal` : `${formatWhole(checkIn.eating.calories)} kcal`} />
                  <Hairline />
                  <Row title="Protein a day" value={weekTarget ? `${formatWhole(checkIn.eating.protein)} of ${formatWhole(weekTarget.protein)} g` : `${formatWhole(checkIn.eating.protein)} g`} />
                </Label>
              </Section>
            ) : null}

            {targetChange ? (
              // Not part of last week's results: Monday's update for the week
              // ahead, already applied, with Undo. Plain news, never red.
              <Section title="This week’s target">
                <Label style={{ overflow: 'hidden' }}>
                  <TargetChangeRow />
                </Label>
              </Section>
            ) : weightNudge ? (
              // No burn learned yet, so no Monday update: the scale alone
              // makes one offer for the week ahead. Nothing moves until tapped.
              <Section title="This week’s target">
                <Label style={{ overflow: 'hidden' }}>
                  <WeightNudgeRow />
                </Label>
              </Section>
            ) : null}

            {/* What was done, as plain counts: a finished week is never set against its plan. */}
            {checkIn.muscles.length > 0 ? (
              <Section title="Muscles" note={`${formatWhole(checkIn.sets)} ${checkIn.sets === 1 ? 'set' : 'sets'}`}>
                <Label style={{ overflow: 'hidden' }}>
                  {checkIn.muscles.map((volume, index) => (
                    <View key={volume.muscle_group}>
                      {index > 0 ? <Hairline /> : null}
                      <Row title={muscleLabel(volume.muscle_group)} value={setsValue(volume.weekly_sets)} />
                    </View>
                  ))}
                </Label>
              </Section>
            ) : null}

            {checkIn.records.length > 0 ? (
              <Section title="Records">
                <Label style={{ overflow: 'hidden' }}>
                  {checkIn.records.map((record, index) => (
                    <View key={record.exerciseId}>
                      {index > 0 ? <Hairline /> : null}
                      <Row title={record.name} detail={recordDetail(record)} value={formatSet(record.set.weight, record.set.reps)} />
                    </View>
                  ))}
                </Label>
              </Section>
            ) : null}
          </>
        )}
      </TabScroll>
    </>
  );
}

/** "12 sets", or "4.5 sets" with a secondary muscle's half sets. */
function setsValue(sets: number): string {
  const count = formatSetCount(sets);
  return `${count} ${count === '1' ? 'set' : 'sets'}`;
}

function capitalise(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Waiting() {
  const c = useBlanc();
  return (
    <View style={{ height: 120, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator color={c.graphite} accessibilityLabel="Loading last week" />
    </View>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={{ height: 120, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <BlancText variant="secondary" tone="graphite">
        Last week couldn’t load.
      </BlancText>
      <Capsule title="Retry" variant="quiet" onPress={onRetry} />
    </View>
  );
}
