import { useEffect, useSyncExternalStore } from 'react';

import { useSignalReturns } from '@/hooks/useRetryWhenBack';
import { knownExerciseNames, onExerciseNames, type KnownNames } from '@/lib/exerciseNames';
import { getExerciseLibrary } from '@/lib/exerciseLibrary';

/**
 * What the library calls each movement, for a page showing saved plans or
 * quick starts. Until the library is read they show the name saved with them.
 */
export function useExerciseNames(): KnownNames {
  const names = useSyncExternalStore(onExerciseNames, knownExerciseNames);
  const returns = useSignalReturns();
  useEffect(() => {
    getExerciseLibrary().catch(() => {});
  }, [returns]);
  return names;
}
