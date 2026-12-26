import { adaptive } from '~/lib/adaptive';
import { screenReaderRunning } from '~/lib/accessibility';
import { presentChoices } from '~/lib/choices';
import { format } from 'date-fns';
import { SymbolView } from 'expo-symbols';
import { useCallback, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { normalizeDecimalText } from '@/lib/decimalText';
import { barcodeProviderLabel } from '@/lib/barcodeLookup';
import { ensureFoodRow } from '@/lib/foodPersistence';
import {
  amountError,
  amountForCalories,
  amountForServings,
  amountForUnit,
  equivalentWeightLabel,
  foodBasisLabel,
  foodMacroLine,
  formatMeasurementAmount,
  getCompatibleMeasurementUnits,
  servingsForAmount,
  servingsToLog,
  type MeasurementUnit,
} from '@/lib/foodUnits';
import { createMealIngredient } from '@/lib/mealComposition';
import { createPendingEntryId } from '@/lib/pendingEntryId';
import { usualAmountInput } from '@/lib/recentFoods';
import { chosenFoodLogSource, MissingFoodEntryError } from '@/lib/saveNutritionEntry';
import type { Food } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FigureInput } from '~/components/FigureInput';
import { FieldRow, FormNote, NumericInput, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { speak, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { SAVE_FAILED, saveFoodEntry, timeAsDate } from '~/lib/foodLogger';
import { haptics } from '~/lib/haptics';
import { figureLayout, reviewEnter } from '~/lib/motion';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

import { useLoggerActions, useLoggerDestination, useLoggerState, type ChosenMeta, type QuickAddDestination } from './context';
import { spokenMacros } from './FoodLists';
import { MealPlates } from './MealPlates';
import { PortionButton } from './PortionButton';
import { ServingHelper } from './ServingHelper';
import { WhenBlock } from './WhenBlock';

function tryAddReviewIngredient(
  addIngredients: (ingredients: ReturnType<typeof createMealIngredient>[]) => void,
  food: Food,
  servings: number,
): string | null {
  try {
    addIngredients([createMealIngredient(food, servings)]);
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : 'Could not add ingredient.';
  }
}

async function persistFoodReview({
  food,
  meta,
  servings,
  editing,
  destination,
  pending,
}: {
  food: Food;
  meta: ChosenMeta;
  servings: number;
  editing: ReturnType<typeof useLoggerState>['editing'];
  destination: QuickAddDestination;
  pending: ReturnType<typeof createPendingEntryId>;
}): Promise<string | null> {
  try {
    const original = editing?.food?.id === food.id ? editing : null;
    const foodId = original ? original.food_id : await ensureFoodRow(food);
    if (!foodId) return SAVE_FAILED;
    await saveFoodEntry({
      foodId,
      food,
      servings,
      source: original?.source ?? chosenFoodLogSource(food, meta?.provider ?? null),
      when: destination.when,
      groups: destination.groups,
      editingId: editing?.id,
      pending,
    });
    return null;
  } catch (failure) {
    return failure instanceof MissingFoodEntryError ? failure.message : SAVE_FAILED;
  }
}

/**
 * The chosen food: how much, when, then log it (or add it to the meal). A food
 * from Recent opens at its usual amount, in its own unit when it is weighed or
 * measured (150 g rather than 1.5 servings). The header's back chevron changes the food.
 */
export function FoodReview({ food, meta, servings: usual, onAmountChange, onChangeFood }: {
  food: Food;
  meta: ChosenMeta;
  servings?: number;
  onAmountChange?: (servings: number | null) => void;
  /** An entry being edited: picks another food from the lists in place of this one. */
  onChangeFood?: () => void;
}) {
  const c = useBlanc();
  const actions = useLoggerActions();
  const { purpose, editing, selection, inPlace } = useLoggerState();
  const large = useLargeText();
  const units = getCompatibleMeasurementUnits(food.serving_unit);
  const [initial] = useState(() => (usual ? usualAmountInput(food, usual) : { amount: '1', unit: 'serving' as MeasurementUnit }));
  const [showTime, setShowTime] = useState(false);
  const { when } = useLoggerDestination();
  const [amount, setAmount] = useState(initial.amount);
  const [unit, setUnit] = useState<MeasurementUnit>(initial.unit);
  const [saving, setSaving] = useState(false);
  // an amount typed in the line under Amount must be applied or cleared before logging
  const [helperOpen, setHelperOpen] = useState(false);
  // Clearing Amount to type a new digit keeps Log entry off without flashing red mid-keystroke.
  const [amountBlurred, setAmountBlurred] = useState(false);
  const [editingCalories, setEditingCalories] = useState(false);
  const [calorieDraft, setCalorieDraft] = useState('');
  const calorieField = useRef<TextField>(null);
  const amountBeforeCalories = useRef(initial.amount);
  const [error, setError] = useState<string | null>(null);
  // one retry-safe id until this entry's save is confirmed
  const [pending] = useState(createPendingEntryId);

  const canTargetCalories = Number.isFinite(food.calories) && food.calories > 0;
  const calorieDraftInvalid = editingCalories && amountForCalories(food, calorieDraft, unit) === null;
  const servings = servingsForAmount(food, amount, unit);
  const portion = servings === null || purpose === 'ingredients' ? servings : servingsToLog(servings);
  const invalid = portion === 0 ? 'This amount is too small to log. Enter at least 0.01 servings.' : amountError(food, amount, unit);
  const shownInvalid = invalid && (amount.trim() !== '' || amountBlurred) ? invalid : null;
  const kcal = portion === null ? 0 : Math.round(food.calories * portion);
  const protein = portion === null ? 0 : Math.round(food.protein * portion);
  const weightEquivalent = portion !== 1 ? equivalentWeightLabel(food, portion, unit) : null;
  // With one unit there is no choice to offer: the amount says what it counts,
  // in the food's own word when one serving is one of it ("1 scoop").
  const ownUnit = food.serving_unit?.trim();
  const amountUnit =
    units.length > 1
      ? undefined
      : ownUnit && ownUnit.toLowerCase() !== 'serving' && Number(food.serving_size) === 1
        ? ownUnit
        : servings === 1
          ? 'serving'
          : 'servings';
  const basis = foodBasisLabel(food);

  const handleHelperOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) setEditingCalories(false);
    setHelperOpen(nextOpen);
  }, []);

  const chooseUnit = () => {
    setEditingCalories(false);
    const options = [...units, 'Cancel'];
    presentChoices({ title: 'Unit', options, cancelButtonIndex: units.length }, (index) => {
      if (index >= units.length) return;
      haptics.select();
      const next = units[index];
      setAmount(amountForUnit(food, amount, unit, next));
      setUnit(next);
    });
  };

  const startCalorieTarget = () => {
    if (!canTargetCalories || saving) return;
    haptics.tap();
    setHelperOpen(false);
    setAmountBlurred(false);
    amountBeforeCalories.current = amount;
    setCalorieDraft(kcal > 0 ? String(kcal) : '');
    setEditingCalories(true);
  };

  const updateCalorieTarget = (value: string) => {
    setCalorieDraft(value);
    // An invalid draft must never leave the last *prefix* ready to log.
    // Keep the original amount until the whole number can be converted.
    const nextAmount = amountForCalories(food, value, unit) ?? amountBeforeCalories.current;
    setAmountBlurred(false);
    setAmount(nextAmount);
    onAmountChange?.(servingsForAmount(food, nextAmount, unit));
  };

  const finishCalorieTarget = () => {
    // Clearing cancels the edit. Keep other invalid drafts visible for correction.
    if (!calorieDraftInvalid || !calorieDraft.trim()) setEditingCalories(false);
  };

  const save = async () => {
    if (servings === null || invalid || helperOpen || calorieDraftInvalid || saving) return;
    if (purpose === 'ingredients') {
      const failure = tryAddReviewIngredient(actions.addIngredients, food, servings);
      if (failure) {
        haptics.error();
        setError(failure);
      }
      return;
    }
    setSaving(true);
    setError(null);
    const release = actions.beginSave();
    const failure = await persistFoodReview({
      food,
      meta,
      servings,
      editing,
      destination: await (actions.resolveQuickAddDestination ?? actions.getDestination)(),
      pending,
    });
    if (!failure) {
      haptics.success();
      actions.complete();
    } else {
      haptics.error();
      setError(failure);
    }
    setSaving(false);
    release();
  };

  const value = Number(normalizeDecimalText(amount));
  const step = (unit === 'g' || unit === 'ml') && value >= 5 ? 5 : 0.5;
  const changeAmount = (next: string) => {
    setAmount(next);
    onAmountChange?.(servingsForAmount(food, next, unit));
  };
  const editAmount = () => {
    setAmountBlurred(false);
    setHelperOpen(false);
    setEditingCalories(false);
  };
  const adjust = (delta: number) => {
    if (saving || invalid || helperOpen || value + delta <= 0) return;
    haptics.select();
    editAmount();
    changeAmount(formatMeasurementAmount(value + delta));
  };
  const amountLabel = amountUnit ?? unit;

  return (
    <Animated.View entering={inPlace ? reviewEnter : undefined} style={inPlace ? { flexGrow: 1 } : undefined}>
      <View style={{ paddingHorizontal: space.gutter, marginTop: 8, alignItems: inPlace ? 'center' : 'stretch' }}>
        {inPlace ? <MealPlates open={false} count={1} /> : null}
        <BlancText variant={inPlace ? 'headline' : 'title'} size={inPlace ? 20 : undefined} style={inPlace ? { textAlign: 'center', marginTop: 8 } : undefined} accessibilityRole="header">
          {food.name}
        </BlancText>
        {meta?.source === 'barcode' ? (
          <BlancText variant="footnote" tone="graphite" style={{ marginTop: 4 }}>
            Barcode {meta.barcode} · {barcodeProviderLabel(meta.provider)}
          </BlancText>
        ) : null}
        {inPlace && !editingCalories ? (
          <Pressable
            accessibilityRole={canTargetCalories ? 'button' : 'text'}
            accessibilityLabel={speak(`${formatWhole(kcal)} kcal · ${formatWhole(protein)} g protein`)}
            accessibilityHint={canTargetCalories ? 'Tap to set a target calorie amount' : undefined}
            disabled={saving || !canTargetCalories}
            onPress={startCalorieTarget}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, opacity: pressed ? 0.5 : 1 })}>
            <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', flexShrink: 1 }}>
              {formatWhole(kcal)} kcal{protein > 0 ? ' · ' + formatWhole(protein) + ' g protein' : ''}
            </BlancText>
            {canTargetCalories ? <SymbolView name="pencil" size={12} tintColor={c.graphite} /> : null}
          </Pressable>
        ) : null}
        <BlancText variant={inPlace ? 'footnote' : 'secondary'} tone="graphite" style={{ marginTop: inPlace ? 0 : 6, textAlign: inPlace ? 'center' : 'left' }} accessibilityLabel={`${speak(basis[0].toUpperCase() + basis.slice(1))}, ${spokenMacros(food)}`}>
          {basis[0].toUpperCase() + basis.slice(1)} · {foodMacroLine(food)}
        </BlancText>
        {onChangeFood ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Change food"
            accessibilityHint="Picks another food for this entry"
            hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
            onPress={() => {
              haptics.tap();
              onChangeFood();
            }}
            style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center', marginTop: 4, opacity: pressed ? 0.45 : 1 })}>
            <BlancText variant="bodyStrong" size={15}>
              Change food
            </BlancText>
          </Pressable>
        ) : null}
      </View>

      <View style={{ marginTop: 22 }}>
        {inPlace ? (
          <View style={{ marginHorizontal: 16, flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'center', minHeight: 64 }}>
            <BlancText variant="bodyStrong" style={{ flexShrink: 1 }}>Amount</BlancText>
            <View style={{ flexDirection: 'row', flex: large ? undefined : 1, justifyContent: 'flex-end', alignItems: 'center', gap: 4 }}>
              <PortionButton symbol="minus" label={'Reduce ' + food.name} disabled={saving || !!invalid || helperOpen || value <= step} onPress={() => adjust(-step)} />
              <NumericInput
                value={amount}
                accessibilityLabel="Amount"
                accessibilityHint={amountLabel}
                editable={!saving}
                onChangeText={changeAmount}
                onFocus={editAmount}
                onBlur={() => setAmountBlurred(true)}
                keyboardType="decimal-pad"
                selectTextOnFocus
                selectionColor={c.ink}
                lineBreakModeIOS="tail"
                style={[typeScale.field, { color: shownInvalid ? c.live : c.ink, minHeight: 44, minWidth: 44, maxWidth: large ? '40%' : 84, textAlign: 'right', padding: 0, fontVariant: ['tabular-nums'] }]}
              />
              <Pressable
                accessibilityRole={units.length > 1 ? 'button' : 'text'}
                accessibilityLabel={'Unit, ' + amountLabel}
                disabled={units.length < 2 || saving}
                onPress={chooseUnit}
                style={{ flexShrink: 1, flexDirection: 'row', gap: 3, alignItems: 'center', minHeight: 44, minWidth: units.length > 1 ? 44 : undefined }}>
                <BlancText variant="body" tone="graphite" style={{ flexShrink: 1 }}>{amountLabel}</BlancText>
                {units.length > 1 ? <SymbolView name="chevron.down" size={11} tintColor={c.graphite} /> : null}
              </Pressable>
              <PortionButton symbol="plus" label={'Increase ' + food.name} disabled={saving || !!invalid || helperOpen} onPress={() => adjust(step)} />
            </View>
          </View>
        ) : (
          <Label>
            <FieldRow
              label="Amount"
              value={amount}
              onChangeText={changeAmount}
              keyboardType="decimal-pad"
              selectTextOnFocus
              unit={amountUnit}
              invalid={Boolean(shownInvalid)}
              // Typing the amount by hand clears the line under it, so Log entry is ready.
              onFocus={editAmount}
              onBlur={() => setAmountBlurred(true)}
            />
            {units.length > 1 ? (
              <>
                <Hairline />
                <Row form title="Unit" value={unit} chevron onPress={chooseUnit} />
              </>
            ) : null}
          </Label>
        )}
        {shownInvalid ? <FormNote alert>{shownInvalid}</FormNote> : null}
        <ServingHelper
          key={`${food.id}:${food.serving_size}:${food.serving_unit}`}
          food={food}
          disabled={saving}
          open={helperOpen}
          onOpenChange={handleHelperOpenChange}
          onApply={(next) => {
            setAmountBlurred(false);
            setEditingCalories(false);
            const converted = unit !== 'serving' ? amountForServings(food, next, unit) : null;
            if (converted !== null) {
              setAmount(converted);
              onAmountChange?.(servingsForAmount(food, converted, unit));
            } else {
              setUnit('serving');
              const count = servingsToLog(next);
              setAmount(String(count));
              onAmountChange?.(count);
            }
          }}
        />
      </View>

      {/* The amount and its result stay together above the number pad. */}
      {editingCalories ? (
        <View style={{ paddingHorizontal: space.gutter, marginTop: 28 }}>
          <BlancText variant="secondary" tone="graphite">
            Target calories
          </BlancText>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2, ...(large ? { flexWrap: 'wrap' } : null) }}>
            <FigureInput
              ref={calorieField}
              value={calorieDraft}
              fontSize={56}
              autoFocus
              selectTextOnFocus
              // On iOS a newly mounted field can get focus before it can select.
              onFocus={() => (!adaptive || screenReaderRunning()) && requestAnimationFrame(() => calorieField.current?.setSelection(0, calorieDraft.length))}
              keyboardType="decimal-pad"
              maxLength={6}
              placeholder={kcal > 0 ? String(kcal) : '–'}
              accessibilityLabel="Target calories"
              onChangeText={updateCalorieTarget}
              onBlur={finishCalorieTarget}
              onSubmitEditing={finishCalorieTarget}
            />
            <View style={large ? { flexShrink: 1 } : undefined}>
              <BlancText variant="secondary" tone="graphite">
                {protein > 0 ? `kcal · ${formatWhole(protein)} g protein` : 'kcal'}
              </BlancText>
            </View>
          </View>
          {weightEquivalent ? (
            <BlancText variant="footnote" tone="graphite" style={{ marginTop: 2 }} accessibilityLabel={speak(weightEquivalent)}>
              {weightEquivalent}
            </BlancText>
          ) : null}
        </View>
      ) : inPlace ? (
        weightEquivalent ? <FormNote>{weightEquivalent}</FormNote> : null
      ) : canTargetCalories ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={speak(
            `This entry · ${formatWhole(kcal)} kcal${protein > 0 ? ` · ${formatWhole(protein)} g protein` : ''}${weightEquivalent ? ` · ${weightEquivalent}` : ''}`,
          )}
          accessibilityHint="Tap to set a target calorie amount"
          disabled={saving}
          onPress={startCalorieTarget}
          style={({ pressed }) => ({ paddingHorizontal: space.gutter, marginTop: 28, minHeight: 44, opacity: pressed ? 0.55 : 1 })}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <BlancText variant="secondary" tone="graphite">
              This entry
            </BlancText>
            <SymbolView name="pencil" size={12} tintColor={c.graphite} />
          </View>
          {/* At the accessibility sizes the words go under the figure when they don't fit beside it. */}
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2, ...(large ? { flexWrap: 'wrap' } : null) }}>
            <RollingText variant="figure" size={56}>
              {formatWhole(kcal)}
            </RollingText>
            <Animated.View layout={figureLayout} style={large ? { flexShrink: 1 } : undefined}>
              <BlancText variant="secondary" tone="graphite">
                {protein > 0 ? `kcal · ${formatWhole(protein)} g protein` : 'kcal'}
              </BlancText>
            </Animated.View>
          </View>
          {weightEquivalent ? (
            <BlancText variant="footnote" tone="graphite" style={{ marginTop: 2 }}>
              {weightEquivalent}
            </BlancText>
          ) : null}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={speak(`This entry · ${formatWhole(kcal)} kcal${protein > 0 ? ` · ${formatWhole(protein)} g protein` : ''}`)}
          style={{ paddingHorizontal: space.gutter, marginTop: 28 }}>
          <BlancText variant="secondary" tone="graphite">
            This entry
          </BlancText>
          {/* At the accessibility sizes the words go under the figure when they don't fit beside it. */}
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2, ...(large ? { flexWrap: 'wrap' } : null) }}>
            <RollingText variant="figure" size={56}>
              {formatWhole(kcal)}
            </RollingText>
            <Animated.View layout={figureLayout} style={large ? { flexShrink: 1 } : undefined}>
              <BlancText variant="secondary" tone="graphite">
                {protein > 0 ? `kcal · ${formatWhole(protein)} g protein` : 'kcal'}
              </BlancText>
            </Animated.View>
          </View>
        </View>
      )}

      {calorieDraftInvalid && calorieDraft.trim() !== '' ? (
        <FormNote alert>Enter a valid calorie target greater than zero.</FormNote>
      ) : null}
      {inPlace && purpose === 'log' ? (
        <View style={{ marginTop: 12 }}>
          <Row
            title="When"
            value={format(timeAsDate(when.date, when.time), 'MMM d · h:mm a')}
            disabled={saving}
            trailing={<SymbolView name={showTime ? 'chevron.up' : 'chevron.down'} size={12} tintColor={c.graphite} />}
            onPress={() => setShowTime(!showTime)}
          />
        </View>
      ) : null}
      {!inPlace || showTime ? <WhenBlock disabled={saving} inline={inPlace} /> : null}
      {error ? <FormNote alert>{error}</FormNote> : null}
      {!error && helperOpen ? <FormNote>Convert and apply the amount typed above, or clear it to log.</FormNote> : null}

      <View style={{ paddingHorizontal: space.inset, marginTop: 20, ...(inPlace ? { flexGrow: 1, justifyContent: 'flex-end' } : null) }}>
        <Capsule
          title={selection?.byFood.has(food.id) ? 'Update ingredient' : purpose === 'ingredients' ? 'Add ingredient' : editing ? 'Save changes' : 'Log entry'}
          size="large"
          fill={!inPlace}
          style={inPlace ? { alignSelf: 'center', minWidth: 164 } : undefined}
          onPress={() => void save()}
          busy={saving}
          disabled={Boolean(invalid) || calorieDraftInvalid || helperOpen}
        />
      </View>
    </Animated.View>
  );
}
