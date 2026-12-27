import { adaptive } from '~/lib/adaptive';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { format, parseISO } from 'date-fns';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Keyboard, StyleSheet, TextInput, useWindowDimensions, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { KeyboardAwareScrollView, type KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller';
import Animated, { FadeIn } from 'react-native-reanimated';

import { useAppStore } from '@/stores/appStore';
import type { WorkoutSet } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { Chip } from '~/components/Chip';
import { Disclosure } from '~/components/Disclosure';
import { FigureInput } from '~/components/FigureInput';
import { FieldArea, FormNote, type TextField } from '~/components/Form';
import { GlassButton } from '~/components/GlassButton';
import { Label } from '~/components/Label';
import { LoggedSetRow } from '~/components/LoggedSetRow';
import { RestLengthTrack } from '~/components/RestLength';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { Stepper } from '~/components/Stepper';
import { announce, speak, spokenClock, useLargeText, useScreenReader } from '~/lib/accessibility';
import { gainOnLastTime } from '~/lib/beatLastTime';
import { haptics } from '~/lib/haptics';
import { howToFor, useHowToFold } from '~/lib/howTo';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { changeSetCount, confirmRemoveMovement, errorMessage, setSkipped, switchBack, unlinkSuperset } from '~/lib/movement';
import { formatClock, formatSet, formatWhole } from '~/lib/format';
import { editNote, NOTE_LIMIT, saveNoteNow, useMovementNote } from '~/lib/notes';
import { usePriorRecordsStore } from '~/lib/records';
import { restSecondsFor, useRestStore } from '~/lib/rest';
import { usePreviousNotesStore, usePreviousTargets, useSessionModel, usePreviousHistory, usePreviousStarts, type SessionModel, type Movement } from '~/lib/session';
import { sessionTargets, setTargetFor, targetLine, isLastSet } from '~/lib/setTargets';
import { movementLine } from '~/lib/sessionModel';
import { chooseRpe, effortChip, isBodyweight, setNumbers, setWeightText, useEffortScaleStore } from '~/lib/setEntry';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

/**
 * One movement of the live workout: how to do it, correct a logged set,
 * change how many sets it has and the rest after each, keep a note, or swap or skip it for this
 * workout only. In a
 * flexible session it can also be paired as a superset or taken out; a
 * movement added to a planned session can be taken out again.
 */
export default function MovementSheet() {
  const c = useBlanc();
  const large = useLargeText();
  const { id, edit } = useLocalSearchParams<{ id: string; edit?: string }>();
  const session = useSessionModel();
  const live = session?.movements.find((entry) => entry.exerciseId === id) ?? null;
  // A swap closes this sheet as the movement leaves the workout: keep showing
  // it while the sheet slides away.
  const [last, setLast] = useState(live);
  if (live && live !== last) setLast(live);
  const movement = live ?? last;
  const scroll = useRef<KeyboardAwareScrollViewRef>(null);
  // A correction expands in place. Bring its Save and Cancel into view
  // without focusing a field or moving an editor that already fits.
  const revealEditor = useCallback(({ currentTarget }: LayoutChangeEvent) => {
    const sheet = scroll.current?.getNativeScrollRef();
    if (!sheet || typeof currentTarget === 'number') return;
    const bounds = sheet.getBoundingClientRect();
    const editor = currentTarget.getBoundingClientRect();
    const overlap = editor.bottom + 12 - bounds.bottom;
    if (overlap > 1) scroll.current?.scrollTo({ y: sheet.scrollTop + overlap, animated: true });
  }, []);

  // A native sheet expects its scroll view as the screen's own view, so the
  // header rides in the list as a sticky first item.
  return (
    <KeyboardAwareScrollView ref={scroll} showsVerticalScrollIndicator={false}
      // Room under a set being corrected for its Cancel and Save.
      bottomOffset={96}
      style={{ flex: 1, backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 40 }}
      stickyHeaderIndices={[0]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive">
      <View style={{ backgroundColor: c.ground, paddingBottom: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16 }}>
          <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            <BlancText variant="headline" numberOfLines={large ? undefined : 1} accessibilityRole="header">
              {movement?.name ?? 'Movement'}
            </BlancText>
            {movement ? (
              <BlancText variant="footnote" tone="graphite" numberOfLines={large ? undefined : 1}>
                {movementLine(movement)}
              </BlancText>
            ) : null}
          </View>
          <View style={{ width: 44 }} />
        </View>
      </View>

      {adaptive && session && movement && !edit ? <UpcomingSets session={session} movement={movement} /> : null}
      {session && movement ? (
        <MovementDetail
          initialEdit={edit}
          workoutId={session.workoutId}
          movement={movement}
          isCurrent={session.current?.movement.exerciseId === movement.exerciseId}
          inWorkout={live !== null}
          flexible={session.flexible}
          onEditorLayout={revealEditor}
        />
      ) : (
        <BlancText variant="secondary" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 24 }}>
          This movement is no longer in the workout.
        </BlancText>
      )}
    </KeyboardAwareScrollView>
  );
}

/** "Plan: 3 sets" or "Plan: 3–4 sets", for reference; the count can still change. */
function rangeLine(movement: Movement): string | null {
  const range = movement.range;
  // A movement added during the workout has no plan to quote.
  if (!range || movement.added) return null;
  return range.minSets === range.maxSets
    ? `Plan: ${range.maxSets} ${range.maxSets === 1 ? 'set' : 'sets'}`
    : `Plan: ${range.minSets}–${range.maxSets} sets`;
}

function MovementDetail({
  initialEdit,
  workoutId,
  movement,
  isCurrent,
  inWorkout,
  flexible,
  onEditorLayout,
}: {
  workoutId: string;
  movement: Movement;
  isCurrent: boolean;
  /** False once the movement has left the workout and the sheet is closing. */
  inWorkout: boolean;
  /** A flexible session: pair, unpair and remove movements. */
  flexible: boolean;
  onEditorLayout: (event: LayoutChangeEvent) => void;
  initialEdit?: string;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const screenReader = useScreenReader();
  const [editing, setEditing] = useState<string | null>(() => movement.sets.find((set) => set.id === initialEdit)?.id ?? null);
  const [changing, setChanging] = useState<'add' | 'remove' | null>(null);
  const [switching, setSwitching] = useState(false);
  const [editingPlan, setEditingPlan] = useState<'unlink' | 'remove' | null>(null);
  const note = useMovementNote(workoutId, movement.exerciseId, movement.note);
  // Setup, each rep and why, for a movement whose name the lines cover. Open while the movement is new.
  const how = howToFor(movement);
  const howFold = useHowToFold(workoutId, movement.exerciseId);
  // Last time's note for this movement, from the lookup Train made.
  const lastNote = usePreviousNotesStore((state) => (state.workoutId === workoutId ? state.notes[movement.exerciseId] : undefined));
  // The movement's best before this workout, read for Session complete's records.
  const bestBefore = usePriorRecordsStore((state) => (state.workoutId === workoutId ? state.records[movement.exerciseId]?.estMax : undefined));
  // Logged sets that beat the same set last time carry an up mark.
  const previous = usePreviousTargets(workoutId);
  const unsaved = useAppStore((state) => state.unsavedSets);
  const hasUnfinished = inWorkout && movement.sets.some((set) => !set.completed);
  // One set with an RPE keeps the column on every row, so the numbers line up.
  const rpeColumn = movement.sets.some((set) => set.completed && set.rpe);
  // After a switch back or a removal saves, the sheet closes only if it is
  // still on top: closed while it saved, the back would close the next screen.
  const navigation = useNavigation();
  const closeSheet = () => {
    if (navigation.isFocused()) router.back();
  };

  // Closing the sheet saves the note at once rather than after the pause.
  useEffect(() => () => saveNoteNow(workoutId, movement.exerciseId), [workoutId, movement.exerciseId]);

  const changeSets = async (change: 'add' | 'remove') => {
    if (changing) return;
    setChanging(change);
    const count = movement.sets.length + (change === 'add' ? 1 : -1);
    const offline = 'Check your connection and try again.';
    const problem = await changeSetCount(workoutId, movement.exerciseId, change)
      .then((changed) => (changed ? null : offline), (error: unknown) => errorMessage(error, offline));
    setChanging(null);
    if (!problem) {
      haptics.success();
      // VoiceOver read the count before the change saved.
      announce(`${count} ${count === 1 ? 'set' : 'sets'}`);
    } else {
      haptics.error();
      // An uneven superset may have saved the addition before a removal failed.
      Alert.alert(flexible ? 'Couldn’t finish changing sets' : change === 'add' ? 'Set not added' : 'Set not removed', problem);
    }
  };

  const runSwitchBack = async () => {
    const planned = movement.substitutesFor;
    if (!planned || switching) return;
    setSwitching(true);
    try {
      await switchBack(workoutId, movement.exerciseId, planned.exercise_id, isCurrent);
      haptics.success();
      closeSheet();
    } catch (error) {
      haptics.error();
      setSwitching(false);
      Alert.alert('Not switched back', errorMessage(error, 'Could not switch back. Try again.'));
    }
  };

  const runUnlink = async () => {
    if (editingPlan) return;
    setEditingPlan('unlink');
    try {
      await unlinkSuperset(workoutId, movement.exerciseId);
      haptics.success();
    } catch (error) {
      haptics.error();
      Alert.alert('Not unlinked', errorMessage(error, 'Could not unlink the superset. Try again.'));
    }
    // After the try, not in a finally: the React Compiler can't compile a
    // component holding try/finally, and nothing above throws.
    setEditingPlan(null);
  };

  const setCount = `${movement.sets.length} ${movement.sets.length === 1 ? 'set' : 'sets'}`;
  // "Plan: 3–4 sets" under the count. The logged sets show above; the plan's count is for reference.
  // In a flexible session the count itself is the plan. A second line
  // repeating the same number would follow every tap on the stepper.
  const countLine = flexible ? null : rangeLine(movement);
  const removable = inWorkout && (flexible || movement.added);

  const confirmRemove = () =>
    confirmRemoveMovement(workoutId, movement, {
      onStart: () => setEditingPlan('remove'),
      onRemoved: closeSheet,
      onFailed: () => setEditingPlan(null),
    });

  return (
    <>
      {how ? (
        <Section title="How to do it" fold={{ open: howFold.open, onToggle: howFold.toggle }} style={{ marginTop: 14 }}>
          {howFold.open ? (
            <Animated.View entering={FadeIn.duration(180)} style={{ marginHorizontal: space.gutter, gap: 10 }}>
              <HowLine label="Setup" text={how.setup} />
              <HowLine label="Each rep" text={how.rep} />
              <HowLine label="Why" text={how.why} quiet />
            </Animated.View>
          ) : null}
        </Section>
      ) : null}

      <Section title="Sets" style={how ? undefined : { marginTop: 14 }}>
        <Label>
          {/* Logged sets, to correct one; the count row below covers the rest. */}
          {movement.sets.map((set, index) => {
            // A failed save unlogs the set, but its numbers are kept: to save
            // again from here, or to go on correcting if it was being edited.
            const late = unsaved[set.id];
            const failed = late?.failed === true && !set.completed;
            const shown = failed ? { ...set, ...late } : set;
            return shown.completed || editing === set.id ? (
              <View key={set.id} onLayout={editing === set.id ? onEditorLayout : undefined}>
                {editing === set.id ? (
                  <SetEditor set={shown} number={index + 1} onClose={() => setEditing(null)} />
                ) : (
                  <LoggedSetRow
                    set={shown}
                    number={index + 1}
                    gain={gainOnLastTime(set, previous, movement.sets)}
                    rpeColumn={rpeColumn}
                    unsaved={failed ? 'failed' : late?.failed === false ? 'saving' : undefined}
                    disabled={editing !== null}
                    onPress={() => setEditing(set.id)}
                  />
                )}
                <Hairline />
              </View>
            ) : null;
          })}
          {/* With VoiceOver, one adjustable stop: swipe up or down for a set more or
              less. Voice Control, Switch Control and keyboards keep the − and + buttons. */}
          <View
            style={styles.row}
            {...(screenReader
              ? {
                  accessible: true,
                  accessibilityRole: 'adjustable' as const,
                  accessibilityLabel: 'Number of sets',
                  accessibilityValue: { text: speak([setCount, countLine].filter(Boolean).join(', ')) },
                  accessibilityState: changing ? { busy: true } : undefined,
                  accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
                  onAccessibilityAction: (event: AccessibilityActionEvent) => {
                    const name = event.nativeEvent.actionName;
                    if (name === 'increment' && movement.canAddSet) void changeSets('add');
                    if (name === 'decrement' && movement.canRemoveSet) void changeSets('remove');
                  },
                }
              : null)}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <RollingText variant="bodyStrong">{setCount}</RollingText>
              {countLine ? (
                <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 1} style={{ marginTop: 1 }}>
                  {countLine}
                </BlancText>
              ) : null}
            </View>
            <Stepper
              busy={changing !== null}
              canMinus={movement.canRemoveSet}
              canPlus={movement.canAddSet}
              minusLabel="Remove a set"
              plusLabel="Add a set"
              onMinus={() => void changeSets('remove')}
              onPlus={() => void changeSets('add')}
            />
          </View>
          {adaptive ? (
            <>
              <Hairline />
              <MovementRest exerciseId={movement.exerciseId} name={movement.name} />
            </>
          ) : null}
        </Label>
      </Section>

      <Section title="Note" accessory={<NoteStatus status={note.status} length={note.text.length} />}>
        <FieldArea style={{ marginHorizontal: space.gutter }}>
          <TextInput
            value={note.text}
            onChangeText={(text) => editNote(workoutId, movement.exerciseId, text)}
            onBlur={() => saveNoteNow(workoutId, movement.exerciseId)}
            placeholder="Add a note, like a seat setting or a cue"
            placeholderTextColor={c.graphite}
            multiline
            maxLength={NOTE_LIMIT}
            scrollEnabled={false}
            selectionColor={c.ink}
            accessibilityLabel={`Note for ${movement.name}`}
            style={[typeScale.fieldLines, { color: c.ink, minHeight: 66, padding: 0 }]}
          />
        </FieldArea>
        {note.status === 'failed' ? <FormNote alert>Not saved yet. It will try again.</FormNote> : null}
        {lastNote ? (
          <FormNote>
            Last note, {format(parseISO(lastNote.date), 'MMM d')}: {lastNote.note}
          </FormNote>
        ) : null}
      </Section>

      {/* Every past session of this movement, its records and its trend, on Train. The sheet closes first, so the page opens on top. */}
      <Label style={{ marginTop: space.section }}>
        <Row
          title="History"
          detail={bestBefore ? `Est. max ${formatWhole(bestBefore.value)} lb` : undefined}
          chevron
          onPress={() => {
            router.back();
            router.push({ pathname: '/train/exercise', params: { id: movement.exerciseId, name: movement.name } });
          }}
        />
      </Label>

      {hasUnfinished || removable ? (
        <Section title="This workout">
          <Label>
            {hasUnfinished && movement.substitutesFor ? (
              <>
                <Row
                  title={`Switch back to ${movement.substitutesFor.exercise_name ?? 'the planned movement'}`}
                  trailing={switching ? <ActivityIndicator /> : undefined}
                  onPress={switching ? undefined : () => void runSwitchBack()}
                />
                <Hairline />
              </>
            ) : null}
            {hasUnfinished ? (
              <>
                <Row
                  title="Swap"
                  chevron
                  onPress={() => router.push({ pathname: '/swap', params: { id: movement.exerciseId } })}
                />
                <Hairline />
              </>
            ) : null}
            {flexible ? (
              <>
                {movement.superset ? (
                  <Row
                    title="Unlink superset"
                    detail={`With ${movement.superset.partnerName}`}
                    trailing={editingPlan === 'unlink' ? <ActivityIndicator /> : undefined}
                    onPress={editingPlan ? undefined : () => void runUnlink()}
                  />
                ) : (
                  <Row
                    title="Add a superset"
                    detail="Alternate sets with another movement"
                    chevron
                    onPress={() => router.push({ pathname: '/swap', params: { id: movement.exerciseId, mode: 'superset' } })}
                  />
                )}
                <Hairline />
              </>
            ) : null}
            {/* Shows the change at once; the save follows, and says so if it fails. */}
            {/* With a set logged, skipping ends the movement early and keeps those sets. */}
            {hasUnfinished ? (
              <Row
                title={movement.skipped ? 'Bring back' : movement.done > 0 ? 'End early' : 'Skip'}
                accessibilityLabel={
                  movement.skipped
                    ? `Bring back ${movement.name}`
                    : movement.done > 0
                      ? `End ${movement.name} early for this workout, keeping ${movement.done} of ${movement.sets.length} sets`
                      : `Skip ${movement.name} for this workout`
                }
                onPress={() => {
                  void setSkipped(workoutId, movement, !movement.skipped);
                  // The row's words change under VoiceOver's focus.
                  announce(
                    movement.skipped
                      ? `${movement.name} brought back`
                      : movement.done > 0
                        ? `${movement.name} ended early for this workout`
                        : `${movement.name} skipped for this workout`,
                  );
                }}
              />
            ) : null}
            {removable ? (
              <>
                {hasUnfinished ? <Hairline /> : null}
                <Row
                  title="Remove from workout"
                  destructive
                  trailing={editingPlan === 'remove' ? <ActivityIndicator /> : undefined}
                  onPress={editingPlan ? undefined : confirmRemove}
                />
              </>
            ) : null}
          </Label>
          {!removable ? <FormNote>Your program stays the same.</FormNote> : null}
        </Section>
      ) : null}
    </>
  );
}

/** The rest after each set, changed in place. A rest under way after another movement is left alone. */
function MovementRest({ exerciseId, name }: { exerciseId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const prefs = useRestStore((state) => state.prefs);
  const length = restSecondsFor(exerciseId, prefs);
  return (
    <>
      <Row
        title="Rest"
        value={formatClock(length)}
        accessibilityLabel={`Rest after each set, ${spokenClock(length)}`}
        expanded={open}
        trailing={<Disclosure open={open} />}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <Animated.View entering={FadeIn.duration(150)} style={{ paddingLeft: space.labelPad, paddingRight: space.gutter, paddingBottom: 10 }}>
          <RestLengthTrack exerciseId={exerciseId} name={name} length={length} onChosen={() => setOpen(false)} />
        </Animated.View>
      ) : null}
    </>
  );
}

/**
 * One line of "How to do it": a small mono label beside its words. At the
 * accessibility text sizes the label sits over them. Read as one stop.
 */
function HowLine({ label, text, quiet }: { label: string; text: string; quiet?: boolean }) {
  const large = useLargeText();
  return (
    <View accessible accessibilityLabel={speak(`${label}. ${text}`)} style={large ? { gap: 2 } : { flexDirection: 'row', gap: 12 }}>
      <BlancText variant="meta" tone="graphite" style={large ? undefined : { width: 68, paddingTop: 3 }}>
        {label.toLowerCase()}
      </BlancText>
      <BlancText variant="secondary" tone={quiet ? 'graphite' : 'ink'} style={large ? undefined : { flex: 1 }}>
        {text}
      </BlancText>
    </View>
  );
}

/** Corrects a logged set, or saves one whose save failed. Saving never starts rest. */
function SetEditor({ set, number, onClose }: { set: WorkoutSet; number: number; onClose: () => void }) {
  const logSet = useAppStore((state) => state.logSet);
  const bodyweight = isBodyweight(set.exercise);
  const originalWeight = setWeightText(set.weight, bodyweight);
  const [weight, setWeight] = useState(originalWeight);
  const repsField = useRef<TextField>(null);
  const [reps, setReps] = useState(set.reps === null ? '' : String(set.reps));
  const [rpe, setRpe] = useState<number | null>(set.rpe);
  const effortScale = useEffortScaleStore((state) => state.scale);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { weight: weightValue, reps: repsValue, issue } = setNumbers(weight, reps, bodyweight);
  const ready = !issue && weightValue !== null && repsValue !== null;
  // Closing the sheet with a correction typed asks first; Save or Cancel closes the editor.
  const dirty =
    weight !== originalWeight || reps !== (set.reps === null ? '' : String(set.reps)) || rpe !== set.rpe;
  // While it saves, the workout already shows the new numbers, so nothing reads as changed.
  useLeaveGuard(dirty || saving, { title: 'Discard this correction?' }, { busy: saving });

  const save = async () => {
    if (!ready || saving) return;
    Keyboard.dismiss();
    setSaving(true);
    setFailed(false);
    const rpeValue = rpe ?? undefined;
    try {
      await logSet(set.id, weightValue, Math.round(repsValue), rpeValue);
      haptics.success();
      // The editor closes under VoiceOver's focus.
      announce(`Set ${number} saved`);
      onClose();
    } catch {
      haptics.error();
      setFailed(true);
      setSaving(false);
      announce('Not saved. Your numbers are kept; try again.');
    }
  };

  return (
    <View style={{ paddingHorizontal: 18, paddingTop: 14, paddingBottom: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <BlancText variant="bodyStrong">Set {number}</BlancText>
        <Chip {...effortChip(rpe, effortScale)} haptic={false} onPress={() => chooseRpe(setRpe)} />
      </View>

      {/* The fields name themselves and their units; "×" and the units are only drawn. */}
      <SetFigures
        weight={
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
            <FigureInput
              value={weight}
              fontSize={48}
              onChangeText={setWeight}
              keyboardType="decimal-pad"
              selectTextOnFocus
              maxLength={6}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => repsField.current?.focus()}
              accessibilityLabel={bodyweight ? `Set ${number} added weight in pounds, optional` : `Set ${number} weight in pounds`}
            />
            <BlancText variant="secondary" tone="graphite" accessibilityElementsHidden importantForAccessibility="no">
              {bodyweight ? 'lb added' : 'lb'}
            </BlancText>
          </View>
        }
        reps={
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
            <FigureInput
              ref={repsField}
              value={reps}
              fontSize={48}
              onChangeText={setReps}
              keyboardType="number-pad"
              selectTextOnFocus
              maxLength={4}
              accessibilityLabel={`Set ${number} reps`}
            />
            <BlancText variant="secondary" tone="graphite" accessibilityElementsHidden importantForAccessibility="no">
              reps
            </BlancText>
          </View>
        }
      />

      {issue || failed ? (
        <BlancText variant="footnote" tone="live" style={{ marginTop: 10 }}>
          {issue ?? 'Not saved. Your numbers are kept. Try again.'}
        </BlancText>
      ) : null}

      <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
        <View style={{ flex: 1 }}>
          <Capsule title="Cancel" variant="quiet" fill disabled={saving} onPress={onClose} />
        </View>
        <View style={{ flex: 1 }}>
          <Capsule title={failed ? 'Retry' : 'Save'} fill busy={saving} disabled={!ready} onPress={() => void save()} />
        </View>
      </View>
    </View>
  );
}

/**
 * A corrected set's weight × reps. At the accessibility text sizes they no
 * longer fit side by side, so "× reps" wraps under the weight when it must.
 */
function SetFigures({ weight, reps }: { weight: ReactNode; reps: ReactNode }) {
  // As the live card's figures: wraps from the larger standard sizes on.
  const large = useWindowDimensions().fontScale > 1;
  const times = (
    <BlancText variant="figure" size={24} tone="graphite" accessibilityElementsHidden importantForAccessibility="no" style={{ marginBottom: 8 }}>
      ×
    </BlancText>
  );
  return large ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 10, rowGap: 4, marginTop: 6 }}>
      {weight}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
        {times}
        {reps}
      </View>
    </View>
  ) : (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 6 }}>
      {weight}
      {times}
      {reps}
    </View>
  );
}

/** Keep transient save feedback beside the heading. A new row below the
 * field would move History on every pause in typing. */
function NoteStatus({ status, length }: { status: 'saving' | 'saved' | 'failed' | null; length: number }) {
  const text = status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : length >= 160 ? `${length} of ${NOTE_LIMIT}` : null;
  if (!text) return null;
  return <BlancText variant="footnote" tone="graphite">{text}</BlancText>;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 10,
    paddingLeft: 18,
    paddingRight: 16,
  },
});

function UpcomingSets({ session, movement }: { session: SessionModel; movement: Movement }) {
  const history = usePreviousHistory(session.workoutId);
  const starts = usePreviousStarts(session.workoutId);
  const scale = useEffortScaleStore((state) => state.scale);
  const targets = sessionTargets(session, history, starts);
  const first = movement.sets.find((set) => !set.completed);
  if (!first || movement.skipped) return null;
  const suggestion = setTargetFor(first, movement.sets, targets);
  if (!suggestion) return null;
  return (
    <View style={{ marginHorizontal: space.gutter, marginTop: 24, gap: 10 }}>
      <BlancText variant="headline">Upcoming sets</BlancText>
      {movement.sets.map((set, index) => {
        if (set.completed) return null;
        const target = setTargetFor(set, movement.sets, targets);
        if (!target) return null;
        return (
          <View key={set.id} style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
            <BlancText variant="secondary" tone="graphite">Set {index + 1}</BlancText>
            <BlancText variant="secondary">{formatSet(target.weight, target.reps)}</BlancText>
          </View>
        );
      })}
      <BlancText variant="secondary" tone="graphite">{targetLine(suggestion, { scale, lastSet: isLastSet(first, movement.sets) })}</BlancText>
    </View>
  );
}
