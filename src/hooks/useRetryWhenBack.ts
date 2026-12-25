import { useEffect, useEffectEvent, useState } from 'react';

import { onSignalBack } from '@/lib/signal';

/** While `failed`, tries again by itself once the signal is back, as a tap on Retry would. */
export function useRetryWhenBack(failed: boolean, retry: () => unknown): void {
  const again = useEffectEvent(() => void retry());
  useEffect(() => (failed ? onSignalBack(() => again()) : undefined), [failed]);
}

/**
 * A number that changes once the signal is back after something failed to
 * load: a dependency for an effect whose own load fails without a word.
 */
export function useSignalReturns(): number {
  const [returns, setReturns] = useState(0);
  useEffect(() => onSignalBack(({ reads }) => {
    if (reads) setReturns((count) => count + 1);
  }), []);
  return returns;
}
