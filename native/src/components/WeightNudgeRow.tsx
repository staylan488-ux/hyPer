import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert } from 'react-native';

import { captureAccountScope } from '@/lib/accountScope';
import { describeWeightNudge, raisedTarget, weightNudge, type WeightNudge } from '@/lib/weightNudge';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { announce } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { pendingTargets, writeTargets } from '~/lib/targetEdits';
import { loadWeights, useWeightStore } from '~/lib/you';

import { ActionNoticeRow } from './ActionNoticeRow';
import { dayFromKey } from './TargetChangeRow';

/**
 * The offer to make today while the daily burn is not learned: the weight has
 * sat flat (or fallen) for three weeks on a gaining goal. Null otherwise. Reads
 * the recent weigh-ins once if this launch has not read them yet.
 */
export function useWeightNudge(): WeightNudge | null {
  const dayKey = useCurrentDayKey();
  const profile = useAppStore((state) => state.nutritionProfile);
  const target = useAppStore((state) => state.macroTarget);
  const history = useWeightStore((state) => state.history);
  const neverRead = useWeightStore((state) => state.historySince === null);
  const mayApply = Boolean(profile?.adaptive_enabled && (profile.goal === 'bulk' || profile.goal === 'lean_bulk'));
  useEffect(() => {
    if (mayApply && neverRead) void loadWeights();
  }, [mayApply, neverRead]);
  return useMemo(
    () => weightNudge({ profile, target, weightSamples: history, now: dayFromKey(dayKey) }),
    [profile, target, history, dayKey],
  );
}

/**
 * One title, one quiet line and the raise on offer, laid out as the target
 * change row is. Nothing moves until the button is tapped; the new target is
 * then the figure on the screen, and the row goes. Plain news, never red.
 * Renders nothing when there is no offer. `after` shows only with it.
 */
async function tryRaiseTarget(raiseKcal: number): Promise<'saved' | 'skipped' | 'failed'> {
  const isCurrent = captureAccountScope();
  const userId = useAuthStore.getState().user?.id;
  try {
    return await writeTargets(async () => {
      if (!isCurrent() || useAuthStore.getState().user?.id !== userId) return 'skipped';
      // Never overwrite a newer manual target or unsaved edit with an automatic nudge.
      const target = useAppStore.getState().macroTarget;
      if (!target || target.source === 'manual' || pendingTargets()) return 'skipped';
      const next = raisedTarget(target, raiseKcal);
      await useAppStore.getState().updateMacroTarget(next);
      return 'saved';
    });
  } catch {
    return 'failed';
  }
}

export function WeightNudgeRow({ after }: { after?: ReactNode }) {
  const nudge = useWeightNudge();
  const unit = useWeightStore((state) => state.unit);
  const [saving, setSaving] = useState(false);
  if (!nudge) return null;
  const { title, line, action } = describeWeightNudge(nudge, unit);

  const raise = async () => {
    if (saving) return;
    const target = useAppStore.getState().macroTarget;
    if (!target) return;
    setSaving(true);
    const expected = raisedTarget(target, nudge.raiseKcal);
    const outcome = await tryRaiseTarget(nudge.raiseKcal);
    setSaving(false);
    if (outcome === 'saved') {
      haptics.success();
      announce(`Target now ${formatWhole(expected.calories)} kcal a day.`);
    } else if (outcome === 'failed') {
      haptics.error();
      Alert.alert('Not saved', 'Check your connection and try again.');
    }
  };

  return (
    <ActionNoticeRow
      title={title}
      line={line}
      action={{
        title: action,
        accessibilityLabel: `${action} a day to your target`,
        busy: saving,
        onPress: () => void raise(),
      }}
      after={after}
    />
  );
}
