import { endOfDay, format, parseISO } from 'date-fns';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';

import { activityTimeValue, buildActivityInput, keepUntouchedTiming } from '@/lib/activitySessions';
import { ACTIVITY_TYPE_LABELS, ACTIVITY_TYPES, type ActivityType } from '@/types';
import { Capsule } from '~/components/Capsule';
import { FieldRow, FormNote, MenuRow, PickerRow, ToggleRow, type TextField } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline, Row } from '~/components/Row';
import { SheetHeader } from '~/components/SheetHeader';
import { announce, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { haptics } from '~/lib/haptics';
import { confirmDeleteActivity, saveActivity, useHistoryStore } from '~/lib/history';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { space, useBlanc } from '~/theme/blanc';

const NOTES_LIMIT = 280;

/** The day History chose, or today: a future day starts on today, where the date picker ends. */
function startDay(day: string | undefined, today: string): string {
  return day && day < today ? day : today;
}

/** Adds or edits an activity: type, name, day, start, length and notes, with the shared src/lib/activitySessions rules. */
export default function ActivitySheet() {
  const c = useBlanc();
  const large = useLargeText();
  // The date picker ends on today, moving on at midnight while the sheet is open.
  const currentDay = useCurrentDayKey();
  const latestDay = endOfDay(parseISO(currentDay));
  const params = useLocalSearchParams<{ id?: string; day?: string }>();
  const stored = useHistoryStore((state) => state.activities.find((activity) => activity.id === params.id) ?? null);
  // A delete takes the activity off History at once; the sheet keeps it
  // while the delete runs.
  const [kept, setKept] = useState(stored);
  if (stored && stored !== kept) setKept(stored);
  const editing = params.id ? (stored ?? kept) : null;
  // Save and Retry in this sheet refer to the same new activity.
  const [newId] = useState(() => params.id ? undefined : crypto.randomUUID());
  const [initial] = useState(() => ({
    type: editing?.activity_type ?? 'bike_ride',
    customType: editing?.custom_type ?? '',
    title: editing?.title ?? '',
    date: editing?.date ?? startDay(params.day, currentDay),
    start: editing?.started_at ? new Date(editing.started_at).getTime() : null,
    minutes: editing?.duration_seconds ? String(Math.round(editing.duration_seconds / 60)) : '',
    notes: editing?.notes ?? '',
  }));
  const [type, setType] = useState<ActivityType>(initial.type);
  const titleField = useRef<TextField>(null);
  const [customType, setCustomType] = useState(initial.customType);
  const [title, setTitle] = useState(initial.title);
  const [date, setDate] = useState(() => parseISO(initial.date));
  const [start, setStart] = useState<Date | null>(() => (initial.start === null ? null : new Date(initial.start)));
  const [minutes, setMinutes] = useState(initial.minutes);
  const [typingDuration, setTypingDuration] = useState(false);
  // The shared save caps at a day. Give the person a chance to correct a
  // pasted value or typo before it becomes a different length in History.
  const invalidDuration = minutes !== initial.minutes && minutes !== '' &&
    (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 24 * 60);
  const [notes, setNotes] = useState(initial.notes);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [failed, setFailed] = useState(false);

  // Changes hold the sheet: closing asks before they go.
  const dirty =
    type !== initial.type ||
    customType !== initial.customType ||
    title !== initial.title ||
    format(date, 'yyyy-MM-dd') !== initial.date ||
    (start?.getTime() ?? null) !== initial.start ||
    minutes !== initial.minutes ||
    notes !== initial.notes;
  const leave = useLeaveGuard(dirty, { title: editing ? 'Discard your changes?' : 'Discard this activity?' }, { busy: busy !== null });

  const save = async () => {
    if (busy || invalidDuration) return;
    setBusy('save');
    setFailed(false);
    const built = buildActivityInput(
      { activityType: type, customType, title, date, startTime: start ? activityTimeValue(start.toISOString()) : '', durationMinutes: minutes, notes },
      editing,
    );
    // The form shows minutes and HH:mm; untouched times keep their seconds.
    const input = editing
      ? keepUntouchedTiming(built, editing, {
          start: format(date, 'yyyy-MM-dd') === initial.date && (start?.getTime() ?? null) === initial.start,
          duration: minutes === initial.minutes,
        })
      : built;
    const saved = await saveActivity(editing, input, newId).catch(() => false);
    if (saved) {
      haptics.success();
      announce(editing ? 'Activity saved' : 'Activity added');
      leave();
    } else {
      haptics.error();
      setFailed(true);
      setBusy(null);
    }
  };

  // The same question as History's swipe; the haptics and a failure's alert come with it.
  const remove = () => {
    if (!editing || busy) return;
    void confirmDeleteActivity(editing, {
      onConfirmed: () => setBusy('delete'),
      onDeleted: () => {
        announce('Activity deleted');
        leave();
      },
    }).then((deleted) => {
      if (!deleted) setBusy(null);
    });
  };

  return (
    <KeyboardAwareScrollView showsVerticalScrollIndicator={false}
      // Leave Save above the keyboard when editing the last two fields.
      // Duration also has the notes row below it.
      bottomOffset={large ? 24 : typingDuration ? 194 : 106}
      style={{ flex: 1, backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 40 }}
      stickyHeaderIndices={[0]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive">
      <View style={{ backgroundColor: c.ground, paddingBottom: 6 }}>
        <SheetHeader title={editing ? 'Edit activity' : 'Add activity'} />
      </View>

      <Label style={{ marginTop: 16 }}>
        <MenuRow
          label="Activity"
          value={type}
          options={ACTIVITY_TYPES.map((value) => ({ value, label: ACTIVITY_TYPE_LABELS[value] }))}
          onChange={(value) => setType(value as ActivityType)}
        />
        {type === 'other' ? (
          <>
            <Hairline />
            <FieldRow
              label="Name"
              wide
              grows
              value={customType}
              onChangeText={setCustomType}
              autoCorrect={false}
              placeholder="Yoga, climbing…"
              maxLength={40}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => titleField.current?.focus()}
            />
          </>
        ) : null}
        <Hairline />
        <FieldRow ref={titleField} label="Title" wide grows value={title} onChangeText={setTitle} placeholder="Optional" />
      </Label>

      <Label style={{ marginTop: 18 }}>
        <PickerRow label="Date" mode="date" value={date} max={latestDay} onChange={setDate} />
        <Hairline />
        {/* Off leaves the start out; on brings back the saved start, else now. */}
        <ToggleRow label="Start time" value={start !== null} onChange={(on) => setStart(on ? new Date(initial.start ?? Date.now()) : null)} />
        {start ? (
          <>
            <Hairline />
            <PickerRow label="Start" mode="time" value={start} onChange={setStart} />
          </>
        ) : null}
        <Hairline />
        <FieldRow
          label="Duration"
          accessibilityLabel="Duration in minutes, optional"
          selectTextOnFocus
          unit={minutes ? 'min' : undefined}
          value={minutes}
          onFocus={() => setTypingDuration(true)}
          onBlur={() => setTypingDuration(false)}
          invalid={invalidDuration}
          onChangeText={setMinutes}
          keyboardType="number-pad"
          placeholder="Minutes"
          maxLength={8}
        />
      </Label>
      {invalidDuration ? <FormNote alert>Enter 1 to 1,440 whole minutes, or leave it blank.</FormNote> : null}

      <Label style={{ marginTop: 18 }}>
        <FieldNotes value={notes} onChange={setNotes} />
      </Label>

      {failed ? <FormNote alert>Not saved. Check your connection and try again.</FormNote> : null}

      <View style={{ marginHorizontal: space.inset, marginTop: 24 }}>
        {/* An edit saves once something changed; a new activity can save as it opened. */}
        <Capsule title="Save" size="large" fill busy={busy === 'save'} disabled={busy === 'delete' || invalidDuration || (Boolean(editing) && !dirty)} onPress={() => void save()} />
      </View>

      {editing ? (
        <Label style={{ marginTop: space.section }}>
          <Row title="Delete activity" destructive disabled={busy !== null} onPress={remove} />
        </Label>
      ) : null}
      <View style={{ height: space.section }} />
    </KeyboardAwareScrollView>
  );
}

function FieldNotes({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  // Wraps and grows from the label's line, as the program editor's names do, and keeps its line breaks.
  return <FieldRow label="Notes" wide grows paragraphs value={value} onChangeText={onChange} placeholder="Optional" maxLength={NOTES_LIMIT} />;
}
