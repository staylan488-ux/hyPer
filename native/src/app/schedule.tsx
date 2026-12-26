import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { addDays, format, parseISO } from 'date-fns';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';

import { buildFixedWeekdays, buildPlanSchedule, createScheduleResolver, orderTrainingWeekdays, savePlanSchedule, type PlanMode, type PlanSchedule } from '@/lib/planSchedule';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { Split } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { ChoiceRow, FormNote, PickerRow } from '~/components/Form';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { Section } from '~/components/Section';
import { SheetHeader } from '~/components/SheetHeader';
import { announce } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { useScheduleRevision, useTodayPlan, type TodayPlan } from '~/lib/today';
import { space, useBlanc } from '~/theme/blanc';

type StartChoice = 'today' | 'tomorrow' | 'pick';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The days in the order every week in the app is drawn (Monday first, as the training week runs); values stay JavaScript's 0 = Sunday. */
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
const ymd = (date: Date) => format(date, 'yyyy-MM-dd');
/** Day 1 for the choice, by the clock as this runs. */
const startDateFor = (choice: StartChoice, picked: Date) =>
  choice === 'today' ? ymd(new Date()) : choice === 'tomorrow' ? ymd(addDays(new Date(), 1)) : ymd(picked);

/**
 * When Day 1 is and how sessions follow: on the weekdays picked, the same each
 * week (the others are rest days), or each session after the last whatever the day. Saved on this device at once,
 * then to the account.
 */
export default function ScheduleSheet() {
  const split = useAppStore((state) => state.activeSplit);
  const userId = useAuthStore((state) => state.user?.id);
  const plan = useTodayPlan();
  if (!split || split.user_id !== userId) return null;
  return <ScheduleForProgram key={split.id} split={split} plan={plan} />;
}

function ScheduleForProgram({ split, plan }: { split: Split; plan: TodayPlan }) {
  const c = useBlanc();
  const read = plan.scheduleRead?.splitId === split.id ? plan.scheduleRead : null;
  // The form takes its initial values once. Wait for this program's read,
  // then keep edits on screen through later background refreshes.
  const ready = Boolean(read && (read.ok || plan.schedule?.splitId === split.id));
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (ready) setOpened(true); }, [ready]);
  if (ready || opened) return <ScheduleEditor split={split} plan={plan} />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.ground }}>
      <SheetHeader title="Schedule" subtitle={split.name} />
      {read ? (
        <>
          <FormNote alert>Your schedule didn’t load. Check your connection and try again.</FormNote>
          <Capsule title="Try again" size="large" fill onPress={plan.refresh} style={{ marginHorizontal: space.inset, marginTop: space.section }} />
        </>
      ) : (
        <ActivityIndicator style={{ marginTop: 48 }} accessibilityLabel="Loading your schedule" />
      )}
    </ScrollView>
  );
}

function ScheduleEditor({ split, plan }: { split: Split; plan: TodayPlan }) {
  const c = useBlanc();
  const userId = useAuthStore((state) => state.user?.id);
  const bump = useScheduleRevision((state) => state.bump);
  const dayCount = split.days.length;
  const [saved] = useState(plan.schedule);
  const [phoneCopy] = useState(plan.scheduleRead?.ok ? null : saved);
  const changedElsewhere = saved?.splitId !== plan.schedule?.splitId || saved?.updatedAt !== plan.schedule?.updatedAt;
  // A plan shown from the phone's copy never picks what Save writes.
  const upNext = plan.seeded ? undefined : plan.upNext;

  // An existing schedule opens as saved; a new one starts today on the
  // usual days for the program's length (Mon, Wed, Fri for three).
  const [choice, setChoice] = useState<StartChoice>(saved ? 'pick' : 'today');
  const [picked, setPicked] = useState(() => (saved ? parseISO(`${saved.startDate}T00:00:00`) : new Date()));
  const [mode, setMode] = useState<PlanMode>(saved?.mode ?? 'fixed');
  const savedWeekdays = saved?.mode === 'fixed' && saved.weekdays.length > 0 ? saved.weekdays : null;
  // Monday-first, as the circles are drawn; the saved first day keeps the program's first day.
  const [weekdays, setWeekdays] = useState(
    () => orderTrainingWeekdays(savedWeekdays ?? buildFixedWeekdays(1, split.days_per_week)),
  );
  // In order: the session up next is checked (the saved day can be behind the
  // sessions done since), the saved day when there is no plan to go by.
  const savedFlexIndex = saved?.flexAnchorIndex ?? saved?.anchorDay ?? 0;
  const upNextIndex = upNext ? split.days.findIndex((day) => day.id === upNext.id) : -1;
  const defaultFlexIndex =
    upNextIndex >= 0 ? upNextIndex : dayCount > 0 ? ((savedFlexIndex % dayCount) + dayCount) % dayCount : 0;
  const [pickedFlexIndex, setFlexDayIndex] = useState<number | null>(null);
  const flexDayIndex = pickedFlexIndex ?? defaultFlexIndex;
  // Until the plan loads, nothing is checked and Save waits.
  const flexWaiting = mode === 'flex' && pickedFlexIndex === null && upNext === undefined;

  const startDate = startDateFor(choice, picked);
  const noTrainingDays = mode === 'fixed' && weekdays.length === 0;

  // Closing with changes asks first; Save closes once, after the guard steps aside.
  const [opened] = useState(() => ({ choice, startDate, mode, weekdays: weekdays.join() }));
  const changed =
    choice !== opened.choice ||
    startDate !== opened.startDate ||
    mode !== opened.mode ||
    (mode === 'fixed' && weekdays.join() !== opened.weekdays) ||
    flexDayIndex !== defaultFlexIndex;
  const submitted = useRef(false);
  const leave = useLeaveGuard(changed, { title: 'Discard schedule changes?' });

  const scheduleFor = (date: string) => buildPlanSchedule(split, {
    startDate: date, mode, weekdays, firstWeekday: savedWeekdays?.[0], flexDayIndex,
  });
  // Re-saving identical weekdays would move the edit timestamp past the
  // workouts that currently determine where the rotation picks up.
  const unchangedWeek = (draft: PlanSchedule) =>
    draft.mode === 'fixed' && saved?.mode === 'fixed' && saved.startDate === draft.startDate && saved.weekdays.join() === draft.weekdays.join();
  const preview = mode === 'fixed' && !noTrainingDays && !plan.seeded && plan.hero.kind !== 'loading'
    ? scheduleFor(startDate)
    : null;
  const upcoming = preview ? previewSessions(split, preview, plan, unchangedWeek(preview)) : [];

  const save = () => {
    if (!userId || submitted.current || flexWaiting || noTrainingDays || changedElsewhere) return;
    submitted.current = true;
    // Read again here: the one above is kept with the choice, so a sheet left
    // open past midnight would start the plan on yesterday.
    const next = scheduleFor(startDateFor(choice, picked));
    if (!unchangedWeek(next)) {
      if (phoneCopy) savePlanSchedule(userId, next, phoneCopy);
      else savePlanSchedule(userId, next);
      bump();
    }
    haptics.success();
    announce(phoneCopy ? 'Schedule saved on this phone' : 'Schedule saved');
    leave();
  };

  const select = <T,>(setter: (value: T) => void) => (value: T) => {
    haptics.select();
    setter(value);
  };

  /** A tap turns a day into a training day or back into a rest day. */
  const toggle = (weekday: number) => {
    haptics.select();
    setWeekdays((current) => orderTrainingWeekdays(
      current.includes(weekday) ? current.filter((day) => day !== weekday) : [...current, weekday],
    ));
  };

  return (
    <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1, backgroundColor: c.ground }} contentContainerStyle={{ paddingBottom: 40 }}>
      <SheetHeader title="Schedule" subtitle={split.name} />

      {changedElsewhere ? (
        <FormNote alert>Your schedule changed. Reopen Schedule to edit the latest version.</FormNote>
      ) : phoneCopy ? (
        <FormNote>Editing the copy on this phone. When you reconnect, a newer schedule in your account takes priority.</FormNote>
      ) : null}

      <Section title="Start date" style={{ marginTop: 18 }}>
        <Host ignoreSafeArea="all" matchContents={{ vertical: true }} style={{ marginHorizontal: space.inset }}>
          <Picker selection={choice} onSelectionChange={select(setChoice)} modifiers={[pickerStyle('segmented')]}>
            <SwiftText modifiers={[tag('today')]}>Today</SwiftText>
            <SwiftText modifiers={[tag('tomorrow')]}>Tomorrow</SwiftText>
            <SwiftText modifiers={[tag('pick')]}>Pick a date</SwiftText>
          </Picker>
        </Host>
        {choice === 'pick' ? (
          <Label style={{ marginTop: 10 }}>
            <PickerRow label="Starts" mode="date" value={picked} onChange={setPicked} />
          </Label>
        ) : null}
      </Section>

      <Section title="Sessions follow">
        <Host ignoreSafeArea="all" matchContents={{ vertical: true }} style={{ marginHorizontal: space.inset }}>
          <Picker selection={mode} onSelectionChange={select(setMode)} modifiers={[pickerStyle('segmented')]}>
            <SwiftText modifiers={[tag('fixed')]}>Set weekdays</SwiftText>
            <SwiftText modifiers={[tag('flex')]}>In order</SwiftText>
          </Picker>
        </Host>

        {mode === 'fixed' ? (
          <>
            {/* The week, Monday first: training days in ink, rest days bare. A tap switches one day. */}
            <View style={{ flexDirection: 'row', gap: 6, marginHorizontal: space.inset, marginTop: 14 }}>
              {MONDAY_FIRST.map((weekday) => {
                const training = weekdays.includes(weekday);
                return (
                  <Pressable
                    key={WEEKDAYS[weekday]}
                    accessibilityRole="button"
                    accessibilityLabel={`${WEEKDAY_NAMES[weekday]}, ${training ? 'training day' : 'rest day'}`}
                    accessibilityHint={training ? 'Makes it a rest day' : 'Makes it a training day'}
                    accessibilityState={{ selected: training }}
                    onPress={() => toggle(weekday)}
                    style={({ pressed }) => ({
                      flex: 1,
                      height: 44,
                      borderRadius: 22,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: training ? c.capsule : pressed ? c.pressed : 'transparent',
                      opacity: training && pressed ? 0.8 : 1,
                    })}>
                    {/* Seven 44-point circles share the width; the letter grows no further than they hold. */}
                    <BlancText variant="secondary" weight="600" tone={training ? 'onCapsule' : 'graphite'} maxFontSizeMultiplier={2}>
                      {LETTERS[weekday]}
                    </BlancText>
                  </Pressable>
                );
              })}
            </View>
            <FormNote>{weekdaysNote(weekdays.length, dayCount)}</FormNote>
          </>
        ) : (
          <>
            <Label style={{ marginTop: 14 }}>
              {split.days.map((day, index) => (
                <View key={day.id}>
                  {index > 0 ? <Hairline /> : null}
                  {/* Until the plan loads, nothing is checked. */}
                  <ChoiceRow title={day.day_name} checked={index === flexDayIndex && !flexWaiting} onPress={() => setFlexDayIndex(index)} />
                </View>
              ))}
            </Label>
            <FormNote>The checked day is up next. Each session follows the last, whatever the day.</FormNote>
          </>
        )}
      </Section>

      {upcoming.length > 0 ? (
        <Section title="Next sessions">
          <View style={{ paddingHorizontal: space.gutter }}>
            {upcoming.map(({ date, name }) => (
              <View key={date} style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, paddingVertical: 7 }}>
                <BlancText variant="body" style={{ flex: 1 }}>{name}</BlancText>
                <BlancText variant="secondary" tone="graphite">{date}</BlancText>
              </View>
            ))}
          </View>
        </Section>
      ) : null}

      <Capsule title="Save" size="large" fill disabled={flexWaiting || noTrainingDays || changedElsewhere} onPress={save} style={{ marginHorizontal: space.inset, marginTop: space.section }} />
    </ScrollView>
  );
}

/** One rotation, using Today's rules. An explicit change starts a fresh rotation. */
function previewSessions(split: Split, draft: PlanSchedule, plan: TodayPlan, unchanged: boolean) {
  if (unchanged && !plan.aheadKnown) return [];
  const resolve = createScheduleResolver(
    split.days, unchanged && plan.schedule ? plan.schedule : draft, 0,
    unchanged ? plan.scheduleWorkouts : [], plan.adaptiveSchedulingEnabled,
  );
  const earliest = addDays(new Date(), plan.hero.kind === 'done' || plan.hero.kind === 'resume' ? 1 : 0);
  const first = ymd(earliest) < draft.startDate ? parseISO(draft.startDate) : earliest;
  const sessions = [];
  // Even a single training day a week gives one session every seven days.
  const count = Math.min(split.days.length, 7);
  for (let offset = 0; offset < count * 7 && sessions.length < count; offset++) {
    const date = addDays(first, offset);
    const day = resolve(date);
    if (day) sessions.push({ name: day.day_name, date: format(date, 'EEE, MMM d') });
  }
  return sessions;
}

/** Under the week: what a tap does, and how the program's days fit the days picked. */
function weekdaysNote(trainingDays: number, programDays: number): string {
  if (trainingDays === 0) return 'Pick at least one training day to save.';
  const tap = 'Tap to choose training days.';
  if (programDays === 0 || trainingDays === programDays) return `${tap} Program days follow in order, the same each week.`;
  if (programDays === 1) return `${tap} The same workout repeats on each day you pick.`;
  const sessions = `${trainingDays} ${trainingDays === 1 ? 'session' : 'sessions'}`;
  return `${tap} Your ${programDays} workouts rotate through ${sessions} a week.`;
}
