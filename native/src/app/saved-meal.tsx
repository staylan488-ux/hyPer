import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, Keyboard, ScrollView, View } from 'react-native';

import { readManualFood, type ManualFoodFields } from '@/lib/foodLoggerUtils';
import { foodBasisLabel } from '@/lib/foodUnits';
import { replaceSavedMeal } from '@/lib/savedMeals';
import { useAuthStore } from '@/stores/authStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldRow, FormNote, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { SheetHeader } from '~/components/SheetHeader';
import { announce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { loadYouMeals, useYouMealsStore } from '~/lib/you';
import { useBlanc } from '~/theme/blanc';

type Draft = ManualFoodFields;

const MACROS: { key: Exclude<keyof Draft, 'name'>; label: string; unit: string }[] = [
  { key: 'calories', label: 'Calories', unit: 'kcal' },
  { key: 'protein', label: 'Protein', unit: 'g' },
  { key: 'carbs', label: 'Carbs', unit: 'g' },
  { key: 'fat', label: 'Fat', unit: 'g' },
];

const oneDecimal = (value: unknown) => String(Math.round((Number(value) || 0) * 10) / 10);

/**
 * Edits a saved meal's name and numbers for future logs. The changed meal is
 * saved as a new one and the old one retired, so past logs keep what they
 * were.
 */
export default function SavedMealSheet() {
  const c = useBlanc();
  const large = useLargeText();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [meal] = useState(() => useYouMealsStore.getState().meals?.find((entry) => entry.id === id) ?? null);
  const [initial] = useState<Draft>(() => ({
    name: meal?.name ?? '',
    calories: oneDecimal(meal?.calories),
    protein: oneDecimal(meal?.protein),
    carbs: oneDecimal(meal?.carbs),
    fat: oneDecimal(meal?.fat),
  }));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Next on the keyboard walks Name, then each number, in order.
  const fields = useRef<(TextField | null)[]>([]);
  const changed = JSON.stringify(draft) !== JSON.stringify(initial);

  const leave = useLeaveGuard(changed, undefined, { busy: saving });

  const { values, invalid } = readManualFood(draft);
  const canSave = changed && Boolean(values.name) && !invalid;
  const save = async () => {
    if (!meal || saving || !canSave) return;
    const userId = useAuthStore.getState().user?.id;
    if (!userId) {
      setError('Please sign in again to save meal edits.');
      return;
    }
    Keyboard.dismiss();
    setSaving(true);
    setError(null);
    const { id: replacement, retireFailed } = await replaceSavedMeal(userId, meal.id, values);
    if (!replacement) {
      haptics.error();
      setError('Could not save meal changes. Your edits are kept; try again.');
      setSaving(false);
      return;
    }
    await loadYouMeals();
    if (retireFailed) {
      haptics.error();
      Alert.alert('Saved, with one thing left', 'The original is still in saved meals. Delete it there when you’re back online. Past logs are unchanged.');
    } else {
      haptics.success();
      // The sheet closes on success: VoiceOver says it went through.
      announce('Saved meal updated');
    }
    leave();
  };

  return (
    // The form sheet already moves above the keyboard. A second automatic
    // inset scrolls the heading and close button behind the grabber.
    <ScrollView
      showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets={large}>
      <SheetHeader title="Edit saved meal" />

      {meal ? (
        <>
          <Label style={{ marginTop: 12 }}>
            <FieldRow
              label="Name"
              wide
              grows
              autoCorrect={false}
              value={draft.name}
              invalid={!values.name}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => fields.current[0]?.focus()}
              onChangeText={(name) => {
                setError(null);
                setDraft((current) => ({ ...current, name }));
              }}
            />
          </Label>
          <Label style={{ marginTop: 8 }}>
            {MACROS.map((field, index) => (
              <View key={field.key}>
                {index > 0 ? <Hairline /> : null}
                <FieldRow
                  ref={(input) => {
                    fields.current[index] = input;
                  }}
                  label={field.label}
                  unit={field.unit}
                  value={draft[field.key]}
                  invalid={invalid === field.key}
                  keyboardType="decimal-pad"
                  returnKeyType={index < MACROS.length - 1 ? 'next' : 'done'}
                  submitBehavior={index < MACROS.length - 1 ? 'submit' : 'blurAndSubmit'}
                  onSubmitEditing={index < MACROS.length - 1 ? () => fields.current[index + 1]?.focus() : undefined}
                  selectTextOnFocus
                  maxLength={7}
                  onChangeText={(text) => {
                    setError(null);
                    setDraft((current) => ({ ...current, [field.key]: text }));
                  }}
                />
              </View>
            ))}
          </Label>
          <FormNote alert={Boolean(!values.name || invalid || error)}>
            {!values.name ? 'Give the meal a name.' : invalid ? `Check ${invalid}. Enter a number or leave it blank.`
              : error ?? `Nutrition ${foodBasisLabel(meal)}. Past logs stay the same.`}
          </FormNote>
          <View style={{ marginHorizontal: 16, marginTop: 14 }}>
            <Capsule title="Save" size="large" fill busy={saving} disabled={!canSave} onPress={() => void save()} />
          </View>
        </>
      ) : (
        <BlancText variant="secondary" tone="graphite" style={{ margin: 24 }}>
          This meal is no longer saved.
        </BlancText>
      )}
    </ScrollView>
  );
}
