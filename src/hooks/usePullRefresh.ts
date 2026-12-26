import { useState } from 'react';

/** Only the person's own pull shows a spinner, even during a background reload. */
export function usePullRefresh(load: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load();
    } catch {
      // Each loader keeps what is shown and says so itself.
    } finally {
      setRefreshing(false);
    }
  };
  return { refreshing, refresh };
}
