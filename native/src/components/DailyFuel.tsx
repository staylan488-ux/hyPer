import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Pressable, View } from 'react-native';

import type { NutritionGoal } from '@/lib/nutritionCalculator';
import type { MacroTotals } from '@/lib/nutritionMacros';
import type { MacroTarget } from '@/types';
import { FuelOverview } from '~/fuel/WholeDay';
import { useLargeText } from '~/lib/accessibility';
import { hasTodayTotals, useFuelStore } from '~/lib/fuel';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { between, MainAction, moveActions, pageInset, row, tap, type MoveActions } from './DailyPage';
import { DayScene, SceneTitle } from './DayScene';
import { WeekShelf } from './WeekShelf';

/** Today's food, as Fuel opens: the same orb, one tap from the diary. */
export function DailyFuel({ scope, totals, target, goal, spoken, actions, open, log }: {
  scope: string;
  totals: MacroTotals;
  target: MacroTarget | null;
  goal?: NutritionGoal | null;
  spoken: string;
  actions: MoveActions;
  open: () => void;
  log: () => void;
}) {
  const ready = useFuelStore(hasTodayTotals);
  const press = { accessibilityLabel: 'Fuel, ' + (ready ? spoken : 'Today’s totals are unavailable'), accessibilityHint: 'Opens Fuel', ...moveActions(actions) };
  if (ready) {
    return <FuelOverview live scope={scope} totals={totals} target={target?.calories || null} protein={target?.protein} goal={goal} press={press} open={open} log={log} />;
  }
  return (
    <DayScene
      words={<><SceneTitle>Fuel</SceneTitle><BlancText variant="secondary" tone="graphite">Totals unavailable</BlancText></>}
      press={{ ...press, onPress: () => tap(open) }}
      action={<MainAction style={{ alignSelf: 'flex-start' }} title="Log food" symbol="plus" onPress={log} />}
      object={null}
    />
  );
}

export function WeekLine({ value, dates, weekdays, actions }: {
  value?: string;
  dates: string[] | null;
  weekdays?: number[];
  actions: MoveActions;
}) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <Pressable
      accessibilityLabel={['This week', value].filter(Boolean).join(', ')}
      accessibilityRole="button"
      accessibilityHint="Opens progress"
      {...moveActions(actions)}
      onPress={() => tap(() => router.push('/today/progress'))}
      style={({ pressed }) => [pageInset, { paddingTop: 24, paddingBottom: 26, gap: 14, opacity: pressed ? 0.6 : 1 }]}>
      <View style={[between, large && { flexWrap: 'wrap' }]}>
        <View style={row}>
          <BlancText variant="section" weight="500">This week</BlancText>
          <SymbolView name="chevron.right" size={13} tintColor={c.graphite} />
        </View>
        {value ? <BlancText variant="secondary" tone="graphite">{value}</BlancText> : null}
      </View>
      {!large && dates ? <WeekShelf dates={dates} weekdays={weekdays} /> : null}
    </Pressable>
  );
}
