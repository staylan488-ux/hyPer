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
    rpcMock.mockReset();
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
    rpcMock.mockResolvedValueOnce({ data: [...invalid, food], error: null });
    await expect(listAgentActions(USER_ID)).resolves.toEqual([food]);
  });

  it('lists recent actions and reports failed reads for retry', async () => {
    rpcMock.mockResolvedValueOnce({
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
    });
    const listed = await listAgentActions(USER_ID);
    expect(rpcMock).toHaveBeenCalledWith('recent_agent_actions', { p_limit: 20 });
    expect(listed).toMatchObject([{ id: 'a1', tool_name: 'log_body_weight' }]);

    rpcMock.mockResolvedValueOnce({ data: null, error: { code: 'PGRST205', message: 'not in schema cache' } });
    await expect(listAgentActions(USER_ID)).rejects.toMatchObject({ code: 'PGRST205' });

    rpcMock.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(listAgentActions(USER_ID)).rejects.toThrow('offline');
  });

  it('lets the server check and undo log_food without sending a client snapshot', async () => {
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
    const undoneAt = '2026-11-23T12:15:00Z';
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('latest edit is safe');
    rpcMock.mockResolvedValueOnce({ data: undoneAt, error: null });
    await expect(undoAgentAction(USER_ID, action)).resolves.toEqual({ undoneAt, affected: 'nutrition' });
    expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_entry', { p_action: action.id });
    await expect(undoAgentAction(USER_ID, { ...action, undone_at: undoneAt })).resolves.toMatchObject({ undoneAt });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('lets the server check and undo update_food_log without sending a client snapshot', async () => {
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
    const undoneAt = '2026-11-23T12:15:00Z';
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('latest edit is safe');
    rpcMock.mockResolvedValueOnce({ data: undoneAt, error: null });
    await expect(undoAgentAction(USER_ID, action)).resolves.toEqual({ undoneAt, affected: 'nutrition' });
    expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_entry', { p_action: action.id });
    await expect(undoAgentAction(USER_ID, { ...action, undone_at: undoneAt })).resolves.toMatchObject({ undoneAt });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('lets the server check and undo delete_food_log without sending a client snapshot', async () => {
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
    const undoneAt = '2026-11-23T12:15:00Z';
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('latest edit is safe');
    rpcMock.mockResolvedValueOnce({ data: undoneAt, error: null });
    await expect(undoAgentAction(USER_ID, action)).resolves.toEqual({ undoneAt, affected: 'nutrition' });
    expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_entry', { p_action: action.id });
    await expect(undoAgentAction(USER_ID, { ...action, undone_at: undoneAt })).resolves.toMatchObject({ undoneAt });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('lets the server check and undo log_body_weight without sending a client snapshot', async () => {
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
    const undoneAt = '2026-11-23T12:15:00Z';
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(undoAgentAction(USER_ID, action)).rejects.toThrow('latest edit is safe');
    rpcMock.mockResolvedValueOnce({ data: undoneAt, error: null });
    await expect(undoAgentAction(USER_ID, action)).resolves.toEqual({ undoneAt, affected: 'weight' });
    expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_entry', { p_action: action.id });
    await expect(undoAgentAction(USER_ID, { ...action, undone_at: undoneAt })).resolves.toMatchObject({ undoneAt });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(fromMock).not.toHaveBeenCalled();
  });

  function correctedProduct() {
    const barcode = { external_source: 'barcode', external_id: '0012345678905' };
    const snap = normalizeAgentAction({
      server_recorded: true,
      id: 'change', user_id: USER_ID, created_at: '2026-11-23T12:00:00Z', tool_name: 'update_food', summary: 'Corrected yogurt',
      undo_payload: { kind: 'update_food', mode: 'barcode_snapshot', old_food_id: 'old', new_food_id: 'new', old_source: 'saved_meal', barcode },
    })!;
    return { barcode, snap };
  }

  it('never falls back to ordinary Undo for a barcode correction with a missing or invalid link', () => {
    const { snap, barcode } = correctedProduct();
    expect(snap?.undo_payload).toMatchObject({ mode: 'barcode_snapshot', barcode });
    for (const invalid of [undefined, null, { ...barcode, external_id: ' ' }, { ...barcode, external_source: 'other' }]) {
      expect(normalizeAgentAction({ ...snap, undo_payload: { ...snap.undo_payload, barcode: invalid } })).toBeNull();
    }
  });

  it('keeps a later barcode edit and reports an interrupted reversal for retry', async () => {
    const { snap } = correctedProduct();
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow('Scan the barcode');
    rpcMock.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await expect(undoAgentAction(USER_ID, snap)).rejects.toThrow('offline');
    rpcMock.mockResolvedValueOnce({ data: '2026-11-23T12:15:00Z', error: null });
    await expect(undoAgentAction(USER_ID, snap)).resolves.toMatchObject({ affected: 'meals' });
    expect(fromMock).not.toHaveBeenCalled();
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
    for (const item of [created!, snapUpdate!, inPlaceUpdate!]) {
      const undoneAt = '2026-11-23T12:15:00Z';
      rpcMock.mockResolvedValueOnce({ data: undoneAt, error: null });
      await expect(undoAgentAction(USER_ID, item)).resolves.toEqual({ undoneAt, affected: 'meals' });
      expect(rpcMock).toHaveBeenLastCalledWith('undo_agent_entry', { p_action: item.id });
    }
    expect(fromMock).not.toHaveBeenCalled();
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
