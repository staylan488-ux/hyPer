import { useEffect, useMemo, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';

import { useSignalReturns } from '@/hooks/useRetryWhenBack';
import { getExerciseLibrary, peekExerciseLibrary } from '@/lib/exerciseLibrary';
import { exerciseName } from '@/lib/exerciseNames';
import { doneOfPlanned, movementsLine, programVolumeLine } from '@/lib/muscleProgress';
import { addMovementSets, lowMainMuscles, muscleLabel, programVolume, volumeRows, VOLUME_AIM } from '@/lib/muscleVolume';
import type { DraftSplit } from '@/lib/splitDraft';
import { volumeSuggestions, type VolumeSuggestion } from '@/lib/volumeSuggestions';
import type { Exercise } from '@/types';
import { speak, useLargeText } from '~/lib/accessibility';
import { BODY_MUSCLES } from '~/lib/anatomy';
import { BODY_BOX, bodyMuscleAt } from '~/lib/bodyGlass';
import { GUTTER } from '~/lib/programDays';
import { useBlancTheme } from '~/theme/blanc';

import { HyperBodyView } from '../../modules/hyper-glass-field';
import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { choosing, MuscleFigure } from './MuscleFigure';

const COLD = BODY_MUSCLES.map(() => 0);
const ASPECT = BODY_BOX.width / BODY_BOX.height;

/** The body as a full week of the program would fill it: solid at about ten sets. */
function useWeekGlass(program: DraftSplit) {
  return useMemo(() => {
    const sets = programVolume(program);
    return { sets, shares: BODY_MUSCLES.map((muscle) => Math.min(1, (sets.get(muscle) ?? 0) / VOLUME_AIM)) };
  }, [program]);
}

/** The week's own small piece of glass, at the end of the row. */
export function SmallBody({ program, height, active }: { program: DraftSplit; height: number; active: boolean }) {
  const { dark, contrast } = useBlancTheme();
  const { shares } = useWeekGlass(program);
  if (!HyperBodyView) return null;
  return (
    // Its front alone: the back would make it too wide for its place.
    <View pointerEvents="none" style={{ width: (height * ASPECT) / 2, height, overflow: 'hidden' }}>
      <HyperBodyView style={{ width: height * ASPECT, height }} shares={shares} warmth={COLD} chosen={-1} active={active} light={!dark} contrast={contrast} />
    </View>
  );
}

/**
 * What a full week of the program trains, as the glass body: tap a muscle for
 * its sets and what trains it. One that is left low comes with the quickest
 * way to put it right.
 */
export function ProgramWeek({ program, head, foot, active, wordsHeight, measureWords, onFix }: {
  program: DraftSplit;
  /** Where the body may start, and where the words under it end. */
  head: number;
  foot: number;
  wordsHeight: number;
  measureWords: (height: number) => void;
  active: boolean;
  onFix: (fix: VolumeSuggestion) => void;
}) {
  const { width } = useWindowDimensions();
  const { dark, contrast } = useBlancTheme();
  const large = useLargeText();
  const [picked, setPicked] = useState<string | null>(null);
  const [library, setLibrary] = useState<Exercise[]>(() => peekExerciseLibrary() ?? []);
  const returns = useSignalReturns();
  useEffect(() => {
    let live = true;
    // Only a fix that adds a movement needs it: raising one the program has does not.
    getExerciseLibrary().then((rows) => { if (live) setLibrary(rows); }, () => {});
    return () => { live = false; };
  }, [returns]);

  const { sets, shares } = useWeekGlass(program);
  const rows = useMemo(() => volumeRows(sets), [sets]);
  const low = useMemo(() => lowMainMuscles(sets), [sets]);
  const fix = useMemo(() => volumeSuggestions(program, library)[0] ?? null, [program, library]);
  const chosen = active ? picked : null;
  const movements = chosen
    ? [...new Set(program.days.flatMap((day) => day.exercises.filter((row) => (addMovementSets(new Map(), row.exercise, 1).get(chosen) ?? 0) > 0).map((row) => exerciseName(row.exercise))))]
    : [];
  // The one the fix is for is the one to name when several are low.
  const title = chosen ? muscleLabel(chosen) : fix && low.length !== 1 && low.length !== 2 ? `${fix.label} ${/s$/.test(fix.label) ? 'are' : 'is'} low` : programVolumeLine(low.map((row) => row.label)).replace(/s is low$/, 's are low');
  const line = chosen ? [doneOfPlanned(sets.get(chosen) ?? 0, null) + ' a week', movementsLine(movements)].filter(Boolean).join(' · ') : fix ? fix.title : 'Tap a muscle for its sets.';

  const [box, setBox] = useState({ width: 0, height: 0 });
  const { touch, element } = choosing({ done: sets, planned: null, muscles: rows.map((row) => row.muscle), selected: chosen, onPick: setPicked });
  const words = (
    <View onLayout={large ? undefined : ({ nativeEvent }) => measureWords(Math.ceil(nativeEvent.layout.height))} style={{ marginHorizontal: GUTTER, flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'center', gap: 12 }}>
      <View accessible accessibilityLabel={speak(`${title}. ${line}`)} style={large ? undefined : { flex: 1 }}>
        <BlancText variant="section" spoken={false}>{title}</BlancText>
        <BlancText variant="secondary" tone="graphite" spoken={false}>{line}</BlancText>
      </View>
      {fix && !chosen ? <Capsule title="Add" size="small" variant="quiet" accessibilityLabel={fix.title} onPress={() => onFix(fix)} /> : null}
    </View>
  );
  const room = Math.max(0, foot - head - wordsHeight - 24);
  const tall = Math.min(large ? 300 : room, (width - GUTTER * 2) / ASPECT);
  const body = HyperBodyView ? (
    <View {...element} style={{ width: tall * ASPECT, height: tall, alignSelf: 'center' }}>
      <Pressable accessible={false} style={{ flex: 1 }} onLayout={({ nativeEvent: { layout } }) => setBox({ width: layout.width, height: layout.height })}
        onPress={({ nativeEvent }) => touch(bodyMuscleAt(nativeEvent.locationX, nativeEvent.locationY, box.width, box.height))}>
        <HyperBodyView pointerEvents="none" style={{ flex: 1 }} shares={shares} warmth={COLD} chosen={chosen ? BODY_MUSCLES.findIndex((muscle) => muscle === chosen) : -1} active={active} light={!dark} contrast={contrast} />
      </Pressable>
    </View>
  ) : (
    <MuscleFigure done={sets} planned={null} muscles={rows.map((row) => row.muscle)} selected={chosen} onPick={setPicked} height={tall} />
  );
  if (large) return <View style={{ gap: 24 }}>{body}{words}</View>;
  return (
    <>
      <View style={{ position: 'absolute', left: 0, right: 0, top: head + (room - tall) / 2 }}>{body}</View>
      <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: 0, height: foot - 8, justifyContent: 'flex-end' }}>{words}</View>
    </>
  );
}
