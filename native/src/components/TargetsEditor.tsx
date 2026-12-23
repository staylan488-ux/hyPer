import { adaptive } from '~/lib/adaptive';
import { screenReaderRunning } from '~/lib/accessibility';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated from 'react-native-reanimated';

import type { CoachRecommendation } from '@/lib/nutritionCoach';
import {
  TARGET_DRIFT_WARNING_PCT,
  baseTargets,
  carbShare,
  editTargetField,
  followNote,
  rebalanceMacros,
  targetDrift,
  targetsChanged,
  type FlexMacro,
  type TargetDraft,
  type TargetNumbers,
} from '@/lib/settingsUx';
import { useAppStore } from '@/stores/appStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldRow, FormNote, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { Section } from '~/components/Section';
import { SheetHeader } from '~/components/SheetHeader';
import { formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { rowEnter } from '~/lib/motion';
import { discardTargetEdits, saveTargets, useCurrentTargets } from '~/lib/targetEdits';
import { loadTargets, useTargetsLoaded, useTargetsStore } from '~/lib/you';
import { useBlanc } from '~/theme/blanc';

export type TargetReview = {
  draft: TargetDraft;
  coach?: CoachRecommendation;
  profileSaved?: boolean;
  weighInFailed?: boolean;
};

const FIELDS: { key: keyof TargetNumbers; label: string; unit: string }[] = [
  { key: 'calories', label: 'Calories', unit: 'kcal' },
  { key: 'protein', label: 'Protein', unit: 'g' },
  { key: 'carbs', label: 'Carbs', unit: 'g' },
  { key: 'fat', label: 'Fat', unit: 'g' },
];

/**
 * Edit targets: the four numbers, filled with the targets as they stand or with
 * what the calculator or coach suggested. Typing makes them targets set by hand;
 * nothing is saved until Save. A new calorie figure carries carbs and fat with
 * it so the macros still add up; protein, and carbs or fat once typed here,
 * stay put (`rebalanceMacros`). Opened from one of the numbers (`focus`), that
 * field is ready to type; Next walks the four, Done on the last puts the
 * keyboard away. Opened before the saved targets are read, the fields and
 * Save wait for them.
 */
export function TargetsEditor({ focus, review }: { focus?: string; review?: TargetReview }) {
  const c = useBlanc();
  const fields = useRef<(TextField | null)[]>([]);
  const selectedOnOpen = useRef(false);
  const target = useAppStore((state) => state.macroTarget);
  const read = useTargetsLoaded('targets');
  // Suggested numbers need nothing read first.
  const ready = read.loaded || Boolean(review);
  const loadFailed = !ready && read.failed;
  const [readyOnOpen] = useState(ready);
  // What Targets shows: the saved ones, with a change made there that is still on its way.
  const { targets: base, pending: unsaved, held } = useCurrentTargets();
  const conflicted = !review && held === 'conflict';
  // Untouched, the draft is those targets, so it follows them in.
  const [edited, setEdited] = useState<TargetDraft | null>(() => review?.draft ?? null);
  const draft = edited ?? base;
  // Preserve incomplete input without passing it to the macro calculation.
  // A pasted value such as "2,4" should never turn into a target of 2.
  const [pending, setPending] = useState<Partial<Record<keyof TargetNumbers, string>>>({});
  const incomplete = FIELDS.find(({ key }) => pending[key] != null);
  const invalid = FIELDS.find(({ key }) => pending[key]);
  const invalidCalories = invalid?.key === 'calories' && /^0+$/.test(pending.calories ?? '');
  const [typingCalories, setTypingCalories] = useState(false);
  // Carbs or fat typed in this sheet are the person's; a calorie change leaves
  // them alone. The untyped pair keeps the split it had when calories first
  // changed.
  const [typed, setTyped] = useState<Partial<Record<FlexMacro, boolean>>>({});
  const split = useRef<number | null>(null);
  // Set once calories moved carbs or fat; the note then says which follow.
  const [followed, setFollowed] = useState(false);
  const follows = followed ? followNote(typed) : null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An unsaved change is replaced by a save here, even one back to what is saved.
  const changed = !target || targetsChanged(draft, base) || (unsaved && targetsChanged(draft, baseTargets(target)));
  // While the first digits of a calorie target cannot cover protein, the
  // macros still show the previous split. Wait for the full number or blur
  // (which shows the mismatch warning) before offering Save.
  const partialCalories = typingCalories && draft.calories < draft.protein * 4;
  const canSave = ready && !incomplete && !partialCalories && draft.calories > 0;
  const unchangedReview = review && !changed && canSave;
  const { kcalFromMacros, driftPct } = targetDrift(draft);

  const leave = useLeaveGuard(
    Boolean(incomplete) || targetsChanged(draft, base) || Boolean(review && !target),
    {
      title: 'Discard these targets?',
      message: review?.profileSaved
        ? 'Your profile is saved. Discarding these targets keeps your profile.'
        : undefined,
    },
    { busy: saving },
  );

  // The field asked for was not ready to type when the sheet opened.
  useEffect(() => {
    if (!ready || readyOnOpen) return;
    fields.current[FIELDS.findIndex((field) => field.key === focus)]?.focus();
  }, [ready, readyOnOpen, focus]);

  const save = async () => {
    if (saving || !canSave || !changed) return;
    Keyboard.dismiss();
    setSaving(true);
    setError(null);
    try {
      // After any save still on its way, in place of anything changed on Targets itself.
      await saveTargets(draft);
      // The figure on Targets and the haptic say it saved; no line lingers
      // there, and an earlier Resume's line goes with the change.
      haptics.success();
      useTargetsStore.setState({ message: null });
      void loadTargets();
      leave();
    } catch {
      haptics.error();
      setError('Could not save daily targets. Your numbers are kept; try again.');
      setSaving(false);
    }
  };

  const editor = (
    <KeyboardAwareScrollView showsVerticalScrollIndicator={false}
      bottomOffset={24}
      style={{ flex: 1, backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive">
      <SheetHeader title={review ? 'Review targets' : 'Edit targets'} />
      {review?.weighInFailed ? (
        <FormNote alert>Your profile is saved, but the weigh-in failed. Log it again in Body weight.</FormNote>
      ) : null}
      {conflicted && target ? (
        <FormNote alert>
          Your targets changed somewhere else to {formatWhole(target.calories)} kcal and {formatWhole(target.protein)} g protein. Saving here replaces them.
        </FormNote>
      ) : null}

      <Label style={{ marginTop: 20 }}>
        {FIELDS.map((field, index) => (
          <View key={field.key}>
            {index > 0 ? <Hairline /> : null}
            <FieldRow
              ref={(node) => {
                fields.current[index] = node;
              }}
              label={field.label}
              unit={field.unit}
              value={ready ? pending[field.key] ?? String(draft[field.key]) : ''}
              invalid={invalid?.key === field.key}
              editable={ready}
              keyboardType="number-pad"
              selectTextOnFocus
              autoFocus={ready && field.key === focus}
              onFocus={() => {
                setTypingCalories(field.key === 'calories');
                // iOS can skip selection while the sheet is opening. The first
                // digit should replace the target even if it already has focus.
                if (selectedOnOpen.current || field.key !== focus) return;
                selectedOnOpen.current = true;
                const length = String(draft[field.key]).length;
                if (!adaptive || screenReaderRunning()) requestAnimationFrame(() => fields.current[index]?.setSelection(0, length));
              }}
              onBlur={() => setTypingCalories(false)}
              maxLength={12}
              returnKeyType={index < FIELDS.length - 1 ? 'next' : 'done'}
              submitBehavior={index < FIELDS.length - 1 ? 'submit' : 'blurAndSubmit'}
              onSubmitEditing={() => fields.current[index + 1]?.focus()}
              onChangeText={(text) => {
                setError(null);
                const key = field.key;
                const valid = /^\d{1,5}$/.test(text) && (key !== 'calories' || Number(text) > 0);
                setPending((current) => ({ ...current, [key]: valid ? undefined : text }));
                if (!valid) return;
                if ((key === 'carbs' || key === 'fat') && !typed[key]) setTyped((current) => ({ ...current, [key]: true }));
                const rebalance = key === 'calories' && followNote(typed) !== null;
                if (rebalance && split.current === null) split.current = carbShare(draft);
                const share = split.current;
                setEdited((current) => {
                  const next = editTargetField(current ?? base, key, text);
                  // The first digits of 2400 cannot even cover protein. Keep
                  // the previous split visible until it fits the number.
                  if (!rebalance || share === null || next.calories < next.protein * 4) return next;
                  return rebalanceMacros(next, share, typed);
                });
                if (rebalance) setFollowed(true);
              }}
            />
          </View>
        ))}
      </Label>
      {/* Reserve two lines so typing or correcting a value keeps Save in place. */}
      <View style={{ minHeight: 44 }}>
        {!ready ? null : invalidCalories || (!incomplete && draft.calories <= 0) ? (
          <FormNote alert>Enter a calorie target above zero.</FormNote>
        ) : invalid ? (
          <FormNote alert>Use up to five digits for {invalid.label.toLowerCase()}, without punctuation.</FormNote>
        ) : !incomplete && !partialCalories && driftPct > TARGET_DRIFT_WARNING_PCT ? (
          <FormNote alert announcement="Check your macros and calorie target before saving.">
            Your macros add up to {formatWhole(kcalFromMacros)} kcal. Check your {formatWhole(draft.calories)} kcal target before saving.
          </FormNote>
        ) : (
          <FormNote>
            {follows ? `${follows} ` : ''}
            {draft.source === 'manual'
              ? 'Manual targets stay fixed.'
              : 'These targets adjust while adaptive targets are on.'}
          </FormNote>
        )}
      </View>

      {review?.coach ? (
        <Section title="Why these">
          <BlancText variant="secondary" style={{ marginHorizontal: 20 }}>
            {review.coach.rationale}
          </BlancText>
          {review.coach.cautions ? (
            <BlancText variant="secondary" weight="600" style={{ marginHorizontal: 20, marginTop: 8 }}>
              {review.coach.cautions}
            </BlancText>
          ) : null}
          <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: 20, marginTop: 8 }}>
            Not medical advice.
          </BlancText>
        </Section>
      ) : null}

      {/* A failed save or read shows above the button, which stays where it was; the note announces it. */}
      {error || loadFailed ? <FormNote alert>{error ?? 'Your saved targets did not load. Check your connection and try again.'}</FormNote> : null}
      <View style={{ marginHorizontal: 16, marginTop: 24 }}>
        {loadFailed ? (
          <Capsule title="Try again" size="large" fill onPress={read.retry} />
        ) : unchangedReview ? (
          <>
            <Capsule title="Done" size="large" fill onPress={() => leave()} />
            <FormNote>These are already your daily targets.</FormNote>
          </>
        ) : (
          <View style={{ gap: 12 }}>
            <Capsule
              title={error ? 'Retry' : conflicted ? 'Replace newer targets' : 'Save targets'}
              size="large"
              fill
              busy={saving || !ready}
              disabled={!changed || !canSave}
              onPress={() => void save()}
            />
            {conflicted ? (
              <Capsule
                title="Keep newer targets"
                size="large"
                disabled={saving}
                onPress={() => {
                  discardTargetEdits();
                  setEdited(null);
                  setPending({});
                  setError(null);
                }}
              />
            ) : null}
          </View>
        )}
      </View>
    </KeyboardAwareScrollView>
  );
  // Keep the sheet where it is while replacing the previous step's contents.
  return review ? <Animated.View entering={rowEnter} style={{ flex: 1 }}>{editor}</Animated.View> : editor;
}
