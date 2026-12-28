// Install @electric-sql/pglite@0.6.4 under a temporary prefix and run
// node tests/sql/ownExercises.mjs <prefix>. Everything runs in memory.
// Who may change an exercise, asked as each kind of caller would ask.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const read = (path) => readFileSync(path, 'utf8');
const schema = read('supabase/schema.sql');
const migration = read('supabase/migrations/20261227120000_edit_own_exercises.sql');
const table = schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS exercises ('), schema.indexOf('-- Workout Splits'));
const policy = (name) => schema.match(new RegExp(`CREATE POLICY "${name}" ON exercises[^;]*;`))[0];
const owner = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const id = (n) => `30000000-0000-4000-8000-00000000000${n}`;
const [mine, second, theirs, shared] = [1, 2, 3, 4].map(id);
const rows = async (query, values = []) => (await db.query(query, values)).rows;
const as = (user, { approved = true, client = '' } = {}) => db.exec(`reset role; set app.owner = '${user}'; set app.approved = '${approved}'; set app.client = '${client}'; set role authenticated;`);
const change = async (exercise, set) => (await rows(`update exercises set ${set} where id = $1 returning *`, [exercise]))[0] ?? null;
const everything = async () => {
  await db.exec('reset role');
  return rows('select * from exercises order by id');
};
const refused = (work, code) => assert.rejects(work, (error) => error.code === code);

try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('app.owner', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('client_id', nullif(current_setting('app.client', true), '')) $$;
    create function is_approved_user() returns boolean language sql stable as $$ select current_setting('app.approved')::boolean $$;
    create function uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
    grant usage on schema auth to authenticated, anon;
    ${table}
    create table sets (id int primary key, exercise_id uuid not null references exercises(id), weight int, reps int);
    insert into auth.users values ('${owner}'), ('${other}');
    insert into exercises (id, user_id, name, muscle_group) values
      ('${mine}', '${owner}', 'Pendulum Squat', 'quads'), ('${second}', '${owner}', 'Cable Kick', 'glutes'),
      ('${theirs}', '${other}', 'Their Curl', 'biceps'), ('${shared}', null, 'Leg Press', 'quads');
    insert into sets values (1, '${mine}', 100, 8);
    -- As Supabase grants a new table, with the policies it has today.
    grant all on exercises to anon, authenticated;
    alter table exercises enable row level security;
    ${policy('Users can view shared and own exercises')}
    ${policy('Users can insert own exercises')}
    create policy approved on exercises as restrictive for all to public using ((select is_approved_user())) with check ((select is_approved_user()));
    create policy agent_private on exercises as restrictive for all to authenticated
      using ((select auth.jwt()->>'client_id') is null) with check ((select auth.jwt()->>'client_id') is null);
  `);

  // Before: the owner cannot change a row, and is told nothing.
  const before = await everything();
  await as(owner);
  assert.equal(await change(mine, "name = 'Changed'"), null);

  await db.exec(`reset role; ${migration} ${migration}`);
  assert.deepEqual(await everything(), before, 'The migration changed a row');

  await as(owner);
  assert.equal((await change(mine, "name = 'Pendulum Squat Machine', muscle_group = 'glutes', muscle_group_secondary = 'quads', equipment = 'machine'")).muscle_group_secondary, 'quads');
  // Hidden and shown again: the same row, still under its logged set.
  assert.ok((await change(mine, 'retired_at = now()')).retired_at);
  await db.exec('reset role');
  assert.deepEqual(await rows('select e.id, e.name, s.weight from sets s join exercises e on e.id = s.exercise_id'), [{ id: mine, name: 'Pendulum Squat Machine', weight: 100 }]);
  await as(owner);
  assert.equal((await change(mine, 'retired_at = null')).retired_at, null);

  const settled = await everything();
  await as(owner);
  for (const [what, exercise] of [['shared', shared], ['someone else’s', theirs]]) assert.equal(await change(exercise, "name = 'Taken'"), null, `Changed a ${what} exercise`);
  await refused(change(second, "name = 'Pendulum Squat Machine'"), '23505');
  await refused(change(second, "name = '  '"), '42501');
  for (const set of [`user_id = '${other}'`, 'user_id = null', `id = '${id(9)}'`, "created_at = '2020-01-01'", "category = 'calisthenics'", 'is_compound = true']) await refused(change(second, set), '42501');
  assert.deepEqual(await rows(`delete from exercises where id = '${second}' returning id`), [], 'Deleted an exercise');

  // Someone else, an account not approved, a connected assistant, and nobody signed in.
  await as(other);
  assert.equal(await change(mine, "name = 'Taken'"), null);
  await as(owner, { approved: false });
  assert.equal(await change(mine, "name = 'Taken'"), null);
  await as(owner, { client: '40000000-0000-4000-8000-000000000004' });
  assert.equal(await change(mine, "name = 'Taken'"), null);
  await db.exec("reset role; set app.owner = ''; set app.client = ''; set app.approved = 'true'; set role anon;");
  await refused(change(mine, "name = 'Taken'"), '42501');
  assert.deepEqual(await everything(), settled, 'A refused change left something behind');

  // Adding one still works as before.
  await as(owner);
  assert.equal((await rows("insert into exercises (name, muscle_group) values ('New One', 'back') returning user_id"))[0].user_id, owner);
  console.log('Own exercises: all checks passed');
} finally {
  await db.close();
}
