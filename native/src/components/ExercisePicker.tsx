import { presentChoices } from '~/lib/choices';
import { router } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { memo, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  SectionList,
  TextInput,
  View,
  type SectionListData,
  type SectionListRenderItemInfo,
} from 'react-native';

import { useRetryWhenBack } from '@/hooks/useRetryWhenBack';
import { customExercise, isPendingExerciseId, normalizeExerciseName } from '@/lib/customExercises';
import { getExerciseLibrary, onExerciseLibraryEdit, peekExerciseLibrary } from '@/lib/exerciseLibrary';
import { exerciseName } from '@/lib/exerciseNames';
import { offeredInPicker, pickerDuplicates, pickerList, pickerMuscles, trainsDirectly } from '@/lib/exerciseSearch';
import { creditChange, muscleLabel } from '@/lib/muscleVolume';
import { suggestSwaps, swapNoteLine, type SwapMatch } from '@/lib/swapSuggestions';
import { MUSCLE_GROUP_LABELS, type Exercise, type MuscleGroup } from '@/types';
import { announce, useAnnounce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { editOwnExercise, hideOwnExercise, isOwnExercise } from '~/lib/ownExercises';
import { speak } from '~/lib/spoken';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { Chip } from './Chip';
import type { TextField } from './Form';
import { GlassButton } from './GlassButton';
import { HoldMenu, hasHoldMenu, menuAccessibility, showActionSheet, type MenuAction } from './HoldMenu';
import { Label } from './Label';
import { Hairline } from './Row';

const MUSCLES = Object.keys(MUSCLE_GROUP_LABELS) as MuscleGroup[];
// The library rarely changes: cached rows show at once, refreshed at most this often.
const LIBRARY_MAX_AGE_MS = 5 * 60_000;
const NO_MATCHES: SwapMatch[] = [];
const NO_EXTRAS: Exercise[] = [];

/** A row that leads the list, with the line that says why. */
export type LeadRow = { exercise: Exercise; line: string };
const NO_LEAD: LeadRow[] = [];

type PickerItem =
  | { kind: 'match'; key: string; match: LeadRow }
  | { kind: 'create'; key: 'create'; typed: string }
  | { kind: 'exercise'; key: string; exercise: Exercise }
  | { kind: 'show-skills'; key: 'show-skills' };

type PickerSection = {
  key: string;
  title?: string;
  titleTop?: number;
  topGap?: number;
  footer?: string | null;
  data: PickerItem[];
};

const itemKey = (item: PickerItem) => item.key;

type PickerProps = {
  title: string;
  subtitle?: string | null;
  initialMuscle?: MuscleGroup;
  /**
   * The movement being swapped out. The picker then opens on its closest
   * matches (src/lib/swapSuggestions.ts), ahead of the usual list.
   */
  replacing?: Pick<Exercise, 'id' | 'name' | 'equipment' | 'category' | 'muscle_group'> | null;
  /**
   * Rows that lead the list under their own heading when nothing is being
   * swapped out (Add opens on what fits, src/lib/addSuggestions.ts): `pick`
   * chooses them from the movements on offer. Keep the object the same
   * between renders.
   */
  lead?: { title: string; pick: (offered: Exercise[]) => LeadRow[] } | null;
  /** Exercise ids never offered (already in the workout or day). */
  exclude: ReadonlySet<string>;
  /** Rows the library does not have yet (custom exercises), offered first. */
  extras?: Exercise[];
  /** Ticked rows in a several-at-once picker; tapping a row calls onPick either way. */
  selected?: ReadonlySet<string>;
  /** The row being saved, with a spinner; the others dim. */
  busyId?: string | null;
  onPick: (exercise: Exercise) => void;
  /** A button in the top-right corner, such as "Add 3" for a several-at-once pick. */
  action?: { title: string; accessibilityLabel: string; onPress: () => void } | null;
  /** A choice that applies to the pick, in its own label above the list (it scrolls away with it). */
  accessory?: ReactNode;
};

/**
 * The one exercise picker: search, muscle chips, everyday gym movements
 * first and bodyweight skills on request. A swap leads with the closest
 * matches for the movement it replaces, and an add with what fits, until a
 * search or another muscle asks for something else. A hold on one of the
 * person's own offers to edit or hide it.
 */
export function ExercisePicker({ title, subtitle, initialMuscle, replacing = null, lead = null, exclude, extras = NO_EXTRAS, selected, busyId = null, onPick, action, accessory }: PickerProps) {
  const c = useBlanc();
  const large = useLargeText();
  const [library, setLibrary] = useState<Exercise[] | null>(() => peekExerciseLibrary());
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const searchField = useRef<TextField>(null);
  const [chosenMuscle, setMuscle] = useState<MuscleGroup | 'all' | null>(null);
  const [showSkills, setShowSkills] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const hadCache = peekExerciseLibrary() !== null;
    getExerciseLibrary({ maxAgeMs: hadCache ? LIBRARY_MAX_AGE_MS : Infinity })
      .then((rows) => {
        // An edit saved while this was read is only in the kept copy.
        if (!cancelled && (rows.length > 0 || !hadCache)) setLibrary(peekExerciseLibrary() ?? rows);
      })
      .catch(() => {
        if (!cancelled && !hadCache) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // One of the person's own, edited or hidden from its row here.
  useEffect(() => onExerciseLibraryEdit(() => setLibrary(peekExerciseLibrary())), []);

  const retry = () => {
    setLoadFailed(false);
    setAttempt((value) => value + 1);
  };
  useRetryWhenBack(loadFailed, retry);

  const searching = search.trim().length > 0;
  // A suggested starting muscle helps browsing. A typed name can be for
  // any muscle, especially the other half of a superset. Keep explicit taps.
  const muscle = chosenMuscle ?? (searching ? 'all' : initialMuscle ?? 'all');
  const duplicates = useMemo(() => pickerDuplicates(library ?? []), [library]);
  const rows = useMemo(() => {
    const sorted = [...(library ?? [])].sort((a, b) => exerciseName(a).localeCompare(exerciseName(b)));
    const seen = new Set<string>();
    return [...extras, ...sorted].filter((exercise) => {
      if (seen.has(exercise.id)) return false;
      seen.add(exercise.id);
      return true;
    });
  }, [extras, library]);
  const candidates = useMemo(
    () => rows.filter((exercise) => !exclude.has(exercise.id) && offeredInPicker(exercise, '', duplicates.has(exercise.id))),
    [rows, exclude, duplicates],
  );
  // A swap's closest matches come from the whole library, whatever muscle is chosen.
  const swap = useMemo(
    () => (replacing ? suggestSwaps(replacing, candidates) : null),
    [replacing, candidates],
  );
  // They lead the picker as it opens; a search or another muscle is a request for the plain list.
  const swapMatches = swap && !searching && muscle === (initialMuscle ?? 'all') ? swap.matches : NO_MATCHES;
  // What fits leads an add the same way, on the whole list only.
  const fits = useMemo(
    () => (lead && library ? lead.pick(candidates) : NO_LEAD),
    [lead, library, candidates],
  );
  const matches: readonly LeadRow[] = swapMatches.length > 0 ? swapMatches : !replacing && !searching && muscle === 'all' ? fits : NO_LEAD;
  const leadTitle = swapMatches.length > 0 || !lead ? 'Closest matches' : lead.title;
  const { gym, alsoWorks, skills, corrected } = useMemo(
    () => pickerList(rows, { query: search, muscle, duplicates, exclude, ticked: selected }),
    [rows, duplicates, exclude, selected, muscle, search],
  );
  // A chip for each muscle the library has a movement for (and the one in
  // use): a muscle with nothing filed under it would open an empty list.
  const muscles = useMemo(() => {
    if (library === null) return MUSCLES;
    const filed = new Set<string>();
    for (const exercise of rows) {
      if (!offeredInPicker(exercise, '', duplicates.has(exercise.id))) continue;
      for (const group of pickerMuscles(exercise)) filed.add(group);
    }
    return MUSCLES.filter((group) => group === muscle || filed.has(group));
  }, [library, rows, duplicates, muscle]);
  // Everyday gym movements first; bodyweight skills on request, or whenever a search finds them.
  const skillsOpen = showSkills || searching || gym.length + alsoWorks.length === 0;

  // A match is listed once: under Closest matches, not again below them.
  const { rest, helpers } = useMemo(() => {
    if (matches.length === 0) return { rest: gym, helpers: alsoWorks };
    const matched = new Set(matches.map((match) => match.exercise.id));
    const unmatched = (exercise: Exercise) => !matched.has(exercise.id);
    return { rest: gym.filter(unmatched), helpers: alsoWorks.filter(unmatched) };
  }, [gym, alsoWorks, matches]);
  // A muscle chosen changes the list below the chips without a word: say
  // how many it shows. None is the empty line's to say.
  const shown = matches.length + rest.length + helpers.length + (skillsOpen ? skills.length : 0);
  const announcedMuscle = useRef(muscle);
  const onMuscleChange = useEffectEvent(() => {
    if (library !== null && shown > 0) announce(`${shown} ${shown === 1 ? 'movement' : 'movements'}`);
  });
  useEffect(() => {
    if (announcedMuscle.current === muscle) return;
    announcedMuscle.current = muscle;
    onMuscleChange();
  }, [muscle]);

  // "Create …" only when nothing in the library (or this edit) has that name.
  // The names are worked out once per library, not on every keystroke.
  const takenNames = useMemo(
    () => (library !== null
      ? new Set(rows.flatMap((exercise) => [normalizeExerciseName(exercise.name), normalizeExerciseName(exerciseName(exercise))]))
      : null),
    [rows, library],
  );
  const typed = query.trim().replace(/\s+/g, ' ').slice(0, 80).trimEnd();
  const canCreate = query === search && typed.length > 0 && takenNames !== null && !takenNames.has(normalizeExerciseName(typed));
  const empty = library !== null && matches.length === 0 && rest.length === 0 && helpers.length === 0 && skills.length === 0 && !canCreate;
  const emptyLine = searching ? 'Nothing matches.' : 'No other movements for this muscle.';
  // Silent while a pick saves or the sheet closes: the picked exercise leaves
  // the list then, which can empty it.
  useAnnounce(busyId !== null ? null : loadFailed && library === null ? 'Couldn’t load movements.' : empty ? emptyLine : null);

  // Put right only when nothing matches as typed, and said so: the words in the field stay as they are.
  const correctedLine = corrected ? `Showing results for “${corrected}”` : null;
  useAnnounce(correctedLine);

  const create = () => {
    if (!library) return;
    const options = MUSCLES.map((group) => MUSCLE_GROUP_LABELS[group]);
    presentChoices(
      { title: `Main muscle for “${typed}”`, options: [...options, 'Cancel'], cancelButtonIndex: options.length },
      (index) => {
        if (index >= options.length) return;
        haptics.select();
        onPick(customExercise(typed, MUSCLES[index], library));
        setQuery('');
      },
    );
  };

  const swapFooter = swap?.note ? swapNoteLine(swap.note) : null;

  const sections = useMemo<PickerSection[]>(() => {
    const next: PickerSection[] = [];
    if (matches.length > 0) {
      next.push({
        key: 'matches',
        title: leadTitle,
        titleTop: 8,
        footer: swapFooter,
        data: matches.map((match) => ({ kind: 'match', key: `match:${match.exercise.id}`, match })),
      });
    }
    // Bodyweight skills stay one tap away, at the foot of the gym movements.
    const showSkillsRow: PickerItem[] = skills.length > 0 && !skillsOpen ? [{ kind: 'show-skills', key: 'show-skills' }] : [];
    const named = muscle === 'all' ? null : muscleLabel(muscle);
    if (rest.length > 0 || (helpers.length === 0 && showSkillsRow.length > 0)) {
      next.push({
        key: 'main',
        // With a muscle chosen, what it is for and what only helps it are named apart.
        title: rest.length === 0 ? undefined : matches.length > 0 ? 'More movements' : helpers.length > 0 && named ? named : undefined,
        titleTop: matches.length > 0 ? 22 : 8,
        // Under "More movements" the list follows its heading; with nothing more to list, the skills row stands clear of the note.
        topGap: matches.length === 0 ? 4 : rest.length > 0 ? 0 : 14,
        data: [
          ...rest.map((exercise): PickerItem => ({ kind: 'exercise', key: `rest:${exercise.id}`, exercise })),
          ...(helpers.length === 0 ? showSkillsRow : []),
        ],
      });
    }
    if (helpers.length > 0 && named) {
      next.push({
        key: 'helpers',
        title: `Also works ${named.toLowerCase()}`,
        titleTop: next.length > 0 ? 22 : 8,
        data: [
          ...helpers.map((exercise): PickerItem => ({ kind: 'exercise', key: `helper:${exercise.id}`, exercise })),
          ...showSkillsRow,
        ],
      });
    }
    if (skills.length > 0 && skillsOpen) {
      next.push({
        key: 'skills',
        title: 'Bodyweight skills',
        titleTop: 18,
        data: skills.map((exercise) => ({ kind: 'exercise', key: `skill:${exercise.id}`, exercise })),
      });
    }
    // A partial name such as "curl" should lead with the exercises it
    // matches. Creating one stays first when there are no matches.
    if (canCreate) next.push({ key: 'create', topGap: 4, data: [{ kind: 'create', key: 'create', typed }] });
    return next;
  }, [matches, leadTitle, swapFooter, canCreate, typed, muscle, rest, helpers, skills, skillsOpen]);

  // A swap to another main muscle moves its sets there in the week's count: said on the row, before the tap.
  const creditOf = (exercise: Exercise) => (replacing ? creditChange(replacing, exercise) : null);
  // Why a movement is in the list. A muscle's own movements need no word for it.
  const muscleOf = (exercise: Exercise) => {
    const label = muscleLabel(exercise.muscle_group);
    if (muscle !== 'all' && !trainsDirectly(exercise, muscle)) return `Mainly ${label.toLowerCase()}`;
    return searching || exercise.muscle_group !== muscle ? label : null;
  };
  const selectable = selected !== undefined;
  const locked = busyId !== null;

  const renderSectionHeader = ({ section }: { section: SectionListData<PickerItem, PickerSection> }) => {
    if (section.title) {
      return (
        <BlancText
          variant="footnote"
          tone="graphite"
          accessibilityRole="header"
          style={{ marginTop: section.titleTop ?? 8, marginBottom: 6, marginHorizontal: space.gutter }}>
          {section.title}
        </BlancText>
      );
    }
    if (section.topGap) return <View style={{ height: section.topGap }} />;
    return null;
  };

  const renderSectionFooter = ({ section }: { section: SectionListData<PickerItem, PickerSection> }) => {
    if (!section.footer) return null;
    return (
      <BlancText variant="footnote" tone="graphite" style={{ marginTop: 10, marginHorizontal: space.gutter }}>
        {section.footer}
      </BlancText>
    );
  };

  const renderItem = ({ item, index }: SectionListRenderItemInfo<PickerItem, PickerSection>) => {
    if (item.kind === 'match') {
      return (
        <Label style={{ overflow: 'hidden' }}>
          <ExerciseRow
            exercise={item.match.exercise}
            first={index === 0}
            selectable={false}
            ticked={false}
            locked={locked}
            busy={busyId === item.match.exercise.id}
            detail={item.match.line}
            credit={creditOf(item.match.exercise)}
            onPick={onPick}
          />
        </Label>
      );
    }
    if (item.kind === 'create') {
      return (
        <Label style={{ overflow: 'hidden' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Create ${item.typed}`}
            accessibilityHint="Then choose its main muscle"
            onPress={() => {
              haptics.tap();
              create();
            }}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 60,
              ...(large ? { paddingVertical: 10 } : null),
              paddingLeft: 18,
              paddingRight: 16,
              backgroundColor: pressed ? c.pressed : 'transparent',
            })}>
            <SymbolView name="plus" size={15} weight="semibold" tintColor={c.ink} />
            <BlancText variant="bodyStrong" numberOfLines={large ? undefined : 1} spoken={false} style={{ flex: 1 }}>
              Create “{item.typed}”
            </BlancText>
          </Pressable>
        </Label>
      );
    }
    if (item.kind === 'show-skills') {
      return (
        <Label style={{ overflow: 'hidden' }}>
          {index > 0 ? <Hairline /> : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              haptics.tap();
              setShowSkills(true);
            }}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 60,
              ...(large ? { paddingVertical: 10 } : null),
              paddingLeft: 18,
              paddingRight: 16,
              backgroundColor: pressed ? c.pressed : 'transparent',
            })}>
            <BlancText variant="bodyStrong" numberOfLines={large ? undefined : 1} style={{ flex: 1 }}>
              Show bodyweight skills
            </BlancText>
            <SymbolView name="chevron.down" size={13} weight="semibold" tintColor={c.upcoming} />
          </Pressable>
        </Label>
      );
    }
    return (
      <Label style={{ overflow: 'hidden' }}>
        <ExerciseRow
          exercise={item.exercise}
          first={index === 0}
          selectable={selectable}
          ticked={selected?.has(item.exercise.id) ?? false}
          locked={locked}
          busy={busyId === item.exercise.id}
          // The credit line names the main muscle, so the row says it once.
          detail={creditOf(item.exercise) ? null : muscleOf(item.exercise)}
          credit={creditOf(item.exercise)}
          onPick={onPick}
        />
      </Label>
    );
  };

  const listHeader =
    accessory || correctedLine || library === null ? (
      <>
        {accessory ? <Label style={{ marginTop: 4, marginBottom: 14 }}>{accessory}</Label> : null}
        {correctedLine ? (
          <BlancText variant="footnote" tone="graphite" spoken={false} style={{ marginTop: 8, marginHorizontal: space.gutter }}>
            {correctedLine}
          </BlancText>
        ) : null}
        {library === null && !loadFailed ? <ActivityIndicator style={{ marginTop: 32 }} /> : null}
        {loadFailed && library === null ? (
          <View style={{ alignItems: 'center', gap: 12, marginTop: 32 }}>
            <BlancText variant="secondary" tone="graphite">
              Couldn&apos;t load movements.
            </BlancText>
            <Capsule
              title="Retry"
              variant="quiet"
              onPress={retry}
            />
          </View>
        ) : null}
      </>
    ) : undefined;

  const listFooter = empty ? (
    <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', marginTop: 32 }}>
      {emptyLine}
    </BlancText>
  ) : undefined;

  return (
    <>
      {/* Pinned header: collapsable={false} keeps RNScreens' iOS 26 formSheet container at 2 subviews (header + SectionList) so the chip ScrollView stays inside the header instead of overlapping it. */}
      <View collapsable={false} style={{ backgroundColor: c.ground, paddingBottom: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16 }}>
          <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            <BlancText variant="headline" accessibilityRole="header">
              {title}
            </BlancText>
            {subtitle ? (
              <BlancText variant="footnote" tone="graphite" numberOfLines={large ? undefined : 1}>
                {subtitle}
              </BlancText>
            ) : null}
          </View>
          {action ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={action.accessibilityLabel}
              hitSlop={6}
              onPress={() => {
                haptics.tap();
                action.onPress();
              }}
              style={({ pressed }) => ({
                minWidth: 44,
                ...(large ? { minHeight: 44, paddingVertical: 8 } : { height: 44 }),
                paddingHorizontal: 16,
                borderRadius: 22,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c.capsule,
                opacity: pressed ? 0.7 : 1,
              })}>
              <BlancText variant="headline" tone="onCapsule" size={16} spoken={false}>
                {action.title}
              </BlancText>
            </Pressable>
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>

        {/* The whole pill is the field: a tap on the glass or beside the text types too. */}
        <Pressable
          accessible={false}
          onPress={() => searchField.current?.focus()}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            // At the accessibility text sizes the field grows with its text.
            ...(large ? { minHeight: 44, paddingVertical: 8 } : { height: 44 }),
            marginHorizontal: 16,
            marginTop: 14,
            paddingHorizontal: 14,
            borderRadius: 22,
            borderCurve: 'continuous',
            backgroundColor: c.fill,
          }}>
          <SymbolView name="magnifyingglass" size={16} weight="medium" tintColor={c.graphite} />
          <TextInput
            selectionColor={c.ink}
            ref={searchField}
            value={query}
            onChangeText={setQuery}
            placeholder="Search movements"
            placeholderTextColor={c.graphite}
            returnKeyType="search"
            clearButtonMode="while-editing"
            autoCorrect={false}
            accessibilityLabel="Search movements"
            lineBreakModeIOS="tail"
            style={[typeScale.field, { flex: 1, color: c.ink, padding: 0 }]}
          />
        </Pressable>

        <ScrollView
          showsVerticalScrollIndicator={false}
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
          style={{ marginTop: 12 }}>
          {(['all', ...muscles] as const).map((group) => (
            <Chip
              key={group}
              label={group === 'all' ? 'All' : MUSCLE_GROUP_LABELS[group]}
              selected={muscle === group}
              onPress={() => setMuscle(group)}
            />
          ))}
        </ScrollView>
      </View>

      <SectionList<PickerItem, PickerSection>
        sections={sections}
        keyExtractor={itemKey}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        renderSectionFooter={renderSectionFooter}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter}
        extraData={{ selected, busyId, muscle, searching, large, c }}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        style={{ flex: 1, backgroundColor: c.ground }}
        contentContainerStyle={{ paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={16}
        maxToRenderPerBatch={16}
        windowSize={7}
      />
    </>
  );
}

type RowProps = {
  exercise: Exercise;
  /** The first row of its list, with no hairline above it. */
  first: boolean;
  /** A several-at-once picker: the row shows a tick circle. */
  selectable: boolean;
  ticked: boolean;
  /** A pick is saving: every row is disabled and the others dim. */
  locked: boolean;
  /** This row's pick is the one saving. */
  busy: boolean;
  /** The movement's muscle, or a match's line: what stays the same and what changes. */
  detail: string | null;
  /** On a swap, the muscle its sets would count toward instead. */
  credit: string | null;
  onPick: (exercise: Exercise) => void;
};

/** What a hold on one of the person's own offers. */
function ownActions(exercise: Exercise): MenuAction[] {
  if (!isOwnExercise(exercise)) return [];
  return [
    { title: 'Edit', symbol: 'pencil', run: () => editOwnExercise(exercise) },
    exercise.retired_at
      ? { title: 'Show in lists', symbol: 'eye', run: () => void hideOwnExercise(exercise, false) }
      : { title: 'Hide from lists', subtitle: 'Past workouts and programs keep it', symbol: 'eye.slash', run: () => void hideOwnExercise(exercise, true) },
  ];
}

const ExerciseRow = memo(function ExerciseRow({ exercise, first, selectable, ticked, locked, busy, detail, credit, onPick }: RowProps) {
  const c = useBlanc();
  const large = useLargeText();
  const name = exerciseName(exercise);
  const custom = exercise.user_id || isPendingExerciseId(exercise.id);
  const subtitle = [custom ? (exercise.retired_at ? 'Custom, hidden' : 'Custom') : null, detail].filter(Boolean).join(' · ');
  const actions = ownActions(exercise);
  const spoken = actions.length > 0 ? menuAccessibility(actions) : null;
  return (
    <View>
      {first ? null : <Hairline />}
      <HoldMenu actions={actions} enabled={!locked}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ ...(selectable ? { selected: ticked } : null), ...(busy ? { busy: true } : null) }}
          accessibilityLabel={[name, subtitle ? speak(subtitle) : null, credit].filter(Boolean).join(', ')}
          accessibilityActions={spoken?.actions}
          onAccessibilityAction={spoken ? (event) => spoken.run(event.nativeEvent.actionName) : undefined}
          disabled={locked}
          onLongPress={spoken && !hasHoldMenu ? () => {
            haptics.select();
            showActionSheet(name, actions);
          } : undefined}
          onPress={() => {
            if (selectable) haptics.select();
            else haptics.tap();
            onPick(exercise);
          }}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 60,
            paddingVertical: 10,
            paddingLeft: 18,
            paddingRight: 16,
            backgroundColor: pressed ? c.pressed : 'transparent',
            opacity: locked && !busy ? 0.4 : 1,
          })}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <BlancText variant="bodyStrong" numberOfLines={large ? undefined : 2} spoken={false}>
              {name}
            </BlancText>
            {subtitle ? (
              // A match's line may wrap once on a narrow phone; a muscle never needs to.
              <BlancText variant="secondary" tone="graphite" numberOfLines={large ? undefined : 2} spoken={false} style={{ marginTop: 1 }}>
                {subtitle}
              </BlancText>
            ) : null}
            {credit ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
                <SymbolView name="exclamationmark.circle" size={13} weight="medium" tintColor={c.ink} />
                <BlancText variant="secondary" numberOfLines={large ? undefined : 2} spoken={false} style={{ flexShrink: 1 }}>
                  {credit}
                </BlancText>
              </View>
            ) : null}
          </View>
          {busy ? <ActivityIndicator /> : null}
          {selectable ? (
            <SymbolView name={ticked ? 'checkmark.circle.fill' : 'circle'} size={22} weight="regular" tintColor={ticked ? c.ink : c.upcoming} />
          ) : null}
        </Pressable>
      </HoldMenu>
    </View>
  );
});
