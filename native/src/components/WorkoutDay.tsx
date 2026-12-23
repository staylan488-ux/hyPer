import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { heldMovement, moveMovementBlock, movementBlocks } from '@/lib/movementOrder';
import type { PreviousWorkoutSetMap } from '@/lib/setAutofill';
import { announce } from '~/lib/accessibility';
import { formatSet, loggedLine, skipLabel } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { confirmRemoveMovement, errorMessage, reorderMovements } from '~/lib/movement';
import type { Movement, SessionModel } from '~/lib/session';
import type { SetDraft } from '~/lib/setDraft';
import { parseNumber } from '~/lib/setEntry';
import { setTargetFor, targetFigures, type SessionTargets } from '~/lib/setTargets';

import { BlancText } from './BlancText';
import { between, pageInset, TextAction } from './DailyPage';
import { DragList } from './DragList';
import { movementPlan, RunRow, useRunInset, type RunChoice, type RunMark } from './RunRow';
import type { SwipeAction } from './SwipeRow';
import { Tally } from './Tally';

const shift = LinearTransition.duration(300);
const openMovement = (id: string) => router.push({ pathname: '/movement', params: { id } });
const addMovement = () => router.push({ pathname: '/swap', params: { mode: 'add' } });

/** Saves a new order; the message to show when it did not save, or null. Out here because the React Compiler cannot compile a component with a try. */
async function saveOrder(workoutId: string, ids: string[]): Promise<string | null> {
  try {
    await reorderMovements(workoutId, ids, true);
    return null;
  } catch (error) {
    return errorMessage(error, 'Check your connection and try again.');
  }
}

/**
 * The day while it is being trained: the run of movements the page before
 * Start opens into, now with the way walked. What is done draws in and goes
 * quiet with what was lifted, the movement up now stands largest with its
 * sets, and the rest reads as it did before. Every change is made in place,
 * and is for this workout only.
 */
export function WorkoutDay({ session, resting, next, drafts, previous, targets, onChoose, onSkip, onBringBack }: {
  session: SessionModel;
  resting: boolean;
  /** The figures the set up now opens with: "80 lb × 9". */
  next: string;
  /** Numbers typed and not logged yet, by movement and set. */
  drafts: Readonly<Record<string, SetDraft | undefined>>;
  previous: PreviousWorkoutSetMap;
  targets: SessionTargets;
  /** Makes a movement the one up now, or next after a rest. */
  onChoose: (exerciseId: string) => void;
  onSkip: (movement: Movement) => void;
  onBringBack: (movement: Movement) => void;
}) {
  const { workoutId, movements, current, flexible } = session;
  const inset = useRunInset();
  const [chosen, setChosen] = useState<string | null>(null);
  // A drop saves this session's order at once, never the program. Rows stay
  // put while it saves, and a failed save puts the old order back.
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  // The movement under the finger: a pair lifts as one, but a hold on B opens B.
  const touched = useRef<string | null>(null);
  const touch = useCallback((id: string) => {
    touched.current = id;
  }, []);
  const byId = new Map(movements.map((movement) => [movement.exerciseId, movement]));
  const blocks = movementBlocks(movements.map(({ exerciseId, name, superset }) => ({ id: exerciseId, name, supersetGroupId: superset?.groupId })));
  const order = blocks.flat();

  const markOf = (movement: Movement | undefined): RunMark | null =>
    !movement ? null
      : movement.endedEarly || movement.done === movement.sets.length ? 'done'
        : movement.skipped ? 'skipped'
          : movement.exerciseId === current?.movement.exerciseId ? 'lead' : 'ahead';
  /** The line from one place in the day to the next is walked once what it leaves is done and what it meets has begun. */
  const wayFrom = (from: number): 'walked' | 'ahead' | null => {
    const [a, b] = [markOf(byId.get(order[from])), markOf(byId.get(order[from + 1]))];
    return !a || !b ? null : a === 'done' && (b === 'done' || b === 'lead') ? 'walked' : 'ahead';
  };

  // `spoken`: what VoiceOver hears once it saves, as the row moves under its focus without a word.
  const move = async (key: string, index: number, spoken?: string) => {
    if (saving) return;
    setSaving(true);
    const failed = await saveOrder(workoutId, moveMovementBlock(blocks, key, index));
    setSaving(false);
    if (failed === null) {
      announce(spoken);
      return;
    }
    haptics.error();
    setRevision((value) => value + 1);
    Alert.alert('Order not saved', failed);
  };

  const movementRow = (movement: Movement, blockIndex: number) => {
    const id = movement.exerciseId;
    const mark = markOf(movement) ?? 'ahead';
    const lead = mark === 'lead';
    const total = movement.sets.length;
    const left = total - movement.done;
    const nextSet = movement.sets.find((set) => !set.completed);
    const draft = nextSet ? drafts[`${nextSet.exercise_id}:${nextSet.id}`] : undefined;
    const typed = draft ? formatSet(parseNumber(draft.weight), parseNumber(draft.reps)) : '';
    const target = nextSet ? setTargetFor(nextSet, movement.sets, targets) : null;
    const last = previous[id]?.[1];
    const lastLine = last ? formatSet(last.weight, last.reps) : '';

    const lifted = loggedLine(movement.sets);
    const detail = movement.endedEarly ? `${lifted}, ended early`
      : mark === 'done' ? lifted
        : movement.skipped ? 'Skipped for this workout'
          : lead ? [`Set ${current?.setNumber ?? 1} of ${total}`, next].filter(Boolean).join(' · ')
            : [movement.done > 0 ? `${movement.done} of ${total} sets logged` : movementPlan(movement), typed ? `${typed} entered` : null].filter(Boolean).join(' · ');
    // Opened, a movement still to come says what its next set is for.
    const more = mark !== 'ahead' || typed ? null
      : target ? `Target ${target.weight > 0 ? formatSet(target.weight, target.reps) : targetFigures(target)}`
        : lastLine ? `Last time ${lastLine}` : null;

    const close = (run: () => void) => () => {
      setChosen(null);
      run();
    };
    const swap: SwipeAction = { label: 'Swap', onPress: close(() => router.push({ pathname: '/swap', params: { id, from: 'train' } })) };
    const options: RunChoice[] = left === 0 ? []
      : movement.skipped ? [{ label: 'Bring back', onPress: close(() => onBringBack(movement)) }, swap]
        : [swap, { label: 'Skip', full: movement.done > 0 ? skipLabel(movement.done, total) : undefined, onPress: close(() => onSkip(movement)) }];
    // A movement of this workout alone can come out of it again (asks first).
    if (flexible || movement.added) options.push({ label: 'Remove', destructive: true, onPress: close(() => confirmRemoveMovement(workoutId, movement)) });
    const choose: SwipeAction = {
      label: resting ? 'Do next' : 'Do now',
      onPress: close(() => {
        onChoose(id);
        announce(`${movement.name}, ${resting ? 'up next' : 'up now'}`);
      }),
    };
    const place = order.indexOf(id);
    return (
      <View key={id} onTouchStart={() => touch(id)}>
        <RunRow
          name={movement.name}
          detail={detail}
          more={more}
          mark={mark}
          now={lead}
          above={place > 0 ? wayFrom(place - 1) : null}
          below={wayFrom(place)}
          spoken={mark === 'done' ? `${movement.endedEarly ? 'ended early' : 'done'}, ${lifted}` : lead ? `${resting ? 'next' : 'now'}, ${detail}` : undefined}
          lead={mark === 'ahead' ? choose : undefined}
          options={options}
          open={left === 0 ? null : [{ label: 'Sets & note', onPress: close(() => openMovement(id)) }]}
          opened={left > 0 && chosen === id}
          actions={[
            ...(blockIndex > 0 ? [{ label: 'Move up', run: () => void move(blocks[blockIndex][0], blockIndex - 1, `${movement.name} moved up`) }] : []),
            ...(blockIndex < blocks.length - 1 ? [{ label: 'Move down', run: () => void move(blocks[blockIndex][0], blockIndex + 1, `${movement.name} moved down`) }] : []),
          ]}
          onPress={() => (left === 0 ? openMovement(id) : setChosen(chosen === id ? null : id))}>
          {lead ? (
            <Tally
              marks={movement.sets.map((set) => set.completed)}
              current={(current?.setNumber ?? 1) - 1}
              height={16}
              accessibilityLabel={`${movement.done} of ${total} sets done`}
              style={{ marginTop: 8 }}
            />
          ) : null}
        </RunRow>
      </View>
    );
  };

  const count = session.sets.length;
  return (
    <View style={{ paddingBottom: 24 }}>
      <View style={[pageInset, between, { minHeight: 44, marginBottom: 6 }]}>
        <BlancText variant="secondary" tone="graphite" accessibilityRole="header" style={{ flexShrink: 1 }}>
          {`${session.dayName} · ${session.doneCount} of ${count} ${count === 1 ? 'set' : 'sets'} done`}
        </BlancText>
        <TextAction label="Add" symbol="plus" onPress={addMovement} />
      </View>
      <DragList
        rules={false}
        enabled={!saving}
        revision={revision}
        onMove={(key, index) => void move(key, index)}
        onHold={(key) => {
          const id = heldMovement(blocks, key, touched.current);
          const held = byId.get(id);
          if (held && held.done === held.sets.length) openMovement(id);
          else setChosen(id);
        }}
        items={blocks.map((block, blockIndex) => ({
          key: block[0],
          node: block.map((id) => {
            const movement = byId.get(id);
            return movement ? movementRow(movement, blockIndex) : null;
          }),
        }))}
      />
      <Animated.View layout={shift} style={[pageInset, { paddingLeft: inset }]}>
        <BlancText variant="footnote" tone="graphite" style={{ marginTop: 8 }}>
          {[blocks.length > 1 ? 'Hold to reorder.' : null, flexible ? null : 'Changes are for this workout only.'].filter(Boolean).join(' ')}
        </BlancText>
      </Animated.View>
    </View>
  );
}
