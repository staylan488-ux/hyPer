// node tests/sql/emptyWorkout.mjs <temporary prefix containing @electric-sql/pglite>
// The foreign keys are real and cascade. A mistaken deletion would lose the test data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const read = path => readFileSync(path, 'utf8');
const schema = read('supabase/schema.sql');
const table = name => schema.split('CREATE TABLE IF NOT EXISTS ' + name + ' (')[1].split('\n);')[0];
const migration = read('supabase/migrations/20261227090000_discard_empty_workout.sql');
const owner = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const id = '30000000-0000-4000-8000-000000000003';
const day = '40000000-0000-4000-8000-000000000004';
const exercise = '50000000-0000-4000-8000-000000000005';
const rows = async (query, values = []) => (await db.query(query, values)).rows;
const discard = async (split = null) => (await rows('select public.discard_empty_workout($1,$2) as removed', [id,split]))[0].removed;
const snapshot = () => Promise.all(['workouts', 'sets', 'workout_day_plans'].map(name => rows('select * from ' + name)));
try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select current_setting('app.owner')::uuid $$;
    grant usage on schema auth to authenticated;
    create function uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
    create table profiles (id uuid primary key);
    insert into profiles values ('${owner}'), ('${other}');
    create table exercises (id uuid primary key); insert into exercises values ('${exercise}');
    create table split_days (id uuid primary key); insert into split_days values ('${day}');
    create table workouts (${table('workouts')});
    create table sets (${table('sets')});
    create table workout_day_plans (${table('workout_day_plans')});
    grant select, insert, update, delete on workouts, sets, workout_day_plans to authenticated;
    grant select on exercises to authenticated;
    alter table workouts enable row level security;
    create policy owner on workouts for all using (user_id=auth.uid()) with check (user_id=auth.uid());
    ${migration}
    ${migration}
    set role authenticated;
    set app.owner='${owner}';
    insert into workouts(id, user_id) values ('${id}','${owner}');
  `);
  assert.equal((await rows("select has_function_privilege('anon','public.discard_empty_workout(uuid,uuid)','execute') allowed"))[0].allowed, false);
  await db.exec(`set app.owner='${other}'`);
  assert.equal(await discard(), false);
  await db.exec(`set app.owner='${owner}'`);
  assert.equal(await discard(day), false, 'An unexpected program day must not be removed');
  for (const split of [null, day]) {
    await db.query('update workouts set split_day_id=$1', [split]);
    for (const saved of [
      "update workouts set notes = 'Left shoulder'",
      "update workouts set completed = true",
      "update workouts set completed_at = now()",
      `insert into sets(workout_id, exercise_id, set_number) values ('${id}','${exercise}',1)`,
      `insert into sets(workout_id, exercise_id, set_number, weight, reps, completed) values ('${id}','${exercise}',1,50,8,true)`,
      `insert into workout_day_plans(workout_id, day_label) values ('${id}','Pull')`,
    ]) {
      // Phone A already read an empty start. Phone B commits before cleanup.
      await db.exec('begin');
      await db.exec(saved);
      const before = await snapshot();
      assert.equal(await discard(split), false, saved);
      assert.deepEqual(await snapshot(), before, 'Must leave every part of a changed workout untouched');
      await db.exec('rollback');
    }
    await db.exec("update workouts set notes = E' \\n\\t '");
    assert.equal(await discard(split), true);
    assert.equal(await discard(split), false);
    assert.deepEqual(await snapshot(), [[], [], []]);
    if (!split) await db.exec(`insert into workouts(id,user_id) values ('${id}','${owner}')`);
  }
  const planned = (items) => rows("select public.start_planned_workout($1,'Pull',$2) as result", [id, JSON.stringify(items)]).then(result => result[0].result);
  const items = [
    { exercise_id: exercise, target_sets: 2, skipped: true },
    { exercise_id: exercise, target_sets: 4 },
    { exercise_id: day, target_sets: 1, hidden: true },
  ];
  await db.exec(`insert into workouts(id,user_id) values ('${id}','${owner}')`);
  assert.equal((await rows("select has_function_privilege('anon','public.start_planned_workout(uuid,text,jsonb)','execute') allowed"))[0].allowed, false);
  await db.exec(`set app.owner='${other}'`);
  assert.equal(await planned(items), null);
  await db.exec(`set app.owner='${owner}'`);
  await assert.rejects(planned([{ exercise_id: day }]), /foreign key/);
  assert.deepEqual((await snapshot()).map(list => list.length), [1, 0, 0], 'Failed sets cannot leave a partial plan');
  for (const [target_sets, count] of [[null, 3], [0, 3], [-5, 1], [2.5, 3], [250, 12]]) {
    await db.exec('begin');
    assert.equal((await planned([{ exercise_id: exercise, target_sets }])).sets.length, count);
    await db.exec('rollback');
  }
  await db.exec(`insert into sets(workout_id,exercise_id,set_number) values ('${id}','${exercise}',1)`);
  assert.equal(await planned(items), null, 'A second phone has already begun');
  await db.exec('delete from sets');
  const saved = await planned(items);
  assert.deepEqual(saved.plan.items, items);
  assert.deepEqual(saved.sets.map(row => [row.exercise.id, row.set_number, row.completed]), [[exercise, 1, false], [exercise, 2, false]]);
  await db.exec('update sets set completed = true, reps = 12 where set_number = 1');
  const after = await snapshot();
  assert.equal(await discard(), false, 'Lost confirmation cannot remove the new plan');
  assert.equal(await planned(items), null, 'Lost confirmation cannot double the sets');
  assert.deepEqual(await snapshot(), after);
  console.log('Empty workout checks passed for both starts, new notes, completed and unfinished sets, plans, accounts and retries.');
} finally {
  await db.close();
}
