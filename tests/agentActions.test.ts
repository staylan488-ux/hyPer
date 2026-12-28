import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fromMock, rpcMock } = vi.hoisted(() => ({ fromMock: vi.fn(), rpcMock: vi.fn() }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: fromMock,
    rpc: rpcMock,
  },
}));

import {
  agentActionTimeLabel,
  formatAgentActionDetail,
  formatAgentActionTitle,
  listAgentActions,
  normalizeAgentAction,
  undoAgentAction,
  type AgentAction,
} from '@/lib/agentActions';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function chain(result: unknown) {
  const api: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'retry', 'order', 'limit', 'update', 'delete', 'insert', 'upsert', 'maybeSingle']) {
    api[method] = vi.fn(() => api);
  }
  api.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return api;
}

describe('agentActions pure helpers', () => {
  it('normalizes valid rows and drops malformed ones', () => {
    const normalized = normalizeAgentAction({
      server_recorded: true,
      id: 'a1',
      user_id: USER_ID,
      created_at: '2026-11-23T18:15:00Z',
      client_id: 'client-claude',
      agent_name: null,
      tool_name: 'log_food',
      summary: 'Logged Scrambled Eggs',
      undo_payload: {
        kind: 'log_food',
        date: '2026-11-23',
        meal: 'breakfast',
        log_ids: ['log-1'],
        total_calories: 420,
        item_count: 1,
        first_food_name: 'Scrambled Eggs',
      },
      undone_at: null,
    });
    expect(normalized).toMatchObject({
      id: 'a1',
      client_id: 'client-claude',
      tool_name: 'log_food',
      summary: 'Logged Scrambled Eggs',
      undone_at: null,
    });

    expect(normalizeAgentAction(null)).toBeNull();
    expect(normalizeAgentAction({ id: 'a2', user_id: USER_ID, tool_name: 'unknown', summary: 'x', undo_payload: {} })).toBeNull();
    expect(normalizeAgentAction({
      server_recorded: true,
      id: 'a3',
      user_id: USER_ID,
      created_at: '2026-11-23T18:00:00Z',
      tool_name: 'log_food',
      summary: 'Logged',
      undo_payload: { kind: 'log_food', log_ids: [] },
    })).toBeNull();
  });

  it('formats titles in the preferred weight unit and details with actor, context and timestamp', () => {
    const today = new Date(2026, 10, 23, 15, 12);
    const earlier = new Date(2026, 10, 21, 8, 5);
    const lastYear = new Date(2025, 11, 12, 8, 0);

    expect(agentActionTimeLabel(today.toISOString(), '2026-11-23')).toBe('Today, 3:12 PM');
    expect(agentActionTimeLabel(earlier.toISOString(), '2026-11-23')).toBe('Nov 21, 8:05 AM');
    expect(agentActionTimeLabel(lastYear.toISOString(), '2026-11-23')).toBe('Dec 12, 2025, 8:00 AM');

    const names = new Map([['client-claude', 'Claude']]);

    const weightAction: AgentAction = {
      server_recorded: true,
      id: 'a-weight',
      user_id: USER_ID,
      created_at: today.toISOString(),
      client_id: 'client-claude',
      agent_name: null,
      tool_name: 'log_body_weight',
      summary: 'Logged body weight',
      undo_payload: { kind: 'log_body_weight', weight_id: 'w1', kilograms: 80, measured_at: today.toISOString() },
      undone_at: null,
    };
    expect(formatAgentActionTitle(weightAction, 'lb')).toBe('Logged 176.4 lb');
    expect(formatAgentActionTitle(weightAction, 'kg')).toBe('Logged 80.0 kg');
    expect(formatAgentActionDetail(weightAction, { todayKey: '2026-11-23', agentNamesByClientId: names })).toBe(
      'Claude · Today, 3:12 PM',
    );

    const foodAction: AgentAction = {
      server_recorded: true,
      id: 'a-food',
      user_id: USER_ID,
      created_at: today.toISOString(),
      client_id: 'client-claude',
      agent_name: null,
      tool_name: 'log_food',
      summary: 'Logged Whey Shake',
      undo_payload: {
        kind: 'log_food',
        date: '2026-11-23',
        meal: 'snack',
        log_ids: ['nl-1'],
        total_calories: 180,
        item_count: 1,
        first_food_name: 'Whey Shake',
      },
      undone_at: null,
    };
    expect(formatAgentActionTitle(foodAction, 'lb')).toBe('Logged Whey Shake');
    expect(formatAgentActionDetail(foodAction, { todayKey: '2026-11-23', agentNamesByClientId: names })).toBe(
      'Claude · 180 kcal · Snack · Today, 3:12 PM',
    );
    expect(
      formatAgentActionDetail({ ...foodAction, undone_at: today.toISOString() }, { todayKey: '2026-11-23', agentNamesByClientId: names }),
    ).toBe('Undone · Claude · 180 kcal · Snack · Today, 3:12 PM');

    const updateAction: AgentAction = {
      server_recorded: true,
      id: 'a-upd',
      user_id: USER_ID,
      created_at: earlier.toISOString(),
      client_id: null,
      agent_name: 'ChatGPT',
      tool_name: 'update_food_log',
      summary: 'Updated Banana',
      undo_payload: {
        kind: 'update_food_log',
        food_name: 'Banana',
        before: { id: 'nl-2', date: '2026-11-21', logged_at: null, servings: 1, meal_type: 'snack', group_id: null, sort_order: 0 },
        after: { date: '2026-11-21', logged_at: null, servings: 2, meal_type: 'snack' },
      },
      undone_at: null,
    };
    expect(formatAgentActionDetail(updateAction, { todayKey: '2026-11-23' })).toBe(
      'ChatGPT · 1 → 2 servings · Nov 21, 8:05 AM',
    );
  });
});

describe('listAgentActions and undoAgentAction', () => {
  beforeEach(() => {
    fromMock.mockReset();
  });

  it('rejects mismatched food and weight actions on both read and Undo, even after disconnect', async () => {
    const food: AgentAction = {
      server_recorded: true, id: 'food', user_id: USER_ID, client_id: 'disconnected', agent_name: null,
      created_at: '2026-11-23T12:00:00Z', undone_at: null, summary: 'Logged toast', tool_name: 'log_food',
      undo_payload: { kind: 'log_food', log_ids: ['log'], meal: 'snack', date: '2026-11-23',
        item_count: 1, total_calories: 110, first_food_name: 'Toast' },
    };
    const weight: AgentAction = {
      ...food, id: 'weight', tool_name: 'log_body_weight', summary: 'Logged body weight',
      undo_payload: { kind: 'log_body_weight', weight_id: 'manual', kilograms: 80, measured_at: food.created_at },
    };
    const invalid = [
      { ...food, undo_payload: weight.undo_payload }, { ...weight, undo_payload: food.undo_payload },
      { ...food, server_recorded: false },
    ];
    for (const row of invalid) {
      expect(normalizeAgentAction(row)).toBeNull();
      await expect(undoAgentAction(USER_ID, row)).rejects.toThrow('Nothing was changed');
    }
    await expect(undoAgentAction('other-account', food)).rejects.toThrow('Nothing was changed');
    expect(fromMock).not.toHaveBeenCalled();
    expect(rpcMock).not.toHaveBeenCalled();
    fromMock.mockReturnValueOnce(chain({ data: [...invalid, food], error: null }));
    await expect(listAgentActions(USER_ID)).resolves.toEqual([food]);
  });

  it('lists recent actions and reports failed reads for retry', async () => {
    fromMock.mockReturnValueOnce(chain({
      data: [{
        server_recorded: true,
        id: 'a1',
        user_id: USER_ID,
        created_at: '2026-11-23T12:00:00Z',
        client_id: 'c1',
        agent_name: null,
        tool_name: 'log_body_weight',
        summary: 'Logged body weight',
        undo_payload: { kind: 'log_body_weight', weight_id: 'w1', kilograms: 80, measured_at: '2026-11-23T12:00:00Z' },
        undone_at: null,
      }],
      error: null,
    }));
    const listed = await listAgentActions(USER_ID);
    expect(listed).toMatchObject([{ id: 'a1', tool_name: 'log_body_weight' }]);

    fromMock.mockReturnValueOnce(chain({ data: null, error: { code: 'PGRST205', message: 'not in schema cache' } }));
    await expect(listAgentActions(USER_ID)).rejects.toMatchObject({ code: 'PGRST205' });

    fromMock.mockReturnValueOnce(chain({ data: null, error: new Error('offline') }));
    await expect(listAgentActions(USER_ID)).rejects.toThrow('offline');
  });

  it('undoes log_food by deleting inserted nutrition_logs and marking undone_at', async () => {
    const deleteLogs = chain({ data: null, error: null });
    const markUndone = chain({ data: null, error: null });
    fromMock.mockImplementation((table: string) => (table === 'nutrition_logs' ? deleteLogs : markUndone));

    const action: AgentAction = {
      server_recorded: true,
      id: 'a-log',
      user_id: USER_ID,
      created_at: '2026-11-23T12:00:00Z',
      client_id: 'c1',
      agent_name: null,
      tool_name: 'log_food',
      summary: 'Logged Oats',
      undo_payload: {
        kind: 'log_food',
        date: '2026-11-23',
        meal: 'breakfast',
        log_ids: ['nl-1', 'nl-2'],
        total_calories: 300,
        item_count: 2,
        first_food_name: 'Oats',
      },
      undone_at: null,
    };

    const now = new Date('2026-11-23T13:00:00Z');
    const result = await undoAgentAction(USER_ID, action, now);
    expect(result).toEqual({ undoneAt: '2026-11-23T13:00:00.000Z', affected: 'nutrition' });
    expect(deleteLogs.delete).toHaveBeenCalled();
    expect(deleteLogs.in).toHaveBeenCalledWith('id', ['nl-1', 'nl-2']);
    expect(markUndone.update).toHaveBeenCalledWith({ undone_at: '2026-11-23T13:00:00.000Z' });
  });

  it('undoes update_food_log, falling back to group_id null on FK error and reporting deleted entries', async () => {
    const action: AgentAction = {
      server_recorded: true,
      id: 'a-upd',
      user_id: USER_ID,
      created_at: '2026-11-23T12:00:00Z',
      client_id: null,
      agent_name: null,
      tool_name: 'update_food_log',
      summary: 'Updated Oats',
      undo_payload: {
        kind: 'update_food_log',
        food_name: 'Oats',
        before: {
          id: 'nl-1',
          date: '2026-11-23',
          logged_at: '2026-11-23T08:00:00Z',
          servings: 1,
          meal_type: 'breakfast',
          group_id: 'deleted-group',
          sort_order: 0,
        },
        after: { date: '2026-11-23', logged_at: '2026-11-23T08:00:00Z', servings: 2, meal_type: 'breakfast' },
      },
      undone_at: null,
    };

    const fkFail = chain({ data: null, error: { code: '23503', message: 'fk violation' } });
    const retryOk = chain({ data: { id: 'nl-1' }, error: null });
    const markOk = chain({ data: null, error: null });
    fromMock
      .mockReturnValueOnce(fkFail)
      .mockReturnValueOnce(retryOk)
      .mockReturnValueOnce(markOk);

    await expect(undoAgentAction(USER_ID, action, new Date('2026-11-23T13:00:00Z'))).resolves.toEqual({
      undoneAt: '2026-11-23T13:00:00.000Z',
      affected: 'nutrition',
    });
    expect(retryOk.update).toHaveBeenCalledWith(expect.objectContaining({ group_id: null, servings: 1 }));

    const missingRow = chain({ data: null, error: null });
    fromMock.mockReturnValueOnce(missingRow);
    await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('This entry was already deleted.');
  });

  it('undoes delete_food_log by reinserting the snapshot (handling FK fallback and 23505 idempotency)', async () => {
    const action: AgentAction = {
      server_recorded: true,
      id: 'a-del',
      user_id: USER_ID,
      created_at: '2026-11-23T12:00:00Z',
      client_id: null,
      agent_name: null,
      tool_name: 'delete_food_log',
      summary: 'Removed Protein Bar',
      undo_payload: {
        kind: 'delete_food_log',
        food_name: 'Protein Bar',
        calories: 200,
        deleted_row: {
          id: 'nl-9',
          date: '2026-11-23',
          logged_at: '2026-11-23T11:00:00Z',
          food_id: 'f-1',
          servings: 1,
          meal_type: 'snack',
          group_id: 'old-group',
          sort_order: 2,
          source: 'manual',
        },
      },
      undone_at: null,
    };

    const fkFail = chain({ data: null, error: { code: '23503', message: 'fk' } });
    const duplicate = chain({ data: null, error: { code: '23505', message: 'already exists' } });
    const markOk = chain({ data: null, error: null });
    fromMock
      .mockReturnValueOnce(fkFail)
      .mockReturnValueOnce(duplicate)
      .mockReturnValueOnce(markOk);

    await expect(undoAgentAction(USER_ID, action, new Date('2026-11-23T13:00:00Z'))).resolves.toEqual({
      undoneAt: '2026-11-23T13:00:00.000Z',
      affected: 'nutrition',
    });
    expect(duplicate.insert).toHaveBeenCalledWith(expect.objectContaining({ id: 'nl-9', group_id: null }));
  });

  it('undoes log_body_weight by deleting the manual measurement and returns early if already undone', async () => {
    const delWeight = chain({ data: null, error: null });
    const markOk = chain({ data: null, error: null });
    fromMock.mockImplementation((table: string) => (table === 'body_weight_measurements' ? delWeight : markOk));

    const action: AgentAction = {
      server_recorded: true,
      id: 'a-w',
      user_id: USER_ID,
      created_at: '2026-11-23T12:00:00Z',
      client_id: null,
      agent_name: null,
      tool_name: 'log_body_weight',
      summary: 'Logged body weight',
      undo_payload: { kind: 'log_body_weight', weight_id: 'w-9', kilograms: 81.5, measured_at: '2026-11-23T12:00:00Z' },
      undone_at: null,
    };

    const result = await undoAgentAction(USER_ID, action, new Date('2026-11-23T13:00:00Z'));
    expect(result).toEqual({ undoneAt: '2026-11-23T13:00:00.000Z', affected: 'weight' });
    expect(delWeight.eq).toHaveBeenCalledWith('source', 'manual');
    expect(delWeight.eq).toHaveBeenCalledWith('source_bundle', 'agent');
    expect(delWeight.eq).toHaveBeenCalledWith('external_id', 'agent:w-9');

    fromMock.mockClear();
    await expect(undoAgentAction(USER_ID, { ...action, undone_at: '2026-11-23T13:00:00.000Z' })).resolves.toEqual({
      undoneAt: '2026-11-23T13:00:00.000Z',
      affected: 'weight',
    });
    expect(fromMock).not.toHaveBeenCalled();
  });

  function correctedProduct() {
    const barcode = { external_source: 'barcode', external_id: '0012345678905' };
    const snap = normalizeAgentAction({
      server_recorded: true,
      id: 'change', user_id: USER_ID, created_at: '2026-11-23T12:00:00Z', tool_name: 'update_food', summary: 'Corrected yogurt',
      undo_payload: { kind: 'update_food', mode: 'barcode_snapshot', old_food_id: 'old', new_food_id: 'new', old_source: 'saved_meal', barcode },
    })!;
    const old = { id: 'old', user_id: USER_ID, name: 'Yogurt', calories: 130, protein: 15, carbs: 10, fat: 3, source: 'manual_entry', external_source: null, external_id: null };
    const corrected = { ...old, id: 'new', calories: 155, source: 'saved_meal', ...barcode };
    return { barcode, snap, old, corrected };
  }

  it('never falls back to ordinary Undo for a barcode correction with a missing or invalid link', () => {
    const { snap, barcode } = correctedProduct();
    expect(snap?.undo_payload).toMatchObject({ mode: 'barcode_snapshot', barcode });
    for (const invalid of [undefined, null, { ...barcode, external_id: ' ' }, { ...barcode, external_source: 'other' }]) {
      expect(normalizeAgentAction({ ...snap, undo_payload: { ...snap.undo_payload, barcode: invalid } })).toBeNull();
    }
  });

  it.each([true, false])('restores an unclaimed barcode after the corrected product was deleted (retained for old logs %s)', async (retained) => {
    const { barcode, snap, old } = correctedProduct();
    const read = chain({ data: retained ? [old, { ...old, id: 'new' }] : [old], error: null });
    const free = chain({ data: [], error: null });
    const restore = chain({ data: { id: old.id }, error: null });
    const mark = chain({ error: null });
    fromMock.mockReturnValueOnce(read).mockReturnValueOnce(free).mockReturnValueOnce(restore).mockReturnValueOnce(mark);
    await expect(undoAgentAction(USER_ID, snap)).resolves.toMatchObject({ affected: 'meals' });
    expect(free.eq).toHaveBeenCalledWith('user_id', USER_ID);
    expect(free.in).toHaveBeenCalledWith('external_id', expect.arrayContaining([barcode.external_id]));
    expect(restore.update).toHaveBeenCalledWith({ source: 'saved_meal', ...barcode });
    expect(restore.eq).toHaveBeenCalledWith('id', 'old');
    expect(restore.eq).toHaveBeenCalledWith('user_id', USER_ID);
    expect(restore.is).toHaveBeenCalledWith('external_id', null);
    expect(mark.update).toHaveBeenCalledOnce();
  });

  it('leaves a barcode on its newer product and explains how to review it', async () => {
    const { snap, old, corrected } = correctedProduct();
    const changedAgain = chain({ data: [old, { ...old, id: 'new' }], error: null });
    const taken = chain({ data: [{ ...corrected, id: 'newest' }], error: null });
    fromMock.mockReturnValueOnce(changedAgain).mockReturnValueOnce(taken);
    await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow(/scan.*barcode/i);
    expect(fromMock).toHaveBeenCalledTimes(2);
    expect(taken.update).not.toHaveBeenCalled();
  });

  it('does not report success if a product claims the barcode just before Undo', async () => {
    const { snap, old } = correctedProduct();
    const read = chain({ data: [old], error: null });
    const free = chain({ data: [], error: null });
    const conflict = chain({ data: null, error: { code: '23505' } });
    fromMock.mockReturnValueOnce(read).mockReturnValueOnce(free).mockReturnValueOnce(conflict);
    await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow(/scan.*barcode/i);
    expect(fromMock).toHaveBeenCalledTimes(3);
  });

  it('never treats an unsuccessful barcode lookup as an unclaimed product', async () => {
    const { snap, old } = correctedProduct();
    const read = chain({ data: [old], error: null });
    const offline = chain({ data: null, error: { message: 'offline' } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fromMock.mockReturnValueOnce(read).mockReturnValueOnce(offline);
      await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow(/connection/);
      expect(fromMock).toHaveBeenCalledTimes(2);
      expect(offline.update).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('puts a barcode back on Undo and can retry after a lost confirmation', async () => {
    const { barcode, snap, old, corrected } = correctedProduct();
    const read = chain({ data: [old, corrected], error: null });
    const mark = chain({ error: null });
    fromMock.mockReturnValueOnce(read);
    rpcMock.mockResolvedValueOnce({ error: new Error('Barcode in use') });
    await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow('Barcode in use');
    expect(fromMock).toHaveBeenCalledTimes(1);

    fromMock.mockReturnValueOnce(read).mockReturnValueOnce(mark);
    rpcMock.mockResolvedValueOnce({ data: { status: 'saved', food: { ...old, source: 'saved_meal', ...barcode } }, error: null });
    await expect(undoAgentAction(USER_ID, snap)).resolves.toMatchObject({ affected: 'meals' });
    expect(read.eq).toHaveBeenCalledWith('user_id', USER_ID);
    expect(rpcMock).toHaveBeenCalledWith('replace_saved_food', {
      p_previous: corrected, p_replacement: { ...old, source: 'saved_meal' }, p_restore: true,
    });
    expect(read.upsert).not.toHaveBeenCalled();
    expect(mark.update).toHaveBeenCalledOnce();

    // Retry when the move went through but confirmation was lost.
    const restored = chain({ data: [{ ...old, source: 'saved_meal', ...barcode }, { ...old, id: 'new' }], error: null });
    fromMock.mockReturnValueOnce(restored).mockReturnValueOnce(mark);
    await expect(undoAgentAction(USER_ID, snap)).resolves.toMatchObject({ affected: 'meals' });
    expect(mark.upsert).not.toHaveBeenCalled();
    expect(mark.update).toHaveBeenCalledTimes(2);
  });

  it('normalizes, formats, and undoes create_food and update_food (both snapshot and in_place modes)', async () => {
    const created = normalizeAgentAction({
      server_recorded: true,
      id: 'a-cf',
      user_id: USER_ID,
      created_at: new Date(2026, 10, 23, 15, 12).toISOString(),
      client_id: 'c1',
      agent_name: null,
      tool_name: 'create_food',
      summary: 'Saved Egg Panini',
      undo_payload: { kind: 'create_food', food_id: 'f-1', food_name: 'Egg Panini', calories: 490 },
      undone_at: null,
    });
    expect(created).not.toBeNull();
    expect(formatAgentActionDetail(created!, { todayKey: '2026-11-23', agentNamesByClientId: new Map([['c1', 'Claude']]) })).toBe(
      'Claude · 490 kcal · Saved food · Today, 3:12 PM',
    );

    const retireFood = chain({ data: null, error: null });
    const markOk = chain({ data: null, error: null });
    fromMock.mockImplementation((table: string) => (table === 'foods' ? retireFood : markOk));
    const undoCreated = await undoAgentAction(USER_ID, created!, new Date('2026-11-23T16:00:00Z'));
    expect(undoCreated).toEqual({ undoneAt: '2026-11-23T16:00:00.000Z', affected: 'meals' });
    expect(retireFood.update).toHaveBeenCalledWith({ source: 'manual_entry', external_source: null, external_id: null });

    const snapUpdate = normalizeAgentAction({
      server_recorded: true,
      id: 'a-uf1',
      user_id: USER_ID,
      created_at: new Date(2026, 10, 23, 15, 12).toISOString(),
      client_id: 'c1',
      agent_name: null,
      tool_name: 'update_food',
      summary: 'Updated Egg Panini',
      undo_payload: {
        kind: 'update_food',
        mode: 'snapshot',
        food_name: 'Egg Panini',
        new_food_id: 'f-2',
        old_food_id: 'f-1',
        old_source: 'saved_meal',
        old_calories: 450,
        new_calories: 520,
      },
      undone_at: null,
    });
    expect(formatAgentActionDetail(snapUpdate!, { todayKey: '2026-11-23', agentNamesByClientId: new Map([['c1', 'Claude']]) })).toBe(
      'Claude · 450 → 520 kcal · Today, 3:12 PM',
    );

    const retireNew = chain({ data: null, error: null });
    const restoreOld = chain({ data: null, error: null });
    const markSnap = chain({ data: null, error: null });
    fromMock
      .mockReturnValueOnce(retireNew)
      .mockReturnValueOnce(restoreOld)
      .mockReturnValueOnce(markSnap);
    await expect(undoAgentAction(USER_ID, snapUpdate!, new Date('2026-11-23T16:00:00Z'))).resolves.toEqual({
      undoneAt: '2026-11-23T16:00:00.000Z',
      affected: 'meals',
    });
    expect(retireNew.eq).toHaveBeenCalledWith('id', 'f-2');
    expect(restoreOld.update).toHaveBeenCalledWith({ source: 'saved_meal' });
    expect(restoreOld.eq).toHaveBeenCalledWith('id', 'f-1');

    const inPlaceUpdate = normalizeAgentAction({
      server_recorded: true,
      id: 'a-uf2',
      user_id: USER_ID,
      created_at: new Date(2026, 10, 23, 15, 12).toISOString(),
      client_id: 'c1',
      agent_name: null,
      tool_name: 'update_food',
      summary: 'Updated Egg Panini',
      undo_payload: {
        kind: 'update_food',
        mode: 'in_place',
        food_name: 'Egg Panini',
        food_id: 'f-2',
        old_calories: 520,
        new_calories: 560,
        before: {
          name: 'Egg Panini',
          calories: 520,
          protein: 32,
          carbs: 40,
          fat: 20,
          serving_size: 1,
          serving_unit: 'meal',
          description: null,
        },
      },
      undone_at: null,
    });
    const restoreInPlace = chain({ data: { id: 'f-2' }, error: null });
    const markInPlace = chain({ data: null, error: null });
    fromMock
      .mockReturnValueOnce(restoreInPlace)
      .mockReturnValueOnce(markInPlace);
    await expect(undoAgentAction(USER_ID, inPlaceUpdate!, new Date('2026-11-23T16:00:00Z'))).resolves.toEqual({
      undoneAt: '2026-11-23T16:00:00.000Z',
      affected: 'meals',
    });
    expect(restoreInPlace.update).toHaveBeenCalledWith(expect.objectContaining({ name: 'Egg Panini', calories: 520 }));
  });
});

it('undoes a set atomically and warns when the latest version has changed', async () => {
  const action = normalizeAgentAction({
    server_recorded: true,
    id: 'action', user_id: USER_ID, created_at: '2026-12-10T12:00:00Z', summary: 'Corrected Bench press',
    tool_name: 'update_workout_set', undo_payload: { kind: 'update_workout_set', workout_id: 'workout', set_id: 'set' },
  })!;
  expect(action.summary).toBe('Corrected Bench press');
  rpcMock.mockResolvedValueOnce({ data: null, error: null });
  await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('set changed');
  rpcMock.mockResolvedValueOnce({ data: '2026-12-10T12:15:00Z', error: null });
  await expect(undoAgentAction(USER_ID, action)).resolves.toMatchObject({ affected: 'workout' });
  expect(rpcMock).toHaveBeenCalledWith('undo_agent_set', { p_action: 'action' });
});

it('undoes a program change through the database, or says why the program was left alone', async () => {
  const row = { server_recorded: true, id: 'action', user_id: USER_ID, created_at: '2026-12-26T12:00:00Z', summary: 'Upper lower: added Bench press' };
  const [created, changed] = (['create_program', 'update_program'] as const).map((kind) => (
    normalizeAgentAction({ ...row, tool_name: kind, undo_payload: { kind, program_id: 'program' } })!));
  expect(formatAgentActionTitle(changed, 'lb')).toBe('Upper lower: added Bench press');
  expect(normalizeAgentAction({ ...row, tool_name: 'update_program', undo_payload: { kind: 'update_program' } })).toBeNull();
  rpcMock.mockResolvedValue({ data: null, error: null });
  await expect(undoAgentAction(USER_ID, created)).rejects.toThrow('so it was kept');
  await expect(undoAgentAction(USER_ID, changed)).rejects.toThrow('undo that one first');
  rpcMock.mockResolvedValue({ data: '2026-12-26T12:15:00Z', error: null });
  await expect(undoAgentAction(USER_ID, changed)).resolves.toEqual({ undoneAt: '2026-12-26T12:15:00Z', affected: 'program' });
  expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_program', { p_action: 'action' });
});
