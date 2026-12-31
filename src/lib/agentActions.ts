// Recent AI agent actions (public.agent_actions): read, format, and 1-tap Undo.
import { format } from 'date-fns';

import type {
  AgentActionToolName as FoodAndWeightAction,
  AgentUndoPayload as FoodAndWeightUndo,
  MealName as AgentMealName,
} from '../../supabase/functions/mcp/types';
import { supabase } from '@/lib/supabase';
import { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';

export type AgentActionToolName = FoodAndWeightAction | 'create_program' | 'update_program' | 'update_workout_set';

export type AgentUndoPayload =
  | FoodAndWeightUndo
  | { kind: 'create_program' | 'update_program'; program_id: string }
  | { kind: 'update_workout_set'; workout_id: string; set_id: string };

export interface AgentAction {
  server_recorded: boolean;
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
      ...(raw.keeps_saved_meals === true ? { keeps_saved_meals: true } : {}),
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
  if (!isRecord(row) || row.server_recorded !== true) return null;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const userId = typeof row.user_id === 'string' ? row.user_id.trim() : '';
  const createdAt = typeof row.created_at === 'string' ? row.created_at : '';
  const toolName = typeof row.tool_name === 'string' && VALID_TOOLS.has(row.tool_name as AgentActionToolName)
    ? (row.tool_name as AgentActionToolName)
    : null;
  const summary = typeof row.summary === 'string' ? row.summary.trim() : '';
  const undoPayload = normalizeUndoPayload(row.undo_payload);
  if (!id || !userId || !createdAt || !toolName || !summary || undoPayload?.kind !== toolName) return null;

  return {
    server_recorded: true,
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

// ── Reads & 1-tap Undo ───────────────────────────────────────────────────

/** Lists recent agent actions, newest first. */
export async function listAgentActions(
  userId: string,
  limit = MAX_RECENT_AGENT_ACTIONS,
): Promise<AgentAction[]> {
  const { data, error } = await supabase.rpc('recent_agent_actions', { p_limit: limit });
  if (error) throw error;
  return (Array.isArray(data) ? data : [])
    .map((row: unknown) => normalizeAgentAction(row))
    .filter((row): row is AgentAction => row !== null && row.user_id === userId);
}

/** Only the action ID leaves the phone. The database verifies and reverses
 * its own copy under lock, and supplies the same time on a retry. */
export async function undoAgentAction(
  userId: string,
  action: AgentAction,
): Promise<{ undoneAt: string; affected: 'nutrition' | 'weight' | 'meals' | 'workout' | 'program' }> {
  const payload = action.undo_payload;
  if (action.server_recorded !== true || action.user_id !== userId || payload?.kind !== action.tool_name) {
    throw new Error('This activity could not be verified. Nothing was changed.');
  }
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

  const { data, error } = await supabase.rpc('undo_agent_entry', { p_action: action.id });
  if (error) throw error;
  if (typeof data !== 'string' || !data) {
    throw new Error(payload.kind === 'update_food' && payload.mode === 'barcode_snapshot'
      ? 'This product has changed. Scan the barcode to review the current product.'
      : 'This entry changed or is no longer available. Your latest edit is safe.');
  }
  return { undoneAt: data, affected };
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
