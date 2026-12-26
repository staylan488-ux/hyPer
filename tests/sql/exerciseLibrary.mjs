// Install @electric-sql/pglite@0.6.4 under a temporary prefix and run
// node tests/sql/exerciseLibrary.mjs <prefix>. Everything runs in memory.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const read = (path) => readFileSync(path, 'utf8');
const migration = (file) => read('supabase/migrations/' + file + '.sql');
const update = migration('20261227100000_gym_exercise_coverage');
const schema = read('supabase/schema.sql');
const table = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS exercises ('), schema.indexOf('-- Workout Splits'));
const seed = schema.match(/INSERT INTO exercises \([\s\S]*?ON CONFLICT \(name\) WHERE user_id IS NULL DO NOTHING;/)[0];
const rows = async (query) => (await db.query(query)).rows;
const exercises = () => rows('SELECT * FROM exercises ORDER BY id');
const saved = async () => Promise.all(['sets', 'split_exercises', 'exercise_rest_preferences', 'workout_day_plans', 'flex_day_templates']
  .map((name) => rows('SELECT * FROM ' + name + ' ORDER BY 1')));
const checkReplay = async (first) => {
  await db.exec(update);
  assert.deepEqual(await exercises(), first, 'A second run changed the library');
};

try {
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
    CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS $$SELECT gen_random_uuid()$$;
    ${table}
    CREATE TABLE sets (exercise_id uuid REFERENCES exercises(id), weight int, reps int);
    CREATE TABLE split_exercises (exercise_id uuid REFERENCES exercises(id), target_sets int);
    CREATE TABLE exercise_rest_preferences (exercise_id uuid REFERENCES exercises(id), seconds int);
    CREATE TABLE workout_day_plans (items jsonb);
    CREATE TABLE flex_day_templates (items jsonb);
    ${seed}
  `);
  // The October staples are in the reference seed. Its old global unique
  // constraint has since been replaced by shared and private name indexes.
  await db.exec(migration('20261111110000_curate_exercise_library'));
  await db.exec(migration('20261113120000_fix_muscle_tags'));
  const before = await exercises();
  assert.equal(before.length, 104);
  await db.exec('BEGIN');
  await db.exec(update);
  const first = await exercises();
  assert.equal(first.length, 141);
  const changed = [];
  for (const row of before) {
    const current = first.find((ex) => ex.id === row.id);
    assert.deepEqual({ ...current, muscle_group_secondary: row.muscle_group_secondary }, row);
    if (current.muscle_group_secondary !== row.muscle_group_secondary) changed.push(row.name);
  }
  assert.equal(changed.length, 11);
  await checkReplay(first);
  await db.exec('ROLLBACK');

  // An older library with saved references, retired and privately named rows,
  // different equipment, nonstandard tags, and older spellings of new names.
  await db.exec(`
    INSERT INTO auth.users VALUES (gen_random_uuid());
    INSERT INTO exercises (name, muscle_group, equipment, category) VALUES
      ('T Bar Rows', 'back', 'machine', 'gym'),
      ('Dumbbell Floor Presses', 'chest', 'dumbbells', 'gym'),
      ('Lat Pulldown Machine', 'back', 'machine', 'gym'),
      ('Chest-Supported Row', 'back', 'machine', 'gym'),
      ('Australian Pull-ups', 'back', 'bodyweight', 'calisthenics'),
      ('Hip Adduction Machine', 'adductors', 'machine', 'gym'),
      ('Nordic Curl', 'hamstrings', 'bodyweight', 'gym');
    INSERT INTO exercises (name, muscle_group, equipment, retired_at) VALUES
      ('Bodyweight Squats', 'quads', 'bodyweight', now()),
      ('Sit-Up', 'core', 'bodyweight', now());
    UPDATE exercises SET retired_at = now() WHERE name = 'Cable Fly';
    UPDATE exercises SET equipment = 'cable' WHERE name = 'Reverse Curl';
    UPDATE exercises SET category = 'calisthenics' WHERE name = 'Rear Delt Fly';
    UPDATE exercises SET muscle_group_secondary = 'triceps' WHERE name = 'Dumbbell Fly';
    UPDATE exercises SET equipment = 'dumbbell', muscle_group_secondary = 'brachialis' WHERE name = 'Hammer Curl';
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT id FROM auth.users LIMIT 1$$;
    INSERT INTO exercises (name, muscle_group, muscle_group_secondary, equipment) VALUES
      ('Hip Thrust', 'glutes', 'hamstrings', 'barbell'),
      ('Dumbbell Shrug', 'back', NULL, 'dumbbells'),
      ('Barbell Shrug', 'traps', 'back', 'barbell');
    INSERT INTO sets SELECT id, 80, 10 FROM exercises;
    INSERT INTO split_exercises SELECT id, 3 FROM exercises;
    INSERT INTO exercise_rest_preferences SELECT id, 90 FROM exercises;
    INSERT INTO workout_day_plans SELECT jsonb_agg(jsonb_build_object(
      'exercise_id', id, 'name', name, 'substitutes_for', jsonb_build_object('exercise_id', id))) FROM exercises;
    INSERT INTO flex_day_templates SELECT items FROM workout_day_plans;
  `);
  const original = await exercises();
  const references = await saved();
  await db.exec(update);
  const after = await exercises();
  // Seven active equivalents and one exact retired name are already taken.
  assert.equal(after.length, original.length + 37 - 8);
  for (const row of original) {
    const current = after.find((ex) => ex.id === row.id);
    if (row.user_id || !changed.includes(row.name) || ['Cable Fly', 'Reverse Curl', 'Rear Delt Fly', 'Dumbbell Fly'].includes(row.name)) {
      assert.deepEqual(current, row);
    } else {
      const expected = first.find((ex) => ex.name === row.name).muscle_group_secondary;
      assert.deepEqual(current, { ...row, muscle_group_secondary: expected });
    }
  }
  assert.equal(after.filter((ex) => ex.user_id).length, 3);
  for (const name of ['Dumbbell Shrug', 'Barbell Shrug', 'Chest-Supported Dumbbell Row', 'Bodyweight Squat']) {
    assert.equal(after.filter((ex) => ex.name === name && ex.user_id === null).length, 1);
  }
  await checkReplay(after);
  assert.deepEqual(await saved(), references);
  console.log('Passed both libraries twice. Preserved history, programs, rest preferences, plans and templates.');
} finally {
  await db.close();
}
