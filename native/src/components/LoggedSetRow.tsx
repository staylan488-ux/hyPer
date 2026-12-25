import { SymbolView } from 'expo-symbols';
import { View } from 'react-native';

import type { WorkoutSet } from '@/types';
import { useLargeText } from '~/lib/accessibility';
import { formatSet } from '~/lib/format';
import { effortLabel, effortSpoken, useEffortScaleStore } from '~/lib/setEntry';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import type { MenuAction } from './HoldMenu';
import { Row } from './Row';

type LoggedSetRowProps = {
  /** 1-based place in the movement: "Set 2". */
  number: number;
  set: Pick<WorkoutSet, 'weight' | 'reps' | 'rpe' | 'completed'>;
  /** The gain when this set beat the same set last time ("+5 lb"): an ↑ before the numbers. */
  gain?: string | null;
  /** Keep the RPE column even on a row without one, so numbers line up down the list. */
  rpeColumn?: boolean;
  /** Opens the set to correct it. */
  onPress: () => void;
  /** What a hold offers (Edit, Delete set), as on a Row. */
  menu?: MenuAction[];
  /** Not on the server yet: its save is slower than usual, or failed. */
  unsaved?: 'saving' | 'failed';
  /** Another set is being corrected: dimmed and inert for now. */
  disabled?: boolean;
};

/**
 * A logged set in a list: "Set 2", then "100 lb × 8" in ink and its effort ("RIR 2" or "RPE 8") in a
 * right-hand column of its own. The press highlight and hold menu say it can
 * be corrected, so it carries no pencil. Put it inside a SwipeRow for Delete.
 */
export function LoggedSetRow({ number, set, gain, rpeColumn, unsaved, onPress, menu, disabled }: LoggedSetRowProps) {
  const c = useBlanc();
  // At the accessibility text sizes the numbers wrap under "Set 2" instead of crowding it.
  const large = useLargeText();
  const scale = useEffortScaleStore((state) => state.scale);
  // Suggestions can fill all three numbers before a set is logged. The
  // completion flag is the same source of truth as History's tally.
  const logged = set.completed && set.weight !== null && set.reps !== null;
  const effort = logged && set.rpe ? effortLabel(set.rpe, scale) : null;
  const figures = logged ? formatSet(set.weight, set.reps) : 'Not logged';
  const numbers = unsaved ? `${unsaved === 'saving' ? 'Saving' : 'Not saved'} · ${figures}` : figures;
  const label = `Set ${number}, ${figures}${unsaved ? `, ${unsaved === 'saving' ? 'still saving' : 'not saved'}` : ''}${logged && set.rpe ? `, ${effortSpoken(set.rpe, scale)}` : ''}${gain ? `, beat last time, ${gain}` : ''}. Edit`;
  if (large) {
    return (
      <Row
        title={`Set ${number}`}
        detail={[numbers, effort].filter(Boolean).join(' · ')}
        detailMark={gain ? <SymbolView name="arrow.up" size={11} weight="bold" tintColor={c.ink} /> : undefined}
        quiet={!set.completed}
        onPress={onPress}
        menu={menu}
        disabled={disabled}
        accessibilityLabel={label}
      />
    );
  }
  return (
    <Row
      title={`Set ${number}`}
      quiet={!set.completed}
      onPress={onPress}
      menu={menu}
      disabled={disabled}
      accessibilityLabel={label}
      trailing={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {gain ? <SymbolView name="arrow.up" size={11} weight="bold" tintColor={c.ink} /> : null}
            <BlancText variant="secondary" weight={logged ? '500' : undefined} tone={logged ? 'ink' : 'graphite'} style={{ fontVariant: ['tabular-nums'] }}>
              {numbers}
            </BlancText>
          </View>
          {effort || rpeColumn ? (
            <BlancText variant="secondary" tone="graphite" style={{ minWidth: 58, textAlign: 'right', fontVariant: ['tabular-nums'] }}>
              {effort ?? ''}
            </BlancText>
          ) : null}
        </View>
      }
    />
  );
}
