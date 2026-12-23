import { useEffect } from 'react';
import { create } from 'zustand';

import { fetchLastRunDistance } from '@/lib/activityDb';
import { useAuthStore } from '@/stores/authStore';

// Whose it is comes with it, so another account never sees it.
const useLastRunStore = create<{ userId: string | null; metres: number | null }>(() => ({ userId: null, metres: null }));

/** How far your last run went, in metres, read again each time the page opens. Null until there is one. */
export function useLastRunDistance(): number | null {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const last = useLastRunStore();
  useEffect(() => {
    if (!userId) return;
    // It is a detail: when it can't be read, the page goes without it.
    void fetchLastRunDistance().then((metres) => {
      if (useAuthStore.getState().user?.id === userId) useLastRunStore.setState({ userId, metres });
    }, () => undefined);
  }, [userId]);
  return last.userId === userId ? last.metres : null;
}
