// Handing targets set by hand back to the weekly update, from either Targets page.
import { baseTargets, resumeAdaptiveMessage } from '@/lib/settingsUx';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { haptics } from './haptics';
import { replacedTargets, saveTargetEdits } from './targetEdits';
import { loadTargets, useTargetsStore } from './you';

/** The target and profile in the store came from this launch's own reads, not the phone's copy (launchCache). */
function readThisLaunch() {
  const userId = useAuthStore.getState().user?.id;
  const app = useAppStore.getState();
  return Boolean(userId) && app.macroTargetLoadedForUserId === userId && app.nutritionProfileLoadedForUserId === userId;
}

/**
 * Has the weekly update take the targets over again and work them out now.
 * What it did, or that it could not, is left in useTargetsStore.
 */
export async function resumeAdaptiveTargets(): Promise<void> {
  useTargetsStore.setState({ message: null });
  try {
    if (!(await saveTargetEdits())) throw new Error('Targets not saved');
    // Re-learning writes a new target, so it starts from this launch's own
    // reads, never from the phone's copy after a read failed.
    if (!readThisLaunch()) {
      await loadTargets();
      if (!readThisLaunch()) throw new Error('Targets not loaded');
    }
    const store = useAppStore.getState();
    if (!store.macroTarget) return;
    const current = baseTargets(store.macroTarget);
    // The read says they are no longer set by hand: nothing to resume.
    if (current.source !== 'manual') return;
    // Hand the target back to the loop, then let it recompute now rather
    // than at the next weekly window.
    await store.updateMacroTarget({ ...current, source: 'calculated' });
    const refresh = await useAppStore.getState().refreshAdaptiveTargets({ force: true });
    replacedTargets(current);
    haptics.success();
    useTargetsStore.setState({ message: { text: resumeAdaptiveMessage(useAppStore.getState().nutritionProfile?.adaptive_enabled, refresh) } });
  } catch {
    haptics.error();
    useTargetsStore.setState({ message: { text: 'Could not resume adaptive targets. Please try again.', alert: true } });
  }
}
