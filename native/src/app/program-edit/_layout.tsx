import { Stack } from 'expo-router';
import { useEffect } from 'react';

import { useSplitDraftAutosave } from '@/hooks/useSplitDraftAutosave';
import { discardSplitEdit } from '@/lib/discardSplitEdit';
import { useSplitEditStore } from '@/stores/splitEditStore';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { confirmAlert } from '~/lib/program';
import { useUndoTime } from '~/lib/programEdits';
import { useBlanc } from '~/theme/blanc';

/**
 * The program editor's own stack (the program, then a day), shown as a page
 * sheet. Unsaved edits hold the sheet: Cancel or a swipe down asks before
 * dropping them. A copy stays on this device while editing (the shared
 * useSplitDraftAutosave).
 */
export default function ProgramEditLayout() {
  const c = useBlanc();
  // Declared first, so its last write lands before the edit closes below.
  useSplitDraftAutosave();
  const unsaved = useSplitEditStore((state) => state.draft !== null && state.isDirty);
  useUndoTime();

  useLeaveGuard(unsaved, undefined, {
    confirm: () => {
      const { draft, isDirty } = useSplitEditStore.getState();
      // Saved or discarded since this render: nothing left to keep.
      if (!draft || !isDirty) return true;
      return discardSplitEdit(confirmAlert);
    },
  });

  // Leaving with an untouched edit closes it; its device copy stays.
  useEffect(
    () => () => {
      const state = useSplitEditStore.getState();
      if (state.draft && !state.isDirty && !state.saving) state.cancelEdit();
    },
    [],
  );

  return (
    <Stack
      screenOptions={{
        headerShadowVisible: false,
        headerTitleStyle: { fontWeight: '600', color: c.ink },
        headerTintColor: c.ink,
        headerBackButtonDisplayMode: 'minimal',
        headerStyle: { backgroundColor: c.ground },
        contentStyle: { backgroundColor: c.ground },
      }}
    />
  );
}
