import { act } from 'react';
import { vi } from 'vitest';

import { answered, CHECK_AFTER_MS, noAnswer, watchSignal } from '@/lib/signal';

/** The signal goes and is back, for a page already showing that it could not load. `reads`: for a load that failed without a word. */
export async function signalReturns({ reads = false } = {}): Promise<void> {
  const stop = watchSignal(async () => true);
  await act(async () => {
    noAnswer({ failedRead: reads });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CHECK_AFTER_MS);
    answered();
    now.mockRestore();
  });
  stop();
  await act(async () => { for (let tick = 0; tick < 5; tick += 1) await Promise.resolve(); });
}
