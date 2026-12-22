import { format, parseISO, startOfWeek } from 'date-fns';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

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
  const week = useWeekMuscles();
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
          ) : (
            <Label style={{ overflow: 'hidden' }}>
              {week.rows.map((row, index) => (
                <Animated.View key={row.muscle} layout={LinearTransition.duration(220)}>
                  {index > 0 ? <Hairline /> : null}
                  <MuscleRow
                    row={row}
                    program={week.program ? week.program.get(row.muscle) ?? 0 : null}
                    usual={week.usual?.sets.get(row.muscle)}
                    open={open === row.muscle}
                    onToggle={() => {
                      haptics.select();
                      setOpen(open === row.muscle ? null : row.muscle);
                    }}
                  />
                </Animated.View>
              ))}
            </Label>
          )}
        </Section>
      </TabScroll>
    </>
  );
}
