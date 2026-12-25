import { useEffect, useEffectEvent } from 'react';

import { onSignalBack } from '@/lib/signal';

/** While `failed`, tries again by itself once the signal is back, as a tap on Retry would. */
export function useRetryWhenBack(failed: boolean, retry: () => unknown): void {
  const again = useEffectEvent(() => void retry());
  useEffect(() => (failed ? onSignalBack(() => again()) : undefined), [failed]);
}
