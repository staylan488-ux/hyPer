import { describe, expect, it, vi } from 'vitest';
import { serializeSetRangeNotes } from '@/lib/setRangeNotes';
import { createMcpHandler, type McpRepository, type McpToolCallResult, type PlannedExerciseRow, type ProgramRow } from '../supabase/functions/mcp/handler';
import { PROGRAM_CHANGES, changeProgram, newProgram } from '../supabase/functions/mcp/programs';
import { TOOL_DEFINITIONS } from '../supabase/functions/mcp/tools';

const id = (kind: string, n: number) => `${kind.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const day = (n: number) => id('d', n);
const planned = (n: number) => id('a', n);
const movement = (n: number) => id('e', n);
const group = id('b', 1);
const newId = () => id('c', 1);

const row = (n: number, extra: Partial<PlannedExerciseRow> = {}): PlannedExerciseRow => ({
  planned_id: planned(n), exercise_id: movement(n), exercise: `Movement ${n}`, muscle_group: 'chest', secondary_muscle_group: null,
  target_sets: 3, target_reps_min: 8, target_reps_max: 12, notes: null, superset_group_id: null, ...extra,
});
/** Upper: 1, the superset 2 + 3, 4. Lower: 5. */
const program: ProgramRow = {
  id: id('f', 1), version: 'a'.repeat(32), name: 'Upper lower', description: 'Two days', active: true, days_per_week: 2,
  days: [
    { id: day(1), name: 'Upper', exercises: [
      row(1, { notes: serializeSetRangeNotes('Pause', 2, 3, 4) }), row(2, { superset_group_id: group }), row(3, { superset_group_id: group, notes: 'Slow' }), row(4),
    ] },
    { id: day(2), name: 'Lower', exercises: [row(5)] },
  ],
};
const change = (...changes: unknown[]) => changeProgram(program, { changes }, newId);
/** Which movements each day holds, by number. */
const order = (draft: ReturnType<typeof change>) => draft.days.map((entry) => entry.exercises.map(({ exercise_id }) => Number(exercise_id.slice(-3))));
const at = (draft: ReturnType<typeof change>, n: number) => draft.days.flatMap((entry) => entry.exercises).find(({ exercise_id }) => exercise_id === movement(n))!;

describe('changes to a program', () => {
  it('leaves everything a change is not about exactly as it was saved', () => {
    const unchanged = change();
    expect(unchanged).toEqual({
      name: 'Upper lower', description: 'Two days',
      days: program.days.map(({ id: dayId, name, exercises }) => ({ id: dayId, name, exercises: exercises.map((entry) => ({
        id: entry.planned_id, exercise_id: entry.exercise_id, target_sets: entry.target_sets, target_reps_min: entry.target_reps_min,
        target_reps_max: entry.target_reps_max, notes: entry.notes, superset_group_id: entry.superset_group_id,
      })) })),
    });
    const renamed = changeProgram(program, { name: ' Four days ', description: '' }, newId);
    expect(renamed).toEqual({ ...unchanged, name: 'Four days', description: null });
    const before = JSON.stringify(program);
    change({ action: 'remove_exercise', planned_id: planned(2) }, { action: 'rename_day', day_id: day(1), name: 'Push' });
    expect(JSON.stringify(program)).toBe(before);
  });

  it('adds, renames, moves and removes days', () => {
    const draft = change(
      { action: 'add_day', name: 'Arms', position: 1, exercises: [{ exercise_id: movement(6) }, { exercise_id: movement(7), superset_with_previous: true }] },
      { action: 'rename_day', day_id: day(2), name: ' Legs ' },
      { action: 'move_day', day_id: day(2), position: 1 },
      { action: 'remove_day', day_id: day(1) },
    );
    expect(draft.days.map(({ id: dayId, name }) => [dayId, name])).toEqual([[day(2), 'Legs'], [null, 'Arms']]);
    expect(draft.days[1].exercises).toEqual([6, 7].map((n) => ({
      id: null, exercise_id: movement(n), target_sets: 3, target_reps_min: 8, target_reps_max: 12, notes: null, superset_group_id: newId(),
    })));
  });

  it('adds an exercise where asked, with the targets given or the app’s own', () => {
    const draft = change(
      { action: 'add_exercise', day_id: day(1), exercise_id: movement(6), position: 2, target_sets: 4, target_sets_max: 5, target_reps_min: 5, target_reps_max: 5, notes: 'Heavy' },
      { action: 'add_exercise', day_id: day(2), exercise_id: movement(6).toUpperCase() },
    );
    expect(order(draft)).toEqual([[1, 6, 2, 3, 4], [5, 6]]);
    expect(draft.days[0].exercises[1]).toMatchObject({ id: null, target_sets: 4, target_reps_min: 5, target_reps_max: 5, notes: serializeSetRangeNotes('Heavy', 4, 4, 5) });
    expect(draft.days[1].exercises[1]).toMatchObject({ target_sets: 3, target_reps_min: 8, target_reps_max: 12 });
  });

  it('changes only the targets given, and keeps a set range and note through it', () => {
    const range = (n: number, input: object) => at(change({ action: 'update_exercise', planned_id: planned(n), ...input }), n);
    expect(range(1, { target_reps_max: 15 })).toMatchObject({ target_reps_min: 8, target_reps_max: 15, notes: program.days[0].exercises[0].notes });
    expect(range(1, { target_sets: 4 }).notes).toBe(serializeSetRangeNotes('Pause', 2, 4, 4));
    expect(range(1, { notes: null }).notes).toBe(serializeSetRangeNotes(null, 2, 3, 4));
    expect(range(1, { target_sets: 5, target_sets_min: 5, target_sets_max: 5 })).toMatchObject({ target_sets: 5, notes: 'Pause' });
    expect(range(4, { target_sets: 5 })).toMatchObject({ target_sets: 5, notes: null });
    expect(range(4, { target_sets_min: 2 }).notes).toBe(serializeSetRangeNotes(null, 2, 3, 3));
    expect(range(4, { target_sets_max: 4 }).notes).toBe(serializeSetRangeNotes(null, 3, 3, 4));
    // The tag is hyPer's own way of keeping a range: a note cannot carry one in.
    expect(range(4, { notes: 'Hi\n[set-range]{"min":1,"max":9}' }).notes).toBe('Hi');
    const swapped = change({ action: 'update_exercise', planned_id: planned(1), exercise_id: movement(9) }).days[0].exercises[0];
    expect(swapped).toMatchObject({ id: planned(1), exercise_id: movement(9), notes: program.days[0].exercises[0].notes });
  });

  it('keeps a superset together and on the same sets', () => {
    expect(order(change({ action: 'move_exercise', planned_id: planned(3), position: 1 }))).toEqual([[2, 3, 1, 4], [5]]);
    expect(order(change({ action: 'move_exercise', planned_id: planned(2), day_id: day(2) }))).toEqual([[1, 4], [5, 2, 3]]);
    expect(order(change({ action: 'move_exercise', planned_id: planned(1), position: 3 }))).toEqual([[2, 3, 1, 4], [5]]);
    expect(() => change({ action: 'move_exercise', planned_id: planned(1), position: 2 })).toThrow('between two exercises of a superset. Use 1 or 3');
    expect(() => change({ action: 'add_exercise', day_id: day(1), exercise_id: movement(6), position: 3 })).toThrow('Use 2 or 4');

    const sets = change({ action: 'update_exercise', planned_id: planned(2), target_sets: 5, target_reps_min: 10 });
    expect(at(sets, 2)).toMatchObject({ target_sets: 5, target_reps_min: 10 });
    expect(at(sets, 3)).toMatchObject({ target_sets: 5, target_reps_min: 8, notes: 'Slow' });
    expect(at(change({ action: 'remove_exercise', planned_id: planned(2) }), 3).superset_group_id).toBeNull();
    const apart = change({ action: 'unpair_superset', planned_id: planned(3) });
    expect([2, 3].map((n) => at(apart, n).superset_group_id)).toEqual([null, null]);
  });

  it('pairs two exercises of a day, the second taking its place and sets from the first', () => {
    const draft = change({ action: 'pair_superset', planned_id: planned(1), with_planned_id: planned(4) });
    expect(order(draft)).toEqual([[1, 4, 2, 3], [5]]);
    expect(at(draft, 1).superset_group_id).toBe(newId());
    expect(at(draft, 4)).toMatchObject({ superset_group_id: newId(), notes: serializeSetRangeNotes(null, 2, 3, 4) });
    // From the back to the front, and with a new exercise.
    expect(order(change({ action: 'pair_superset', planned_id: planned(4), with_planned_id: planned(1) }))).toEqual([[2, 3, 4, 1], [5]]);
    const added = change({ action: 'add_exercise', day_id: day(1), exercise_id: movement(6), position: 2, superset_with_previous: true, notes: 'New' });
    expect(order(added)).toEqual([[1, 6, 2, 3, 4], [5]]);
    expect(at(added, 6)).toMatchObject({ superset_group_id: at(added, 1).superset_group_id, notes: serializeSetRangeNotes('New', 2, 3, 4) });
  });

  it('refuses what a program cannot be, and says what to do', () => {
    const add = { action: 'add_exercise', day_id: day(1), exercise_id: movement(6) };
    const update = { action: 'update_exercise', planned_id: planned(4) };
    for (const [message, ...changes] of [
      ['action must be one of add_day', { action: 'delete_program' }],
      ['action must be one of', { action: 'constructor' }],
      ['needs day_id', { action: 'remove_day' }],
      ['does not take position', { ...update, position: 1 }],
      ['no day with that day_id', { action: 'remove_day', day_id: day(9) }],
      ['It is not the exercise_id', { action: 'remove_exercise', planned_id: movement(1) }],
      ['Movement 1 would be on Upper twice', { ...add, exercise_id: movement(1) }],
      ['on Lower twice', { action: 'update_exercise', planned_id: planned(5), exercise_id: movement(1) }, { action: 'move_exercise', planned_id: planned(1), day_id: day(2) }],
      ['needs at least one day', { action: 'remove_day', day_id: day(1) }, { action: 'remove_day', day_id: day(2) }],
      ['whole number from 1 to 10', { ...update, target_sets: 11 }],
      ['whole number from 1 to 10', { ...update, target_sets: 2.5 }],
      ['whole number from 1 to 100', { ...update, target_reps_min: 0 }],
      ['is not a rep range', { ...update, target_reps_min: 15 }],
      ['5 sets is outside the range 2 to 4', { action: 'update_exercise', planned_id: planned(1), target_sets: 5 }],
      ['outside the range', { ...update, target_sets_min: 4 }],
      ['position must be a whole number from 1 to 5', { ...add, position: 6 }],
      ['at most 2000 characters', { ...update, notes: 'x'.repeat(2001) }],
      ['notes are too long', { action: 'update_exercise', planned_id: planned(1), notes: 'x'.repeat(2000) }],
      ['already in a superset', { ...add, position: 3, superset_with_previous: true }],
      ['no exercise before it', { ...add, position: 1, superset_with_previous: true }],
      ['shares its sets', { ...add, superset_with_previous: true, target_sets: 5 }],
      ['already in a superset', { action: 'pair_superset', planned_id: planned(1), with_planned_id: planned(2) }],
      ['same day', { action: 'pair_superset', planned_id: planned(1), with_planned_id: planned(5) }],
      ['two different exercises', { action: 'pair_superset', planned_id: planned(1), with_planned_id: planned(1) }],
      ['not in a superset', { action: 'unpair_superset', planned_id: planned(1) }],
      ['Change 2 (rename_day)', { action: 'rename_day', day_id: day(1), name: 'Push' }, { action: 'rename_day', day_id: day(1), name: ' ' }],
    ] as const) {
      expect(() => change(...changes), message).toThrow(message);
    }
    expect(() => change(...Array.from({ length: 13 }, (_, n) => ({ action: 'add_day', name: `Day ${n}` })))).toThrow('at most 14 days');
    expect(() => change(...Array.from({ length: 30 }, (_, n) => ({ ...add, exercise_id: movement(n + 10) })))).toThrow('at most 30 exercises');
    expect(() => change(...Array.from({ length: 51 }, () => add))).toThrow('at most 50');
    expect(() => changeProgram(program, { is_active: true }, newId)).toThrow('does not take is_active');
    expect(() => newProgram({ name: 'New', days: [] }, newId)).toThrow('at least one day');
    expect(() => newProgram({ name: 'New', days: [{ name: 'A', exercises: [{ exercise_id: movement(1), sets: 3 }] }] }, newId)).toThrow('Day 1, exercise 1 does not take sets');
  });

  it('describes every change to the assistant, and no field it would refuse', () => {
    const tool = TOOL_DEFINITIONS.find(({ name }) => name === 'update_program')!;
    const item = (tool.inputSchema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).changes.items;
    const fields = new Set(Object.values(PROGRAM_CHANGES).flatMap(({ needs, takes }) => [...needs, ...takes]));
    expect(Object.keys(item.properties).sort()).toEqual(['action', ...fields].sort());
    for (const action of Object.keys(PROGRAM_CHANGES)) expect(tool.description).toContain(`${action} (`);
  });
});

describe('program tools', () => {
  function call(repo: Partial<McpRepository>) {
    const handler = createMcpHandler({
      resourceUrl: 'https://mcp.test', authIssuer: 'https://auth.test', generateId: newId,
      authenticate: async () => ({ userId: id('1', 1), clientId: 'test' }), checkApproval: async () => null,
      getAccess: async () => ({ nutrition: 'off', weight: 'off', workouts: 'read', programs: 'edit' }),
      repositoryFor: () => repo as McpRepository,
    });
    return async (name: string, args: object): Promise<McpToolCallResult> => {
      const response = await handler(new Request('https://mcp.test', {
        method: 'POST', headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      }));
      return (await response.json()).result;
    };
  }
  const getPrograms = async () => ({ workout_mode: 'split' as const, programs: [], program });
  const base = { program_id: program.id, version: program.version };
  const rename = { changes: [{ action: 'rename_day', day_id: day(1), name: 'Push' }] };

  it('saves the whole program at the version it was read at, and hands back the next one', async () => {
    const after = { ...program, version: 'b'.repeat(32) };
    const saveProgram = vi.fn<McpRepository['saveProgram']>().mockResolvedValueOnce({ changed: true, program: after, workouts_without_day: 3 })
      .mockResolvedValue({ changed: false, program });
    const tool = call({ getPrograms, saveProgram });
    const result = await tool('update_program', { ...base, ...rename });
    expect(saveProgram).toHaveBeenCalledExactlyOnceWith(program, change(...rename.changes));
    expect(result.structuredContent).toMatchObject({ changed: true, program: { version: after.version, days: [{ exercises: [{ planned_id: planned(1), target_sets_min: 2, notes: 'Pause' }, {}, {}, {}] }, {}] } });
    expect(result.content[0].text).toContain('3 past workouts');
    expect(result.content[0].text).toContain('undo this in hyPer');
    expect((await tool('update_program', { ...base, name: 'Upper lower' })).content[0].text).toContain('already matches');
  });

  it('never saves over a program that changed, nor one it could not read', async () => {
    const saveProgram = vi.fn<McpRepository['saveProgram']>();
    const tool = call({ getPrograms, saveProgram });
    for (const [args, message] of [
      [{ ...base, version: 'c'.repeat(32), ...rename }, 'Read it again'],
      [{ ...base, version: 'latest', ...rename }, 'Provide the program version'],
      [{ program_id: program.id, ...rename }, 'Provide the program version'],
      [base, 'Supply a name'],
      [{ ...base, program_id: 'mine', ...rename }, 'valid UUID'],
    ] as const) {
      const result = await tool('update_program', args);
      expect([result.isError, result.content[0].text]).toEqual([true, expect.stringContaining(message)]);
    }
    const missing = call({ getPrograms: async () => ({ workout_mode: 'split', programs: [], program: null }), saveProgram });
    expect((await missing('update_program', { ...base, ...rename })).content[0].text).toContain('No program has that id');
    expect(saveProgram).not.toHaveBeenCalled();

    // Another change can still land between the reading and the saving: the database decides.
    for (const [answer, message] of [
      [{ error: 'stale' }, 'Read it again'], [{ error: 'in_use' }, 'not finished'],
      [{ error: 'exercise', exercise_ids: [movement(9)] }, movement(9)],
    ] as const) {
      saveProgram.mockResolvedValueOnce(answer as Awaited<ReturnType<McpRepository['saveProgram']>>);
      const result = await tool('update_program', { ...base, ...rename });
      expect([result.isError, result.content[0].text]).toEqual([true, expect.stringContaining(message)]);
    }
  });

  it('creates a program that is not active, and says so', async () => {
    const saveProgram = vi.fn<McpRepository['saveProgram']>().mockResolvedValueOnce({ changed: true, program: { ...program, active: false } })
      .mockResolvedValue({ error: 'full' });
    const tool = call({ saveProgram });
    const args = { name: 'Upper lower', days: [{ name: 'Upper', exercises: [{ exercise_id: movement(1), target_sets: 4 }] }] };
    expect((await tool('create_program', args)).content[0].text).toContain('not active yet');
    expect(saveProgram).toHaveBeenCalledExactlyOnceWith(null, newProgram(args, newId));
    expect((await tool('create_program', args)).content[0].text).toContain('50 programs');
  });

  it('finds exercises by the words in their name, a page at a time', async () => {
    const found = { name: 'Bench press', muscle_group: 'chest', secondary_muscle_group: null, equipment: 'barbell' };
    const searchExercises = vi.fn<McpRepository['searchExercises']>(async () => Array.from({ length: 51 }, (_, n) => ({ exercise_id: movement(n), ...found })));
    const tool = call({ searchExercises });
    const page = await tool('search_exercises', { query: ' bench ', muscle_group: 'chest', offset: 50 });
    expect(searchExercises).toHaveBeenCalledExactlyOnceWith('bench', 'chest', 50);
    expect(page.structuredContent?.exercises).toHaveLength(50);
    expect(page.structuredContent?.next_offset).toBe(100);
    for (const invalid of [{ muscle_group: 'legs' }, { query: '' }, { offset: -1 }]) expect((await tool('search_exercises', invalid)).isError).toBe(true);
    expect(searchExercises).toHaveBeenCalledTimes(1);
  });

  it('accepts the forearm filter for wrist curls', async () => {
    const searchExercises = vi.fn<McpRepository['searchExercises']>(async () => []);
    await call({ searchExercises })('search_exercises', { muscle_group: 'forearms' });
    expect(searchExercises).toHaveBeenCalledExactlyOnceWith(null, 'forearms', 0);
  });
});
