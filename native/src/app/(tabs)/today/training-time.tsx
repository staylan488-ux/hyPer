import { Stack } from 'expo-router';
import { useState } from 'react';
import { RefreshControl } from 'react-native';

import { HoursSection } from '~/components/ProgressCharts';
import { TabScroll } from '~/components/TabScroll';
import { useAnnounce } from '~/lib/accessibility';
import { hoursFailure, useTrainingHours } from '~/lib/trainingHours';

/** Training time over eight weeks. From its row in Progress. */
export default function TrainingTimeScreen() {
  const time = useTrainingHours();
  const [refreshing, setRefreshing] = useState(false);
  useAnnounce(hoursFailure(time));
  const refresh = async () => {
    setRefreshing(true);
    await time.load();
    setRefreshing(false);
  };
  return (
    <>
      <Stack.Screen options={{ title: 'Training time' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <HoursSection title="Last 8 weeks" time={time} />
      </TabScroll>
    </>
  );
}
