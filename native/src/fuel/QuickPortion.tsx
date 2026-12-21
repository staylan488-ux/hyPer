import { useRef, useState } from 'react';
import { View } from 'react-native';

import { amountError, servingsForAmount, servingsToLog } from '@/lib/foodUnits';
import { logMacro } from '@/lib/nutritionMacros';
import { usualAmountInput } from '@/lib/recentFoods';
import type { Food } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { row, TextAction } from '~/components/DailyPage';
import { NumericInput } from '~/components/Form';
import { announce, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { useFuelStore, type FoodLog } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

/** Correct an amount without rebuilding the entry, its recipe, meal, or timestamp. */
export function QuickPortion({ entry, food, close }: { entry: FoodLog; food: Food; close: () => void }) {
  const c = useBlanc();
  const large = useLargeText();
  const [initial] = useState(() => usualAmountInput(food, Number(entry.servings)));
  const [amount, setAmount] = useState(initial.amount);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const raw = servingsForAmount(food, amount, initial.unit);
  const portion = raw === null ? 0 : servingsToLog(raw);
  const invalid = amountError(food, amount, initial.unit) || (portion <= 0 ? 'Amount is too small.' : null);
  const own = food.serving_unit?.trim();
  const unit = initial.unit !== 'serving' ? initial.unit
    : Number(food.serving_size) === 1 && own && own !== 'serving' ? own : portion === 1 ? 'serving' : 'servings';
  const draft = { food, servings: portion };
  const kcal = formatWhole(logMacro(draft, 'calories') ?? 0);
  const protein = Math.round(logMacro(draft, 'protein') ?? 0);
  const save = async () => {
    if (pending.current || invalid) return;
    if (amount === initial.amount || portion === Number(entry.servings)) { close(); return; }
    pending.current = true;
    setSaving(true);
    const ok = await useFuelStore.getState().changePortion(entry, portion).catch(() => false);
    pending.current = false;
    setSaving(false);
    if (ok) {
      haptics.success();
      announce('Amount updated');
      close();
    } else {
      haptics.error();
      const message = 'Couldn’t save the amount. Check this entry and try again.';
      setError(message);
      announce(message);
    }
  };
  return (
    <View style={{ marginHorizontal: space.gutter, marginLeft: space.gutter + (large ? 0 : 43), gap: 6, paddingBottom: 12 }}>
      <BlancText variant="secondary" tone={invalid || error ? 'live' : 'graphite'}>
        {error || invalid || (kcal + ' kcal' + (protein > 0 ? ' · ' + formatWhole(protein) + ' g protein' : ''))}
      </BlancText>
      <View style={[row, { flexWrap: 'wrap' }]}>
        <View style={[row, { minHeight: 46, gap: 5, paddingHorizontal: 12, borderRadius: 13, backgroundColor: c.fill, maxWidth: '100%' }]}>
          <NumericInput
            accessibilityLabel={'Amount in ' + unit}
            selectionColor={c.ink}
            lineBreakModeIOS="tail"
            value={amount}
            placeholder={initial.amount}
            keyboardType="decimal-pad"
            returnKeyType="done"
            editable={!saving}
            maxLength={Math.max(9, initial.amount.length)}
            onChangeText={(text) => { setAmount(text); setError(''); }}
            onSubmitEditing={save}
            style={[typeScale.field, { color: c.ink, fontSize: 20, fontWeight: '500', minHeight: 44, minWidth: 46, maxWidth: 155 }]}
          />
          <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>{unit}</BlancText>
        </View>
        <Capsule title="Done" disabled={!!invalid || saving} busy={saving} onPress={save} />
        <TextAction label="Cancel" symbol="xmark" iconOnly disabled={saving} onPress={close} />
      </View>
    </View>
  );
}
