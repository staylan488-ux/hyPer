import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { createSaveGate } from '@/lib/requestGate';
import * as settingsUx from '@/lib/settingsUx';
import type { TargetDraft } from '@/lib/settingsUx';
import * as targetDraftStorage from '../../native/src/lib/targetDraftStorage';
import * as targetGlass from '../../native/src/lib/targetGlass';
import { loadNativeModule } from './loadNativeModule';

export type Held = 'failed' | 'conflict' | null;
export type TargetEditsModule = {
  useTargetEdits: { getState: () => { draft: TargetDraft | null; held: Held; undo: TargetDraft[] } };
  currentTargets: () => TargetDraft;
  pendingTargets: () => TargetDraft | null;
  beginTargetChange: () => void;
  changeTargets: (next: TargetDraft) => void;
  undoTargetEdit: () => TargetDraft | null;
  saveTargetEdits: () => Promise<boolean>;
  saveTargets: (next: TargetDraft) => Promise<void>;
  writeTargets: <T>(write: () => Promise<T>) => Promise<T>;
  saveOverNewerTargets: () => Promise<boolean>;
  discardTargetEdits: () => void;
  resetTargetEdits: () => void;
  useTargetEditSync: () => void;
  useCurrentTargets: () => { targets: TargetDraft; pending: boolean; held: Held };
  useTargetsInPlace: () => { targets: TargetDraft; pending: boolean; held: Held; undo: boolean };
};

type Boundary = {
  app: unknown;
  auth: unknown;
  /** What a read of the account's saved targets answers with. */
  read: () => Promise<{ data: unknown; error: unknown }>;
  onHidden?: (run: () => void) => () => void;
  onVisible?: (run: () => void) => () => void;
};

const never = () => () => {};

/** The app's own saving rules for the targets (lib/targetEdits.ts) over a test's stores. Loading them again is the app opening again. */
export function loadTargetEdits({ app, auth, read, onHidden = never, onVisible = never }: Boundary): TargetEditsModule {
  return loadNativeModule<TargetEditsModule>('lib/targetEdits.ts', {
    zustand: { create },
    '@/lib/accountScope': { captureAccountScope },
    '@/lib/appVisibility': { onAppHidden: onHidden, onAppVisible: onVisible },
    '@/lib/settingsUx': settingsUx,
    '@/lib/supabase': { supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }) } },
    '@/stores/appStore': { useAppStore: app, macroTargetSaves: createSaveGate() },
    '@/stores/authStore': { useAuthStore: auth },
    './targetDraftStorage': targetDraftStorage,
    './targetGlass': targetGlass,
  }, { compile: true });
}
