// Pure TypeScript types for hyPer's Remote MCP Server. Kept free of Deno and
// network imports so Vitest can type-check and exercise the server directly.

import type { FatSecretFoodPayload } from '../_shared/fatsecret.ts';

export type FatSecretFoodResolver = (
  foodIds: readonly string[],
) => Promise<Record<string, FatSecretFoodPayload>>;

export type MealName = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export type NamedMealLabel = 'breakfast' | 'lunch' | 'dinner';
export type WeightUnit = 'lb' | 'kg';

export type AgentLevel = 'off' | 'read' | 'edit';
export interface AgentAccess {
  nutrition: AgentLevel;
  weight: AgentLevel | 'recent' | 'recent_log';
  workouts: AgentLevel;
  /** Null for a connection from before programs were shared at all. */
  programs: 'off' | 'edit' | null;
}

export type WeightReading = Pick<BodyWeightRow, 'id' | 'measured_at' | 'kilograms' | 'source' | 'source_name'>;
export interface NutritionDay {
  date: string;
  entries: number;
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  incomplete: boolean;
}

/** What a lifting workout holds beside its sets. */
export interface WorkoutDetailRow {
  workout_id: string;
  completed_at: string | null;
  strain: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  energy_kcal: number | null;
  /** As the app stores it: see _shared/workoutNotes.ts. */
  notes: string | null;
}

export interface PlannedExerciseRow {
  /** This place in the program; exercise_id is the movement. */
  planned_id: string;
  exercise_id: string;
  exercise: string | null;
  muscle_group: string | null;
  secondary_muscle_group: string | null;
  target_sets: number;
  target_reps_min: number;
  target_reps_max: number;
  superset_group_id: string | null;
  /** As the app stores it: see _shared/setRangeNotes.ts. */
  notes: string | null;
}

export interface ProgramsRow {
  workout_mode: 'split' | 'flexible';
  programs: Array<{ id: string; name: string; active: boolean; days_per_week: number }>;
  program: ProgramRow | null;
}

export interface ProgramRow {
  id: string;
  /** Changes with anything in the program. A save has to name the one it was based on. */
  version: string;
  name: string;
  description: string | null;
  active: boolean;
  days_per_week: number;
  days: Array<{ id: string; name: string; exercises: PlannedExerciseRow[] }>;
}

/** A program to save, whole. Rows with a null id are new; a saved row left out is removed. */
export interface ProgramDraft {
  name: string;
  description: string | null;
  days: ProgramDayDraft[];
}
export interface ProgramDayDraft {
  id: string | null;
  name: string;
  exercises: ProgramExerciseDraft[];
}
export interface ProgramExerciseDraft {
  id: string | null;
  exercise_id: string;
  target_sets: number;
  target_reps_min: number;
  target_reps_max: number;
  notes: string | null;
  superset_group_id: string | null;
}

export type SavedProgram =
  | { error: 'missing' | 'stale' | 'full' | 'in_use' }
  | { error: 'exercise'; exercise_ids: string[] }
  | { error?: undefined; changed: boolean; program: ProgramRow; workouts_without_day?: number };

export interface ExerciseRow {
  exercise_id: string;
  name: string;
  muscle_group: string;
  secondary_muscle_group: string | null;
  equipment: string | null;
}

export interface FoodRow {
  id: string;
  user_id: string | null;
  name: string;
  calories: number | string;
  protein: number | string;
  carbs: number | string;
  fat: number | string;
  serving_size: number | string | null;
  serving_unit: string | null;
  source: string | null;
  fdc_id?: string | null;
  external_source?: string | null;
  external_id?: string | null;
  description?: string | null;
  created_at?: string | null;
}

export interface NutritionGroupRow {
  id: string;
  user_id: string;
  date: string;
  kind: 'meal' | 'snack';
  label: NamedMealLabel | null;
  sort_order: number;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface NutritionLogRow {
  id: string;
  user_id: string;
  date: string;
  logged_at: string | null;
  food_id: string;
  servings: number | string;
  meal_type: MealName | null;
  group_id: string | null;
  sort_order: number;
  source: string;
  created_at?: string | null;
  /** Optional PostgREST-embedded food row (`food:foods(...)`) to avoid follow-up food reads. */
  food?: FoodRow | null;
}

export interface MacroTargetRow {
  id?: string;
  user_id: string;
  calories: number | string;
  protein: number | string;
  carbs: number | string;
  fat: number | string;
  source?: string | null;
}

export interface NutritionProfileRow {
  user_id: string;
  unit_system: 'metric' | 'imperial';
  goal: 'cut' | 'maintain' | 'lean_bulk' | 'bulk';
  adaptive_enabled: boolean;
}

export interface BodyWeightRow {
  id: string;
  user_id: string;
  source: 'apple_health' | 'manual';
  external_id: string;
  measured_at: string;
  kilograms: number | string;
  source_bundle: string;
  source_name: string;
  created_at?: string | null;
}

export interface NewFoodInsert {
  user_id: string;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  serving_size: number;
  serving_unit: string;
  source: 'manual_entry' | 'saved_meal';
  description?: string | null;
}

export interface FoodPatch {
  name?: string;
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  serving_size?: number;
  serving_unit?: string;
  source?: string;
  description?: string | null;
  external_source?: string | null;
  external_id?: string | null;
}

export interface NewNutritionGroupInsert {
  user_id: string;
  date: string;
  kind: 'meal' | 'snack';
  label: NamedMealLabel | null;
  sort_order: number;
}

export interface NewNutritionLogInsert {
  user_id: string;
  date: string;
  logged_at: string;
  food_id: string;
  servings: number;
  meal_type: MealName | null;
  group_id: string | null;
  sort_order: number;
  source: string;
}

export interface NutritionLogPatch {
  servings?: number;
  date?: string;
  logged_at?: string;
  meal_type?: MealName | null;
  group_id?: string | null;
  sort_order?: number;
}

export interface NewBodyWeightInsert {
  id: string;
  user_id: string;
  source: 'manual';
  external_id: string;
  measured_at: string;
  kilograms: number;
  source_bundle: string;
  source_name: string;
}

export type AgentActionToolName =
  | 'log_food'
  | 'update_food_log'
  | 'delete_food_log'
  | 'log_body_weight'
  | 'create_food'
  | 'update_food';

export type AgentUndoPayload =
  | {
      kind: 'log_food';
      date: string;
      meal: MealName;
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
        meal_type: MealName | null;
        group_id: string | null;
        sort_order: number;
      };
      after: {
        date: string;
        logged_at: string | null;
        servings: number;
        meal_type: MealName | null;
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
        meal_type: MealName | null;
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

export interface NewAgentActionInsert {
  user_id: string;
  client_id?: string | null;
  agent_name?: string | null;
  tool_name: AgentActionToolName;
  summary: string;
  undo_payload: AgentUndoPayload;
}

export interface AgentActionRow extends NewAgentActionInsert {
  id: string;
  created_at: string;
  undone_at: string | null;
}

/** User-scoped data access backed by Postgres RLS in production. */
export interface McpRepository {
  getMacroTargets(userId: string): Promise<MacroTargetRow | null>;
  getNutritionProfile(userId: string): Promise<NutritionProfileRow | null>;
  getNutritionGroupsForDate(userId: string, date: string): Promise<NutritionGroupRow[]>;
  getNutritionLogsForDate(userId: string, date: string): Promise<NutritionLogRow[]>;
  getNutritionLogById(userId: string, logId: string): Promise<NutritionLogRow | null>;
  getFoodsByIds(ids: string[]): Promise<FoodRow[]>;
  getFoodById(foodId: string): Promise<FoodRow | null>;
  searchUserFoods(userId: string, query: string | null, limit: number): Promise<FoodRow[]>;
  insertFood(food: NewFoodInsert): Promise<FoodRow>;
  /** Save once and retire only the old listing, leaving the diary intact. */
  saveFoodVersions(previous: FoodRow, replacement: FoodRow): Promise<{ food: FoodRow; replay: boolean }>;
  /** Optional bulk insert for multiple foods in one roundtrip. */
  insertFoods?(foods: NewFoodInsert[]): Promise<FoodRow[]>;
  updateFood(userId: string, expected: FoodRow, patch: FoodPatch): Promise<FoodRow | null>;
  insertNutritionGroup(group: NewNutritionGroupInsert): Promise<NutritionGroupRow>;
  updateNutritionGroupSortOrder(userId: string, groupId: string, sortOrder: number): Promise<void>;
  insertNutritionLogs(logs: NewNutritionLogInsert[]): Promise<NutritionLogRow[]>;
  updateNutritionLog(userId: string, logId: string, patch: NutritionLogPatch): Promise<NutritionLogRow | null>;
  deleteNutritionLog(userId: string, logId: string): Promise<boolean>;
  getNutritionDays(start: string, end: string): Promise<NutritionDay[]>;
  getWorkoutSets(start: string, end: string, offset: number): Promise<Record<string, unknown>[]>;
  /** Saves a new program (no base), or the next state of the one read at base.version. */
  saveProgram(base: Pick<ProgramRow, 'id' | 'version'> | null, draft: ProgramDraft): Promise<SavedProgram>;
  editWorkoutSet(workoutId: string, setId: string, version: string, patch: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  // These answer null when this connection may not read the area: it was approved
  // before the area was shared, or its access has just changed.
  getWorkoutDetails(workoutIds: string[]): Promise<WorkoutDetailRow[] | null>;
  getPrograms(programId: string | null): Promise<ProgramsRow | null>;
  searchExercises(query: string | null, muscle: string | null, offset: number): Promise<ExerciseRow[] | null>;
  getActivities(start: string, end: string, offset: number): Promise<Record<string, unknown>[] | null>;
  getSetLimits(): Promise<Record<string, unknown>[] | null>;
  getFullNutritionProfile(): Promise<{ profile: Record<string, unknown> | null } | null>;
  getWeightHistory(start: string | null, end: string | null, timezone: string, offset: number): Promise<WeightReading[]>;
  insertBodyWeight(row: NewBodyWeightInsert): Promise<BodyWeightRow>;
  /** Records an undoable audit entry in public.agent_actions. Optional for partial test fakes. */
  insertAgentAction?(action: NewAgentActionInsert): Promise<Pick<AgentActionRow, 'id'> | null>;
  /** Reads the user's saved IANA timezone from public.profiles. Optional for partial test fakes. */
  getUserTimezone?(userId: string): Promise<string | null>;
  /** Saves the user's IANA timezone to public.profiles. Optional for partial test fakes. */
  updateUserTimezone?(userId: string, timezone: string): Promise<void>;
}

export interface ApprovalRefusal {
  status: 403 | 503;
  body: Record<string, string>;
}

export type AuthenticatedCaller =
  | string
  | {
      userId: string;
      clientId?: string | null;
    };

export interface McpServices {
  /** Canonical URL of this protected MCP resource (RFC 9728 `resource`). */
  resourceUrl: string;
  /** Authorization server issuer URL (RFC 9728 `authorization_servers[0]`). */
  authIssuer: string;
  /** Returns the caller identity for a valid Bearer token, or null if invalid/expired. Throw on transient auth outage. */
  authenticate(token: string): Promise<AuthenticatedCaller | null>;
  /** Returns null when approved, or a 403/503 refusal (fail closed). */
  checkApproval(userId: string): Promise<ApprovalRefusal | null>;
  /** Fresh permissions for the verified client. Revoked grants return null. */
  getAccess(token: string, clientId: string): Promise<AgentAccess | null>;
  /** Returns a user-scoped repository whose queries run under Postgres RLS for that token. */
  repositoryFor(userId: string, token: string): McpRepository;
  /** Optional live FatSecret food.get.v6 resolver for per-request hydration of device-only stubs. */
  resolveFatSecretFoods?: FatSecretFoodResolver;
  /** Optional clock for tests. */
  now?: () => Date;
  /** Optional UUID generator for tests. */
  generateId?: () => string;
  /** Optional error logger. */
  log?: (message: string, error?: unknown) => void;
}

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}
