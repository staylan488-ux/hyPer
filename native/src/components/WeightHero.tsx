import { useIsFocused } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import type { WeightUnit } from '@/lib/weightDisplayCore';
import type { WeightChartWindow } from '@/lib/weightHistory';
import { speak } from '~/lib/accessibility';
import { weightGlass } from '~/lib/weightGlass';
import { restingFigure, useBlancTheme } from '~/theme/blanc';

import { HyperTrendView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { Headline, MainAction, pageInset, tap } from './DailyPage';
import { RollingText } from './RollingText';

/** The glass's height, and how much of its clear top lies behind the words. */
const GLASS = 300;
const BEHIND = 46;
/** How long this page takes to slide back in when the one over it closes. */
const ARRIVAL_MS = 380;

type Props = {
  /** The latest weigh-in as written, "172.8", or null before the first. */
  weight: string | null;
  unit: WeightUnit;
  /** Under it: the rate and its span, or the day of the only weigh-in. */
  line: string | null;
  calendar: WeightChartWindow;
  loading: boolean;
  failed: boolean;
  onOpen: () => void;
  onLog: () => void;
};

const KEYS = ['weight', 'unit', 'line', 'calendar', 'loading', 'failed'] as const;

/** Whether this page is in front and has finished sliding there. */
function useInFront(focused: boolean) {
  const [front, setFront] = useState(focused);
  if (front && !focused) setFront(false);
  useEffect(() => {
    if (!focused) return;
    const arrived = setTimeout(() => setFront(true), ARRIVAL_MS);
    return () => clearTimeout(arrived);
  }, [focused]);
  return front && focused;
}

/**
 * The latest weigh-in over its trend, a bed of layered glass from edge to edge
 * that is hot where it is newest. Up and down look alike: which one is wanted
 * is the goal's to say. A tap anywhere on it opens Body weight. Before the
 * first weigh-in the glass lies level and cold.
 */
export function WeightHero({ onOpen, onLog, ...latest }: Props) {
  const { dark, contrast } = useBlancTheme();
  const focused = useIsFocused();
  const front = useInFront(focused);
  // A weight logged on the page over this one waits for this one, so its digits
  // roll and the glass moves where they can be seen. The first read does not wait.
  const [shown, setShown] = useState(latest);
  const reading = shown.weight === null && (shown.loading || shown.failed);
  if ((front || reading) && KEYS.some((key) => shown[key] !== latest[key])) setShown(latest);
  const { weight, unit, line, calendar, loading, failed } = shown;
  const glass = useMemo(() => weightGlass(calendar, unit), [calendar, unit]);
  if (!HyperTrendView) return null;
  const empty = failed ? 'Weight not loaded' : 'No weigh-ins yet';
  const hint = failed ? 'Tap to try again.' : 'Log one to start your trend.';
  return (
    <View style={{ paddingBottom: 34 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          weight
            ? speak(`Body weight ${weight} ${unit}${line ? `, ${line.replace('/wk', ' a week')}` : ''}`)
            : loading ? 'Body weight, loading' : `Body weight, ${empty.toLowerCase()}`
        }
        accessibilityHint={weight || loading ? 'Opens weight history' : failed ? 'Tries again' : 'Logs a weigh-in'}
        onPress={() => tap(onOpen)}
        style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
        <View style={[pageInset, { minHeight: 134, paddingTop: 16, alignItems: 'center', gap: 2, zIndex: 1 }]}>
          {weight ? (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
                <RollingText variant="figure" size={80} style={{ ...restingFigure, fontWeight: '200' }}>{weight}</RollingText>
                <BlancText variant="secondary" tone="graphite">{unit}</BlancText>
              </View>
              {line ? <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>{line}</BlancText> : null}
            </>
          ) : loading ? null : (
            <View style={{ paddingTop: 34, gap: 6, alignItems: 'center' }}>
              <Headline center>{empty}</Headline>
              <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>{hint}</BlancText>
            </View>
          )}
        </View>
        <HyperTrendView
          pointerEvents="none"
          style={{ height: GLASS, marginTop: -BEHIND }}
          line={glass.line}
          marks={glass.marks}
          lit={weight !== null}
          active={focused}
          light={!dark}
          contrast={contrast}
        />
      </Pressable>
      <MainAction title="Log weight" onPress={onLog} />
    </View>
  );
}
