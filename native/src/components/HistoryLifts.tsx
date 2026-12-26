import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { memo, useDeferredValue, useState } from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { LiftSummary } from '@/lib/movementHistory';
import { useAnnounce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { useHistoryBase } from '~/lib/historyRoutes';
import { rowEnter } from '~/lib/motion';
import { liftLine } from '~/lib/movementLines';
import { searchExercises } from '@/lib/exerciseSearch';
import type { LiftsSummaryState } from '~/lib/records';
import { type as typeScale, useBlanc } from '~/theme/blanc';

import { BestMark } from './BestMark';
import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { pageInset } from './DailyPage';
import { Label } from './Label';
import { Hairline, Row } from './Row';
import { Section } from './Section';

/** The lifts drawn with the page. The rest follow once it is up. */
const FIRST = 20;

/**
 * Every lift ever logged, today's first and then the ones done most, each with
 * its latest figure. One opens the lift's own page. The page around it reads the
 * lifts, since a pull down there refreshes them.
 */
export function HistoryLifts({ lifts, loaded, failed, refresh }: Pick<LiftsSummaryState, 'lifts' | 'loaded' | 'failed' | 'refresh'>) {
  const c = useBlanc();
  const base = useHistoryBase();
  const todayKey = useCurrentDayKey();
  const [query, setQuery] = useState('');
  // Typing never waits for the list.
  const asked = useDeferredValue(query).trim();
  const whole = useDeferredValue(true, false);
  useAnnounce(failed ? (loaded ? "Couldn't refresh" : "Lifts couldn't load") : null);

  if (!loaded) {
    return failed ? (
      <View style={[pageInset, { marginTop: 40, gap: 14, alignItems: 'center' }]}>
        <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>Lifts couldn’t load.</BlancText>
        <Capsule title="Retry" variant="quiet" onPress={() => void refresh()} />
      </View>
    ) : (
      <ActivityIndicator color={c.graphite} style={{ marginTop: 48 }} accessibilityLabel="Loading lifts" />
    );
  }
  const stale = failed ? (
    <BlancText variant="footnote" tone="graphite" style={{ ...pageInset, marginTop: 10 }}>Couldn’t refresh. Pull down to try again.</BlancText>
  ) : null;
  if (lifts.length === 0) {
    return (
      <>
        {stale}
        <View style={[pageInset, { marginTop: 40, gap: 4, alignItems: 'center' }]}>
          <BlancText variant="headline">No lifts logged yet</BlancText>
          <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>Finish a workout and what you lifted shows here.</BlancText>
        </View>
      </>
    );
  }

  const found = asked ? searchExercises(lifts, asked) : lifts;
  const today = asked ? [] : found.filter((lift) => lift.trainedToday);
  const others = today.length > 0 ? found.filter((lift) => !lift.trainedToday) : found;
  const rest = whole ? others : others.slice(0, Math.max(0, FIRST - today.length));
  // What the figures on the right are, once, over the first of them. Reps say so themselves.
  const measured = found.some((lift) => lift.mode === 'load' && lift.trend.length > 0) ? <Measure /> : null;
  const open = (lift: LiftSummary) => router.push({ pathname: `${base}/exercise`, params: { id: lift.exerciseId, name: lift.name } });
  const list = (some: readonly LiftSummary[]) => (
    <Label>
      {some.map((lift, index) => (
        <View key={lift.exerciseId}>
          {index > 0 ? <Hairline /> : null}
          <LiftRow lift={lift} todayKey={todayKey} onOpen={open} />
        </View>
      ))}
    </Label>
  );
  return (
    <Animated.View entering={rowEnter}>
      <View style={[pageInset, { marginTop: 8 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 48 }}>
          <SymbolView name="magnifyingglass" size={16} weight="medium" tintColor={c.graphite} />
          <TextInput
            selectionColor={c.ink}
            value={query}
            onChangeText={setQuery}
            placeholder="Search lifts"
            placeholderTextColor={c.graphite}
            returnKeyType="search"
            clearButtonMode="always"
            autoCorrect={false}
            accessibilityLabel="Search lifts"
            lineBreakModeIOS="tail"
            style={[typeScale.field, { flex: 1, minHeight: 44, color: c.ink, padding: 0 }]}
          />
        </View>
        <Hairline inset={0} end={0} />
      </View>
      {stale}
      {today.length > 0 ? (
        <>
          <Section title="Today" accessory={measured} style={{ marginTop: 18 }}>{list(today)}</Section>
          {rest.length > 0 ? <Section title="Most trained">{list(rest)}</Section> : null}
        </>
      ) : found.length === 0 ? (
        <BlancText variant="secondary" tone="graphite" style={{ ...pageInset, marginTop: 32, textAlign: 'center' }}>
          {`Nothing matches “${asked}”`}
        </BlancText>
      ) : (
        <>
          {measured ? <View style={[pageInset, { alignItems: 'flex-end', marginTop: 12 }]}>{measured}</View> : null}
          {list(rest)}
        </>
      )}
    </Animated.View>
  );
}

/** Over the column of figures. Each row says it in full to VoiceOver. */
function Measure() {
  const large = useLargeText();
  // At the accessibility text sizes every row names its own figure.
  if (large) return null;
  return (
    <BlancText variant="footnote" tone="graphite" accessibilityElementsHidden importantForAccessibility="no">
      Est. max
    </BlancText>
  );
}

/** A lift: its name, the set behind the figure, and the figure. Copper means the latest session is its best ever. */
const LiftRow = memo(function LiftRow({ lift, todayKey, onOpen }: { lift: LiftSummary; todayKey: string; onOpen: (lift: LiftSummary) => void }) {
  const large = useLargeText();
  const { figure, detail } = liftLine(lift, todayKey);
  const said = figure ? `${figure.what} ${figure.figure} ${figure.unit}` : null;
  const best = lift.hitBestInLatest ? 'New best' : null;
  return (
    <Row
      title={lift.name}
      // At the accessibility text sizes the figure goes under the name, in words.
      detail={large ? [best, said, detail].filter(Boolean).join(' · ') : detail}
      accessibilityLabel={[lift.name, best?.toLowerCase(), said?.replace('Est. max', 'estimated max'), detail].filter(Boolean).join(', ')}
      trailing={
        figure && !large ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {best ? <BestMark /> : null}
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 3 }}>
              <BlancText size={22} weight="300" spoken={false} style={{ lineHeight: 26, fontVariant: ['tabular-nums'] }}>{figure.figure}</BlancText>
              <BlancText variant="footnote" tone="graphite" spoken={false}>{figure.unit}</BlancText>
            </View>
          </View>
        ) : undefined
      }
      chevron
      onPress={() => onOpen(lift)}
    />
  );
});
