/**
 * A change to the daily targets that has not reached the account, kept on this
 * phone so a closed app or a lost connection doesn't lose it. As a program's
 * copy is (splitDraftStorage): one per account, and only a save sends it.
 */
import type { TargetDraft } from '@/lib/settingsUx';

const VERSION = 1;
const PREFIX = 'hyper:target-draft:v1';

export interface StoredTargetDraft {
  version: typeof VERSION;
  draft: TargetDraft;
  /** The saved targets the change was made from; null when there were none. */
  base: TargetDraft | null;
  /** What was sent since without an answer, which may have been saved after all. */
  sent: TargetDraft[];
  savedAt: number;
}

export const targetDraftKey = (userId: string) => `${PREFIX}:${userId}`;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isTargets(value: unknown): value is TargetDraft {
  if (!value || typeof value !== 'object') return false;
  const targets = value as Partial<TargetDraft>;
  return [targets.calories, targets.protein, targets.carbs, targets.fat].every((each) => typeof each === 'number' && Number.isFinite(each) && each >= 0)
    && (targets.source === 'manual' || targets.source === 'calculated' || targets.source === 'adaptive');
}

export function readTargetDraft(userId: string): StoredTargetDraft | null {
  const store = storage(), key = targetDraftKey(userId);
  try {
    const raw = store?.getItem(key);
    if (!store || !raw) return null;
    const { version, draft, base, sent, savedAt } = JSON.parse(raw) as Partial<StoredTargetDraft>;
    if (version !== VERSION || !isTargets(draft) || !(base === null || isTargets(base)) || typeof savedAt !== 'number') {
      store.removeItem(key);
      return null;
    }
    return { version, draft, base, sent: Array.isArray(sent) ? sent.filter(isTargets) : [], savedAt };
  } catch {
    return null;
  }
}

export function writeTargetDraft(userId: string, value: Omit<StoredTargetDraft, 'version'>): void {
  try {
    storage()?.setItem(targetDraftKey(userId), JSON.stringify({ version: VERSION, ...value } satisfies StoredTargetDraft));
  } catch {
    // Storage full or unavailable: the change is still kept while the app is open.
  }
}

export function clearTargetDraft(userId: string): void {
  try {
    storage()?.removeItem(targetDraftKey(userId));
  } catch {
    // nothing to clear
  }
}
