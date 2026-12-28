import { Stack } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, RefreshControl, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { exerciseDetailLine, ownExercises } from '@/lib/ownExercises';
import type { Exercise } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { SwipeRow } from '~/components/SwipeRow';
import { TabScroll } from '~/components/TabScroll';
import { rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { editOwnExercise, hideOwnExercise, useExerciseLibrary } from '~/lib/ownExercises';
import { usePullRefresh } from '~/lib/you';

/**
 * Your exercises: the ones made by hand. Tap to edit; swipe or hold to hide
 * one from the lists, or to show a hidden one again. Nothing is deleted, so
 * past workouts and programs keep it.
 */
export default function YourExercisesScreen() {
  const { library, failed, load } = useExerciseLibrary();
  const { refreshing, refresh } = usePullRefresh(load);
  const [saving, setSaving] = useState<string | null>(null);
  useRetryWhenBack(failed, () => void load());
  const { current, hidden } = ownExercises(library ?? []);

  const toggle = async (exercise: Exercise) => {
    if (saving) return;
    setSaving(exercise.id);
    await hideOwnExercise(exercise, !exercise.retired_at);
    setSaving(null);
  };

  const list = (exercises: Exercise[]) => (
    <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
      {exercises.map((exercise, index) => {
        const isHidden = Boolean(exercise.retired_at);
        const label = isHidden ? 'Show' : 'Hide';
        return (
          <Animated.View key={exercise.id} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
            {index > 0 ? <Hairline /> : null}
            <SwipeRow
              name={exercise.name}
              actions={[
                { label: 'Edit', onPress: () => editOwnExercise(exercise) },
                { label, onPress: () => void toggle(exercise) },
              ]}>
              <View>
                <Row
                  title={exercise.name}
                  detail={exerciseDetailLine(exercise)}
                  quiet={isHidden}
                  chevron
                  disabled={saving === exercise.id}
                  onPress={() => editOwnExercise(exercise)}
                  menu={[
                    { title: 'Edit', symbol: 'pencil', run: () => editOwnExercise(exercise) },
                    isHidden
                      ? { title: 'Show in lists', symbol: 'eye', run: () => void toggle(exercise) }
                      : { title: 'Hide from lists', subtitle: 'Past workouts and programs keep it', symbol: 'eye.slash', run: () => void toggle(exercise) },
                  ]}
                />
              </View>
            </SwipeRow>
          </Animated.View>
        );
      })}
    </Label>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Your exercises' }} />
      <TabScroll refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}>
        {library === null && !failed ? (
          <ActivityIndicator style={{ marginTop: 40 }} />
        ) : library === null ? (
          <Label style={{ marginTop: 12, padding: 18, paddingRight: 16, gap: 14 }}>
            <BlancText variant="headline">Your exercises not loaded</BlancText>
            <Capsule title="Try again" fill onPress={() => void load()} />
          </Label>
        ) : current.length + hidden.length === 0 ? (
          <Label style={{ marginTop: 12, padding: 18, paddingRight: 16, gap: 2 }}>
            <BlancText variant="headline">No exercises of your own yet</BlancText>
            <BlancText variant="secondary" tone="graphite">
              When you add a movement and hyPer doesn’t have it, type its name and choose Create. It shows up here.
            </BlancText>
          </Label>
        ) : (
          <View style={{ marginTop: 12 }}>
            {current.length > 0 ? list(current) : null}
            {hidden.length > 0 ? (
              <Section title="Hidden" note="Not offered in lists">
                {list(hidden)}
              </Section>
            ) : null}
          </View>
        )}
      </TabScroll>
    </>
  );
}
