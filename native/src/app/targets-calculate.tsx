import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { accessibilityLabel, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { recordManualBodyWeight } from '@/lib/healthWeights';
import { macroCaloriePercentages } from '@/lib/nutritionCalculator';
import {
  ACTIVITY_OPTIONS,
  GOAL_OPTIONS,
  initialWizardDraft,
  selectWizardGoal,
  sentenceLabel,
  stepWizardRate,
  switchWizardUnits,
  learnedBurnLooksLow,
  wizardBodyIssue,
  wizardBreakdown,
  wizardBurns,
  wizardDraftChanged,
  wizardMethodNote,
  wizardOutcome,
  wizardRateBounds,
  wizardRateDisplay,
  wizardResult,
  wizardWeightChanged,
  wizardWeightKg,
  type WizardDraft,
} from '@/lib/nutritionWizard';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { ChoiceRow, FieldRow, FormNote, NumericInput, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { SheetHeader } from '~/components/SheetHeader';
import { Stepper } from '~/components/Stepper';
import { TargetsEditor, type TargetReview } from '~/components/TargetsEditor';
import { speak, useLargeText, useScreenReader } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { figureLayout } from '~/lib/motion';
import { loadWeights, useLatestWeighIn, useTargetsLoaded } from '~/lib/you';
import { type as typeScale, useBlanc } from '~/theme/blanc';

/**
 * Calculate targets: body, activity and goal on one page, with the targets
 * they give updating underneath. Saving keeps the profile (and a changed
 * weight) and hands the targets to the edit sheet for a last look.
 *
 * The form starts from the saved profile and the latest weigh-in, so it waits
 * for them: started from the defaults, saving wrote a profile without its
 * learned burn (and a made-up weigh-in).
 */
type SetupProps = { onProfileSaved?: (weighInFailed: boolean) => void };

export default function TargetsCalculateSheet({ onProfileSaved }: SetupProps) {
  const c = useBlanc();
  const profileRead = useTargetsLoaded('profile');
  const { latest, loading, failed } = useLatestWeighIn();
  const [manualWeight, setManualWeight] = useState(false);
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<TargetReview | null>(null);
  const weightMissing = profileRead.loaded && !loading && failed && !latest;
  const ready = profileRead.loaded && !loading && (!weightMissing || manualWeight);

  // Once open it stays open: a later reload of the weights keeps what is typed.
  useEffect(() => {
    if (ready) setOpen(true);
  }, [ready]);

  if (review) return <TargetsEditor review={review} />;
  if (ready || open) return (
    <Calculator
      latestKg={latest ? Number(latest.kilograms) : null}
      manualWeight={manualWeight}
      onReview={setReview}
      onProfileSaved={onProfileSaved}
    />
  );
  return (
    <ScrollView showsVerticalScrollIndicator={false} style={{ backgroundColor: c.ground }} contentContainerStyle={{ paddingBottom: 48 }}>
      <SheetHeader title={onProfileSaved ? 'Set up profile' : 'Calculate targets'} />
      {profileRead.failed || weightMissing ? (
        <>
          <BlancText variant="footnote" tone="live" style={{ marginHorizontal: 32, marginTop: 24 }} accessibilityRole="alert">
            {weightMissing ? 'Your last weigh-in didn’t load. Try again or enter your weight.' : 'Your profile did not load. Check your connection and try again.'}
          </BlancText>
          <View style={{ marginHorizontal: 16, marginTop: 24, gap: 12 }}>
            <Capsule title="Try again" size="large" fill onPress={weightMissing ? () => void loadWeights({ all: true }) : profileRead.retry} />
            {weightMissing ? <Capsule title="Enter weight manually" size="large" variant="quiet" fill onPress={() => setManualWeight(true)} /> : null}
          </View>
        </>
      ) : (
        <ActivityIndicator style={{ marginTop: 48 }} accessibilityLabel="Loading your profile" />
      )}
    </ScrollView>
  );
}

function Calculator({ latestKg, manualWeight, onReview, onProfileSaved }: SetupProps & {
  latestKg: number | null;
  manualWeight: boolean;
  onReview: (review: TargetReview) => void;
}) {
  const c = useBlanc();
  const profile = useAppStore((state) => state.nutritionProfile);
  // The latest weigh-in as the form opened. An Apple Health import can reload
  // the weights while it is open; only a typed change records a weigh-in.
  const [openedKg] = useState(latestKg);
  const [initial] = useState(() => {
    const draft = initialWizardDraft(profile, openedKg);
    return manualWeight ? { ...draft, weight: '' } : draft;
  });
  const [draft, setDraft] = useState<WizardDraft>(initial);
  // Next on the number pad walks age, weight, height and body fat in order.
  const weightField = useRef<TextField>(null);
  const heightField = useRef<TextField>(null);
  const bodyFatField = useRef<TextField>(null);
  const next = { returnKeyType: 'next' as const, submitBehavior: 'submit' as const };
  const [editing, setEditing] = useState<'age' | 'weight' | 'heightCm' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const large = useLargeText();
  const screenReader = useScreenReader();
  const update = (patch: Partial<WizardDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const result = useMemo(() => wizardResult(draft, profile), [draft, profile]);
  const split = macroCaloriePercentages(result);
  const rate = wizardRateDisplay(draft, result);
  const rateBounds = wizardRateBounds(draft);
  const burns = wizardBurns(draft, profile);
  const issue = wizardBodyIssue(draft);
  const ready = !issue;
  const dirty = wizardDraftChanged(draft, initial);
  // The first digit of 34 or 78 is still being typed. Keep Save disabled,
  // but wait to flag an incomplete number until the person leaves the field.
  const typing = editing && /^\d*$/.test(draft[editing]) && draft[editing].length < (editing === 'heightCm' ? 3 : 2);
  const adjusted = result.notes.some(({ code }) => code === 'calorie_floor' || code === 'deficit_capped_fat_mass' ||
    code === 'deficit_capped_percent' || code === 'surplus_capped_percent');
  const weightChanged = wizardWeightChanged(manualWeight ? null : wizardWeightKg(initial), wizardWeightKg(draft));

  useLeaveGuard(dirty || saving, { title: 'Discard these changes?' }, { busy: saving });

  const save = async () => {
    if (saving || !ready) return;
    Keyboard.dismiss();
    setSaving(true);
    setError(null);
    const outcome = wizardOutcome(draft, profile);
    try {
      await useAppStore.getState().updateNutritionProfile(outcome.profile);
    } catch {
      haptics.error();
      setError('Could not save your profile. Your entries are still here. Try again.');
      setSaving(false);
      return;
    }
    const userId = useAuthStore.getState().user?.id;
    // A first-time suggestion is recorded only once changed. After a failed
    // read the manual field starts blank, so any valid weight was typed.
    let weighInFailed = false;
    if (userId && weightChanged) {
      try {
        await recordManualBodyWeight(userId, outcome.weightKg);
        void loadWeights();
      } catch {
        weighInFailed = true;
      }
    }
    if (weighInFailed) haptics.error();
    else haptics.success();
    if (onProfileSaved) {
      onProfileSaved(weighInFailed);
      return;
    }
    onReview({ draft: { ...outcome.targets, source: outcome.source }, profileSaved: true, weighInFailed });
  };

  const imperial = draft.unitSystem === 'imperial';
  // The rate reads and steps like the buttons beside it, for VoiceOver too.
  const stepRate = (direction: 1 | -1) => {
    if (direction === 1 ? !rateBounds.faster : !rateBounds.slower) return;
    haptics.select();
    setDraft((current) => stepWizardRate(current, direction));
  };

  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 48 }}
      stickyHeaderIndices={[0]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets>
      <View style={{ backgroundColor: c.ground, paddingBottom: 6 }}>
        <SheetHeader title={onProfileSaved ? 'Set up profile' : 'Calculate targets'} />
      </View>

      <Section title="You">
        <Label>
          <SegmentRow label="Units">
            <Picker
              selection={draft.unitSystem}
              onSelectionChange={(next) => {
                haptics.select();
                setDraft((current) => switchWizardUnits(current, next as WizardDraft['unitSystem']));
              }}
              modifiers={[pickerStyle('segmented')]}>
              <SwiftText modifiers={[tag('imperial'), accessibilityLabel('Pounds and feet')]}>lb, ft</SwiftText>
              <SwiftText modifiers={[tag('metric'), accessibilityLabel('Kilograms and centimeters')]}>kg, cm</SwiftText>
            </Picker>
          </SegmentRow>
          <Hairline />
          <SegmentRow label="Sex">
            <Picker
              selection={draft.sex}
              onSelectionChange={(next) => {
                haptics.select();
                update({ sex: next as WizardDraft['sex'] });
              }}
              modifiers={[pickerStyle('segmented')]}>
              <SwiftText modifiers={[tag('male')]}>Male</SwiftText>
              <SwiftText modifiers={[tag('female')]}>Female</SwiftText>
            </Picker>
          </SegmentRow>
          <Hairline />
          <FieldRow
            label="Age"
            unit="yrs"
            accessibilityLabel="Age, years"
            value={draft.age}
            onFocus={() => setEditing('age')}
            onBlur={() => setEditing(null)}
            keyboardType="number-pad"
            maxLength={3}
            selectTextOnFocus
            {...next}
            onSubmitEditing={() => weightField.current?.focus()}
            onChangeText={(age) => update({ age })}
          />
          <Hairline />
          <FieldRow
            ref={weightField}
            label="Weight"
            unit={imperial ? 'lb' : 'kg'}
            value={draft.weight}
            onFocus={() => setEditing('weight')}
            onBlur={() => setEditing(null)}
            keyboardType="decimal-pad"
            maxLength={5}
            selectTextOnFocus
            {...next}
            onSubmitEditing={() => heightField.current?.focus()}
            onChangeText={(weight) => update({ weight })}
          />
          <Hairline />
          {imperial ? (
            <HeightRow
              feetRef={heightField}
              feet={draft.heightFeet}
              inches={draft.heightInches}
              onFeet={(heightFeet) => update({ heightFeet })}
              onInches={(heightInches) => update({ heightInches })}
              onNext={() => bodyFatField.current?.focus()}
            />
          ) : (
            <FieldRow
              ref={heightField}
              label="Height"
              unit="cm"
              accessibilityLabel="Height, centimeters"
              value={draft.heightCm}
              onFocus={() => setEditing('heightCm')}
              onBlur={() => setEditing(null)}
              keyboardType="number-pad"
              maxLength={3}
              selectTextOnFocus
              {...next}
              onSubmitEditing={() => bodyFatField.current?.focus()}
              onChangeText={(heightCm) => update({ heightCm })}
            />
          )}
          <Hairline />
          <FieldRow ref={bodyFatField} label="Body fat" unit={draft.bodyFat.trim() ? '%' : undefined} value={draft.bodyFat} placeholder="Optional" keyboardType="decimal-pad" selectTextOnFocus maxLength={4} onChangeText={(bodyFat) => update({ bodyFat })} />
        </Label>
        {issue && !typing ? (
          <FormNote alert>{issue}</FormNote>
        ) : (
          <FormNote>
            {openedKg != null ? 'Starting weight from your last weigh-in.\n' : ''}
            Add body fat to calculate from lean mass.
          </FormNote>
        )}
      </Section>

      <Section title="Activity">
        <Label>
          {ACTIVITY_OPTIONS.map((option, index) => (
            <View key={option.value}>
              {index > 0 ? <Hairline /> : null}
              <ChoiceRow title={sentenceLabel(option.label)} detail={option.hint} checked={draft.activity === option.value} onPress={() => update({ activity: option.value })} />
            </View>
          ))}
        </Label>
        <FormNote>Training and the rest of your day together. When torn, pick the lower one.</FormNote>
      </Section>

      <Section title="Goal">
        <Label>
          {GOAL_OPTIONS.map((option, index) => (
            <View key={option.value}>
              {index > 0 ? <Hairline /> : null}
              <ChoiceRow
                title={sentenceLabel(option.label)}
                detail={option.hint}
                checked={draft.goal === option.value}
                onPress={() => setDraft((current) => selectWizardGoal(current, option.value))}
              />
            </View>
          ))}
          {draft.goal !== 'maintain' && ready ? (
            <>
              <Hairline />
              {/* At the accessibility text sizes the stepper sits under the rate. */}
              <View
                style={
                  large
                    ? { alignItems: 'flex-start', minHeight: 64, paddingVertical: 12, paddingLeft: 18, paddingRight: 16, gap: 8 }
                    : { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingLeft: 18, paddingRight: 16, gap: 12 }
                }>
                <View
                  style={large ? undefined : { flex: 1 }}
                  accessible
                  accessibilityRole="adjustable"
                  accessibilityLabel="Rate"
                  accessibilityValue={{
                    text: speak(`${adjusted ? 'Goal ' : ''}${rate.value > 0 ? 'Plus' : 'Minus'} ${Math.abs(rate.value).toFixed(2)} percent of bodyweight a week, ${adjusted ? 'adjusted to' : 'about'} ${rate.monthlyChange.toFixed(1)} ${rate.unit} a month`),
                  }}
                  accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                  onAccessibilityAction={(event) => {
                    if (event.nativeEvent.actionName === 'increment') stepRate(1);
                    if (event.nativeEvent.actionName === 'decrement') stepRate(-1);
                  }}>
                  <BlancText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                    {adjusted ? 'Goal ' : ''}{rate.value > 0 ? '+' : ''}
                    {rate.value.toFixed(2)}% a week
                  </BlancText>
                  <BlancText variant="footnote" tone="graphite" style={{ fontVariant: ['tabular-nums'] }}>
                    {adjusted ? 'Adjusted to' : 'About'} {rate.weeklyChange.toFixed(2)} {rate.unit} a week · {rate.monthlyChange.toFixed(1)} {rate.unit} a month
                  </BlancText>
                </View>
                {/* The rate beside it is adjustable: VoiceOver steps it there, in one
                    stop. Voice Control and keyboards keep the stepper. */}
                <View accessibilityElementsHidden={screenReader}>
                  <Stepper
                    canMinus={rateBounds.slower}
                    canPlus={rateBounds.faster}
                    minusLabel="Decrease rate"
                    plusLabel="Increase rate"
                    onMinus={() => setDraft((current) => stepWizardRate(current, -1))}
                    onPlus={() => setDraft((current) => stepWizardRate(current, 1))}
                  />
                </View>
              </View>
            </>
          ) : null}
        </Label>
      </Section>

      <Section title={onProfileSaved ? 'Estimate' : 'Targets'}>
        {issue ? (
          <FormNote>{issue}</FormNote>
        ) : (
          <>
            <Label style={{ paddingTop: 16 }}>
              <View
                accessible
                accessibilityLabel={speak(`${formatWhole(result.calories)} kcal a day · ${breakdownLine(wizardBreakdown(result), draft.goal)}`)}
                style={{ paddingHorizontal: 18 }}>
                {/* At the accessibility text sizes the words wrap below the capped figure. */}
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, ...(large ? { flexWrap: 'wrap', rowGap: 0 } : null) }}>
                  <RollingText variant="figure" size={48}>
                    {formatWhole(result.calories)}
                  </RollingText>
                  <Animated.View layout={figureLayout}>
                    <BlancText variant="secondary" tone="graphite">
                      kcal a day
                    </BlancText>
                  </Animated.View>
                </View>
                {/* The target explains itself: the burn it builds on, plus or minus the goal. */}
                <BlancText variant="footnote" tone="graphite" style={{ marginTop: 2, marginBottom: 10, fontVariant: ['tabular-nums'] }}>
                  {breakdownLine(wizardBreakdown(result), draft.goal)}
                </BlancText>
              </View>
              {burns.learned !== null ? (
                <>
                  <Hairline />
                  <ChoiceRow
                    title={`Learned burn · ${formatWhole(burns.learned)} kcal`}
                    detail="Adapts as you log and weigh in"
                    checked={draft.burn === 'learned'}
                    onPress={() => update({ burn: 'learned' })}
                  />
                  <Hairline />
                  <ChoiceRow
                    title={`Formula burn · ${formatWhole(burns.formula)} kcal`}
                    detail="Fixed, from your body and activity"
                    checked={draft.burn === 'formula'}
                    onPress={() => update({ burn: 'formula' })}
                  />
                  {learnedBurnLooksLow(burns) ? (
                    <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: 18, marginBottom: 12 }}>
                      Your learned burn is well below the formula. That usually means some food isn’t being logged, so the
                      formula is the safer start.
                    </BlancText>
                  ) : null}
                </>
              ) : null}
              {/* Read-only: they follow the choices above. */}
              <Hairline />
              <Row form title="Protein" value={`${result.protein} g · ${split.protein}%`} />
              <Hairline />
              <Row form title="Carbs" value={`${result.carbs} g · ${split.carbs}%`} />
              <Hairline />
              <Row form title="Fat" value={`${result.fat} g · ${split.fat}%`} />
            </Label>
            {result.notes.map((note) => (
              <FormNote key={note.code}>{note.message}</FormNote>
            ))}
            <FormNote>{wizardMethodNote(result)}</FormNote>
          </>
        )}
      </Section>

      {/* A failed save shows above the button, which stays where it was; the note announces it. */}
      {error ? <FormNote alert>{error}</FormNote> : null}
      <View style={{ marginHorizontal: 16, marginTop: 24 }}>
        <Capsule title={onProfileSaved ? 'Save and return to coach' : 'Save profile and review'} size="large" fill busy={saving} disabled={!ready} onPress={() => void save()} />
      </View>
      <FormNote>
        {ready && weightChanged ? 'Saves your profile and logs this weight.' : 'Saves your profile.'}{' '}
        {onProfileSaved ? 'Your targets stay unchanged.' : 'Review targets before applying them.'}
      </FormNote>
    </ScrollView>
  );
}

/**
 * "2,791 burn + 334 to gain", the target in its two parts. Maintaining, the
 * target is the burn rounded to whole macros (5 g steps, a few dozen kcal at
 * most), and says so rather than show two figures that seem to disagree.
 */
function breakdownLine({ burn, change }: { burn: number; change: number }, goal: WizardDraft['goal']): string {
  if (Math.abs(change) < 1) return `${formatWhole(burn)} kcal daily burn`;
  if (goal === 'maintain' && Math.abs(change) < 50) return `${formatWhole(burn)} kcal daily burn, rounded to fit the macros`;
  return `${formatWhole(burn)} burn ${change > 0 ? '+' : '−'} ${formatWhole(Math.abs(change))} to ${change > 0 ? 'gain' : 'lose'}`;
}

function SegmentRow({ label, children }: { label: string; children: ReactNode }) {
  // At the accessibility text sizes the switch sits under its label.
  const large = useLargeText();
  return (
    <View
      style={
        large
          ? { alignItems: 'flex-start', gap: 8, minHeight: 52, paddingVertical: 12, paddingLeft: 18, paddingRight: 16 }
          : { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingLeft: 18, paddingRight: 16 }
      }>
      <BlancText variant="body" style={large ? undefined : { flex: 1 }}>
        {label}
      </BlancText>
      <Host ignoreSafeArea="all" matchContents={{ vertical: true }} style={{ width: 168 }}>
        {children}
      </Host>
    </View>
  );
}

/** Feet and inches, as FieldRow: a tap on the row starts with feet, Next goes on to inches, then on to the next field. */
function HeightRow({ feetRef, feet, inches, onFeet, onInches, onNext }: {
  feetRef: RefObject<TextField | null>;
  feet: string;
  inches: string;
  onFeet: (value: string) => void;
  onInches: (value: string) => void;
  onNext: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const feetField = feetRef;
  const inchesField = useRef<TextField>(null);
  const input = { color: c.ink, padding: 0, minHeight: 44, minWidth: 44, textAlign: 'right' as const, fontVariant: ['tabular-nums' as const] };
  const fields = (
    <>
      <NumericInput
        selectionColor={c.ink}
        ref={feetField}
        value={feet}
        onChangeText={onFeet}
        keyboardType="number-pad"
        maxLength={1}
        selectTextOnFocus
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => inchesField.current?.focus()}
        accessibilityLabel="Height, feet"
        lineBreakModeIOS="tail"
        style={[typeScale.field, input]}
      />
      <BlancText variant="body" tone="graphite" {...spokenByField}>
        ft
      </BlancText>
      <NumericInput
        selectionColor={c.ink}
        ref={inchesField}
        value={inches}
        onChangeText={onInches}
        keyboardType="number-pad"
        maxLength={2}
        selectTextOnFocus
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={onNext}
        accessibilityLabel="Height, inches"
        lineBreakModeIOS="tail"
        style={[typeScale.field, input]}
      />
      <BlancText variant="body" tone="graphite" style={{ minWidth: 30 }} {...spokenByField}>
        in
      </BlancText>
    </>
  );
  return (
    <Pressable
      accessible={false}
      onPress={() => feetField.current?.focus()}
      // At the accessibility text sizes the label sits over the fields, as FieldRow's does.
      style={
        large
          ? { gap: 4, minHeight: 52, paddingVertical: 12, paddingLeft: 18, paddingRight: 16 }
          : { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingLeft: 18, paddingRight: 16 }
      }>
      <BlancText variant="body" style={large ? undefined : { flex: 1 }} {...spokenByField}>
        Height
      </BlancText>
      {large ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>{fields}</View> : fields}
    </Pressable>
  );
}

/** Text that VoiceOver skips: the fields beside it are named "Height, feet" and "Height, inches". */
const spokenByField = { accessibilityElementsHidden: true, importantForAccessibility: 'no' as const };
