import { useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { describeTargetChange, shownTargetChange, type MacroTargetChange } from '@/lib/targetChanges';
import { useAppStore } from '@/stores/appStore';
import { announce } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { haptics } from '~/lib/haptics';
import { useWeightStore } from '~/lib/you';

import { ActionNoticeRow } from './ActionNoticeRow';

/** Noon of a day key ("2026-11-16"), so the week it falls in never depends on the hour. */
export function dayFromKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

/** This week's target change while it is in force, or null: for a screen that groups around it. */
export function useShownTargetChange() {
  const dayKey = useCurrentDayKey();
  const change = useAppStore((state) => state.targetChange);
  const target = useAppStore((state) => state.macroTarget);
  return shownTargetChange(change, target, dayFromKey(dayKey));
}

/**
 * This week's calorie target change, if the adaptive loop made one and it is
 * still in force: one title, one quiet line and Undo, which puts the old
 * target back until next Monday's update. A raise is plain news, never red.
 * Renders nothing when there is no change to show, including on a backend
 * without the change record. `after` (a hairline in a group) shows only with it.
 */
async function tryUndoTargetChange(change: MacroTargetChange): Promise<{ ok: true; done: boolean } | { ok: false }> {
  try {
    return { ok: true, done: await useAppStore.getState().undoTargetChange(change) };
  } catch {
    return { ok: false };
  }
}

export function TargetChangeRow({ after }: { after?: ReactNode }) {
  const shown = useShownTargetChange();
  const unit = useWeightStore((state) => state.unit);
  const [undoing, setUndoing] = useState(false);
  if (!shown) return null;
  const { title, line } = describeTargetChange(shown, unit);

  const undo = async () => {
    if (undoing) return;
    setUndoing(true);
    const result = await tryUndoTargetChange(shown.change);
    setUndoing(false);
    if (!result.ok) {
      haptics.error();
      Alert.alert('Not undone', 'Check your connection and try again.');
      return;
    }
    if (result.done) {
      haptics.success();
      const back = useAppStore.getState().targetChange;
      if (back) {
        const words = describeTargetChange({ change: back, undone: true }, unit);
        announce(`${words.title}. ${words.line}`);
      }
    }
  };

  return (
    <ActionNoticeRow
      title={title}
      line={line}
      action={
        shown.undone
          ? null
          : {
              title: 'Undo',
              accessibilityLabel: 'Undo target change',
              busy: undoing,
              onPress: () => void undo(),
            }
      }
      after={after}
    />
  );
}
