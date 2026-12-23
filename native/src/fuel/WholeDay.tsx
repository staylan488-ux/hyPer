import { useIsFocused } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, View, type PressableProps } from 'react-native';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';

import { overTargetWord } from '@/lib/fuelSummary';
import type { NutritionGoal } from '@/lib/nutritionCalculator';
import { sumMacros, type MacroTotals } from '@/lib/nutritionMacros';
import { BlancText } from '~/components/BlancText';
import { MainAction, pageInset, row, Rule, tap, TextAction } from '~/components/DailyPage';
import { DayScene, SceneTitle, useObjectSize } from '~/components/DayScene';
import { Label } from '~/components/Label';
import { speak, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { useFuelStore, type FoodLog } from '~/lib/fuel';
import { blockExit, rowEnter } from '~/lib/motion';
import { useBlancTheme } from '~/theme/blanc';
import { HyperTideView } from '../../modules/hyper-glass-field';
import { QuickPortion } from './QuickPortion';
import { dayPeriods, periodHours, recap } from './dayPeriods';

const shift = LinearTransition.duration(300);
const appear = FadeInDown.duration(275).withInitialValues({ transform: [{ translateY: 7 }] });

/** The day's food in a line or two beside its orb: at the top of Fuel, where it opens the day's figures, and on Today, where it opens Fuel. */
export function FuelOverview({ scope, totals, target, protein, goal, live, expanded = false, press, open, log }: {
  scope: string;
  totals: MacroTotals | null;
  target: number | null;
  protein?: number;
  goal?: NutritionGoal | null;
  live: boolean;
  expanded?: boolean;
  press: Pick<PressableProps, 'accessibilityLabel' | 'accessibilityState' | 'accessibilityHint' | 'accessibilityActions' | 'onAccessibilityAction'>;
  open: () => void;
  log: () => void;
}) {
  const { dark, contrast = false } = useBlancTheme();
  const focused = useIsFocused();
  const revision = useFuelStore((state) => state.writeRevision);
  const size = useObjectSize();
  const kcal = Math.round(totals?.calories ?? 0);
  const grams = Math.round(totals?.protein ?? 0);
  const remaining = target ? target - kcal : null;
  const met = remaining === 0;
  const headline = !live || remaining === null ? formatWhole(kcal) + ' kcal'
    : met ? 'Target reached'
    : remaining > 0 ? formatWhole(remaining) + ' kcal left'
    : formatWhole(-remaining) + ' kcal ' + overTargetWord(goal);
  const detail = live && protein && protein > grams ? formatWhole(protein - grams) + ' g protein left'
    : live && met ? formatWhole(kcal) + ' kcal logged'
    : formatWhole(grams) + ' g protein';
  const spoken = speak([headline, detail, target && !met ? formatWhole(kcal) + ' of ' + formatWhole(target) + ' kcal' : null].filter(Boolean).join(', '));
  const orb = totals && target && HyperTideView ? (
    <HyperTideView
      pointerEvents="none"
      style={{ width: size, height: size }}
      scope={scope + ':' + target}
      progress={Math.max(0, Math.min(1, kcal / target))}
      revision={revision}
      active={focused}
      expanded={expanded}
      light={!dark}
      contrast={contrast}
    />
  ) : null;
  return (
    <DayScene
      words={totals ? (
        <Animated.View key={headline + detail} entering={appear} style={{ gap: 5 }}>
          <SceneTitle symbol={expanded ? 'chevron.down' : 'chevron.right'}>{headline}</SceneTitle>
          <BlancText variant="secondary" tone="graphite">{detail}</BlancText>
        </Animated.View>
      ) : null}
      press={{ accessibilityLabel: spoken, ...press, onPress: () => tap(open) }}
      action={<MainAction style={{ alignSelf: 'flex-start' }} title="Log food" symbol="plus" onPress={log} />}
      object={orb}
    />
  );
}

export function WholeDay({ logs, live, meals, showMeals, renderEntry, hasGroups, revealPortion }: {
  logs: FoodLog[];
  live: boolean;
  meals: boolean;
  showMeals: (show: boolean) => void;
  renderEntry: (log: FoodLog, adjust: (() => void) | undefined, adjusting: boolean) => ReactNode;
  hasGroups: boolean;
  revealPortion: (bottom: number) => void;
}) {
  const { c } = useBlancTheme();
  const [opened, setOpened] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const editor = useRef<ComponentRef<typeof View>>(null);
  // Measure once on opening, before typing can move the keyboard or
  // change the editor's height. Ignore a row closed during measurement.
  useLayoutEffect(() => {
    const view = editor.current;
    if (!editing || meals || !view) return;
    view.measureInWindow((_x, y, _width, height) => {
      if (editor.current === view && height > 0) revealPortion(y + height);
    });
  }, [editing, meals, revealPortion]);
  const periods = dayPeriods(logs);
  const large = useLargeText();
  return (
    <View>
      <View style={pageInset}><Rule /></View>
      {meals ? (
        <TextAction label="Whole day" symbol="chevron.left" style={{ alignSelf: 'flex-start', ...pageInset, marginTop: 10 }} onPress={() => showMeals(false)} />
      ) : !periods.length ? (
        <View style={[pageInset, { marginTop: 30, alignItems: 'flex-start' }]}>
          <BlancText tone="graphite">{live ? 'Nothing logged yet' : 'Nothing logged'}</BlancText>
          {hasGroups ? <TextAction label="View meals" onPress={() => showMeals(true)} /> : null}
        </View>
      ) : (
        <View style={{ marginTop: 25 }}>
          {periods.map(({ title, symbol, entries }, index) => {
            const open = opened === title;
            const solo = entries.length === 1 && !!entries[0].food;
            const last = index === periods.length - 1;
            const { calories, protein } = sumMacros(entries);
            const summary = open
              ? formatWhole(calories) + ' kcal' + (Math.round(protein) ? ' · ' + formatWhole(protein) + ' g protein' : '')
              : recap(entries);
            const hours = open && !solo ? periodHours(entries) : null;
            return (
              <Animated.View key={title} layout={shift} entering={rowEnter} exiting={blockExit} style={{ paddingBottom: last ? 0 : 25 }}>
                <View style={pageInset}>
                  {!last && !open ? (
                    <View style={{ position: 'absolute', left: 14, width: 1, top: 38, bottom: -17,
                      backgroundImage: `linear-gradient(to bottom, transparent, ${c.track} 14%, ${c.track} 86%, transparent)` }} />
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={speak([title, hours, summary].filter(Boolean).join(', '))}
                    accessibilityState={{ expanded: open }}
                    accessibilityHint={open ? 'Hides foods' : 'Shows foods to edit'}
                    onPress={() => tap(() => {
                      setOpened(open ? null : title);
                      setEditing(!open && solo ? entries[0].id : null);
                    })}
                    style={({ pressed }) => ({ minHeight: 58, paddingVertical: 5, opacity: pressed ? 0.6 : 1 })}>
                    <View style={[row, { alignItems: 'flex-start', gap: 14 }]}>
                      <View style={{ width: 29, height: 25, alignItems: 'center', justifyContent: 'center' }}>
                        <SymbolView name={symbol} size={22} weight="regular" tintColor={open || index === 0 ? c.ink : c.graphite} />
                      </View>
                      <View style={{ flex: 1, gap: 5 }}>
                        <View style={row}>
                          <View style={[row, { flex: 1, flexWrap: 'wrap', alignItems: 'baseline' }]}>
                            <BlancText size={18} weight="500" style={{ lineHeight: 24, letterSpacing: -0.48, flexShrink: 1 }}>{title}</BlancText>
                            {hours ? <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>{hours}</BlancText> : null}
                          </View>
                          <SymbolView name={open ? 'chevron.down' : 'chevron.right'} size={13} tintColor={c.upcoming} />
                        </View>
                        {!open || !solo ? <Animated.View key={summary} entering={rowEnter}>
                          <BlancText tone="graphite" size={16} lineBreakStrategyIOS="standard" numberOfLines={large || open ? undefined : 3}
                            style={{ lineHeight: 23, letterSpacing: -0.22, paddingRight: 9 }}>{summary}</BlancText>
                        </Animated.View> : null}
                      </View>
                    </View>
                  </Pressable>
                </View>
                {open ? (
                  <Animated.View entering={appear} exiting={blockExit}>
                    {entries.map((entry) => {
                      const adjusting = editing === entry.id && !!entry.food;
                      const adjust = !adjusting && entry.food ? () => setEditing(entry.id) : undefined;
                      return (
                        <Animated.View key={entry.id} layout={shift}>
                          <Label style={{ paddingLeft: large ? 0 : 43 }}>{renderEntry(entry, adjust, adjusting)}</Label>
                          {adjusting && entry.food ? (
                            <Animated.View ref={editor} entering={appear} exiting={blockExit}>
                              <QuickPortion
                                key={entry.food_id + ':' + entry.servings}
                                entry={entry}
                                food={entry.food}
                                close={() => {
                                  setEditing((id) => id === entry.id ? null : id);
                                  if (solo) setOpened((name) => name === title ? null : name);
                                }}
                              />
                            </Animated.View>
                          ) : null}
                        </Animated.View>
                      );
                    })}
                    <TextAction label="View meals" symbol="list.bullet" style={{ alignSelf: 'flex-start', ...pageInset, marginLeft: large ? pageInset.marginHorizontal : pageInset.marginHorizontal + 43 }} onPress={() => showMeals(true)} />
                  </Animated.View>
                ) : null}
              </Animated.View>
            );
          })}
        </View>
      )}
    </View>
  );
}
