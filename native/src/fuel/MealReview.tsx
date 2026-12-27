import { presentChoices } from '~/lib/choices';
import { format } from 'date-fns';
import { useEffect, useRef, useState } from 'react';
import { SymbolView } from 'expo-symbols';
import { Pressable, TextInput, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { normalizeDecimalText } from '@/lib/decimalText';
import { resolveDeviceFoods } from '@/lib/deviceFoodRefill';
import { isDeviceFoodStub } from '@/lib/deviceFoods';
import { mealAmount, mealDraftTotals, missingMealDetails, rescaleMealIngredients, type MealDraft, type MealIngredient } from '@/lib/mealComposition';
import { resolveMealDestination } from '@/lib/mealDestination';
import { NO_MEAL, nutritionGroupTitle } from '@/lib/nutritionGroups';
import { assertComposedMealOptions, saveComposedMeal } from '@/lib/saveMealComposition';
import { MissingFoodEntryError } from '@/lib/saveNutritionEntry';
import { savedMealNamed } from '@/lib/savedMealFromLog';
import type { Food } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldRow, FormNote, NumericInput, PickerRow, ToggleRow, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { HoldMenu, hasHoldMenu, showActionSheet, type MenuAction } from '~/components/HoldMenu';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { closeOpenSwipeRow, SwipeRow } from '~/components/SwipeRow';
import { speak, spokenUnit, useAnnounce, useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { timeAsDate } from '~/lib/foodLogger';
import { groupsForDay, suggestedGroup } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { figureLayout, reviewEnter, rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

import { MealPlates } from './MealPlates';
import { PortionButton } from './PortionButton';
import { useLoggerActions, useLoggerDestination, useLoggerSavedMeals } from './context';

const amount = (value: number) => Number(value.toFixed(3));
/** A macro total to one decimal, as a saved meal's own figures are kept: half of 94.7 g reads 47.4, not 47.35. */
const macro = (value: number) => Number(value.toFixed(1));
const AMOUNT_INVALID = 'Enter an amount greater than zero.';

async function fillBrandFoods(items: MealIngredient[]) {
  const { foods } = await resolveDeviceFoods(items.map(({ food }) => food));
  return items.map((item, i) => isDeviceFoodStub(item.food) ? { ...item, food: foods[i] } : item);
}

function tryRescaleMeal(draft: MealDraft, next: number): MealIngredient[] | null {
  try {
    return rescaleMealIngredients(draft, next);
  } catch {
    return null;
  }
}

async function runMealSave({
  draft,
  userId,
  savedTarget,
  saveOnly,
  editingEntryId,
  replaces,
  update,
}: {
  draft: MealDraft;
  userId: string;
  savedTarget?: Food;
  saveOnly: boolean;
  editingEntryId?: string;
  replaces?: Food;
  update: (patch: Partial<MealDraft>) => void;
}): Promise<{ status: 'ok' } | { status: 'group_gone' } | { status: 'error'; message: string }> {
  try {
    // A draft can outlive its meal group, or be restored on another day:
    // check the group still exists before writing.
    let mealType: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null = null;
    if (!savedTarget && !saveOnly && draft.groupId) {
      const destination = await resolveMealDestination(draft.groupId, userId, draft.date);
      if (!destination.groupId) {
        update({ groupId: null });
        return { status: 'group_gone' };
      }
      mealType = destination.mealType;
    }
    const options = saveOnly
      ? { saveOnly, editSavedMealId: replaces?.id }
      : { editEntryId: editingEntryId, editSavedMealId: savedTarget?.id, mealType };
    // A save that can never go through must not lock the meal: a locked
    // meal can't be changed or discarded, only saved again.
    assertComposedMealOptions(options);
    const ingredients = missingMealDetails(draft.ingredients) ? await fillBrandFoods(draft.ingredients) : draft.ingredients;
    if (!mealDraftTotals({ ...draft, ingredients })) {
      return { status: 'error', message: 'A brand food’s nutrition is missing. Try again or replace that ingredient.' };
    }
    const locked = { ...draft, ingredients, name: draft.name.trim(), locked: true };
    update(locked);
    await saveComposedMeal(locked, userId, options);
    return { status: 'ok' };
  } catch (failure) {
    if (failure instanceof MissingFoodEntryError) {
      update({ locked: false });
      return { status: 'error', message: failure.message };
    }
    return {
      status: 'error',
      message: `${failure instanceof Error ? failure.message : 'Could not save the meal.'} Your meal is kept here. Retry to finish saving.`,
    };
  }
}

// Keep the proposed name live until the user gives this meal a name.
// The individual food names and their nutrient bases are never rewritten.
function suggestedName(items: MealIngredient[]) {
  const parts = items.map(({ food }, i) => {
    const part = food.name.replace(/\s+\([^()]*\)$/, '').trim() || food.name.trim();
    return i && food.source === 'usda' && /^[A-Z][a-z]+(?: [a-z]+)*$/.test(part) ? part.toLowerCase() : part;
  });
  if (parts.length > 3) return (parts[0].slice(0, 96) + ' and ' + (parts.length - 1) + ' more');
  if (parts.length < 2) return parts[0] ?? '';
  return (parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1]).slice(0, 500);
}

/**
 * The meal being built: name, ingredients and amounts, when, then log it. With
 * `saveOnly` (logged food saved as a meal) it is kept in Saved, not logged.
 * A meal that already exists (one from Saved or Recent opened to log, or a
 * logged meal being edited) has an Amount, as a food does: "0.5" logs half of
 * it, and every ingredient follows.
 */
export function MealReview({ inPlace = false, details = false, draft, update, userId, savedTarget, saveOnly = false, editingEntryId, groupLocked = false, onAddIngredients, onPause, onSaved, storageFailed }: {
  inPlace?: boolean;
  details?: boolean;
  draft: MealDraft;
  update: (patch: Partial<MealDraft>) => void;
  userId: string;
  savedTarget?: Food;
  saveOnly?: boolean;
  editingEntryId?: string;
  /** True when the sheet's meal was manually chosen or fixed by the route (e.g. a meal's +). */
  groupLocked?: boolean;
  onAddIngredients: () => void;
  /** After a failed save of a new meal: back to logging, with the meal kept to resume. */
  onPause: () => void;
  onSaved: () => void;
  storageFailed: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [invalidRows, setInvalidRows] = useState<string[]>([]);
  const c = useBlanc();
  const [naming, setNaming] = useState(false);
  const name = inPlace && !draft.name.trim() && !draft.locked ? suggestedName(draft.ingredients) : draft.name;
  const totals = mealDraftTotals(draft);
  // A saved meal can open while the phone is still fetching brand details.
  // Never restore an older list over an edit, and leave retries to the save.
  useEffect(() => {
    if (busy || draft.locked || !missingMealDetails(draft.ingredients)) return;
    let current = true;
    void fillBrandFoods(draft.ingredients).then((ingredients) => {
      if (current && !missingMealDetails(ingredients)) update({ ingredients });
    });
    return () => { current = false; };
  }, [busy, draft.locked, draft.ingredients, update]);
  // Saved meals are one per name: a taken name puts this meal in that one's place.
  const { beginSave } = useLoggerActions();
  const { selectedKey, groups: sheetGroups } = useLoggerDestination();
  const savedMeals = useLoggerSavedMeals();
  const groups = draft.date === selectedKey && sheetGroups.length > 0 ? sheetGroups : groupsForDay(draft.date);
  const group = groups.find((candidate) => candidate.id === draft.groupId) ?? null;
  const manualGroup = useRef(Boolean(editingEntryId || groupLocked));
  const frozen = busy || draft.locked;
  // How much of the meal: only where there is a whole meal to take part of.
  const sized = !saveOnly && !savedTarget && (draft.method === 'saved' || Boolean(editingEntryId));
  const [amountText, setAmountText] = useState(() => String(draft.amount ?? 1));
  // Counts the rescales, so each ingredient's field shows its new amount.
  const [rescales, setRescales] = useState(0);
  const typedAmount = mealAmount(Number(normalizeDecimalText(amountText)));
  // Not an amount, or one an ingredient can't follow: the meal stays as it was and Log waits.
  const amountInvalid = sized && typedAmount !== (draft.amount ?? 1);
  useAnnounce(amountInvalid ? AMOUNT_INVALID : null);
  const changeAmount = (text: string) => {
    // A log keeps two decimals, so the field takes no third: what shows is what logs.
    if (/[.,]\d{3,}$/.test(text.trim())) return;
    setAmountText(text);
    const next = mealAmount(Number(normalizeDecimalText(text)));
    if (next === null || next === (draft.amount ?? 1)) return;
    const ingredients = tryRescaleMeal(draft, next);
    if (!ingredients) return;
    update({ amount: next, ingredients });
    // every row now shows a valid amount again
    setInvalidRows([]);
    setRescales((count) => count + 1);
  };
  const valid = Boolean(name.trim()) && draft.ingredients.length > 0 && Boolean(draft.time) && invalidRows.length === 0 && !amountInvalid;
  const replaces = saveOnly ? savedMealNamed(savedMeals, draft.name, draft.entryId) : undefined;

  // If the day's groups finish loading after the review opened, slot into the meal that fits the time.
  useEffect(() => {
    if (savedTarget || saveOnly || draft.locked || manualGroup.current || draft.groupId !== null) return;
    if (draft.date !== selectedKey || groups.length === 0) return;
    const nextGroupId = suggestedGroup(groups, timeAsDate(new Date(`${draft.date}T12:00:00`), draft.time))?.id ?? null;
    if (nextGroupId) update({ groupId: nextGroupId });
  }, [savedTarget, saveOnly, draft.locked, draft.groupId, draft.date, draft.time, selectedKey, groups, update]);

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    const release = beginSave();
    const outcome = await runMealSave({ draft: { ...draft, name }, userId, savedTarget, saveOnly, editingEntryId, replaces, update });
    if (outcome.status === 'ok') {
      haptics.success();
      onSaved();
    } else if (outcome.status === 'group_gone') {
      setError('That meal is gone, so this now adds to no meal. Review it and save again.');
      haptics.error();
    } else {
      haptics.error();
      setError(outcome.message);
    }
    setBusy(false);
    release();
  };

  const chooseGroup = () => {
    const options = [NO_MEAL, ...groups.map((candidate) => nutritionGroupTitle(candidate, groups)), 'Cancel'];
    presentChoices({ title: 'Add to', options, cancelButtonIndex: options.length - 1 }, (index) => {
      if (index === options.length - 1) return;
      haptics.select();
      manualGroup.current = true;
      update({ groupId: index === 0 ? null : groups[index - 1].id });
    });
  };

  const when = !savedTarget && !saveOnly && (!inPlace || details) ? (
    <Section title="When">
      <Label>
        <PickerRow
          label="Day"
          mode="date"
          value={new Date(`${draft.date}T12:00:00`)}
          max={new Date()}
          disabled={frozen}
          onChange={(date) => {
            const nextDate = format(date, 'yyyy-MM-dd');
            const nextGroups = nextDate === selectedKey && sheetGroups.length > 0 ? sheetGroups : groupsForDay(nextDate);
            const groupId = manualGroup.current
              ? null
              : suggestedGroup(nextGroups, timeAsDate(new Date(`${nextDate}T12:00:00`), draft.time))?.id ?? null;
            update({ date: nextDate, groupId });
          }}
        />
        <Hairline />
        <PickerRow
          label="Time"
          mode="time"
          value={timeAsDate(new Date(`${draft.date}T12:00:00`), draft.time)}
          disabled={frozen}
          onChange={(date) => {
            const time = format(date, 'HH:mm');
            if (manualGroup.current) {
              update({ time });
              return;
            }
            const groupId = suggestedGroup(groups, date)?.id ?? null;
            update({ time, groupId });
          }}
        />
        <Hairline />
        <Row form title="Add to" value={group ? nutritionGroupTitle(group, groups) : NO_MEAL} chevron={!frozen} onPress={frozen ? undefined : chooseGroup} />
        {/* A meal opened from Saved is saved already; Edit saved meal changes it. */}
        {draft.method === 'saved' ? null : (
          <>
            <Hairline />
            <ToggleRow label="Save as reusable meal" value={draft.saveAsReusableMeal} disabled={frozen} onChange={(saveAsReusableMeal) => update({ saveAsReusableMeal })} />
          </>
        )}
      </Label>
    </Section>
  ) : null;

  return (
    <Animated.View entering={inPlace ? reviewEnter : undefined} style={inPlace ? { flexGrow: 1 } : undefined}>
      {inPlace ? when : null}
      {storageFailed ? <FormNote alert>This device couldn’t keep your latest changes. Keep this sheet open until you log the meal.</FormNote> : null}

      {inPlace ? (
        <View style={{ alignItems: 'center', paddingHorizontal: 16, paddingTop: 10, gap: 4 }}>
          <MealPlates open count={draft.ingredients.length} />
          {naming ? (
            <TextInput
              autoFocus
              caretHidden
              selectionColor={c.ink}
              lineBreakModeIOS="tail"
              accessibilityLabel="Meal name"
              defaultValue={draft.name}
              placeholder={name || 'Meal name'}
              placeholderTextColor={c.graphite}
              onChangeText={(value) => update({ name: value })}
              editable={!frozen}
              onBlur={() => setNaming(false)}
              returnKeyType="done"
              maxLength={500}
              autoCorrect={false}
              style={[typeScale.field, { color: c.ink, width: '100%', minHeight: 44, textAlign: 'center', fontWeight: '500' }]}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={'Rename meal, ' + (name || 'Meal name')}
              disabled={frozen}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}
              onPress={() => setNaming(true)}>
              <BlancText variant="headline" size={20} style={{ flexShrink: 1, textAlign: 'center' }}>{name || 'Meal name'}</BlancText>
              {!frozen ? <SymbolView name="square.and.pencil" size={15} tintColor={c.graphite} /> : null}
            </Pressable>
          )}
          <BlancText variant="secondary" tone="graphite">
            {draft.ingredients.length} {draft.ingredients.length === 1 ? 'ingredient' : 'ingredients'}{totals ? ` · ${formatWhole(totals.calories)} kcal` : ''}
          </BlancText>
          {details && totals ? <BlancText variant="secondary" tone="graphite">
            P {macro(totals.protein)} g · C {macro(totals.carbs)} g · F {macro(totals.fat)} g
          </BlancText> : null}
        </View>
      ) : (
        <>
          <View style={{ marginTop: 14 }}>
            <Label>
              <FieldRow label="Name" wide grows autoCorrect={false} value={draft.name} maxLength={500} editable={!frozen} placeholder="e.g. Protein shake" onChangeText={(name) => update({ name })} />
              {sized ? (
                <>
                  <Hairline />
                  <FieldRow
                    label="Amount"
                    value={amountText}
                    onChangeText={changeAmount}
                    keyboardType="decimal-pad"
                    selectTextOnFocus
                    maxLength={7}
                    editable={!frozen}
                    unit={typedAmount === 1 ? 'meal' : 'meals'}
                    invalid={amountInvalid}
                  />
                </>
              ) : null}
            </Label>
            {amountInvalid ? <FormNote alert>{AMOUNT_INVALID}</FormNote> : null}
          </View>

          {/* The meal's totals read as one fact. */}
          {totals ? <View
            accessible
            accessibilityLabel={speak(
              `${formatWhole(totals.calories)} kcal · protein ${macro(totals.protein)} g · carbs ${macro(totals.carbs)} g · fat ${macro(totals.fat)} g`,
            )}
            style={{ paddingHorizontal: space.gutter, marginTop: 22 }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
              <RollingText variant="figure" size={56}>
                {formatWhole(totals.calories)}
              </RollingText>
              <Animated.View layout={figureLayout}>
                <BlancText variant="secondary" tone="graphite">
                  kcal
                </BlancText>
              </Animated.View>
            </View>
            <BlancText variant="secondary" tone="graphite">
              P {macro(totals.protein)} g · C {macro(totals.carbs)} g · F {macro(totals.fat)} g
            </BlancText>
          </View> : null}

        </>
      )}

      {missingMealDetails(draft.ingredients) && !error ? (
        <FormNote>{totals ? 'Using the saved meal totals until the brand food loads.' : 'Waiting for a brand food’s nutrition before calculating totals.'}</FormNote>
      ) : null}
      <Section title="Ingredients" action={frozen ? undefined : { title: 'Add', symbol: 'plus', onPress: onAddIngredients }}>
        <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
          {draft.ingredients.map((item, index) => (
            <Animated.View key={item.id} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
              {index > 0 && !inPlace ? <Hairline /> : null}
              <IngredientRow
                item={item}
                inPlace={inPlace}
                rescales={rescales}
                unfinished={invalidRows.includes(item.id)}
                disabled={frozen}
                onChange={(servings) => update({ ingredients: draft.ingredients.map((part) => (part.id === item.id ? { ...part, servings } : part)) })}
                onInvalid={(invalid) =>
                  setInvalidRows((rows) => (invalid ? [...new Set([...rows, item.id])] : rows.filter((id) => id !== item.id)))
                }
                onRemove={() => {
                  haptics.success();
                  update({ ingredients: draft.ingredients.filter((part) => part.id !== item.id) });
                  setInvalidRows((rows) => rows.filter((id) => id !== item.id));
                }}
              />
            </Animated.View>
          ))}
          {draft.ingredients.length === 0 ? (
            <Animated.View entering={rowEnter} layout={rowLayout}>
              <Row title="No ingredients yet" quiet />
            </Animated.View>
          ) : null}
        </Label>
      </Section>

      {/* Closes up under the ingredients as one is removed. */}
      <Animated.View layout={rowLayout} style={inPlace ? { flexGrow: 1 } : undefined}>
        {saveOnly ? (
          <FormNote>
            {replaces
              ? `Replaces your saved meal “${replaces.name.trim()}”. Past entries stay as they were.`
              : 'Nothing is logged now. Log it any time from Saved.'}
          </FormNote>
        ) : null}
        {inPlace ? null : when}
        {error ? <FormNote alert>{error}</FormNote> : null}
        {/* The one thing still missing, so the dimmed button says why. */}
        {!error && !draft.locked && !name.trim() && draft.ingredients.length > 0 ? (
          <FormNote>{`Name the meal to ${saveOnly || savedTarget || editingEntryId ? 'save' : 'log'} it.`}</FormNote>
        ) : null}
        <View style={{ paddingHorizontal: space.inset, marginTop: 20, gap: 12, ...(inPlace ? { flexGrow: 1, alignItems: 'center', justifyContent: 'flex-end' } : null) }}>
          {inPlace ? <BlancText variant="secondary" tone="graphite">{group ? 'One entry in ' + nutritionGroupTitle(group, groups) : 'One diary entry'}</BlancText> : null}
          <Capsule
            title={draft.locked ? 'Retry save' : saveOnly ? 'Save meal' : savedTarget || editingEntryId ? 'Save changes' : 'Log meal'}
            size="large"
            fill={!inPlace}
            style={inPlace ? { alignSelf: 'center', minWidth: 164 } : undefined}
            busy={busy}
            disabled={!valid}
            onPress={() => void save()}
          />
          {draft.locked && !busy && !editingEntryId && !savedTarget && !saveOnly ? <Capsule title="Back to food logging" variant="quiet" fill onPress={onPause} /> : null}
        </View>
      </Animated.View>
    </Animated.View>
  );
}

function IngredientRow({ item, inPlace, rescales, unfinished, disabled, onChange, onInvalid, onRemove }: {
  inPlace: boolean;
  item: MealIngredient;
  /** Goes up when the meal's Amount rescales every ingredient: the field then shows the new amount. */
  rescales: number;
  unfinished: boolean;
  disabled: boolean;
  onChange: (servings: number) => void;
  onInvalid: (invalid: boolean) => void;
  onRemove: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const [value, setValue] = useState(String(amount(item.servings * item.food.serving_size)));
  // Brand details can replace "1 serving" with "240 ml" mid-edit. Convert
  // committed portions, but leave unfinished text and its validation together.
  const size = item.food.serving_size;
  const [shown, setShown] = useState({ rescales, size });
  if (shown.rescales !== rescales || shown.size !== size) {
    setShown({ rescales, size });
    if (!unfinished) setValue(String(amount(item.servings * size)));
  }
  const [blurred, setBlurred] = useState(false);
  const field = useRef<TextField>(null);
  const typed = Number(normalizeDecimalText(value));
  const valid = Number.isFinite(typed) && typed > 0;
  const shownInvalid = !valid && (value.trim() !== '' || blurred);
  useAnnounce(shownInvalid ? AMOUNT_INVALID : null);
  const step = /^(g|ml)$/i.test(item.food.serving_unit) && typed >= 5 ? 5 : 0.5;
  const adjust = (change: number) => {
    const next = amount(typed + change);
    const servings = next / item.food.serving_size;
    if (disabled || !valid || next <= 0 || !Number.isFinite(servings * (item.food.calories + item.food.protein + item.food.carbs + item.food.fat))) return;
    haptics.select();
    setValue(String(next));
    onInvalid(false);
    onChange(servings);
  };
  const button = (symbol: 'minus' | 'plus' | 'xmark', action: string, press: () => void, inactive = false) => (
    <PortionButton symbol={symbol} label={action + ' ' + item.food.name} disabled={disabled || inactive} onPress={press} />
  );
  const menu: MenuAction[] = [{ title: 'Remove', symbol: 'trash', destructive: true, removes: true, run: onRemove }];
  // "559 kcal · 31 g protein", without protein that rounds to none.
  const line = isDeviceFoodStub(item.food) ? 'Nutrition unavailable' : `${formatWhole(item.food.calories * item.servings)} kcal${!inPlace && Math.round(item.food.protein * item.servings) > 0 ? ` · ${formatWhole(item.food.protein * item.servings)} g protein` : ''}`;
  // A tap anywhere on the row puts the cursor in its amount; a hold offers Remove.
  const content = (
    <Pressable
      accessible={false}
      disabled={disabled}
      onPress={() => {
        // a tap while another row stands open only closes that row
        if (!closeOpenSwipeRow()) field.current?.focus();
      }}
      onLongPress={
        hasHoldMenu
          ? undefined
          : () => {
              if (closeOpenSwipeRow()) return;
              haptics.select();
              showActionSheet(item.food.name, menu);
            }
      }
      style={{ paddingVertical: 10, paddingLeft: inPlace ? 5 : 18, paddingRight: inPlace ? 10 : 16 }}>
      {/* At the accessibility sizes the name takes its own line and the amount sits under it. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: inPlace ? 2 : 10, ...(large ? { flexWrap: 'wrap' } : null) }}>
        {inPlace && !large ? button('xmark', 'Remove', onRemove) : null}
        <View
          accessible
          accessibilityLabel={`${item.food.name}, ${speak(line)}`}
          // the row's swipe and hold, as on its amount field
          accessibilityActions={disabled ? undefined : [{ name: 'remove', label: 'Remove' }]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'remove') onRemove();
          }}
          style={large ? { flexBasis: '100%' } : { flex: 1, minWidth: 0 }}>
          <BlancText variant="bodyStrong" numberOfLines={large || inPlace ? undefined : 1}>
            {item.food.name}
          </BlancText>
          <BlancText variant="secondary" tone="graphite" style={{ marginTop: 1 }} numberOfLines={large ? undefined : 1}>
            {line}
          </BlancText>
        </View>
        {inPlace && large ? button('xmark', 'Remove', onRemove) : null}
        {inPlace ? button('minus', 'Reduce', () => adjust(-step), !valid || typed <= step) : null}
        <NumericInput
          selectionColor={c.ink}
          ref={field}
          value={value}
          editable={!disabled}
          keyboardType="decimal-pad"
          returnKeyType="done"
          selectTextOnFocus
          accessibilityLabel={`Amount of ${item.food.name}, ${spokenUnit(item.food.serving_unit)}`}
          accessibilityActions={disabled ? undefined : [{ name: 'remove', label: 'Remove' }]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'remove') onRemove();
          }}
          onFocus={() => setBlurred(false)}
          onBlur={() => setBlurred(true)}
          onChangeText={(next) => {
            setValue(next);
            const servings = Number(normalizeDecimalText(next)) / item.food.serving_size;
            const invalid =
              !Number.isFinite(servings) ||
              servings <= 0 ||
              !Number.isFinite(servings * (item.food.calories + item.food.protein + item.food.carbs + item.food.fat));
            onInvalid(invalid);
            if (!invalid) onChange(servings);
          }}
          lineBreakModeIOS="tail"
          style={[typeScale.field, { color: !shownInvalid ? c.ink : c.live, minWidth: inPlace ? 40 : 56, maxWidth: inPlace && !large ? 76 : undefined, minHeight: 44, textAlign: 'right', padding: 0, fontVariant: ['tabular-nums'] }]}
        />
        {/* The field's name says the unit. */}
        <BlancText
          variant="body"
          tone="graphite"
          numberOfLines={large ? undefined : 1}
          style={large ? undefined : { maxWidth: 64 }}
          accessibilityElementsHidden
          importantForAccessibility="no">
          {inPlace ? ' ' + item.food.serving_unit : item.food.serving_unit}
        </BlancText>
        {inPlace ? button('plus', 'Increase', () => adjust(step), !valid) : null}
      </View>
      {shownInvalid ? (
        <BlancText variant="footnote" tone="live" style={{ marginTop: 4 }}>
          {AMOUNT_INVALID}
        </BlancText>
      ) : null}
    </Pressable>
  );
  // swipe to remove, like any list on iOS
  return disabled ? content : (
    <SwipeRow name={item.food.name} actions={[{ label: 'Remove', destructive: true, onPress: onRemove }]}>
      <HoldMenu actions={menu}>
        {content}
      </HoldMenu>
    </SwipeRow>
  );
}
