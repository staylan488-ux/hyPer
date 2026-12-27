// The in-memory Supabase stand-in behind preview mode. Serves the canned
// previewTables rows through a chainable query builder that honours the common
// filters (eq/in/gte/lte/order/limit/single/count). Mutations PERSIST into
// previewTables until the app restarts, so preview flows (add -> navigate ->
// re-fetch) behave like the real database; a relaunch re-seeds from scratch.
import type { SupabaseClient } from '@supabase/supabase-js';
import { isNativeRuntime } from '@/lib/env';
import { getPreviewData, previewTables, PREVIEW_USER_ID } from './previewData';
import { buildYouFixtures } from './youFixtures';

let youFixturesApplied = false;

const PREVIEW_USER = {
  id: PREVIEW_USER_ID,
  email: 'preview@hyper.app',
  user_metadata: { full_name: 'Sam Rivera' },
  app_metadata: {},
  aud: 'authenticated',
  created_at: '1970-01-01T00:00:00.000Z',
};

/** Preview preferences persist on this origin; workout fixtures still reset. */
export function getPreviewUser() {
  let metadata: Record<string, unknown> = {};
  try {
    const raw = globalThis.localStorage?.getItem('hyper:preview:user-metadata');
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
  } catch { /* Preview works even without local storage. */ }
  return { ...PREVIEW_USER, user_metadata: { ...PREVIEW_USER.user_metadata, ...metadata } };
}

type Row = Record<string, unknown>;
type Predicate = (r: Row) => boolean;

const PREVIEW_USDA_FOODS = [
  {
    fdcId: 171077,
    description: 'Chicken Breast, grilled',
    servingSize: 100,
    servingSizeUnit: 'g',
    foodNutrients: [
      { nutrientName: 'Energy', value: 165 },
      { nutrientName: 'Protein', value: 31 },
      { nutrientName: 'Carbohydrate, by difference', value: 0 },
      { nutrientName: 'Total lipid (fat)', value: 3.6 },
    ],
  },
  {
    fdcId: 168878,
    description: 'White Rice, cooked',
    servingSize: 100,
    servingSizeUnit: 'g',
    foodNutrients: [
      { nutrientName: 'Energy', value: 130 },
      { nutrientName: 'Protein', value: 2.7 },
      { nutrientName: 'Carbohydrate, by difference', value: 28.2 },
      { nutrientName: 'Total lipid (fat)', value: 0.3 },
    ],
  },
  {
    fdcId: 748608,
    description: 'Olive Oil',
    servingSize: 100,
    servingSizeUnit: 'g',
    foodNutrients: [
      { nutrientName: 'Energy', value: 884 },
      { nutrientName: 'Protein', value: 0 },
      { nutrientName: 'Carbohydrate, by difference', value: 0 },
      { nutrientName: 'Total lipid (fat)', value: 100 },
    ],
  },
] as const;

/** A made-up brand food in FatSecret's shape (src/lib/fatSecret.ts). */
const PREVIEW_FATSECRET_FOOD = {
  food_id: '900001',
  food_name: 'Preview Greek Yogurt',
  brand_name: 'Hyper Test Kitchen',
  food_type: 'Brand',
  servings: {
    serving: [{
      serving_id: '900002',
      serving_description: '1 container',
      metric_serving_amount: '150',
      metric_serving_unit: 'g',
      is_default: '1',
      calories: '120',
      carbohydrate: '6',
      protein: '16',
      fat: '3',
    }],
  },
};

function mockFoodLookup(body: Record<string, unknown> | undefined): unknown {
  if (body?.action === 'detail') {
    return PREVIEW_USDA_FOODS.find((food) => String(food.fdcId) === String(body.fdcId)) ?? null;
  }

  if (body?.action === 'barcode') return { foods: [] };
  // FatSecret is off in preview, except for one sample brand so the Brands
  // section and its credit can be seen: search "preview".
  if (body?.action === 'fatsecret-search') {
    return { configured: true, foods: String(body.query ?? '').toLowerCase().includes('preview') ? [PREVIEW_FATSECRET_FOOD] : [] };
  }
  if (body?.action === 'fatsecret-foods') {
    const ids = String(body.ids ?? '').split(',');
    return { configured: true, foods: ids.includes(PREVIEW_FATSECRET_FOOD.food_id) ? [PREVIEW_FATSECRET_FOOD] : [], missing: ids.filter((id) => id !== PREVIEW_FATSECRET_FOOD.food_id) };
  }
  if (body?.action === 'fatsecret-barcode') return { configured: false };
  if (body?.action === 'open-food-facts-barcode') {
    return {
      code: String(body.barcode || '0041570054161'),
      status: 1,
      product: {
        product_name: 'Preview protein bar',
        brands: 'Hyper Test Kitchen',
        serving_size: '1 bar (55 g)',
        serving_quantity: 55,
        nutriments: {
          'energy-kcal_serving': 210,
          proteins_serving: 20,
          carbohydrates_serving: 23,
          fat_serving: 6,
        },
      },
    };
  }

  const query = String(body?.query ?? '').toLowerCase();
  const terms = query.split(/\s+/).filter((term) => term.length > 2);
  const foods = PREVIEW_USDA_FOODS.filter((food) => {
    const name = food.description.toLowerCase();
    return terms.some((term) => name.includes(term));
  });
  return { foods };
}

let mockIdCounter = 0;

function stampRow(row: Row): Row {
  const now = new Date().toISOString();
  return { id: `mock-${Date.now()}-${++mockIdCounter}`, created_at: now, updated_at: now, ...row };
}

type MockResult = { data: unknown; error: { message: string; code: string } | null; count: number; status?: number };
type MockScenario = { remainingSetFailures: number };

// Only the relationships queried by the app are simulated. Resolve them fresh
// from flat rows on every read so editing a program or old set never returns
// stale embedded fixture data. This is not a general PostgREST emulator.
const relationships: Record<string, Record<string, [string, string, boolean]>> = {
  splits: { split_days: ['id', 'split_id', true] },
  split_days: { split_exercises: ['id', 'split_day_id', true] },
  split_exercises: { exercises: ['exercise_id', 'id', false] },
  workouts: {
    sets: ['id', 'workout_id', true],
    split_days: ['split_day_id', 'id', false],
    workout_day_plans: ['id', 'workout_id', false],
  },
  sets: { exercises: ['exercise_id', 'id', false], workouts: ['workout_id', 'id', false] },
  nutrition_logs: { foods: ['food_id', 'id', false] },
};

type RelationFilter = { alias: string; predicate: Predicate };

function selectionParts(selection: string): string[] {
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < selection.length; i++) {
    if (selection[i] === '(') depth++;
    else if (selection[i] === ')') depth--;
    else if (selection[i] === ',' && depth === 0) { parts.push(selection.slice(start, i)); start = i + 1; }
  }
  parts.push(selection.slice(start));
  return parts;
}

function hydrate(table: string, row: Row, selection: string, relationFilters: RelationFilter[] = []): Row | null {
  const result = structuredClone(row);
  for (const part of selectionParts(selection)) {
    const match = part.trim().match(/^(?:(\w+):)?(\w+)((?:![\w]+)*)\s*\(([\s\S]*)\)$/);
    if (!match) continue;
    const [, alias, relatedTable, hints, nestedSelection] = match;
    const relation = relationships[table]?.[relatedTable];
    if (!relation) continue;
    const [localColumn, foreignColumn, many] = relation;
    const key = alias || relatedTable;
    const isInner = hints.includes('!inner');
    const localVal = row[localColumn];
    let matches = localVal != null
      ? (previewTables[relatedTable] ?? []).filter((candidate) => candidate[foreignColumn] === localVal)
      : [];
    for (const rf of relationFilters) {
      if (rf.alias === key) matches = matches.filter(rf.predicate);
    }
    const values = matches
      .map((candidate) => hydrate(relatedTable, candidate, nestedSelection))
      .filter((candidate): candidate is Row => candidate !== null);
    if (isInner && values.length === 0) return null;
    result[key] = many ? values : values[0] ?? null;
  }
  return result;
}

function cascadeDelete(table: string, deleted: Set<Row>) {
  const ids = new Set([...deleted].map((row) => row.id));
  const removeRelated = (child: string, column: string) => {
    const rows = previewTables[child] ?? [];
    const removed = new Set(rows.filter((row) => ids.has(row[column])));
    cascadeDelete(child, removed);
    for (let i = rows.length - 1; i >= 0; i--) if (removed.has(rows[i])) rows.splice(i, 1);
  };
  if (table === 'splits') { removeRelated('split_days', 'split_id'); removeRelated('plan_schedules', 'split_id'); }
  if (table === 'split_days') {
    removeRelated('split_exercises', 'split_day_id');
    for (const workout of previewTables.workouts) if (ids.has(workout.split_day_id)) workout.split_day_id = null;
  }
  if (table === 'workouts') { removeRelated('sets', 'workout_id'); removeRelated('workout_day_plans', 'workout_id'); }
}

class MockBuilder implements PromiseLike<MockResult> {
  // live reference into previewTables so mutations persist across builders
  private live: Row[];
  private filters: Predicate[] = [];
  private relationFilters: RelationFilter[] = [];
  private orderSpecs: { col: string; asc: boolean }[] = [];
  private selection = '*';
  private limitN: number | null = null;
  private rangeSpec: [number, number] | null = null;
  private wantSingle = false;
  private headOnly = false;
  private insertVals: Row[] | null = null;
  private upsertVals: Row[] | null = null;
  private onConflictCols: string[] = ['id'];
  private updateVals: Row | null = null;
  private del = false;
  // A delete answers with its rows only when select() follows it, as in PostgREST.
  private returning = false;

  private table: string;
  private scenario: MockScenario;

  constructor(table: string, scenario: MockScenario) {
    this.table = table;
    this.scenario = scenario;
    if (!previewTables[table]) previewTables[table] = [];
    this.live = previewTables[table];
  }

  select(cols?: string, opts?: { head?: boolean; count?: string }) {
    if (cols) this.selection = cols;
    if (opts?.head) this.headOnly = true;
    if (this.del) this.returning = true;
    return this;
  }
  insert(values: Row | Row[]) { this.insertVals = Array.isArray(values) ? values : [values]; return this; }
  upsert(values: Row | Row[], opts?: { onConflict?: string }) {
    this.upsertVals = Array.isArray(values) ? values : [values];
    if (opts?.onConflict) this.onConflictCols = opts.onConflict.split(',').map((c) => c.trim());
    return this;
  }
  update(values: Row) { this.updateVals = values; return this; }
  abortSignal() { return this; }
  retry() { return this; }
  delete() { this.del = true; return this; }

  private addFilter(col: string, predicate: (value: unknown) => boolean) {
    const dot = col.indexOf('.');
    if (dot > 0) {
      const alias = col.slice(0, dot);
      const field = col.slice(dot + 1);
      this.relationFilters.push({ alias, predicate: (r) => predicate(r[field]) });
    } else {
      this.filters.push((r) => predicate(r[col]));
    }
    return this;
  }

  eq(col: string, val: unknown) { return this.addFilter(col, (v) => v === val); }
  neq(col: string, val: unknown) { return this.addFilter(col, (v) => v !== val); }
  in(col: string, arr: unknown[]) { return this.addFilter(col, (v) => arr.includes(v)); }
  // normalise undefined to null so `.is('col', null)` matches seeded rows that omit the key
  is(col: string, val: unknown) { return this.addFilter(col, (v) => (v ?? null) === val); }
  gte(col: string, val: unknown) { return this.addFilter(col, (v) => (v as number | string) >= (val as number | string)); }
  lte(col: string, val: unknown) { return this.addFilter(col, (v) => (v as number | string) <= (val as number | string)); }
  gt(col: string, val: unknown) { return this.addFilter(col, (v) => (v as number | string) > (val as number | string)); }
  lt(col: string, val: unknown) { return this.addFilter(col, (v) => (v as number | string) < (val as number | string)); }
  not() { return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.orderSpecs.push({ col, asc: opts?.ascending !== false }); return this; }
  limit(n: number) { this.limitN = n; return this; }
  range(a: number, b: number) { this.rangeSpec = [a, b]; return this; }
  single() { this.wantSingle = true; return this; }
  maybeSingle() { this.wantSingle = true; return this; }

  private matching(): Row[] {
    return this.live.filter((r) => this.filters.every((f) => f(r)));
  }

  private resolve(): MockResult {
    if (this.insertVals) {
      const defaults = this.table === 'sets' ? { weight: null, reps: null, rpe: null, completed_at: null }
        : this.table === 'exercises' ? { user_id: PREVIEW_USER_ID } : {};
      const data = this.insertVals.map((r) => stampRow({ ...defaults, ...r }));
      this.live.push(...data);
      const copies = data.map((r) => hydrate(this.table, r, this.selection)).filter((r): r is Row => r !== null);
      return { data: this.wantSingle ? copies[0] ?? null : copies, error: null, count: copies.length };
    }
    if (this.upsertVals) {
      const results: Row[] = [];
      for (const value of this.upsertVals) {
        const existing = this.live.find((r) => this.onConflictCols.every((c) => r[c] === value[c]));
        if (existing) {
          Object.assign(existing, value, { updated_at: new Date().toISOString() });
          results.push(existing);
        } else {
          const stamped = stampRow(value);
          this.live.push(stamped);
          results.push(stamped);
        }
      }
      const copies = results.map((r) => hydrate(this.table, r, this.selection)).filter((r): r is Row => r !== null);
      return { data: this.wantSingle ? copies[0] ?? null : copies, error: null, count: copies.length };
    }
    if (this.updateVals) {
      if (this.table === 'sets' && this.updateVals.completed === true && this.scenario.remainingSetFailures > 0) {
        this.scenario.remainingSetFailures--;
        return { data: null, error: { message: 'Preview set-save failure', code: 'PREVIEW_FAILURE' }, count: 0, status: 503 };
      }
      const targets = this.matching();
      targets.forEach((r) => Object.assign(r, this.updateVals));
      const copies = targets.map((r) => hydrate(this.table, r, this.selection)).filter((r): r is Row => r !== null);
      return { data: this.wantSingle ? copies[0] ?? null : copies, error: null, count: copies.length };
    }
    if (this.del) {
      const targets = new Set(this.matching());
      const count = targets.size;
      // Copied before the cascade so embedded rows can still be read.
      const copies = this.returning
        ? [...targets].map((r) => hydrate(this.table, r, this.selection)).filter((r): r is Row => r !== null)
        : null;
      cascadeDelete(this.table, targets);
      for (let i = this.live.length - 1; i >= 0; i--) {
        if (targets.has(this.live[i])) this.live.splice(i, 1);
      }
      if (!copies) return { data: null, error: null, count };
      return { data: this.wantSingle ? copies[0] ?? null : copies, error: null, count };
    }
    let data = this.matching()
      .map((r) => hydrate(this.table, r, this.selection, this.relationFilters))
      .filter((r): r is Row => r !== null);
    if (this.orderSpecs.length) {
      data = [...data].sort((a, b) => {
        for (const { col, asc } of this.orderSpecs) {
          const av = a[col] as number | string;
          const bv = b[col] as number | string;
          const difference = (av > bv ? 1 : av < bv ? -1 : 0) * (asc ? 1 : -1);
          if (difference) return difference;
        }
        return 0;
      });
    }
    const count = data.length;
    if (this.rangeSpec) data = data.slice(this.rangeSpec[0], this.rangeSpec[1] + 1);
    if (this.limitN != null) data = data.slice(0, this.limitN);
    if (this.headOnly) return { data: null, error: null, count };
    if (this.wantSingle) return { data: data[0] ?? null, error: null, count };
    return { data, error: null, count };
  }

  then<TResult1 = MockResult, TResult2 = never>(
    onfulfilled?: ((value: MockResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.resolve()).then(onfulfilled, onrejected);
  }
}

function replaceMockSavedFood(params: Row): MockResult {
  const before = params.p_previous as Row;
  const after = params.p_replacement as Row;
  const changed = { data: { status: 'changed' }, error: null, count: 0 };
  if (before.user_id !== PREVIEW_USER_ID || after.user_id !== PREVIEW_USER_ID || before.id === after.id) return changed;
  const foods = previewTables.foods;
  const previous = foods.find(row => row.id === before.id && row.user_id === PREVIEW_USER_ID);
  const saved = foods.find(row => row.id === after.id && row.user_id === PREVIEW_USER_ID);
  if (!previous) return changed;
  if (previous.source === 'manual_entry') {
    return saved && saved.source === after.source
      ? { data: { status: 'replayed', food: { ...saved } }, error: null, count: 1 } : changed;
  }
  const fields = ['source', 'external_source', 'external_id'];
  if (!params.p_restore) fields.push('name', 'description', 'serving_size', 'serving_unit', 'calories', 'protein', 'carbs', 'fat');
  if (fields.some(field => (before[field] ?? null) !== (previous[field] ?? null))) return changed;
  if (params.p_restore ? !saved || saved.source !== 'manual_entry' || saved.external_id : !!saved) return changed;
  const barcode = previous.external_source === 'barcode' || previous.external_source === 'open_food_facts'
    ? { external_source: previous.external_source, external_id: previous.external_id } : null;
  const empty = { external_source: null, external_id: null };
  const food = saved ?? stampRow(after);
  Object.assign(previous, { source: 'manual_entry' }, barcode ? empty : {});
  Object.assign(food, { source: after.source }, barcode ?? empty);
  if (!saved) foods.push(food);
  return { data: { status: 'saved', food: { ...food } }, error: null, count: 1 };
}

function saveMockSplitSnapshot(params: Row): MockResult {
  const split = previewTables.splits.find((row) => row.id === params.p_split_id && row.user_id === PREVIEW_USER_ID);
  const payload = params.p_days;
  if (!split || !Array.isArray(payload) || payload.some((day) => !day || !Array.isArray(day.exercises))) {
    return { data: null, error: { message: 'Invalid preview program snapshot', code: 'PREVIEW_SNAPSHOT' }, count: 0 };
  }
  // Stage the complete snapshot, mirroring save_split_snapshot's existing-ID
  // upserts and removal semantics. Publish only after it has been assembled.
  const days = structuredClone(previewTables.split_days);
  const exercises = structuredClone(previewTables.split_exercises);
  const keptDays = new Set<unknown>();
  for (const day of payload as Array<Row & { exercises: Row[] }>) {
    let savedDay = days.find((row) => row.id === day.id && row.split_id === split.id);
    const dayValues = { split_id: split.id, day_name: day.day_name, day_order: day.day_order };
    if (savedDay) Object.assign(savedDay, dayValues);
    else { savedDay = stampRow(dayValues); days.push(savedDay); }
    keptDays.add(savedDay.id);
    const keptExercises = new Set<unknown>();
    for (const exercise of day.exercises) {
      let savedExercise = exercises.find((row) => row.id === exercise.id && row.split_day_id === savedDay.id);
      const values = {
        split_day_id: savedDay.id, exercise_id: exercise.exercise_id,
        target_sets: exercise.target_sets, target_reps_min: exercise.target_reps_min,
        target_reps_max: exercise.target_reps_max, exercise_order: exercise.exercise_order,
        notes: exercise.notes ?? null, superset_group_id: exercise.superset_group_id ?? null,
      };
      if (savedExercise) Object.assign(savedExercise, values);
      else { savedExercise = stampRow(values); exercises.push(savedExercise); }
      keptExercises.add(savedExercise.id);
    }
    for (let i = exercises.length - 1; i >= 0; i--) {
      if (exercises[i].split_day_id === savedDay.id && !keptExercises.has(exercises[i].id)) exercises.splice(i, 1);
    }
  }
  const removedDayIds = new Set(days.filter((day) => day.split_id === split.id && !keptDays.has(day.id)).map((day) => day.id));
  const keptDayRows = days.filter((day) => !removedDayIds.has(day.id));
  const keptExerciseRows = exercises.filter((exercise) => !removedDayIds.has(exercise.split_day_id));
  Object.assign(split, { name: params.p_name, description: params.p_description, days_per_week: params.p_days_per_week });
  previewTables.split_days.splice(0, previewTables.split_days.length, ...keptDayRows);
  previewTables.split_exercises.splice(0, previewTables.split_exercises.length, ...keptExerciseRows);
  for (const workout of previewTables.workouts) if (removedDayIds.has(workout.split_day_id)) workout.split_day_id = null;
  return { data: null, error: null, count: 1 };
}

export function createMockClient(options?: { setSaveFailures?: number }): SupabaseClient {
  const { macroTarget: previewMacroTarget } = getPreviewData();
  if (!youFixturesApplied) {
    youFixturesApplied = true;
    if (isNativeRuntime()) {
      // The native app's sample account also has a nutrition profile and
      // weigh-ins for You; WHOOP starts disconnected and saved meals stay as
      // Fuel knows them.
      const { nutrition_profiles, body_weight_measurements } = buildYouFixtures();
      // Adaptive on, so the calculator offers the learned burn beside the formula.
      // This morning's update raised the adaptive target by 100 kcal (the
      // weight trend slipped while the goal is to hold steady), so Targets (and
      // Last week on a Monday) show the change and its Undo.
      const changedAt = new Date();
      changedAt.setHours(6, 0, 0, 0);
      for (const row of previewTables.macro_targets) row.source = 'adaptive';
      const wheyLog = previewTables.nutrition_logs.find((row) => row.id === 'nl6');
      const wheyFood = wheyLog ? previewTables.foods.find((row) => row.id === wheyLog.food_id) : null;
      const bananaLog = previewTables.nutrition_logs.find((row) => row.id === 'nl5');
      const bananaFood = bananaLog ? previewTables.foods.find((row) => row.id === bananaLog.food_id) : null;
      const agentActions: Row[] = [];
      if (wheyLog) {
        const foodName = String(wheyFood?.name ?? 'Whey Protein');
        const calories = Math.round(Number(wheyFood?.calories ?? 120) * Number(wheyLog.servings ?? 1));
        agentActions.push({
          id: 'aa-preview-1',
          user_id: PREVIEW_USER_ID,
          created_at: String(wheyLog.logged_at ?? changedAt.toISOString()),
          client_id: 'preview-claude',
          agent_name: 'Claude',
          tool_name: 'log_food',
          summary: `Logged ${foodName}`,
          undo_payload: {
            kind: 'log_food',
            date: String(wheyLog.date),
            meal: 'snack',
            log_ids: [String(wheyLog.id)],
            total_calories: calories,
            item_count: 1,
            first_food_name: foodName,
          },
          undone_at: null,
        });
      }
      if (bananaLog) {
        const foodName = String(bananaFood?.name ?? 'Banana');
        agentActions.push({
          id: 'aa-preview-2',
          user_id: PREVIEW_USER_ID,
          created_at: String(bananaLog.logged_at ?? changedAt.toISOString()),
          client_id: 'preview-claude',
          agent_name: 'Claude',
          tool_name: 'update_food_log',
          summary: `Updated ${foodName}`,
          undo_payload: {
            kind: 'update_food_log',
            food_name: foodName,
            before: {
              id: String(bananaLog.id),
              date: String(bananaLog.date),
              logged_at: (bananaLog.logged_at as string | null) ?? null,
              servings: 0.5,
              meal_type: 'snack',
              group_id: (bananaLog.group_id as string | null) ?? null,
              sort_order: Number(bananaLog.sort_order ?? 0),
            },
            after: {
              date: String(bananaLog.date),
              logged_at: (bananaLog.logged_at as string | null) ?? null,
              servings: Number(bananaLog.servings ?? 1),
              meal_type: 'snack',
            },
          },
          undone_at: null,
        });
      }
      Object.assign(previewTables, {
        nutrition_profiles: nutrition_profiles.map((row) => ({ ...row, adaptive_enabled: true })),
        body_weight_measurements,
        agent_actions: agentActions,
        macro_target_changes: [{
          id: 'mtc1', user_id: PREVIEW_USER_ID, changed_at: changedAt.toISOString(),
          old_calories: previewMacroTarget.calories - 100, old_protein: previewMacroTarget.protein,
          old_carbs: previewMacroTarget.carbs - 25, old_fat: previewMacroTarget.fat,
          new_calories: previewMacroTarget.calories, new_protein: previewMacroTarget.protein,
          new_carbs: previewMacroTarget.carbs, new_fat: previewMacroTarget.fat,
          expenditure_kcal: 2600, expenditure_confidence: 'learning', old_expenditure_kcal: 2500, kg_per_week: -0.09, goal_kg_per_week: 0,
          mean_intake_kcal: 2550, logged_days: 17, weigh_in_days: 15, undone_at: null,
        }],
      });
    }
  }
  const scenario: MockScenario = { remainingSetFailures: options?.setSaveFailures ?? 0 };
  const previewGrantTime = new Date();
  previewGrantTime.setHours(Math.max(0, previewGrantTime.getHours() - 2), 15, 0, 0);
  let previewAccess = { nutrition: 'edit', weight: 'recent_log', workouts: 'off', programs: 'off' };
  const previewOAuthGrants = [
    {
      client: {
        id: 'preview-claude',
        name: 'Claude',
        uri: 'https://claude.ai',
      },
      scopes: [] as string[],
      granted_at: previewGrantTime.toISOString(),
    },
  ];
  const auth = {
    getUser: async () => ({ data: { user: getPreviewUser() }, error: null }),
    getSession: async () => ({ data: { session: { user: getPreviewUser(), access_token: 'preview' } }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signInWithPassword: async () => ({ data: { user: getPreviewUser() }, error: null }),
    signUp: async () => ({ data: { user: getPreviewUser() }, error: null }),
    signInWithOAuth: async () => ({ data: {}, error: null }),
    signOut: async () => ({ error: null }),
    resend: async () => ({ data: {}, error: null }),
    updateUser: async (attributes: { data?: Record<string, unknown> }) => {
      const user = getPreviewUser();
      user.user_metadata = { ...user.user_metadata, ...attributes.data };
      try {
        globalThis.localStorage?.setItem('hyper:preview:user-metadata', JSON.stringify(user.user_metadata));
      } catch { /* The confirmed value still applies for this render. */ }
      return { data: { user }, error: null };
    },
    oauth: {
      listGrants: async () => ({ data: structuredClone(previewOAuthGrants), error: null }),
      revokeGrant: async ({ clientId }: { clientId: string }) => {
        const index = previewOAuthGrants.findIndex((grant) => grant.client.id === clientId);
        if (index >= 0) previewOAuthGrants.splice(index, 1);
        return { data: {}, error: null };
      },
    },
  };

  const client = {
    auth,
    from: (table: string) => new MockBuilder(table, scenario),
    rpc: async (name: string, params: Row) => {
      if (name === 'start_planned_workout') {
        const id = params.p_workout_id;
        const workout = previewTables.workouts.find(row => row.id === id && row.user_id === PREVIEW_USER_ID
          && row.completed === false && row.completed_at == null);
        if (!workout || !Array.isArray(params.p_items) || ['sets', 'workout_day_plans'].some(table =>
          previewTables[table]?.some(row => row.workout_id === id))) return { data: null, error: null };
        const plan = stampRow({ workout_id: id, day_label: params.p_day_label, items: params.p_items });
        const seen = new Set<string>();
        const sets = (params.p_items as Row[]).flatMap(item => {
          const exercise_id = String(item.exercise_id);
          if (item.hidden || seen.has(exercise_id)) return [];
          seen.add(exercise_id);
          const target = typeof item.target_sets === 'number' ? item.target_sets : null;
          const length = Math.max(1, Math.min(12, Math.round(target || 3)));
          return Array.from({ length }, (_, i) => stampRow({
            workout_id: id, exercise_id, set_number: i + 1, completed: false,
            weight: null, reps: null, rpe: null, completed_at: null,
          }));
        });
        (previewTables.workout_day_plans ??= []).push(plan);
        (previewTables.sets ??= []).push(...sets);
        return { data: { plan, sets: sets.map(row => hydrate('sets', row, '*, exercise:exercises!exercise_id(*)')) }, error: null };
      }
      if (name === 'discard_empty_workout') {
        const id = params.p_workout_id;
        const workouts = previewTables.workouts;
        const index = workouts.findIndex(row => row.id === id && row.user_id === PREVIEW_USER_ID
          && row.completed === false && row.completed_at == null && row.split_day_id === params.p_split_day_id
          && !String(row.notes ?? '').trim());
        const empty = index >= 0 && !['sets', 'workout_day_plans'].some(table =>
          previewTables[table]?.some(row => row.workout_id === id));
        if (empty) workouts.splice(index, 1);
        return { data: empty, error: null };
      }
      if (name === 'replace_saved_food') return replaceMockSavedFood(params);
      if (name === 'save_split_snapshot') return saveMockSplitSnapshot(params);
      if (name === 'agent_grants') {
        return { data: previewOAuthGrants.map((g) => ({ client_id: g.client.id, granted_at: g.granted_at, ...previewAccess })), error: null };
      }
      if (name === 'set_agent_access' && previewOAuthGrants.some((g) => g.client.id === params.p_client_id && g.granted_at === params.p_granted_at)) {
        previewAccess = { nutrition: String(params.p_nutrition), weight: String(params.p_weight), workouts: String(params.p_workouts), programs: String(params.p_programs ?? previewAccess.programs) };
        return { data: null, error: null };
      }
      return { data: null, error: { message: `${name} is not available in preview`, code: 'PREVIEW_UNSUPPORTED' } };
    },
    functions: {
      invoke: async (name: string, options?: { body?: Record<string, unknown> }) => name === 'food-lookup'
        ? { data: mockFoodLookup(options?.body), error: null }
        : { data: null, error: { message: `${name} is not available in preview` } },
    },
  };

  return client as unknown as SupabaseClient;
}
