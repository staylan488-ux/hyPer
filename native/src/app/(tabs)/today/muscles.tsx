import { format, parseISO, startOfWeek } from 'date-fns';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, RefreshControl, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { usualWeekLine } from '@/lib/muscleProgress';
import { TRAINING_WEEK } from '@/lib/workoutSessions';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { MuscleRow } from '~/components/MuscleRow';
import { Hairline } from '~/components/Row';
import { Section } from '~/components/Section';
import { TabScroll } from '~/components/TabScroll';
import { useAnnounce } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useWeekMuscles } from '~/lib/weekMuscles';

/** Every muscle's sets this week against the plan, from Progress's body. A tap opens the program's week and the usual one. */
export default function MusclesScreen() {
  const { muscle } = useLocalSearchParams<{ muscle?: string }>();
  const week = useWeekMuscles({ includeUsual: true });
  const [open, setOpen] = useState<string | null>(muscle ?? null);
  const [refreshing, setRefreshing] = useState(false);
  useAnnounce(week.failed ? 'Muscles couldn’t load.' : null);

  const refresh = async () => {
    setRefreshing(true);
    await week.read();
    setRefreshing(false);
  };

  return (
    <>
      <Stack.Screen options={{ title: 'All muscles' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <Section title="Sets" note={`Week of ${format(startOfWeek(parseISO(week.dayKey), TRAINING_WEEK), 'MMMM d')}`} style={{ marginTop: 6 }}>
          {week.failed ? (
            <View style={{ minHeight: 150, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
              <BlancText variant="secondary" tone="graphite">Muscles couldn’t load.</BlancText>
              <Capsule title="Retry" variant="quiet" onPress={week.retry} />
            </View>
          ) : !week.loaded ? (
            <View style={{ minHeight: 150, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator accessibilityLabel="Loading muscles" />
            </View>
          ) : week.rows.length === 0 ? (
            <Label style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 16, gap: 6 }}>
              <BlancText variant="headline">Nothing trained yet this week</BlancText>
              <BlancText variant="secondary" tone="graphite">
                Log a session and each muscle’s sets will show here.
              </BlancText>
            </Label>
          ) : (
            <Label style={{ overflow: 'hidden' }}>
              {week.rows.map((row, index) => {
                const program = week.program ? week.program.get(row.muscle) ?? 0 : null;
                const usual = week.usual?.sets.get(row.muscle);
                const expandable = program !== null || Boolean(usualWeekLine(usual));
                return (
                  <Animated.View key={row.muscle} layout={LinearTransition.duration(220)}>
                    {index > 0 ? <Hairline /> : null}
                    <MuscleRow
                      row={row}
                      program={program}
                      usual={usual}
                      open={expandable && open === row.muscle}
                      onToggle={expandable ? () => {
                        haptics.select();
                        setOpen(open === row.muscle ? null : row.muscle);
                      } : undefined}
                    />
                  </Animated.View>
                );
              })}
            </Label>
          )}
        </Section>
      </TabScroll>
    </>
  );
}
