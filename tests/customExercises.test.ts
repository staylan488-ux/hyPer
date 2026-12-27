import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyExerciseIds, customExercise, insertPendingExercises, isPendingExerciseId, pendingExercises, type ExerciseInsertClient } from '@/lib/customExercises';
import { newDraftExercise } from '@/lib/splitDraft';
import { blankSplitDraft } from '@/lib/splitDraftSeed';
import { readSplitDraft, writeSplitDraft } from '@/lib/splitDraftStorage';
import type { Exercise } from '@/types';
import { memoryStorage } from './memoryStorage';

afterEach(() => vi.unstubAllGlobals());

const exercise = (id: string, name: string): Exercise => ({
  id, name, user_id: 'owner', muscle_group: 'chest', muscle_group_secondary: null, equipment: null, is_compound: false,
});

function fakeClient(results: Array<{ code?: string; message: string } | null>) {
  const calls: Array<Array<{ name: string }>> = [];
  const client: ExerciseInsertClient = {
    from: () => ({
      insert: (rows) => ({
        select: async () => {
          calls.push(rows);
          const error = results.shift() ?? null;
          return error ? { data: null, error } : { data: rows.map((row) => ({ id: `id:${row.name}`, name: row.name })), error: null };
        },
      }),
    }),
  };
  return { client, calls };
}

describe('custom exercises', () => {
  it('saves a restored draft as the private movement the person made, even after a shared name arrives', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const pending = customExercise('Reverse Lunge', 'glutes', []);
    const draft = blankSplitDraft(1);
    draft.days[0].exercises.push(newDraftExercise(pending, 0));
    writeSplitDraft('owner', draft, null);
    const restored = readSplitDraft('owner', 'new')!.draft;
    const shared = { ...exercise('shared', 'Reverse Lunge'), user_id: null, muscle_group: 'quads' as const };
    const { client, calls } = fakeClient([]);
    const ids = await insertPendingExercises(pendingExercises(restored), { client, loadLibrary: async () => [shared] });
    expect(calls).toEqual([[expect.objectContaining({ name: 'Reverse Lunge', muscle_group: 'glutes' })]]);
    expect(applyExerciseIds(restored, ids).days[0].exercises[0]).toMatchObject({
      exercise_id: 'id:Reverse Lunge', exercise: { id: 'id:Reverse Lunge', muscle_group: 'glutes' },
    });
  });

  it('recovers the exact private id even when another private name looks similar', async () => {
    const pending = customExercise('Reverse Lunge', 'glutes', []);
    const exact = { ...pending, id: 'correct', user_id: 'owner' };
    const similar = { ...exact, id: 'other', name: 'Reverse-Lunge' };
    const { client, calls } = fakeClient([]);
    const loadLibrary = async () => [exact, similar];
    expect((await insertPendingExercises([pending], { client, loadLibrary })).get(pending.id)).toBe('correct');
    const ambiguous = customExercise('reverse lunge', 'glutes', []);
    await expect(insertPendingExercises([ambiguous], { client, loadLibrary })).rejects.toThrow('similar names');
    expect(calls).toHaveLength(0);
  });

  it('keeps the draft open if a newer private exercise uses the same name for a different muscle', async () => {
    const pending = customExercise('Reverse Lunge', 'glutes', []);
    const other = { ...exercise('other', 'Reverse Lunge'), muscle_group: 'quads' as const };
    const { client, calls } = fakeClient([]);
    await expect(insertPendingExercises([pending], { client, loadLibrary: async () => [other] })).rejects.toThrow('different muscle');
    expect(calls).toHaveLength(0);
  });

  it('never switches to a shared name if a private save races or its confirmation was lost', async () => {
    const pending = customExercise('Reverse Lunge', 'glutes', []);
    const shared = { ...pending, user_id: null, id: 'shared' };
    const mine = { ...pending, user_id: 'owner', id: 'mine' };
    const { client, calls } = fakeClient([{ code: '23505', message: 'Already saved' }]);
    const loadLibrary = vi.fn().mockResolvedValueOnce([shared]).mockResolvedValueOnce([mine, shared]);
    const ids = await insertPendingExercises([pending], { client, loadLibrary });
    expect(calls).toHaveLength(1);
    expect(ids.get(pending.id)).toBe(mine.id);
  });

  it('keeps a private name tied to its own history after a shared addition, in either order', async () => {
    const mine = { ...exercise('mine', 'Dumbbell Shrug'), muscle_group: 'traps' as const };
    const shared = { ...exercise('shared', 'Dumbbell Shrug'), user_id: null };
    const pending = customExercise('Dumbbell Shrug', 'traps', []);
    const { client, calls } = fakeClient([]);
    for (const library of [[shared, mine], [mine, shared]]) {
      expect(customExercise('  dumbbell-shrug ', 'traps', library)).toBe(mine);
      const ids = await insertPendingExercises([pending], { client, loadLibrary: async () => library });
      expect(ids.get(pending.id)).toBe(mine.id);
    }
    expect(calls).toHaveLength(0);
  });

  it('reuses a library row for a typed name and otherwise makes a placeholder', () => {
    const library = [exercise('bench', 'Bench Press')];
    expect(customExercise('  bench   PRESS ', 'back', library).id).toBe('bench');
    const pending = customExercise('Zercher  Squat', 'quads', library);
    expect(isPendingExerciseId(pending.id)).toBe(true);
    expect(pending).toMatchObject({ name: 'Zercher Squat', muscle_group: 'quads' });
  });

  it('inserts every missing name in one call, once per name', async () => {
    const { client, calls } = fakeClient([]);
    const a = customExercise('Zercher Squat', 'quads', []);
    const b = customExercise('Jefferson Curl', 'hamstrings', []);
    const existing = customExercise('Bench Press', 'chest', []);
    const ids = await insertPendingExercises([a, b, { ...a }, existing], {
      client, loadLibrary: async () => [exercise('bench', 'bench press')],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].map((row) => row.name)).toEqual(['Zercher Squat', 'Jefferson Curl']);
    expect(calls[0][0]).not.toHaveProperty('id');
    expect(ids.get(a.id)).toBe('id:Zercher Squat');
    expect(ids.get(b.id)).toBe('id:Jefferson Curl');
    expect(ids.get(existing.id)).toBe('bench');
  });

  it('makes no call when nothing is pending', async () => {
    const loadLibrary = vi.fn(async () => []);
    const { client, calls } = fakeClient([]);
    expect((await insertPendingExercises([], { client, loadLibrary })).size).toBe(0);
    expect(loadLibrary).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('after a name conflict inserts only what is still missing, and fails loudly otherwise', async () => {
    const a = customExercise('Zercher Squat', 'quads', []);
    const b = customExercise('Jefferson Curl', 'hamstrings', []);
    const conflict = fakeClient([{ code: '23505', message: 'duplicate' }]);
    const libraries = [[], [{ ...exercise('theirs', 'zercher squat'), muscle_group: 'quads' as const }]];
    const ids = await insertPendingExercises([a, b], { client: conflict.client, loadLibrary: async () => libraries.shift() ?? [] });
    expect(conflict.calls.map((rows) => rows.map((row) => row.name))).toEqual([['Zercher Squat', 'Jefferson Curl'], ['Jefferson Curl']]);
    expect(ids.get(a.id)).toBe('theirs');

    const failing = fakeClient([{ message: 'permission denied' }]);
    await expect(insertPendingExercises([a], { client: failing.client, loadLibrary: async () => [] }))
      .rejects.toThrow('Could not create exercise: Zercher Squat');
  });
});
