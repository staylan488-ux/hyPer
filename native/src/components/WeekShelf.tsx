import { addDays, format, parseISO, startOfWeek } from 'date-fns';
import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { useCurrentDayKey } from '~/lib/accountData';
import { pieceHeight } from '~/lib/pourModel';
import { useWeekBlocks } from '~/lib/weekBlocks';
import { useBlanc } from '~/theme/blanc';

import { HyperPourView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { Rule } from './DailyPage';
import { Glass } from './WorkoutGlass';

/** Room for the tallest piece. */
const SHELF = 48;
const PIECE = 21;

/**
 * The week's workouts standing on a shelf, each the block it was finished as.
 * A planned day keeps an empty place; it says nothing about one that passed.
 */
export function WeekShelf({ dates, weekdays }: { dates: string[]; weekdays?: number[] }) {
  const today = useCurrentDayKey();
  const c = useBlanc();
  const blocks = useWeekBlocks(dates);
  const monday = startOfWeek(parseISO(today), { weekStartsOn: 1 });
  const days = Array.from({ length: 7 }, (_, offset) => {
    const day = addDays(monday, offset);
    const key = format(day, 'yyyy-MM-dd');
    return { key, name: format(day, 'EEE'), done: dates.includes(key), planned: key >= today && !!weekdays?.includes(day.getDay()), pieces: blocks.filter(({ date, tones }) => date === key && tones.length > 0) };
  });
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/* Nothing on it yet and no days set: the week is only its days. */}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: days.some(({ done, planned }) => done || planned) ? SHELF : 0 }}>
        {days.map(({ key, done, planned, pieces }) => (
          <View key={key} style={{ flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-end', gap: 3 }}>
            {done && HyperPourView && pieces.length ? pieces.slice(-2).map(({ id, tones }) => (
              <Animated.View key={id} entering={FadeIn.duration(320)}>
                <Glass width={PIECE} height={pieceHeight(tones.length)} tones={tones} total={tones.length} />
              </Animated.View>
            )) : done || planned ? (
              <View style={{ width: PIECE, height: pieceHeight(done ? 12 : 0), borderRadius: 6, borderWidth: 1, borderColor: done ? c.mark : c.track, backgroundColor: done ? c.track : undefined }} />
            ) : null}
          </View>
        ))}
      </View>
      <View style={{ marginTop: 3 }}><Rule /></View>
      <View style={{ flexDirection: 'row', marginTop: 9 }}>
        {days.map(({ key, name }) => (
          <BlancText key={key} variant="footnote" weight={key === today ? '600' : '400'} tone={key === today ? 'ink' : 'graphite'} style={{ flex: 1, textAlign: 'center' }}>
            {name}
          </BlancText>
        ))}
      </View>
    </View>
  );
}
