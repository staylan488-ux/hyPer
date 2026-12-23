import { useLayoutEffect, useRef } from 'react';
import { View } from 'react-native';

import type { TargetDraft } from '@/lib/settingsUx';
import type { WeightUnit } from '@/lib/weightDisplayCore';
import { speak, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { againstBurn, capital, macroMeaning, MACRO_NAMES, makesRoom, type Target } from '~/lib/targetGlass';
import { space } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { RollingText } from './RollingText';
import { RoundStep } from './RoundStep';

const FIGURE = 46;

/**
 * The target being changed, between its minus and plus, and what it comes to.
 * The calories stand large at the top of the page already, so for them the
 * number here is how far they are from the daily burn. Where the page has to
 * move past its top to fit this (`scrolled`, or any large text), they stand here.
 */
export function TargetChange({ targets, target, burn, kilograms, unit, scrolled, canStep, onStep }: {
  targets: TargetDraft;
  target: Target;
  burn: number | null;
  /** The latest weigh-in, which protein is weighed against. */
  kilograms: number | null;
  unit: WeightUnit;
  /** The top of the page, and the calories in it, are out of sight. */
  scrolled: boolean;
  canStep: (by: 1 | -1) => boolean;
  /** False when there is no further to go. */
  onStep: (by: 1 | -1) => boolean;
}) {
  const large = useLargeText();
  // A held button calls the newest one: the numbers have moved on since the hold began.
  const latest = useRef(onStep);
  useLayoutEffect(() => { latest.current = onStep; });

  const value = formatWhole(targets[target]);
  const against = target === 'calories' && burn !== null ? againstBurn(targets.calories, burn) : null;
  const offset = against && !scrolled && !large ? against : null;
  const figure = offset ? offset.kcal ?? 'Right at' : value;
  const word = offset ? (offset.kcal ? offset.side : null) : target === 'calories' ? 'kcal' : 'g';
  const where = against ? (against.kcal ? `${against.kcal} ${against.side}` : 'right at') : null;
  const kept = `Protein stays at ${formatWhole(targets.protein)} g`;
  const [meaning, rest] = target !== 'calories'
    ? [macroMeaning(targets, target, kilograms, unit), makesRoom(target, targets.calories)]
    : where === null ? [`${kept}.`, 'Carbs and fat follow.']
      : [`${offset ? '' : `${capital(where)} `}your daily burn of ${formatWhole(burn!)}`, `${kept}. Carbs and fat follow.`];
  const name = target === 'calories' ? 'Calories' : MACRO_NAMES[target];
  const spoken = target === 'calories'
    ? `${value} kcal${where === null ? '' : `, ${where} your daily burn`}`
    : `${value} g, ${meaning}`;

  return (
    <View style={{ marginHorizontal: space.gutter }}>
      {large ? <BlancText variant="headline" accessibilityRole="header" style={{ textAlign: 'center', marginBottom: 8 }}>{name}</BlancText> : null}
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={name}
        accessibilityValue={{ text: speak(spoken) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => { onStep(nativeEvent.actionName === 'increment' ? 1 : -1); }}
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 60 }}>
        <RoundStep symbol="minus" size={52} enabled={canStep(-1)} step={() => latest.current(-1)} />
        <View style={{ flexShrink: 1, flexDirection: 'row', flexWrap: large ? 'wrap' : 'nowrap', justifyContent: 'center', alignItems: 'baseline', columnGap: 6 }}>
          {offset && !offset.kcal
            ? <BlancText variant="figure" size={FIGURE} weight="300" spoken={false} style={{ letterSpacing: -1 }}>{figure}</BlancText>
            : <RollingText variant="figure" size={FIGURE} weight="300" spoken={false} style={{ letterSpacing: -1 }}>{figure}</RollingText>}
          {word ? <BlancText tone="graphite" spoken={false}>{word}</BlancText> : null}
        </View>
        <RoundStep symbol="plus" size={52} enabled={canStep(1)} step={() => latest.current(1)} />
      </View>
      <View accessible style={{ marginTop: 14, alignItems: 'center', gap: 3 }}>
        <BlancText variant="secondary" size={16} style={{ textAlign: 'center' }}>{meaning}</BlancText>
        <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center' }}>{rest}</BlancText>
      </View>
    </View>
  );
}
