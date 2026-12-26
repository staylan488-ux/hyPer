import { Stack } from 'expo-router';
import { RefreshControl } from 'react-native';

import { usePullRefresh } from '@/hooks/usePullRefresh';
import { HoursSection } from '~/components/ProgressCharts';
import { TabScroll } from '~/components/TabScroll';
import { useAnnounce } from '~/lib/accessibility';
import { hoursFailure, useTrainingHours } from '~/lib/trainingHours';

/** Training time over eight weeks. From its row in Progress. */
export default function TrainingTimeScreen() {
  const time = useTrainingHours();
  const { refreshing, refresh } = usePullRefresh(time.load);
  useAnnounce(hoursFailure(time));
  return (
    <>
      <Stack.Screen options={{ title: 'Training time' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <HoursSection title="Last 8 weeks" time={time} />
      </TabScroll>
    </>
  );
}
