import { router } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { doneOfPlanned, movementsLine, trainedTodayLine, type MuscleProgressRow } from '@/lib/muscleProgress';
import { useLargeText } from '~/lib/accessibility';
import { trainedToday } from '~/lib/bodyGlass';
import { openTrain } from '~/lib/openTrain';
import { useNow } from '~/lib/session';
import type { WeekMuscles } from '~/lib/weekMuscles';

import { BlancText } from './BlancText';
import { DailyLink, Headline, MainAction, pageInset } from './DailyPage';
import { GlassBody } from './GlassBody';
import { inWords } from './MuscleRow';

/**
 * The top of Progress: the week as a body of glass, and under it the one thing
 * worth saying about it. A muscle that is chosen says its sets, what was
 * planned and what trained it (or "Nothing this week" for one not yet trained);
 * every muscle's are on All muscles.
 */
export function WeekBody({ week, chosen, line, trained, onPick }: {
  week: WeekMuscles;
  chosen: MuscleProgressRow | null;
  /** What is done and what is next. */
  line: string | null;
  /** How many muscles have been trained. */
  trained: number;
  onPick: (muscle: string | null) => void;
}) {
  const large = useLargeText();
  const now = useNow(60_000);
  const entryOf = (muscle: string) => week.volume.find((entry) => entry.muscle_group === muscle);
  const today = week.rows.filter(({ muscle }) => trainedToday(entryOf(muscle)?.last_set_at, now));
  const emptyChoice = chosen !== null && chosen.done === 0 && !(chosen.planned && chosen.planned > 0);
  const title = chosen
    ? chosen.label
    : trained ? `${trained} ${trained === 1 ? 'muscle' : 'muscles'} trained` : 'Nothing trained yet this week';
  const lines = (chosen
    ? emptyChoice
      ? ['Nothing this week']
      : [doneOfPlanned(chosen.done, chosen.planned), movementsLine(entryOf(chosen.muscle)?.movements)]
    : [trainedTodayLine(today.map((row) => row.label)) ?? line]
  ).filter((words): words is string => Boolean(words));
  const chosenInRows = chosen ? week.rows.some((row) => row.muscle === chosen.muscle) : false;
  return (
    <>
      <GlassBody week={week} selected={chosen?.muscle ?? null} onPick={onPick} />
      {/* The same room whatever it says, so choosing a muscle moves nothing. */}
      <View style={[pageInset, { minHeight: large ? undefined : 112, paddingTop: 10, paddingBottom: 18, alignItems: 'center' }]}>
        {!week.loaded ? (
          week.failed ? (
            <View style={{ alignItems: 'center', gap: 12 }}>
              <BlancText variant="secondary" tone="graphite">Muscles couldn’t load.</BlancText>
              <MainAction title="Retry" variant="quiet" onPress={week.retry} />
            </View>
          ) : <ActivityIndicator accessibilityLabel="Loading muscles" />
        ) : (
          <Animated.View key={title} entering={FadeIn.duration(180)} style={{ alignItems: 'center', gap: 5 }}>
            <Headline center small>{title}</Headline>
            {lines.map((words, index) => (
              <BlancText
                key={words}
                variant="secondary"
                tone={chosen && !emptyChoice && index === 0 ? 'ink' : 'graphite'}
                numberOfLines={large ? undefined : 2}
                accessibilityLabel={inWords(words)}
                style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }}>
                {words}
              </BlancText>
            ))}
            {week.rows.length ? null : <MainAction title="Start training" onPress={openTrain} style={{ marginTop: 10 }} />}
          </Animated.View>
        )}
      </View>
      {week.rows.length ? (
        <DailyLink
          title="All muscles"
          onPress={() => router.push({ pathname: '/today/muscles', params: chosen && chosenInRows ? { muscle: chosen.muscle } : {} })}
        />
      ) : null}
    </>
  );
}
