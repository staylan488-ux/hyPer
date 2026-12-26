// Preview mode's sample data. Pure data (no store imports) so it can be shared
// by the mock Supabase client and the store seeder without import cycles.
// Constructed lazily on first access so importing this module in non-preview
// mode never allocates fixture tables or runs date formatting at cold start.
import { DESIGNER_MOVEMENTS } from '@/lib/designerMovements';
import type {
  Exercise,
  Split,
  SplitDay,
  SplitExercise,
  Workout,
  WorkoutSet,
  MacroTarget,
  MuscleGroup,
  MuscleVolume,
  Food,
  ActivitySession,
  ActivitySegment,
} from '@/types';

export const PREVIEW_USER_ID = 'preview-user';

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const PREVIEW_TODAY = ymd(new Date());

type PreviewNutritionGroupRow = {
  id: string;
  user_id: string;
  date: string;
  kind: string;
  label: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

type PreviewNutritionLogRow = {
  id: string;
  user_id: string;
  date: string;
  food_id: string;
  servings: number;
  meal_type: NonNullable<import('@/types').NutritionLog['meal_type']>;
  group_id: string | null;
  sort_order: number;
  source: string;
  external_id: null;
  import_batch_id: null;
  created_at: string;
  logged_at: string;
};

export interface PreviewData {
  exercises: Exercise[];
  split: Split;
  currentWorkout: Workout;
  macroTarget: MacroTarget;
  weeklyVolume: MuscleVolume[];
  foods: Food[];
  nutritionGroups: PreviewNutritionGroupRow[];
  nutritionLogs: PreviewNutritionLogRow[];
  historyWorkouts: Workout[];
  activitySegments: ActivitySegment[];
  activitySessions: ActivitySession[];
  tables: Record<string, Record<string, unknown>[]>;
}

function buildPreviewData(): PreviewData {
  const now = new Date();
  const today = ymd(now);
  const iso = (d: Date) => d.toISOString();
  const daysAgo = (n: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - n);
    return d;
  };
  const at = (d: Date, h: number, m: number) => {
    const x = new Date(d);
    x.setHours(h, m, 0, 0);
    return x;
  };

  /* ── Exercises ── */
  const ex = (id: string, name: string, mg: Exercise['muscle_group'], sec: Exercise['muscle_group_secondary'], equip: string, compound: boolean): Exercise =>
    ({ id, user_id: null, name, muscle_group: mg, muscle_group_secondary: sec, equipment: equip, is_compound: compound });

  const exBench = ex('ex_bench', 'Barbell Bench Press', 'chest', 'triceps', 'Barbell', true);
  const exIncline = ex('ex_incline', 'Incline Dumbbell Press', 'chest', 'triceps', 'Dumbbell', true);
  const exRow = ex('ex_row', 'Barbell Row', 'back', 'biceps', 'Barbell', true);
  const exPulldown = ex('ex_pulldown', 'Lat Pulldown', 'back', 'biceps', 'Cable', true);
  const exSquat = ex('ex_squat', 'Back Squat', 'quads', 'glutes', 'Barbell', true);
  const exRdl = ex('ex_rdl', 'Romanian Deadlift', 'hamstrings', 'glutes', 'Barbell', true);
  const exOhp = ex('ex_ohp', 'Overhead Press', 'shoulders', 'triceps', 'Barbell', true);
  const exCurl = ex('ex_curl', 'Dumbbell Curl', 'biceps', null, 'Dumbbell', false);
  const exPushdown = ex('ex_pushdown', 'Triceps Pushdown', 'triceps', null, 'Cable', false);
  const exLateral = ex('ex_lateral', 'Lateral Raise', 'side_delts', null, 'Dumbbell', false);
  const exLegcurl = ex('ex_legcurl', 'Seated Leg Curl', 'hamstrings', null, 'Machine', false);
  const exLegext = ex('ex_legext', 'Leg Extension', 'quads', null, 'Machine', false);
  const exCalf = ex('ex_calf', 'Standing Calf Raise', 'calves', null, 'Machine', false);

  // Library-only rows (not in the program) so the picker shows its sections
  const libraryOnly: Exercise[] = [
    ex('ex_hack', 'Hack Squat', 'quads', 'glutes', 'Machine', true),
    // Enough squats, presses and curls for a swap to show its closest matches
    ex('ex_smith_squat', 'Smith Machine Squat', 'quads', 'glutes', 'Smith machine', true),
    ex('ex_front_squat', 'Front Squat', 'quads', 'glutes', 'Barbell', true),
    ex('ex_leg_press', 'Leg Press', 'quads', 'glutes', 'Machine', true),
    ex('ex_split_squat', 'Bulgarian Split Squat', 'quads', 'glutes', 'Dumbbell', true),
    ex('ex_db_bench', 'Flat Dumbbell Bench Press', 'chest', 'triceps', 'Dumbbell', true),
    ex('ex_smith_bench', 'Smith Machine Bench Press', 'chest', 'triceps', 'Smith machine', true),
    ex('ex_lying_legcurl', 'Lying Leg Curl', 'hamstrings', null, 'Machine', false),
    ex('ex_overhead_ext', 'Cable Overhead Tricep Extension', 'triceps', null, 'Cable', false),
    ex('ex_machine_chest', 'Machine Chest Press', 'chest', 'triceps', 'Machine', true),
    ex('ex_hyper', 'Weighted Hyperextension', 'glutes', 'hamstrings', 'Machine', true),
    ex('ex_back_ext', '45° Back Extension', 'glutes', 'hamstrings', 'Machine', true),
    ex('ex_pullup', 'Pull-Up', 'back', 'biceps', 'Bodyweight', true),
    ex('ex_inverted_row', 'Inverted Row', 'back', 'biceps', 'Bodyweight', true),
    ex('ex_shrug', 'Dumbbell Shrug', 'traps', null, 'Dumbbell', false),
    ex('ex_wrist_curl', 'Dumbbell Wrist Curl', 'forearms', null, 'Dumbbell', false),
    ex('ex_seated_calf', 'Seated Calf Raise', 'calves', null, 'Machine', false),
    ...[
      ex('ex_front_lever_row', 'Front Lever Row', 'back', 'biceps', 'Bodyweight', true),
      ex('ex_shrimp', 'Shrimp Squat', 'quads', 'glutes', 'Bodyweight', true),
      ex('ex_ring_dip', 'Ring Dip', 'triceps', 'chest', 'Rings', true),
      ex('ex_one_arm_dip', 'One-Arm Dip', 'triceps', 'chest', 'Bodyweight', true),
    ].map((exercise) => ({ ...exercise, category: 'calisthenics' as const })),
  ];

  const exercises: Exercise[] = [
    exBench, exIncline, exRow, exPulldown, exSquat, exRdl, exOhp, exCurl, exPushdown, exLateral, exLegcurl, exLegext, exCalf,
    ...libraryOnly,
  ];
  // Keep the sample sessions' ids and history, but give the guided builder
  // the movements and equipment it expects on a new account.
  const byName = new Map(exercises.map((exercise) => [exercise.name, exercise]));
  // Some of the sample's names predate the catalog. Adding a second id for
  // the same lift would suggest swapping a back squat for another back squat.
  byName.set('Barbell Back Squat', exSquat);
  byName.set('Flat Barbell Bench Press', exBench);
  byName.set('Incline Dumbbell Bench Press', exIncline);
  byName.set('Tricep Pushdown', exPushdown);
  for (const [name, [primary, secondary, compound, equipment]] of Object.entries(DESIGNER_MOVEMENTS)) {
    const existing = byName.get(name);
    if (existing) existing.equipment = equipment;
    else exercises.push(ex(`library_${name.toLowerCase().replace(/\W+/g, '_')}`, name, primary, secondary, equipment, compound));
  }

  /* ── Split (active program) ── */
  let seq = 0;
  const se = (dayId: string, e: Exercise, sets: number, rmin: number, rmax: number, order: number): SplitExercise =>
    ({ id: `se${++seq}`, split_day_id: dayId, exercise_id: e.id, exercise: e, target_sets: sets, target_reps_min: rmin, target_reps_max: rmax, exercise_order: order, notes: null });

  const dayUA: SplitDay = { id: 'd1', split_id: 'split1', day_name: 'Upper A', day_order: 0, exercises: [se('d1', exBench, 4, 6, 8, 0), se('d1', exRow, 4, 8, 10, 1), se('d1', exIncline, 3, 8, 12, 2), se('d1', exPulldown, 3, 10, 12, 3), se('d1', exLateral, 3, 12, 15, 4)] };
  const dayLA: SplitDay = { id: 'd2', split_id: 'split1', day_name: 'Lower A', day_order: 1, exercises: [se('d2', exSquat, 4, 5, 8, 0), se('d2', exRdl, 3, 8, 10, 1), se('d2', exLegext, 3, 12, 15, 2), se('d2', exCalf, 4, 10, 15, 3)] };
  const dayUB: SplitDay = { id: 'd3', split_id: 'split1', day_name: 'Upper B', day_order: 2, exercises: [se('d3', exOhp, 4, 6, 8, 0), se('d3', exPulldown, 4, 10, 12, 1), se('d3', exIncline, 3, 8, 12, 2), se('d3', exCurl, 3, 10, 12, 3), se('d3', exPushdown, 3, 10, 12, 4)] };
  const dayLB: SplitDay = { id: 'd4', split_id: 'split1', day_name: 'Lower B', day_order: 3, exercises: [se('d4', exRdl, 4, 6, 8, 0), se('d4', exSquat, 3, 8, 10, 1), se('d4', exLegcurl, 3, 12, 15, 2), se('d4', exCalf, 4, 10, 15, 3)] };

  const split: Split = {
    id: 'split1', user_id: PREVIEW_USER_ID, name: 'Upper / Lower', description: 'A 4-day upper/lower hypertrophy block.', days_per_week: 4, is_active: true, days: [dayUA, dayLA, dayUB, dayLB],
  };

  /* ── Current (in-progress) workout — drives the "resume" hero + in-session view ── */
  let wsId = 0;
  const ws = (e: Exercise, n: number, weight: number | null, reps: number | null, rpe: number | null, completed: boolean, completedAt: Date | null): WorkoutSet =>
    ({ id: `cs${++wsId}`, workout_id: 'w_current', exercise_id: e.id, exercise: e, set_number: n, weight, reps, rpe, completed, completed_at: completedAt ? iso(completedAt) : null });

  const sessionMinutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  const currentWorkout: Workout = {
    id: 'w_current', user_id: PREVIEW_USER_ID, split_day_id: 'd1', date: ymd(sessionMinutesAgo(23)), notes: null, completed: false,
    created_at: iso(sessionMinutesAgo(23)),
    sets: [
      ws(exBench, 1, 100, 8, 8, true, sessionMinutesAgo(19)),
      ws(exBench, 2, 100, 8, 8.5, true, sessionMinutesAgo(15)),
      ws(exBench, 3, 102.5, 6, 9, true, sessionMinutesAgo(10)),
      ws(exRow, 1, 80, 10, 7, true, sessionMinutesAgo(6)),
      ws(exRow, 2, 80, 10, 7.5, true, sessionMinutesAgo(3)),
      ws(exRow, 3, 80, 9, 8, false, null),
      ws(exIncline, 1, 30, 12, 7, false, null),
      ws(exIncline, 2, 30, 11, 8, false, null),
      ws(exIncline, 3, 30, 10, 8.5, false, null),
    ],
  };

  /* ── Macros ── */
  const macroTarget: MacroTarget = { id: 'mt1', user_id: PREVIEW_USER_ID, calories: 2600, protein: 190, carbs: 280, fat: 80 };

  /* ── This week's volume, part way through the week ── */
  const bench = { last_set_at: iso(sessionMinutesAgo(10)), movements: [exBench.name, exIncline.name] };
  const row = { last_set_at: iso(sessionMinutesAgo(3)), movements: [exRow.name] };
  const trainedBy: Partial<Record<MuscleGroup, Pick<MuscleVolume, 'last_set_at' | 'movements'>>> = {
    chest: bench, front_delts: bench, triceps: bench, back: row, biceps: row,
  };
  const weeklyVolume: MuscleVolume[] = ([
    ['chest', 6], ['back', 7], ['front_delts', 3], ['side_delts', 4], ['triceps', 3], ['biceps', 3.5], ['quads', 4], ['glutes', 2], ['hamstrings', 2],
  ] as const).map(([muscle_group, weekly_sets]) => ({ muscle_group, weekly_sets, ...trainedBy[muscle_group] }));

  /* ── Foods + today's nutrition log ── */
  const food = (id: string, name: string, cal: number, p: number, c: number, f: number, size: number, unit: string, source: Food['source'] = 'usda'): Food =>
    ({ id, name, calories: cal, protein: p, carbs: c, fat: f, serving_size: size, serving_unit: unit, source, fdc_id: source === 'usda' ? `fdc-${id}` : null, user_id: source === 'custom' ? PREVIEW_USER_ID : null });

  const foods: Food[] = [
    food('f_serving_demo', 'Samosas', 250, 10, 30, 10, 5, 'pieces', 'custom'),
    food('f_oats', 'Rolled oats', 150, 5, 27, 3, 40, 'g'),
    food('f_eggs', 'Whole eggs', 156, 13, 1, 11, 2, 'large'),
    food('f_chicken', 'Chicken breast, grilled', 248, 47, 0, 5, 150, 'g'),
    food('f_rice', 'White rice, cooked', 260, 5, 57, 1, 200, 'g'),
    food('f_yogurt', 'Greek yogurt, nonfat', 100, 17, 6, 1, 170, 'g'),
    food('f_banana', 'Banana', 105, 1, 27, 0, 1, 'medium'),
    food('f_whey', 'Whey protein', 120, 24, 3, 2, 1, 'scoop'),
    food('f_almond', 'Almonds', 164, 6, 6, 14, 28, 'g'),
    food('f_salmon', 'Salmon fillet', 280, 39, 0, 13, 170, 'g', 'custom'),
  ];

  type LogSeed = [string, number, NonNullable<import('@/types').NutritionLog['meal_type']>, number, number];
  const logSeeds: LogSeed[] = [
    // food_id, servings, meal, hour, min
    ['f_oats', 1.5, 'breakfast', 7, 30],
    ['f_eggs', 1.5, 'breakfast', 7, 35],
    ['f_yogurt', 1, 'breakfast', 7, 40],
    ['f_chicken', 1.2, 'lunch', 12, 45],
    ['f_rice', 1, 'lunch', 12, 50],
    ['f_banana', 1, 'snack', 15, 10],
    ['f_whey', 1, 'snack', 15, 12],
  ];
  const nutritionGroups: PreviewNutritionGroupRow[] = [
    { id: 'ng-breakfast', user_id: PREVIEW_USER_ID, date: today, kind: 'meal', label: 'breakfast', sort_order: 0 },
    { id: 'ng-lunch', user_id: PREVIEW_USER_ID, date: today, kind: 'meal', label: 'lunch', sort_order: 1 },
    { id: 'ng-snack-1', user_id: PREVIEW_USER_ID, date: today, kind: 'snack', label: null, sort_order: 2 },
    { id: 'ng-dinner', user_id: PREVIEW_USER_ID, date: today, kind: 'meal', label: 'dinner', sort_order: 3 },
  ].map((group) => ({ ...group, created_at: iso(daysAgo(1)), updated_at: iso(daysAgo(1)) }));

  const previewGroupByLegacyMeal: Record<string, string> = {
    breakfast: 'ng-breakfast',
    lunch: 'ng-lunch',
    snack: 'ng-snack-1',
  };

  const todayLogs: PreviewNutritionLogRow[] = logSeeds.map(([foodId, servings, meal, h, m], i) => ({
    id: `nl${i}`, user_id: PREVIEW_USER_ID, date: today, food_id: foodId, servings, meal_type: meal,
    group_id: previewGroupByLegacyMeal[meal] ?? null, sort_order: i, source: 'manual', external_id: null, import_batch_id: null,
    created_at: iso(at(now, h, m)), logged_at: iso(at(now, h, m)),
  }));

  /* The week before today: five days logged and two left empty, so Progress's
     nutrition charts show a lived-in week (an average, a missing day). Each
     day is the same plan scaled a little. */
  const pastDaySeeds: LogSeed[] = [
    ['f_oats', 1.5, 'breakfast', 7, 30],
    ['f_eggs', 1.5, 'breakfast', 7, 35],
    ['f_yogurt', 1, 'breakfast', 7, 40],
    ['f_chicken', 1.5, 'lunch', 12, 45],
    ['f_rice', 1.5, 'lunch', 12, 50],
    ['f_whey', 1, 'snack', 15, 10],
    ['f_banana', 1, 'snack', 15, 12],
    ['f_almond', 1, 'snack', 15, 15],
    ['f_salmon', 1, 'dinner', 19, 30],
    ['f_rice', 1, 'dinner', 19, 35],
  ];
  const pastDays: Array<[daysBack: number, scale: number]> = [[1, 1], [2, 1.08], [3, 0.94], [5, 1.12], [6, 0.98]];
  const pastGroupKinds = [['breakfast', 'meal'], ['lunch', 'meal'], ['snack', 'snack'], ['dinner', 'meal']] as const;
  const previewPastGroups: PreviewNutritionGroupRow[] = pastDays.flatMap(([back]) =>
    pastGroupKinds.map(([meal, kind], order) => ({
      id: `ng-${back}-${meal}`, user_id: PREVIEW_USER_ID, date: ymd(daysAgo(back)), kind, label: meal === 'snack' ? null : meal, sort_order: order,
      created_at: iso(daysAgo(back)), updated_at: iso(daysAgo(back)),
    })),
  );
  const pastLogs: PreviewNutritionLogRow[] = pastDays.flatMap(([back, scale]) =>
    pastDaySeeds.map(([foodId, servings, meal, h, m], i) => ({
      id: `nl-${back}-${i}`, user_id: PREVIEW_USER_ID, date: ymd(daysAgo(back)), food_id: foodId, servings: Math.round(servings * scale * 10) / 10, meal_type: meal,
      group_id: `ng-${back}-${meal}`, sort_order: i, source: 'manual', external_id: null, import_batch_id: null,
      created_at: iso(at(daysAgo(back), h, m)), logged_at: iso(at(daysAgo(back), h, m)),
    })),
  );
  nutritionGroups.push(...previewPastGroups);

  const nutritionLogs = [...todayLogs, ...pastLogs];

  /* ── History: completed workouts + their sets over the last fortnight ── */
  const historyPlan: { offset: number; dayId: string; ex: Exercise[]; notes?: Record<string, string> }[] = [
    { offset: 2, dayId: 'd2', ex: [exSquat, exRdl, exLegext, exCalf] },
    { offset: 4, dayId: 'd3', ex: [exOhp, exPulldown, exIncline, exCurl] },
    // Movement notes, so "last time's note" has something to show.
    { offset: 6, dayId: 'd1', ex: [exBench, exRow, exIncline, exLateral], notes: { [exBench.id]: 'Bench at notch 4, feet planted', [exRow.id]: 'Straps on the last set' } },
    { offset: 9, dayId: 'd4', ex: [exRdl, exSquat, exLegcurl, exCalf] },
    { offset: 11, dayId: 'd2', ex: [exSquat, exRdl, exLegext, exCalf] },
    { offset: 13, dayId: 'd1', ex: [exBench, exRow, exPulldown, exLateral] },
  ];

  const histWorkoutRows: Record<string, unknown>[] = [];
  const histSetRows: Record<string, unknown>[] = [];
  let hsId = 0;
  const historyWorkouts: Workout[] = historyPlan.map((p, wi) => {
    const d = daysAgo(p.offset);
    const start = at(d, 18, 0);
    const id = `wh${wi}`;
    const sets: WorkoutSet[] = [];
    let order = 0;
    p.ex.forEach((e) => {
      for (let n = 1; n <= 3; n++) {
        const done = at(d, 18, 5 + order * 4);
        const w = 60 + ((wi + order) % 5) * 10;
        const set: WorkoutSet = { id: `wsh${++hsId}`, workout_id: id, exercise_id: e.id, exercise: e, set_number: n, weight: w, reps: 8 + (n % 3), rpe: 8, completed: true, completed_at: iso(done) };
        sets.push(set);
        histSetRows.push({ id: set.id, workout_id: id, exercise_id: e.id, set_number: n, weight: w, reps: set.reps, rpe: 8, completed: true, completed_at: set.completed_at, created_at: iso(start) });
        order++;
      }
    });
    const completedAt = at(d, 19, 5);
    const notes = p.notes ? JSON.stringify({ movementNotes: p.notes }) : null;
    histWorkoutRows.push({ id, user_id: PREVIEW_USER_ID, split_day_id: p.dayId, date: ymd(d), notes, completed: true, completed_at: iso(completedAt), created_at: iso(start) });
    return { id, user_id: PREVIEW_USER_ID, split_day_id: p.dayId, date: ymd(d), notes, completed: true, completed_at: iso(completedAt), created_at: iso(start), sets };
  });

  // blank metric/bookkeeping fields for plain manual entries
  const manualActivityDefaults = {
    strain: null,
    avg_hr: null,
    max_hr: null,
    energy_kcal: null,
    distance_m: null,
    auto_grouped: false,
    user_edited: false,
    dismissed_at: null,
  };

  /* ── Seeded whoop-style interval run: 8 hard laps recorded as separate WHOOP
        workouts, grouped into one interval_run session with per-lap segments ── */
  const intervalLapActiveS = 130;
  const intervalLapGapS = 90;
  const intervalStart = at(daysAgo(4), 7, 20);
  const intervalLapAvgHrs = [168, 171, 173, 175, 176, 178, 180, 181];
  const intervalLapMaxHrs = [178, 182, 184, 186, 187, 189, 191, 191];

  const activitySegments: ActivitySegment[] = intervalLapAvgHrs.map((avgHr, i) => {
    const start = new Date(intervalStart.getTime() + i * (intervalLapActiveS + intervalLapGapS) * 1000);
    const end = new Date(start.getTime() + intervalLapActiveS * 1000);
    return {
      id: `seg_intervals_${i + 1}`,
      user_id: PREVIEW_USER_ID,
      session_id: 'act_intervals',
      source: 'whoop' as const,
      external_id: `whoop-lap-${i + 1}`,
      sport: 'running',
      started_at: iso(start),
      ended_at: iso(end),
      duration_seconds: intervalLapActiveS,
      strain: Math.round((5.4 + i * 0.4) * 10) / 10,
      avg_hr: avgHr,
      max_hr: intervalLapMaxHrs[i],
      energy_kcal: 31,
      distance_m: 495 + i * 2,
      raw: null,
      created_at: iso(at(daysAgo(4), 8, 6)),
      updated_at: iso(at(daysAgo(4), 8, 6)),
    };
  });

  const intervalSessionEnd = new Date(
    intervalStart.getTime() + (7 * (intervalLapActiveS + intervalLapGapS) + intervalLapActiveS) * 1000
  );

  const activitySessions: ActivitySession[] = [
    // two same-day WHOOP swims that were really one session — demonstrates the
    // merge affordance, which only appears on days with 2+ activities
    {
      id: 'act_today_swim_a',
      user_id: PREVIEW_USER_ID,
      activity_type: 'swimming',
      custom_type: null,
      title: null,
      date: today,
      started_at: iso(at(now, 6, 30)),
      ended_at: iso(at(now, 6, 52)),
      duration_seconds: 22 * 60,
      source: 'whoop',
      notes: null,
      strain: 7.4,
      avg_hr: 132,
      max_hr: 151,
      energy_kcal: 240,
      distance_m: 900,
      auto_grouped: true,
      user_edited: false,
      dismissed_at: null,
      created_at: iso(at(now, 7, 0)),
      updated_at: iso(at(now, 7, 0)),
    },
    {
      id: 'act_today_swim_b',
      user_id: PREVIEW_USER_ID,
      activity_type: 'swimming',
      custom_type: null,
      title: null,
      date: today,
      started_at: iso(at(now, 6, 58)),
      ended_at: iso(at(now, 7, 14)),
      duration_seconds: 16 * 60,
      source: 'whoop',
      notes: null,
      strain: 5.1,
      avg_hr: 128,
      max_hr: 144,
      energy_kcal: 170,
      distance_m: 650,
      auto_grouped: true,
      user_edited: false,
      dismissed_at: null,
      created_at: iso(at(now, 7, 20)),
      updated_at: iso(at(now, 7, 20)),
    },
    {
      id: 'act_today_bike',
      user_id: PREVIEW_USER_ID,
      activity_type: 'bike_ride',
      custom_type: null,
      title: 'Easy lake loop',
      date: today,
      started_at: iso(at(now, 8, 10)),
      ended_at: iso(at(now, 9, 2)),
      duration_seconds: 52 * 60,
      source: 'manual',
      notes: 'Kept it aerobic.',
      ...manualActivityDefaults,
      created_at: iso(at(now, 9, 5)),
      updated_at: iso(at(now, 9, 5)),
    },
    {
      id: 'act_lower_climb',
      user_id: PREVIEW_USER_ID,
      activity_type: 'climbing',
      custom_type: null,
      title: null,
      date: ymd(daysAgo(2)),
      started_at: iso(at(daysAgo(2), 11, 0)),
      ended_at: iso(at(daysAgo(2), 12, 15)),
      duration_seconds: 75 * 60,
      source: 'manual',
      notes: 'Bouldering volume after lower day.',
      ...manualActivityDefaults,
      created_at: iso(at(daysAgo(2), 12, 18)),
      updated_at: iso(at(daysAgo(2), 12, 18)),
    },
    {
      // grouped from the 8 whoop lap segments above; duration is ACTIVE lap time
      id: 'act_intervals',
      user_id: PREVIEW_USER_ID,
      activity_type: 'interval_run',
      custom_type: null,
      title: '8x fast lap',
      date: ymd(daysAgo(4)),
      started_at: iso(intervalStart),
      ended_at: iso(intervalSessionEnd),
      duration_seconds: 8 * intervalLapActiveS,
      source: 'whoop',
      notes: 'One hard lap, one float lap.',
      strain: 8.2,
      avg_hr: 175,
      max_hr: 191,
      energy_kcal: 248,
      distance_m: 4016,
      auto_grouped: true,
      user_edited: false,
      dismissed_at: null,
      created_at: iso(at(daysAgo(4), 8, 6)),
      updated_at: iso(at(daysAgo(4), 8, 6)),
    },
    {
      id: 'act_tennis',
      user_id: PREVIEW_USER_ID,
      activity_type: 'tennis',
      custom_type: null,
      title: null,
      date: ymd(daysAgo(6)),
      started_at: iso(at(daysAgo(6), 17, 30)),
      ended_at: iso(at(daysAgo(6), 18, 45)),
      duration_seconds: 75 * 60,
      source: 'manual',
      notes: null,
      ...manualActivityDefaults,
      created_at: iso(at(daysAgo(6), 18, 50)),
      updated_at: iso(at(daysAgo(6), 18, 50)),
    },
  ];

  /* ── Flat table rows for the mock Supabase client ── */
  const stamp = (rows: Record<string, unknown>[]) => rows.map((r) => ({ created_at: iso(daysAgo(40)), ...r }));

  const currentWorkoutSetRows = currentWorkout.sets.map((s) => ({
    id: s.id, workout_id: s.workout_id, exercise_id: s.exercise_id, set_number: s.set_number, weight: s.weight, reps: s.reps, rpe: s.rpe, completed: s.completed, completed_at: s.completed_at, created_at: currentWorkout.created_at,
  }));

  const tables: Record<string, Record<string, unknown>[]> = {
    profiles: [{ id: PREVIEW_USER_ID, display_name: 'Sam Rivera', created_at: iso(daysAgo(120)) }],
    exercises: stamp(exercises.map((e) => ({ ...e }))),
    splits: [{ id: 'split1', user_id: PREVIEW_USER_ID, name: split.name, description: split.description, days_per_week: 4, is_active: true, created_at: iso(daysAgo(40)) }],
    split_days: split.days.map((d) => ({ id: d.id, split_id: 'split1', day_name: d.day_name, day_order: d.day_order, created_at: iso(daysAgo(40)) })),
    split_exercises: stamp(split.days.flatMap((d) => d.exercises.map((x) => ({ id: x.id, split_day_id: d.id, exercise_id: x.exercise_id, target_sets: x.target_sets, target_reps_min: x.target_reps_min, target_reps_max: x.target_reps_max, exercise_order: x.exercise_order, notes: x.notes, superset_group_id: x.superset_group_id ?? null })))),
    macro_targets: [{ ...macroTarget, created_at: iso(daysAgo(40)) }],
    foods: stamp(foods.map((f) => ({ ...f }))),
    nutrition_groups: nutritionGroups.map((group) => ({ ...group })),
    nutrition_import_batches: [],
    nutrition_logs: nutritionLogs.map((l) => ({ ...l })),
    workouts: [
      { id: 'w_current', user_id: PREVIEW_USER_ID, split_day_id: 'd1', date: currentWorkout.date, notes: null, completed: false, completed_at: null, created_at: currentWorkout.created_at },
      ...histWorkoutRows,
    ],
    sets: [...currentWorkoutSetRows, ...histSetRows],
    workout_day_plans: [],
    flex_day_templates: [],
    program_preferences: [{ user_id: PREVIEW_USER_ID, workout_mode: 'split' }],
    plan_schedules: [],
    activity_sessions: activitySessions.map((activity) => ({ ...activity })),
    activity_segments: activitySegments.map((segment) => ({ ...segment })),
    // start disconnected; the Settings "Connect" flows insert mock rows
    whoop_connections: [],
  };

  return {
    exercises,
    split,
    currentWorkout,
    macroTarget,
    weeklyVolume,
    foods,
    nutritionGroups,
    nutritionLogs,
    historyWorkouts,
    activitySegments,
    activitySessions,
    tables,
  };
}

let cachedPreviewData: PreviewData | null = null;
let previewTablesPopulated = false;

/**
 * Plain mutable table map shared by mockSupabase and tests (structuredClone-safe).
 * Starts empty at module load and is populated on the first call to
 * getPreviewData() / ensurePreviewTables() / createMockClient().
 */
export const previewTables: Record<string, Record<string, unknown>[]> = {};

export function getPreviewData(): PreviewData {
  if (!cachedPreviewData) {
    cachedPreviewData = buildPreviewData();
  }
  if (!previewTablesPopulated) {
    previewTablesPopulated = true;
    Object.assign(previewTables, cachedPreviewData.tables);
  }
  return cachedPreviewData;
}

export function ensurePreviewTables(): Record<string, Record<string, unknown>[]> {
  getPreviewData();
  return previewTables;
}

export function isPreviewDataBuilt(): boolean {
  return cachedPreviewData !== null;
}

function lazyProxy<T extends object>(seed: T, resolve: () => T): T {
  return new Proxy(seed, {
    get: (_target, prop) => {
      const real = resolve();
      const value = Reflect.get(real, prop, real);
      return typeof value === 'function' ? value.bind(real) : value;
    },
    set: (_target, prop, value) => {
      const real = resolve();
      return Reflect.set(real, prop, value, real);
    },
    has: (_target, prop) => Reflect.has(resolve(), prop),
    deleteProperty: (_target, prop) => Reflect.deleteProperty(resolve(), prop),
    ownKeys: () => Reflect.ownKeys(resolve()),
    getOwnPropertyDescriptor: (_target, prop) => Reflect.getOwnPropertyDescriptor(resolve(), prop),
    getPrototypeOf: () => Reflect.getPrototypeOf(resolve()),
  });
}

export const previewExercises: Exercise[] = lazyProxy([] as Exercise[], () => getPreviewData().exercises);
export const previewSplit: Split = lazyProxy({} as Split, () => getPreviewData().split);
export const previewCurrentWorkout: Workout = lazyProxy({} as Workout, () => getPreviewData().currentWorkout);
export const previewMacroTarget: MacroTarget = lazyProxy({} as MacroTarget, () => getPreviewData().macroTarget);
export const previewWeeklyVolume: MuscleVolume[] = lazyProxy([] as MuscleVolume[], () => getPreviewData().weeklyVolume);
export const previewFoods: Food[] = lazyProxy([] as Food[], () => getPreviewData().foods);
export const previewNutritionGroups: PreviewNutritionGroupRow[] = lazyProxy(
  [] as PreviewNutritionGroupRow[],
  () => getPreviewData().nutritionGroups,
);
export const previewNutritionLogs: PreviewNutritionLogRow[] = lazyProxy(
  [] as PreviewNutritionLogRow[],
  () => getPreviewData().nutritionLogs,
);
export const previewHistoryWorkouts: Workout[] = lazyProxy([] as Workout[], () => getPreviewData().historyWorkouts);
export const previewActivitySegments: ActivitySegment[] = lazyProxy([] as ActivitySegment[], () => getPreviewData().activitySegments);
export const previewActivitySessions: ActivitySession[] = lazyProxy([] as ActivitySession[], () => getPreviewData().activitySessions);
