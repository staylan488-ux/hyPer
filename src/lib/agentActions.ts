// Recent AI agent actions (public.agent_actions): read, format, and 1-tap Undo.
//
// Like macro_target_changes, the table is optional on pre-migration backends:
// when agent_actions does not exist yet (PGRST205 / 42P01), reads return an
// empty list quietly instead of surfacing an error.
import { format } from 'date-fns';

import { findSavedFoodByBarcode } from '@/lib/savedBarcodeFoods';
import { supabase } from '@/lib/supabase';
import { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';

export type AgentActionToolName =
  | 'create_program'
  | 'update_program'
  | 'update_workout_set'
  | 'log_food'
  | 'update_food_log'
  | 'delete_food_log'
  | 'log_body_weight'
  | 'create_food'
  | 'update_food';

export type AgentMealName = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export type AgentUndoPayload =
  | { kind: 'create_program' | 'update_program'; program_id: string }
  | { kind: 'update_workout_set'; workout_id: string; set_id: string }
  | {
      kind: 'log_food';
      date: string;
      meal: AgentMealName;
      log_ids: string[];
      total_calories: number;
      item_count: number;
      first_food_name: string;
    }
  | {
      kind: 'update_food_log';
      food_name: string;
      before: {
        id: string;
        date: string;
        logged_at: string | null;
        servings: number;
        meal_type: AgentMealName | null;
        group_id: string | null;
        sort_order: number;
      };
      after: {
        date: string;
        logged_at: string | null;
        servings: number;
        meal_type: AgentMealName | null;
      };
    }
  | {
      kind: 'delete_food_log';
      food_name: string;
      calories: number;
      deleted_row: {
        id: string;
        date: string;
        logged_at: string | null;
        food_id: string;
        servings: number;
        meal_type: AgentMealName | null;
        group_id: string | null;
        sort_order: number;
        source: string;
      };
    }
  | {
      kind: 'log_body_weight';
      weight_id: string;
      kilograms: number;
      measured_at: string;
    }
  | {
      kind: 'create_food';
      food_id: string;
      food_name: string;
      calories: number;
    }
  | ({
      kind: 'update_food';
      food_name: string;
      new_food_id: string;
      old_food_id: string;
      old_source: string;
      old_calories: number;
      new_calories: number;
    } & (
      | { mode: 'snapshot'; barcode?: never }
      | { mode: 'barcode_snapshot'; barcode: { external_source: string; external_id: string } }
    ))
  | {
      kind: 'update_food';
      mode: 'in_place';
      food_name: string;
      food_id: string;
      old_calories: number;
      new_calories: number;
      before: {
        name: string;
        calories: number;
        protein: number;
        carbs: number;
        fat: number;
        serving_size: number;
        serving_unit: string;
        description: string | null;
      };
    };

export interface AgentAction {
  id: string;
  user_id: string;
  created_at: string;
  client_id: string | null;
  agent_name: string | null;
  tool_name: AgentActionToolName;
  summary: string;
  undo_payload: AgentUndoPayload;
  undone_at: string | null;
}

export const MAX_RECENT_AGENT_ACTIONS = 20;

const TABLE = 'agent_actions';
const VALID_TOOLS = new Set<AgentActionToolName>([
  'create_program',
  'update_program',
  'update_workout_set',
  'log_food',
  'update_food_log',
  'delete_food_log',
  'log_body_weight',
  'create_food',
  'update_food',
]);
const VALID_MEALS = new Set<AgentMealName>(['breakfast', 'lunch', 'dinner', 'snack']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asMeal(value: unknown): AgentMealName | null {
  return typeof value === 'string' && VALID_MEALS.has(value as AgentMealName) ? (value as AgentMealName) : null;
}

function asFiniteNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeUndoPayload(raw: unknown): AgentUndoPayload | null {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null;

  // The database keeps the program as it was, and checks that nothing changed since.
  if (raw.kind === 'create_program' || raw.kind === 'update_program') {
    return typeof raw.program_id === 'string' && raw.program_id ? { kind: raw.kind, program_id: raw.program_id } : null;
  }

  // The database keeps and validates the two snapshots for a set correction.
  if (raw.kind === 'update_workout_set') {
    if (typeof raw.workout_id !== 'string' || !raw.workout_id || typeof raw.set_id !== 'string' || !raw.set_id) return null;
    return { kind: raw.kind, workout_id: raw.workout_id, set_id: raw.set_id };
  }

  if (raw.kind === 'log_food') {
    const logIds = Array.isArray(raw.log_ids)
      ? raw.log_ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const meal = asMeal(raw.meal) ?? 'snack';
    const date = typeof raw.date === 'string' ? raw.date : '';
    const totalCalories = asFiniteNumber(raw.total_calories) ?? 0;
    const itemCount = Math.max(logIds.length, Math.round(asFiniteNumber(raw.item_count) ?? logIds.length));
    const firstFoodName = typeof raw.first_food_name === 'string' ? raw.first_food_name : '';
    if (logIds.length === 0) return null;
    return {
      kind: 'log_food',
      date,
      meal,
      log_ids: logIds,
      total_calories: totalCalories,
      item_count: itemCount,
      first_food_name: firstFoodName,
    };
  }

  if (raw.kind === 'update_food_log') {
    if (!isRecord(raw.before) || !isRecord(raw.after)) return null;
    const id = typeof raw.before.id === 'string' ? raw.before.id.trim() : '';
    const date = typeof raw.before.date === 'string' ? raw.before.date : '';
    const servings = asFiniteNumber(raw.before.servings);
    const afterServings = asFiniteNumber(raw.after.servings);
    if (!id || !date || servings === null || afterServings === null) return null;
    return {
      kind: 'update_food_log',
      food_name: typeof raw.food_name === 'string' && raw.food_name.trim() ? raw.food_name.trim() : 'Food entry',
      before: {
        id,
        date,
        logged_at: typeof raw.before.logged_at === 'string' ? raw.before.logged_at : null,
        servings,
        meal_type: asMeal(raw.before.meal_type),
        group_id: typeof raw.before.group_id === 'string' ? raw.before.group_id : null,
        sort_order: Math.round(asFiniteNumber(raw.before.sort_order) ?? 0),
      },
      after: {
        date: typeof raw.after.date === 'string' ? raw.after.date : date,
        logged_at: typeof raw.after.logged_at === 'string' ? raw.after.logged_at : null,
        servings: afterServings,
        meal_type: asMeal(raw.after.meal_type),
      },
    };
  }

  if (raw.kind === 'delete_food_log') {
    if (!isRecord(raw.deleted_row)) return null;
    const row = raw.deleted_row;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const date = typeof row.date === 'string' ? row.date : '';
    const foodId = typeof row.food_id === 'string' ? row.food_id.trim() : '';
    const servings = asFiniteNumber(row.servings);
    if (!id || !date || !foodId || servings === null) return null;
    return {
      kind: 'delete_food_log',
      food_name: typeof raw.food_name === 'string' && raw.food_name.trim() ? raw.food_name.trim() : 'Food entry',
      calories: asFiniteNumber(raw.calories) ?? 0,
      deleted_row: {
        id,
        date,
        logged_at: typeof row.logged_at === 'string' ? row.logged_at : null,
        food_id: foodId,
        servings,
        meal_type: asMeal(row.meal_type),
        group_id: typeof row.group_id === 'string' ? row.group_id : null,
        sort_order: Math.round(asFiniteNumber(row.sort_order) ?? 0),
        source: typeof row.source === 'string' && row.source.trim() ? row.source.trim() : 'manual',
      },
    };
  }

  if (raw.kind === 'log_body_weight') {
    const weightId = typeof raw.weight_id === 'string' ? raw.weight_id.trim() : '';
    const kilograms = asFiniteNumber(raw.kilograms);
    const measuredAt = typeof raw.measured_at === 'string' ? raw.measured_at : '';
    if (!weightId || kilograms === null || kilograms <= 0) return null;
    return {
      kind: 'log_body_weight',
      weight_id: weightId,
      kilograms,
      measured_at: measuredAt,
    };
  }

  if (raw.kind === 'create_food') {
    const foodId = typeof raw.food_id === 'string' ? raw.food_id.trim() : '';
    if (!foodId) return null;
    return {
      kind: 'create_food',
      food_id: foodId,
      food_name: typeof raw.food_name === 'string' && raw.food_name.trim() ? raw.food_name.trim() : 'Saved food',
      calories: asFiniteNumber(raw.calories) ?? 0,
    };
  }

  if (raw.kind === 'update_food') {
    const foodName = typeof raw.food_name === 'string' && raw.food_name.trim() ? raw.food_name.trim() : 'Saved food';
    const oldCalories = asFiniteNumber(raw.old_calories) ?? 0;
    const newCalories = asFiniteNumber(raw.new_calories) ?? 0;
    if (raw.mode === 'snapshot' || raw.mode === 'barcode_snapshot') {
      const newFoodId = typeof raw.new_food_id === 'string' ? raw.new_food_id.trim() : '';
      const oldFoodId = typeof raw.old_food_id === 'string' ? raw.old_food_id.trim() : '';
      const oldSource = typeof raw.old_source === 'string' && raw.old_source.trim() ? raw.old_source.trim() : 'saved_meal';
      if (!newFoodId || !oldFoodId || newFoodId === oldFoodId) return null;
      const snapshot = {
        kind: 'update_food' as const,
        food_name: foodName,
        new_food_id: newFoodId,
        old_food_id: oldFoodId,
        old_source: oldSource,
        old_calories: oldCalories,
        new_calories: newCalories,
      };
      const link = raw.barcode;
      if (raw.mode === 'snapshot' && link === undefined) return { ...snapshot, mode: 'snapshot' };
      if (!isRecord(link) || (link.external_source !== 'barcode' && link.external_source !== 'open_food_facts')
        || typeof link.external_id !== 'string' || !link.external_id.trim()) return null;
      return {
        ...snapshot, mode: 'barcode_snapshot',
        barcode: { external_source: link.external_source, external_id: link.external_id },
      };
    }
    if (raw.mode === 'in_place' && isRecord(raw.before)) {
      const foodId = typeof raw.food_id === 'string' ? raw.food_id.trim() : '';
      const name = typeof raw.before.name === 'string' ? raw.before.name.trim() : '';
      const calories = asFiniteNumber(raw.before.calories);
      const protein = asFiniteNumber(raw.before.protein);
      const carbs = asFiniteNumber(raw.before.carbs);
      const fat = asFiniteNumber(raw.before.fat);
      const servingSize = asFiniteNumber(raw.before.serving_size);
      const servingUnit = typeof raw.before.serving_unit === 'string' && raw.before.serving_unit.trim() ? raw.before.serving_unit.trim() : 'serving';
      if (!foodId || !name || calories === null || protein === null || carbs === null || fat === null || servingSize === null) {
        return null;
      }
      return {
        kind: 'update_food',
        mode: 'in_place',
        food_name: foodName,
        food_id: foodId,
        old_calories: oldCalories,
        new_calories: newCalories,
        before: {
          name,
          calories,
          protein,
          carbs,
          fat,
          serving_size: servingSize,
          serving_unit: servingUnit,
          description: typeof raw.before.description === 'string' ? raw.before.description : null,
        },
      };
    }
    return null;
  }

  return null;
}

/** Normalizes a PostgREST row into a strongly typed AgentAction, or null if malformed. */
export function normalizeAgentAction(row: unknown): AgentAction | null {
  if (!isRecord(row)) return null;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const userId = typeof row.user_id === 'string' ? row.user_id.trim() : '';
  const createdAt = typeof row.created_at === 'string' ? row.created_at : '';
  const toolName = typeof row.tool_name === 'string' && VALID_TOOLS.has(row.tool_name as AgentActionToolName)
    ? (row.tool_name as AgentActionToolName)
    : null;
  const summary = typeof row.summary === 'string' ? row.summary.trim() : '';
  const undoPayload = normalizeUndoPayload(row.undo_payload);
  if (!id || !userId || !createdAt || !toolName || !summary || !undoPayload) return null;

  return {
    id,
    user_id: userId,
    created_at: createdAt,
    client_id: typeof row.client_id === 'string' && row.client_id.trim() ? row.client_id.trim() : null,
    agent_name: typeof row.agent_name === 'string' && row.agent_name.trim() ? row.agent_name.trim() : null,
    tool_name: toolName,
    summary,
    undo_payload: undoPayload,
    undone_at: typeof row.undone_at === 'string' && row.undone_at.trim() ? row.undone_at : null,
  };
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  return typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : '';
}

function errorMessage(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '');
  return typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message : '';
}

/** True when PostgREST / Postgres reports that public.agent_actions does not exist yet. */
export function isMissingAgentActionsTableError(error: unknown): boolean {
  const code = errorCode(error);
  if (code === 'PGRST205' || code === '42P01') return true;
  const message = errorMessage(error).toLowerCase();
  return message.includes('agent_actions') && (message.includes('schema cache') || message.includes('does not exist'));
}

// ── Reads & 1-tap Undo ───────────────────────────────────────────────────

/** Lists recent agent actions, newest first. Returns tableMissing=true on pre-migration backends. */
export async function listAgentActions(
  userId: string,
  limit = MAX_RECENT_AGENT_ACTIONS,
): Promise<{ actions: AgentAction[]; tableMissing: boolean }> {
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    if (isMissingAgentActionsTableError(error)) {
      return { actions: [], tableMissing: true };
    }
    throw error;
  }

  const actions = (data ?? [])
    .map((row) => normalizeAgentAction(row))
    .filter((row): row is AgentAction => row !== null);

  return { actions, tableMissing: false };
}

async function undoBarcodeEdit(userId: string, edit: Extract<AgentUndoPayload, { mode: 'barcode_snapshot' }>) {
  const barcode = edit.barcode;
  const { data, error } = await supabase.from('foods')
    .select('id,user_id,name,calories,protein,carbs,fat,source,external_source,external_id')
    .eq('user_id', userId).in('id', [edit.new_food_id, edit.old_food_id]);
  if (error) throw error;
  const current = data?.find(row => row.id === edit.new_food_id);
  const previous = data?.find(row => row.id === edit.old_food_id);
  const holds = (row: { external_source: string | null; external_id: string | null }) =>
    row.external_source === barcode.external_source && row.external_id === barcode.external_id;
  const retired = !current || (current.source === 'manual_entry' && !current.external_source && !current.external_id);
  const changed = 'This product has changed. Scan the barcode to review the current product.';
  // Retry after the move succeeded but marking the action undone failed.
  if (previous && holds(previous) && previous.source === edit.old_source && retired) return;
  if (!previous || previous.external_id || previous.external_source || previous.source !== 'manual_entry') {
    throw new Error(changed);
  }
  if (retired) {
    // Deleting a product leaves old logs intact but releases its barcode.
    // An edit looks the same on this row. Check for a newer holder first,
    // including equivalent UPC and EAN forms, just as a fresh scan would.
    const holder = await findSavedFoodByBarcode(barcode.external_id, userId).catch(() => {
      throw new Error('Couldn’t check this barcode. Check your connection and try again.');
    });
    if (holder) throw new Error(changed);
    const { data: restored, error: restoreError } = await supabase.from('foods')
      .update({ source: edit.old_source, ...barcode })
      .eq('id', previous.id).eq('user_id', userId).eq('source', 'manual_entry')
      .is('external_source', null).is('external_id', null).select('id').maybeSingle();
    if (errorCode(restoreError) === '23505') throw new Error(changed);
    if (restoreError) throw restoreError;
    if (!restored) throw new Error(changed);
    return;
  }
  if (!current || !holds(current) || current.source !== 'saved_meal') throw new Error(changed);
  // As on edit, the two versions move together or neither changes.
  const { error: moveError } = await supabase.from('foods').upsert([
    { ...current, source: 'manual_entry', external_source: null, external_id: null },
    { ...previous, source: edit.old_source, ...barcode },
  ], { onConflict: 'id' });
  if (errorCode(moveError) === '23505') throw new Error(changed);
  if (moveError) throw moveError;
}

/**
 * Reverses a single agent action using its stored before/after snapshot and
 * marks `undone_at`. Safe to retry if a prior attempt partially succeeded.
 */
export async function undoAgentAction(
  userId: string,
  action: AgentAction,
  now: Date = new Date(),
): Promise<{ undoneAt: string; affected: 'nutrition' | 'weight' | 'meals' | 'workout' | 'program' }> {
  const payload = action.undo_payload;
  if (payload.kind === 'create_program' || payload.kind === 'update_program') {
    if (action.undone_at) return { undoneAt: action.undone_at, affected: 'program' };
    const { data, error } = await supabase.rpc('undo_agent_program', { p_action: action.id });
    if (error) throw error;
    if (!data) {
      throw new Error(payload.kind === 'create_program'
        ? 'This program has been used or changed since, so it was kept. You can delete it in Train.'
        : 'This program has been used or changed since, so it was left as it is. If your assistant made a newer change, undo that one first.');
    }
    return { undoneAt: data as string, affected: 'program' };
  }
  if (payload.kind === 'update_workout_set') {
    if (action.undone_at) return { undoneAt: action.undone_at, affected: 'workout' };
    const { data, error } = await supabase.rpc('undo_agent_set', { p_action: action.id });
    if (error) throw error;
    if (!data) throw new Error('The set changed or is no longer available. Your latest edit is safe.');
    return { undoneAt: data as string, affected: 'workout' };
  }
  const affected: 'nutrition' | 'weight' | 'meals' = payload.kind === 'log_body_weight'
    ? 'weight'
    : payload.kind === 'create_food' || payload.kind === 'update_food'
      ? 'meals'
      : 'nutrition';

  if (action.undone_at) {
    return { undoneAt: action.undone_at, affected };
  }

  if (payload.kind === 'log_food') {
    const { error } = await supabase
      .from('nutrition_logs')
      .delete()
      .eq('user_id', userId)
      .in('id', payload.log_ids);
    if (error) throw error;
  } else if (payload.kind === 'update_food_log') {
    const restorePatch = {
      date: payload.before.date,
      logged_at: payload.before.logged_at,
      servings: payload.before.servings,
      meal_type: payload.before.meal_type,
      group_id: payload.before.group_id,
      sort_order: payload.before.sort_order,
    };
    let result = await supabase
      .from('nutrition_logs')
      .update(restorePatch)
      .eq('id', payload.before.id)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle();

    // If the original meal group was deleted later, still restore servings/date/time without it.
    if (result.error && errorCode(result.error) === '23503' && payload.before.group_id !== null) {
      result = await supabase
        .from('nutrition_logs')
        .update({ ...restorePatch, group_id: null })
        .eq('id', payload.before.id)
        .eq('user_id', userId)
        .select('id')
        .maybeSingle();
    }
    if (result.error) throw result.error;
    if (!result.data) {
      throw new Error('This entry was already deleted.');
    }
  } else if (payload.kind === 'delete_food_log') {
    const restoreRow = {
      id: payload.deleted_row.id,
      user_id: userId,
      date: payload.deleted_row.date,
      logged_at: payload.deleted_row.logged_at,
      food_id: payload.deleted_row.food_id,
      servings: payload.deleted_row.servings,
      meal_type: payload.deleted_row.meal_type,
      group_id: payload.deleted_row.group_id,
      sort_order: payload.deleted_row.sort_order,
      source: payload.deleted_row.source,
    };
    let result = await supabase.from('nutrition_logs').insert(restoreRow);
    if (result.error && errorCode(result.error) === '23503' && payload.deleted_row.group_id !== null) {
      result = await supabase.from('nutrition_logs').insert({ ...restoreRow, group_id: null });
    }
    if (result.error && errorCode(result.error) !== '23505') {
      throw result.error;
    }
  } else if (payload.kind === 'log_body_weight') {
    const { error } = await supabase
      .from('body_weight_measurements')
      .delete()
      .eq('id', payload.weight_id)
      .eq('user_id', userId)
      .eq('source', 'manual');
    if (error) throw error;
  } else if (payload.kind === 'create_food') {
    // Retire to manual_entry rather than hard-deleting so any later log keeps its food row.
    const { error } = await supabase
      .from('foods')
      .update({ source: 'manual_entry', external_source: null, external_id: null })
      .eq('id', payload.food_id)
      .eq('user_id', userId);
    if (error) throw error;
  } else if (payload.kind === 'update_food') {
    if (payload.mode === 'barcode_snapshot') {
      await undoBarcodeEdit(userId, payload);
    } else if (payload.mode === 'snapshot') {
      const { error: retireError } = await supabase
        .from('foods')
        .update({ source: 'manual_entry', external_source: null, external_id: null })
        .eq('id', payload.new_food_id)
        .eq('user_id', userId);
      if (retireError) throw retireError;
      const { error: restoreError } = await supabase
        .from('foods')
        .update({ source: payload.old_source })
        .eq('id', payload.old_food_id)
        .eq('user_id', userId);
      if (restoreError) throw restoreError;
    } else {
      const { data, error } = await supabase
        .from('foods')
        .update(payload.before)
        .eq('id', payload.food_id)
        .eq('user_id', userId)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        throw new Error('This saved food was already deleted.');
      }
    }
  }

  const undoneAt = now.toISOString();
  const { error: markError } = await supabase
    .from(TABLE)
    .update({ undone_at: undoneAt })
    .eq('id', action.id)
    .eq('user_id', userId);
  if (markError) throw markError;

  return { undoneAt, affected };
}

// ── Blanc presentation helpers ───────────────────────────────────────────

function formatWholeCalories(calories: number): string {
  return `${Math.round(calories).toLocaleString('en-US')} kcal`;
}

function formatServings(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded} ${rounded === 1 ? 'serving' : 'servings'}`;
}

function mealWord(meal: AgentMealName): string {
  return meal.charAt(0).toUpperCase() + meal.slice(1);
}

/**
 * Midnight-safe time label matching WeighInRows: "Today, 3:12 PM",
 * "Nov 22, 8:00 AM", or "Dec 12, 2025, 8:00 AM".
 */
export function agentActionTimeLabel(isoTimestamp: string, todayKey: string): string {
  const date = new Date(isoTimestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const key = format(date, 'yyyy-MM-dd');
  const day = key === todayKey
    ? 'Today'
    : format(date, key.slice(0, 4) === todayKey.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy');
  return `${day}, ${format(date, 'h:mm a')}`;
}

/** Primary one-line title for a Recent activity row (respects preferred weight unit). */
export function formatAgentActionTitle(action: AgentAction, unit: WeightUnit): string {
  if (action.undo_payload.kind === 'log_body_weight') {
    return `Logged ${formatWeight(action.undo_payload.kilograms, unit)} ${unit}`;
  }
  return action.summary;
}

/** Quiet subtitle for a Recent activity row: actor, concise context, and timestamp. */
export function formatAgentActionDetail(
  action: AgentAction,
  options: {
    todayKey: string;
    agentNamesByClientId?: ReadonlyMap<string, string>;
  },
): string {
  const parts: string[] = [];
  if (action.undone_at) parts.push('Undone');

  const actor = (action.client_id ? options.agentNamesByClientId?.get(action.client_id) : undefined)
    ?? action.agent_name
    ?? 'Agent';
  parts.push(actor);

  const payload = action.undo_payload;
  if (payload.kind === 'log_food') {
    if (payload.total_calories > 0) parts.push(formatWholeCalories(payload.total_calories));
    parts.push(mealWord(payload.meal));
  } else if (payload.kind === 'update_food_log') {
    if (payload.before.servings !== payload.after.servings) {
      parts.push(`${payload.before.servings} → ${formatServings(payload.after.servings)}`);
    } else if (payload.before.meal_type !== payload.after.meal_type && payload.after.meal_type) {
      parts.push(mealWord(payload.after.meal_type));
    } else if (payload.before.date !== payload.after.date) {
      parts.push(payload.after.date);
    }
  } else if (payload.kind === 'delete_food_log') {
    if (payload.calories > 0) parts.push(formatWholeCalories(payload.calories));
  } else if (payload.kind === 'create_food') {
    if (payload.calories > 0) parts.push(formatWholeCalories(payload.calories));
    parts.push('Saved food');
  } else if (payload.kind === 'update_food') {
    if (Math.round(payload.old_calories) !== Math.round(payload.new_calories)) {
      parts.push(`${Math.round(payload.old_calories)} → ${formatWholeCalories(payload.new_calories)}`);
    } else if (payload.new_calories > 0) {
      parts.push(formatWholeCalories(payload.new_calories));
    }
  }

  const when = agentActionTimeLabel(action.created_at, options.todayKey);
  if (when) parts.push(when);

  return parts.join(' · ');
}
