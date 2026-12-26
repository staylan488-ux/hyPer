import { Stack } from 'expo-router';
import { useRef } from 'react';
import { RefreshControl } from 'react-native';

import { usePullRefresh } from '@/hooks/usePullRefresh';
import { NutritionSection } from '~/components/ProgressCharts';
import { TabScroll } from '~/components/TabScroll';
import { useCurrentDayKey } from '~/lib/accountData';

/** Calories and protein against their targets, over a week to three months. From Progress's orbs. */
export default function NutritionScreen() {
  const todayKey = useCurrentDayKey();
  const charts = useRef<{ refetch: () => Promise<void> }>(null);
  const { refreshing, refresh } = usePullRefresh(async () => charts.current?.refetch());
  return (
    <>
      <Stack.Screen options={{ title: 'Calories and protein' }} />
      <TabScroll restoreTabsOnExit refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        <NutritionSection ref={charts} todayKey={todayKey} />
      </TabScroll>
    </>
  );
}
