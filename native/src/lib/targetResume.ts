// Handing targets set by hand back to the weekly update, from either Targets page.
import { baseTargets, resumeAdaptiveMessage } from '@/lib/settingsUx';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';

import { haptics } from './haptics';
import { replacedTargets, saveTargetEdits, watchTargetChanges, writeTargets } from './targetEdits';
import { loadTargets, useTargetsStore } from './you';

/** The target and profile in the store came from this launch's own reads, not the phone's copy (launchCache). */
function readThisLaunch() {
  const userId = useAuthStore.getState().user?.id;
  const app = useAppStore.getState();
  return Boolean(userId) && app.macroTargetLoadedForUserId === userId && app.nutritionProfileLoadedForUserId === userId;
}

/**
 * Has the weekly update take the targets over again and work them out now.
 * What it did, or that it could not, is left in useTargetsStore. Overtaken by
 * a newer change, or another account, it ends there and says nothing.
 */
export async function resumeAdaptiveTargets(): Promise<void> {
  const wanted = watchTargetChanges();
  useTargetsStore.setState({ message: null });
  try {
    if (!(await saveTargetEdits())) throw new Error('Targets not saved');
    // Re-learning writes a new target, so it starts from this launch's own
    // reads, never from the phone's copy after a read failed.
    if (wanted() && !readThisLaunch()) {
      await loadTargets();
      if (wanted() && !readThisLaunch()) throw new Error('Targets not loaded');
    }
    const done = await writeTargets(async () => {
      const store = useAppStore.getState();
      if (!wanted() || !store.macroTarget) return null;
      const before = baseTargets(store.macroTarget);
      // The read says they are no longer set by hand: nothing to resume.
      if (before.source !== 'manual') return null;
      // Hand the target back to the loop, then let it recompute now rather
      // than at the next weekly window.
      await store.updateMacroTarget({ ...before, source: 'calculated' });
      if (!wanted()) return null;
      return { before, refresh: await useAppStore.getState().refreshAdaptiveTargets({ force: true }) };
    });
    if (!done || !wanted()) return;
    replacedTargets(done.before);
    haptics.success();
    useTargetsStore.setState({ message: { text: resumeAdaptiveMessage(useAppStore.getState().nutritionProfile?.adaptive_enabled, done.refresh) } });
  } catch {
    if (!wanted()) return;
    haptics.error();
    useTargetsStore.setState({ message: { text: 'Could not resume adaptive targets. Please try again.', alert: true } });
  }
}
