import { addDays, format, parseISO, startOfWeek } from 'date-fns';
import { useCurrentDayKey } from '~/lib/accountData';
import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Pressable, View } from 'react-native';

import type { MacroTarget } from '@/types';
import { useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { hasTodayTotals, useFuelStore } from '~/lib/fuel';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { between, moveActions, pageInset, row, tap, type MoveActions } from './DailyPage';
import { GlassButton } from './GlassButton';
import { Track } from './Track';

export function balance(value: number, goal: number | undefined, unit: string) {
  if (!goal) return formatWhole(value) + ' ' + unit;
  const remaining = Math.round(goal - value);
  return formatWhole(Math.abs(remaining)) + ' ' + unit + (remaining < 0 ? ' over' : ' left');
}

export function DailyFuel({ totals, target, spoken, actions, open, log, warnCalories }: {
  totals: { calories: number; protein: number };
  target: MacroTarget | null;
  spoken: string;
  warnCalories: boolean;
  actions: MoveActions;
  open: () => void;
  log: () => void;
}) {
  const c = useBlanc();
  const ready = useFuelStore(hasTodayTotals);
  const label = ready ? spoken : 'Today’s totals are unavailable';
  const calories = balance(totals.calories, target?.calories, 'kcal');
  const protein = balance(totals.protein, target?.protein, 'g protein');
  const large = useLargeText();
  return (
    <View style={[pageInset, { paddingVertical: 26 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'Fuel, ' + label}
        accessibilityHint="Opens Fuel"
        {...moveActions(actions)}
        onPress={() => tap(open)}
        style={({ pressed }) => ({ gap: 18, opacity: pressed ? 0.6 : 1 })}>
        <View style={[row, { minHeight: 44, paddingRight: 52 }]}>
          <BlancText variant="section" weight="500">Fuel</BlancText>
          <SymbolView name="chevron.right" size={13} tintColor={c.graphite} />
        </View>
        {ready ? (
          <View style={large ? { gap: 20 } : [row, { gap: 24, alignItems: 'flex-end' }]}>
            <View style={[{ gap: 11 }, !large && { flex: 1 }]}>
              <BlancText>{calories}</BlancText>
              {target && target.calories > 0 ? <Track progress={totals.calories / target.calories} warnOver={warnCalories} /> : null}
            </View>
            <View style={[{ gap: 11 }, !large && { flex: 1 }]}>
              <BlancText>{protein}</BlancText>
              {target && target.protein > 0 ? <Track progress={totals.protein / target.protein} warnOver={false} /> : null}
            </View>
          </View>
        ) : <BlancText variant="secondary" tone="graphite">Totals unavailable</BlancText>}
      </Pressable>
      <View style={{ position: 'absolute', top: 26, right: 0 }}>
        <GlassButton symbol="plus" accessibilityLabel="Log food" onPress={log} />
      </View>
    </View>
  );
}

export function WeekLine({ value, dates, weekdays, actions }: {
  value?: string;
  dates: string[] | null;
  weekdays?: number[];
  actions: MoveActions;
}) {
  const today = useCurrentDayKey();
  const monday = startOfWeek(parseISO(today), { weekStartsOn: 1 });
  const c = useBlanc();
  const large = useLargeText();
  return (
    <Pressable
      accessibilityLabel={['This week', value].filter(Boolean).join(', ')}
      accessibilityRole="button"
      accessibilityHint="Opens progress"
      {...moveActions(actions)}
      onPress={() => tap(() => router.push('/today/progress'))}
      style={({ pressed }) => [pageInset, { paddingVertical: 32, gap: 24, opacity: pressed ? 0.6 : 1 }]}>
      <View style={[between, large && { flexWrap: 'wrap' }]}>
        <View style={row}>
          <BlancText variant="section" weight="500">This week</BlancText>
          <SymbolView name="chevron.right" size={13} tintColor={c.graphite} />
        </View>
        {value ? <BlancText variant="secondary" tone="graphite">{value}</BlancText> : null}
      </View>
      {!large && dates ? (
        <View style={between} accessibilityElementsHidden>
          {Array.from({ length: 7 }, (_, offset) => {
            const day = addDays(monday, offset);
            const key = format(day, 'yyyy-MM-dd');
            const done = dates.includes(key);
            const planned = key >= today && weekdays?.includes(day.getDay());
            return (
              <View key={key} style={{ flex: 1, alignItems: 'center', gap: 10 }}>
                <BlancText variant="footnote" weight={key === today ? '600' : '400'} tone={key === today ? 'ink' : 'graphite'}>
                  {format(day, 'EEE')}
                </BlancText>
                <View style={{ height: 18, justifyContent: 'center' }}>
                  {done ? <SymbolView name="checkmark.circle.fill" size={18} tintColor={c.ink} /> : planned ? (
                    <View style={{ width: 13, height: 13, borderWidth: 1, borderRadius: 7, borderColor: c.mark }} />
                  ) : (
                    <View style={{ width: 5, height: 5, backgroundColor: c.track, borderRadius: 3 }} />
                  )}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </Pressable>
  );
}
