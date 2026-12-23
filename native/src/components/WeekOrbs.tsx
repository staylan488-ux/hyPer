import { addDays, format, parseISO } from 'date-fns';
import { router, useIsFocused } from 'expo-router';
import { useImperativeHandle, type Ref } from 'react';
import { ActivityIndicator, useWindowDimensions, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn } from 'react-native-reanimated';

import { averageLoggedDays, useWeeklyNutrition, type DailyNutrition } from '@/hooks/useWeeklyNutrition';
import { warnsOverTarget } from '@/lib/fuelSummary';
import { loggedDays, nutritionRangeSpan, spanWords } from '@/lib/nutritionRange';
import { useAppStore } from '@/stores/appStore';
import { speak, useAnnounce, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { isOverTarget, orbDays } from '~/lib/orbDays';
import { space, useBlancTheme } from '~/theme/blanc';

import { HyperOrbsView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { DailyLink, Headline, pageInset } from './DailyPage';
import { NutritionSection, useBarReading } from './ProgressCharts';
import { Section } from './Section';

type Props = { ref?: Ref<{ refetch: () => Promise<void> }>; todayKey: string };

const DAYS = 7;
/** Between two orbs, in points. */
const GAP = 9;

/** Eating over the seven days before today, as orbs. An older binary still shows the bar charts here. */
export function WeekNutrition(props: Props) {
  return HyperOrbsView ? <WeekOrbs {...props} /> : <NutritionSection {...props} />;
}

/**
 * The seven days before today as a row of small orbs, each as full as its day
 * came to the calorie target. A day that reached it still glows; one with
 * nothing logged is empty. Under them, the average day, or the day a tap, a
 * slide or VoiceOver reads. Protein and longer ranges are charts of their own.
 */
function WeekOrbs({ ref, todayKey }: Props) {
  const { dark, contrast } = useBlancTheme();
  const large = useLargeText();
  const focused = useIsFocused();
  const width = Math.min(useWindowDimensions().width, 520) - 2 * space.gutter;
  const span = nutritionRangeSpan(todayKey, 'week');
  const { weeklyNutrition: read, firstKey: loadedFirstKey, lastKey: loadedLastKey, loading, error, refetch } = useWeeklyNutrition(span.lastKey, DAYS);
  useImperativeHandle(ref, () => ({ refetch }), [refetch]);
  const calories = useAppStore((state) => state.macroTarget?.calories ?? 0);
  const protein = useAppStore((state) => state.macroTarget?.protein ?? 0);
  const goal = useAppStore((state) => state.nutritionProfile?.goal);
  const warns = warnsOverTarget('calories', goal);

  // Heading, weekday labels and spoken values always follow the 7 days actually displayed,
  // never pairing yesterday's loaded orbs with today's heading after midnight.
  const shownFirstKey = read.length ? read[0].date : loadedFirstKey ?? span.firstKey;
  const shownLastKey = read.length ? read[read.length - 1].date : loadedLastKey ?? span.lastKey;

  // Nothing logged reads back as no days at all: the row still stands, empty.
  const days: DailyNutrition[] = read.length ? read : Array.from({ length: DAYS }, (_, index) => ({
    date: format(addDays(parseISO(shownFirstKey), index), 'yyyy-MM-dd'), calories: 0, protein: 0,
  }));
  const logged = loggedDays(days);
  const failed = error && !read.length ? "Couldn't load your nutrition. Pull down to try again." : null;
  const stale = error && read.length ? 'Couldn’t refresh. Pull down to try again.' : null;
  // The days arrive after the screen does; a failure would pass unheard.
  useAnnounce(loading ? null : failed ?? stale);

  const readable = !loading && logged > 0;
  const reading = useBarReading(days.map((day) => day.date), GAP, readable);
  const chosen = readable && reading.index >= 0 ? days[reading.index] : null;
  const only = logged === 1 ? days.find((day) => day.calories > 0 || day.protein > 0) ?? null : null;
  const past = chosen && isOverTarget(chosen.calories, calories, warns) ? `${formatWhole(chosen.calories - calories)} over` : null;
  const of = (amount: number, target: number) => (target > 0 ? `${formatWhole(amount)} of ${formatWhole(target)}` : formatWhole(amount));
  const title = chosen
    ? format(parseISO(chosen.date), 'EEEE')
    : `${formatWhole(averageLoggedDays(days, 'calories'))} kcal ${only ? `on ${format(parseISO(only.date), 'MMM d')}` : 'a day'}`;
  const lines = chosen
    ? chosen.calories > 0 || chosen.protein > 0
      ? [`${of(chosen.calories, calories)} kcal`, `${of(chosen.protein, protein)} g protein`]
      : ['Nothing logged']
    : [`${formatWhole(averageLoggedDays(days, 'protein'))} g protein${only ? '' : ' a day'}`];
  const spoken = speak([
    chosen ? format(parseISO(chosen.date), 'EEEE, MMMM d') : only ? title : `Average ${title}`,
    lines[0], past, lines[1],
  ].filter(Boolean).join(', '));

  const words = spanWords(shownFirstKey, shownLastKey);
  const some = !loading && logged > 0 && logged < DAYS;
  const { levels, lit, over } = orbDays(days, calories, warns);
  return (
    <>
      <Section title="Nutrition" note={`${words.written}${some ? ` · ${logged} ${logged === 1 ? 'day' : 'days'} logged` : ''}`}>
        {failed ? (
          <BlancText variant="secondary" tone="live" style={[pageInset, { paddingVertical: 16 }]}>{failed}</BlancText>
        ) : (
          <View
            accessible
            accessibilityLabel="Calories by day"
            accessibilityHint={readable ? 'Swipe up or down to read a day.' : undefined}
            accessibilityValue={{ text: loading ? 'Loading' : logged ? spoken : 'Nothing logged' }}
            {...reading.adjustable}
            style={{ paddingTop: 10 }}>
            <GestureDetector gesture={reading.gesture}>
              <View onLayout={reading.onLayout} style={{ width, alignSelf: 'center' }}>
                {HyperOrbsView ? (
                  <HyperOrbsView
                    pointerEvents="none"
                    style={{ height: (width - GAP * (DAYS - 1)) / DAYS }}
                    levels={levels}
                    lit={lit}
                    over={over}
                    chosen={reading.index}
                    gap={GAP}
                    active={focused}
                    light={!dark}
                    contrast={contrast}
                  />
                ) : null}
                <View style={{ flexDirection: 'row', gap: GAP, marginTop: 8 }}>
                  {days.map((day, index) => (
                    <BlancText
                      key={day.date}
                      variant="footnote"
                      weight={index === reading.index ? '600' : undefined}
                      tone={over.includes(index) ? 'live' : index === reading.index ? 'ink' : 'graphite'}
                      style={{ flex: 1, textAlign: 'center' }}>
                      {format(parseISO(day.date), 'EEEEE')}
                    </BlancText>
                  ))}
                </View>
              </View>
            </GestureDetector>
            {/* The same room whatever it says, so reading a day moves nothing. */}
            <View style={[pageInset, { minHeight: large ? undefined : 116, paddingTop: 14, paddingBottom: 18, alignItems: 'center' }]}>
              {loading ? <ActivityIndicator accessibilityLabel="Loading nutrition" /> : logged === 0 ? (
                // Today's meals are in Fuel; a day shows here from the next.
                <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>
                  Days you log in Fuel show here once they’re over.
                </BlancText>
              ) : (
                // Sliding from day to day swaps the words at once: a fade each time would blink.
                <Animated.View key={chosen ? 'day' : 'average'} entering={FadeIn.duration(180)} style={{ alignItems: 'center', gap: 5 }}>
                  <Headline center small>{title}</Headline>
                  {lines.map((line, index) => (
                    <BlancText
                      key={line}
                      variant="secondary"
                      tone={chosen && index === 0 && line !== 'Nothing logged' ? 'ink' : 'graphite'}
                      style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }}>
                      {line}
                      {index === 0 && past ? <BlancText variant="secondary" tone="live">{`\u00a0· ${past}`}</BlancText> : null}
                    </BlancText>
                  ))}
                  {stale ? <BlancText variant="footnote" tone="graphite">{stale}</BlancText> : null}
                </Animated.View>
              )}
            </View>
          </View>
        )}
      </Section>
      <DailyLink title="Calories and protein" value="Up to 3 months" onPress={() => router.push('/today/nutrition')} />
    </>
  );
}
