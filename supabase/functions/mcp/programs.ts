// Changes to a training program, worked out in memory and saved whole in one
// go: the same rules as the app's own editor (src/stores/splitEditStore.ts).
// Saved rows stay exactly as they are unless a change is about them.

import { parseSetRangeNotes, serializeSetRangeNotes } from '../_shared/setRangeNotes.ts';
import { ToolValidationError, asRecord, parseNonEmptyString, parseUuidArg } from './input.ts';
import type { PlannedExerciseRow, ProgramDayDraft, ProgramDraft, ProgramExerciseDraft, ProgramRow } from './types.ts';

// agent_save_program refuses anything over these too.
const MAX_NAME = 120;
const MAX_TEXT = 2000;
const MAX_DAYS = 14;
const MAX_EXERCISES = 30;
const MAX_SETS = 10;
const MAX_REPS = 100;
const MAX_CHANGES = 50;

const TARGET_FIELDS = ['target_sets', 'target_sets_min', 'target_sets_max', 'target_reps_min', 'target_reps_max'];
const NEW_EXERCISE_FIELDS = ['exercise_id', ...TARGET_FIELDS, 'notes', 'superset_with_previous'];

/** What each change needs, and what else it takes. */
export const PROGRAM_CHANGES: Record<string, { needs: string[]; takes: string[] }> = {
  add_day: { needs: ['name'], takes: ['exercises', 'position'] },
  rename_day: { needs: ['day_id', 'name'], takes: [] },
  move_day: { needs: ['day_id', 'position'], takes: [] },
  remove_day: { needs: ['day_id'], takes: [] },
  add_exercise: { needs: ['day_id', 'exercise_id'], takes: [...NEW_EXERCISE_FIELDS.slice(1), 'position'] },
  update_exercise: { needs: ['planned_id'], takes: [...NEW_EXERCISE_FIELDS.slice(0, -1)] },
  move_exercise: { needs: ['planned_id'], takes: ['day_id', 'position'] },
  remove_exercise: { needs: ['planned_id'], takes: [] },
  pair_superset: { needs: ['planned_id', 'with_planned_id'], takes: [] },
  unpair_superset: { needs: ['planned_id'], takes: [] },
};

/* ── Reading ───────────────────────────────────────────────────────────── */

function formatExercise({ target_sets, notes, ...exercise }: PlannedExerciseRow) {
  const range = parseSetRangeNotes(notes, target_sets);
  return {
    ...exercise, target_sets: range.targetSets, target_sets_min: range.minSets, target_sets_max: range.maxSets,
    notes: range.baseNotes,
  };
}

export function formatProgram(program: ProgramRow) {
  return { ...program, days: program.days.map((day) => ({ ...day, exercises: day.exercises.map(formatExercise) })) };
}

/* ── Checking ──────────────────────────────────────────────────────────── */

function onlyFields(input: Record<string, unknown>, allowed: string[], label: string) {
  const extra = Object.keys(input).filter((key) => !allowed.includes(key));
  if (extra.length) throw new ToolValidationError(`${label} does not take ${extra.join(', ')}.`);
}

function parseList(value: unknown, label: string, max: number): unknown[] {
  if (!Array.isArray(value)) throw new ToolValidationError(`${label} must be a list.`);
  if (value.length > max) throw new ToolValidationError(`${label} can hold at most ${max}.`);
  return value;
}

function parseWhole(value: unknown, label: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ToolValidationError(`${label} must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/** Text that null or an empty string clears. */
function parseText(value: unknown, label: string): string | null {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  return parseNonEmptyString(value, label, MAX_TEXT);
}

/** An index to insert at, from a position counted from 1. The end without one. */
function parsePosition(value: unknown, length: number, label: string): number {
  return value === undefined ? length : parseWhole(value, `${label}: position`, length + 1) - 1;
}

/* ── Rows ──────────────────────────────────────────────────────────────── */

/** The row with the given targets, notes or movement in place of its own. */
function withTargets<T extends ProgramExerciseDraft>(row: T, input: Record<string, unknown>, label: string): T {
  const next = { ...row };
  if (input.exercise_id !== undefined) next.exercise_id = parseUuidArg(input.exercise_id, `${label}: exercise_id`).toLowerCase();
  const whole = (key: string, max: number) => (input[key] === undefined ? undefined : parseWhole(input[key], `${label}: ${key}`, max));

  if (input.notes !== undefined || TARGET_FIELDS.slice(0, 3).some((key) => input[key] !== undefined)) {
    const saved = parseSetRangeNotes(row.notes, row.target_sets);
    const ranged = saved.minSets !== saved.maxSets;
    const sets = whole('target_sets', MAX_SETS) ?? saved.targetSets;
    const min = whole('target_sets_min', MAX_SETS) ?? (ranged ? saved.minSets : Math.min(sets, whole('target_sets_max', MAX_SETS) ?? sets));
    const max = whole('target_sets_max', MAX_SETS) ?? (ranged ? saved.maxSets : Math.max(sets, min));
    if (min > sets || sets > max) {
      throw new ToolValidationError(`${label}: ${sets} sets is outside the range ${min} to ${max}. Give target_sets, target_sets_min and target_sets_max together.`);
    }
    const notes = input.notes === undefined ? saved.baseNotes : parseText(input.notes, `${label}: notes`);
    next.target_sets = sets;
    next.notes = serializeSetRangeNotes(notes, min, sets, max);
    if (next.notes && next.notes.length > MAX_TEXT) throw new ToolValidationError(`${label}: notes are too long.`);
  }
  if (input.target_reps_min !== undefined || input.target_reps_max !== undefined) {
    next.target_reps_min = whole('target_reps_min', MAX_REPS) ?? row.target_reps_min;
    next.target_reps_max = whole('target_reps_max', MAX_REPS) ?? row.target_reps_max;
    if (next.target_reps_min > next.target_reps_max) {
      throw new ToolValidationError(`${label}: ${next.target_reps_min} to ${next.target_reps_max} is not a rep range. Give target_reps_min and target_reps_max together.`);
    }
  }
  return next;
}

/** A superset shares its sets: gives a row the sets of its partner, keeping its own note. */
function withSetsOf<T extends ProgramExerciseDraft>(row: T, partner: ProgramExerciseDraft): T {
  const { minSets, targetSets, maxSets } = parseSetRangeNotes(partner.notes, partner.target_sets);
  return { ...row, target_sets: partner.target_sets, notes: serializeSetRangeNotes(row.notes, minSets, targetSets, maxSets) };
}

const paired = (one?: ProgramExerciseDraft, other?: ProgramExerciseDraft) =>
  Boolean(one?.superset_group_id && one.superset_group_id === other?.superset_group_id);

/** Puts rows into a day, never between the two of a superset. */
function insertRows(rows: ProgramExerciseDraft[], adding: ProgramExerciseDraft[], at: number, label: string) {
  if (paired(rows[at - 1], rows[at])) {
    throw new ToolValidationError(`${label}: position ${at + 1} is between two exercises of a superset. Use ${at} or ${at + 2}.`);
  }
  rows.splice(at, 0, ...adding);
}

function addExercise(rows: ProgramExerciseDraft[], input: Record<string, unknown>, at: number, label: string, newId: () => string) {
  parseUuidArg(input.exercise_id, `${label}: exercise_id`);
  if (input.superset_with_previous !== undefined && typeof input.superset_with_previous !== 'boolean') {
    throw new ToolValidationError(`${label}: superset_with_previous must be true or false.`);
  }
  const blank = { id: null, exercise_id: '', target_sets: 3, target_reps_min: 8, target_reps_max: 12, notes: null, superset_group_id: null };
  if (!input.superset_with_previous) {
    insertRows(rows, [withTargets(blank, input, label)], at, label);
    return;
  }
  const partner = rows[at - 1];
  if (!partner) throw new ToolValidationError(`${label}: there is no exercise before it to superset with.`);
  if (partner.superset_group_id) throw new ToolValidationError(`${label}: the exercise before it is already in a superset. A superset is two exercises.`);
  const start = withSetsOf({ ...blank, target_reps_min: partner.target_reps_min, target_reps_max: partner.target_reps_max }, partner);
  const row = withTargets(start, input, label);
  if (JSON.stringify(withSetsOf(row, partner)) !== JSON.stringify(row)) {
    throw new ToolValidationError(`${label}: a superset shares its sets. Leave the sets out to use those of the exercise before it.`);
  }
  partner.superset_group_id = newId();
  rows.splice(at, 0, { ...row, superset_group_id: partner.superset_group_id });
}

function addDay(days: ProgramDayDraft[], input: Record<string, unknown>, at: number, label: string, newId: () => string) {
  const day: ProgramDayDraft = { id: null, name: parseNonEmptyString(input.name, `${label}: name`, MAX_NAME), exercises: [] };
  parseList(input.exercises ?? [], `${label}: exercises`, MAX_EXERCISES).forEach((raw, index) => {
    const itemLabel = `${label}, exercise ${index + 1}`;
    const item = asRecord(raw, itemLabel);
    onlyFields(item, NEW_EXERCISE_FIELDS, itemLabel);
    addExercise(day.exercises, item, day.exercises.length, itemLabel, newId);
  });
  days.splice(at, 0, day);
}

/* ── Changes ───────────────────────────────────────────────────────────── */

function applyChange(days: ProgramDayDraft[], raw: unknown, label: string, newId: () => string) {
  const { action, ...input } = asRecord(raw, label);
  const shape = typeof action === 'string' && Object.hasOwn(PROGRAM_CHANGES, action) ? PROGRAM_CHANGES[action] : null;
  if (!shape) throw new ToolValidationError(`${label}: action must be one of ${Object.keys(PROGRAM_CHANGES).join(', ')}.`);
  const named = `${label} (${action})`;
  const missing = shape.needs.filter((key) => input[key] === undefined);
  if (missing.length) throw new ToolValidationError(`${named} needs ${missing.join(', ')}.`);
  onlyFields(input, [...shape.needs, ...shape.takes], named);

  const findDay = (): ProgramDayDraft => {
    const id = parseUuidArg(input.day_id, `${named}: day_id`).toLowerCase();
    const day = days.find((entry) => entry.id === id);
    if (!day) throw new ToolValidationError(`${named}: this program has no day with that day_id.`);
    return day;
  };
  const findRow = (field = 'planned_id') => {
    const id = parseUuidArg(input[field], `${named}: ${field}`).toLowerCase();
    for (const day of days) {
      const index = day.exercises.findIndex((entry) => entry.id === id);
      if (index >= 0) return { day, index, row: day.exercises[index] };
    }
    throw new ToolValidationError(`${named}: this program has no planned exercise with that ${field}. It is not the exercise_id.`);
  };
  /** The rows of a superset, or the one row. */
  const block = ({ day, row }: ReturnType<typeof findRow>) => (
    row.superset_group_id ? day.exercises.filter((entry) => paired(entry, row)) : [row]);
  const unpair = (rows: ProgramExerciseDraft[]) => rows.forEach((entry) => { entry.superset_group_id = null; });

  switch (action) {
    case 'add_day':
      addDay(days, input, parsePosition(input.position, days.length, named), named, newId);
      return;
    case 'rename_day':
      findDay().name = parseNonEmptyString(input.name, `${named}: name`, MAX_NAME);
      return;
    case 'move_day': {
      const day = findDay();
      days.splice(days.indexOf(day), 1);
      days.splice(parsePosition(input.position, days.length, named), 0, day);
      return;
    }
    case 'remove_day':
      days.splice(days.indexOf(findDay()), 1);
      return;
    case 'add_exercise': {
      const rows = findDay().exercises;
      addExercise(rows, input, parsePosition(input.position, rows.length, named), named, newId);
      return;
    }
    case 'update_exercise': {
      const found = findRow();
      const next = withTargets(found.row, input, named);
      for (const partner of block(found)) {
        const rows = found.day.exercises;
        rows[rows.indexOf(partner)] = partner === found.row ? next
          : TARGET_FIELDS.slice(0, 3).some((key) => input[key] !== undefined) ? withSetsOf(partner, next) : partner;
      }
      return;
    }
    case 'move_exercise': {
      const found = findRow();
      const moving = block(found);
      const target = input.day_id === undefined ? found.day : findDay();
      found.day.exercises = found.day.exercises.filter((entry) => !moving.includes(entry));
      insertRows(target.exercises, moving, parsePosition(input.position, target.exercises.length, named), named);
      return;
    }
    case 'remove_exercise': {
      const found = findRow();
      const rest = block(found).filter((entry) => entry !== found.row);
      if (rest.length === 1) unpair(rest);
      found.day.exercises.splice(found.index, 1);
      return;
    }
    case 'pair_superset': {
      const first = findRow();
      const second = findRow('with_planned_id');
      if (first.row === second.row) throw new ToolValidationError(`${named}: a superset is two different exercises.`);
      if (first.day !== second.day) throw new ToolValidationError(`${named}: both exercises must be on the same day. Move one first.`);
      if (first.row.superset_group_id || second.row.superset_group_id) {
        throw new ToolValidationError(`${named}: one of them is already in a superset. Use unpair_superset first.`);
      }
      const rows = first.day.exercises;
      first.row.superset_group_id = newId();
      rows.splice(second.index, 1);
      rows.splice(rows.indexOf(first.row) + 1, 0, { ...withSetsOf(second.row, first.row), superset_group_id: first.row.superset_group_id });
      return;
    }
    case 'unpair_superset': {
      const found = findRow();
      if (!found.row.superset_group_id) throw new ToolValidationError(`${named}: that exercise is not in a superset.`);
      unpair(block(found));
    }
  }
}

function checkProgram(draft: ProgramDraft, names: Map<string, string | null> = new Map()): ProgramDraft {
  if (!draft.days.length) throw new ToolValidationError('A program needs at least one day.');
  if (draft.days.length > MAX_DAYS) throw new ToolValidationError(`A program can have at most ${MAX_DAYS} days.`);
  for (const day of draft.days) {
    if (day.exercises.length > MAX_EXERCISES) throw new ToolValidationError(`${day.name} can hold at most ${MAX_EXERCISES} exercises.`);
    const seen = new Set<string>();
    for (const { exercise_id: id } of day.exercises) {
      if (seen.has(id)) throw new ToolValidationError(`${names.get(id) ?? `Exercise ${id}`} would be on ${day.name} twice. A day holds each exercise once.`);
      seen.add(id);
    }
  }
  return draft;
}

export function newProgram(args: Record<string, unknown>, newId: () => string): ProgramDraft {
  onlyFields(args, ['name', 'description', 'days'], 'create_program');
  const draft: ProgramDraft = {
    name: parseNonEmptyString(args.name, 'name', MAX_NAME), description: parseText(args.description, 'description'), days: [],
  };
  parseList(args.days, 'days', MAX_DAYS).forEach((raw, index) => {
    const label = `Day ${index + 1}`;
    const day = asRecord(raw, label);
    onlyFields(day, ['name', 'exercises'], label);
    addDay(draft.days, day, index, label, newId);
  });
  return checkProgram(draft);
}

/** The program after every change, in the order given. One that cannot be made stops them all. */
export function changeProgram(program: ProgramRow, args: Record<string, unknown>, newId: () => string): ProgramDraft {
  onlyFields(args, ['name', 'description', 'changes'], 'update_program');
  const names = new Map<string, string | null>();
  const draft: ProgramDraft = {
    name: args.name === undefined ? program.name : parseNonEmptyString(args.name, 'name', MAX_NAME),
    description: args.description === undefined ? program.description : parseText(args.description, 'description'),
    days: program.days.map((day) => ({
      id: day.id, name: day.name,
      exercises: day.exercises.map((row) => {
        names.set(row.exercise_id, row.exercise);
        return {
          id: row.planned_id, exercise_id: row.exercise_id, target_sets: row.target_sets, target_reps_min: row.target_reps_min,
          target_reps_max: row.target_reps_max, notes: row.notes, superset_group_id: row.superset_group_id,
        };
      }),
    })),
  };
  parseList(args.changes ?? [], 'changes', MAX_CHANGES).forEach((change, index) => applyChange(draft.days, change, `Change ${index + 1}`, newId));
  return checkProgram(draft, names);
}
