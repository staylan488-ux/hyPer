import { router, useNavigation, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import { confirmAlert } from './program';

type LeaveAction = Parameters<NonNullable<Parameters<typeof usePreventRemove>[1]>>[0]['data']['action'];
type PendingLeave = { kind: 'action'; action: LeaveAction } | { kind: 'run'; run: () => void };

/**
 * Holds a screen with unsaved edits: closing it (a button, swipe down or swipe
 * back) asks first. After Discard (or a programmatic `leave()`), the guard
 * steps aside before the close runs again; dispatching straight from the
 * question let the still-active guard stop it and ask again, forever (the
 * owner hit that on 2026-10-27).
 */
export function useLeaveGuard(
  dirty: boolean,
  question: { title: string; message?: string } = { title: 'Discard your changes?' },
  options: { busy?: boolean; confirm?: () => boolean | Promise<boolean> } = {},
): (run?: () => void) => void {
  const navigation = useNavigation();
  const [leaving, setLeaving] = useState<PendingLeave | null>(null);

  usePreventRemove(dirty && leaving === null, ({ data }) => {
    if (options.busy) return;
    const decision = options.confirm
      ? options.confirm()
      : confirmAlert({ ...question, confirmLabel: 'Discard', cancelLabel: 'Keep editing', destructive: true });
    if (typeof decision === 'boolean') {
      if (decision) setLeaving({ kind: 'action', action: data.action });
      return;
    }
    void decision.then((discard) => {
      if (discard) setLeaving({ kind: 'action', action: data.action });
    });
  });

  useEffect(() => {
    if (!leaving) return;
    if (leaving.kind === 'action') navigation.dispatch(leaving.action);
    else leaving.run();
  }, [leaving, navigation]);

  return useCallback((run: () => void = () => router.back()) => {
    setLeaving({ kind: 'run', run });
  }, []);
}
