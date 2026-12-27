// node tests/sql/savedFoods.mjs <temporary prefix containing @electric-sql/pglite>
// No external database, credentials or real user data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const read = path => readFileSync(path, 'utf8');
const schema = read('supabase/schema.sql');
const table = schema.match(/CREATE TABLE IF NOT EXISTS foods \([\s\S]*?\n\);/)[0];
const index = schema.match(/CREATE UNIQUE INDEX IF NOT EXISTS idx_foods_external_identity [^;]+;/)[0];
const migration = read('supabase/migrations/20261227080000_replace_saved_food.sql');
const owner = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const id = '30000000-0000-4000-8000-000000000003';
const nextId = '40000000-0000-4000-8000-000000000004';
const laterId = '50000000-0000-4000-8000-000000000005';
const rows = async (query, values = []) => (await db.query(query, values)).rows;
const all = () => rows('select * from foods order by id');
const save = async (before, after, restore = false) =>
  (await rows('select public.replace_saved_food($1::jsonb,$2::jsonb,$3) as answer',
    [JSON.stringify(before), JSON.stringify(after), restore]))[0].answer;
try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select current_setting('app.owner')::uuid $$;
    grant usage on schema auth to authenticated;
    create function uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
    create table profiles (id uuid primary key);
    insert into profiles values ('${owner}'), ('${other}');
    ${table}
    ${index}
    create table diary(food_id uuid references foods(id));
    alter table foods enable row level security;
    create policy owner on foods for all to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
    grant select,insert,update on foods to authenticated;
    grant select,insert on diary to authenticated;
    ${read('supabase/migrations/20261212222000_widen_composed_meal_description_size.sql')}
    ${migration}
    ${migration}
    set role authenticated;
    set app.owner='${owner}';
    insert into foods(id,user_id,name,calories,protein,carbs,fat,source,external_source,external_id)
      values ('${id}','${owner}','Toast',100,3,20,1,'custom','barcode','012345678905');
    insert into diary values ('${id}');
  `);
  const [stale] = await all();
  const next = { ...stale, id: nextId, name: 'Rye toast', source: 'saved_meal', calories: 180 };
  await db.exec("update foods set calories = 115, description = 'Correction';");
  const [corrected] = await all();
  assert.equal((await save(stale, next)).status, 'changed');
  assert.deepEqual(await all(), [corrected]);
  await assert.rejects(save(corrected, { ...next, description: 'a'.repeat(4001) }), /foods_description_size/);
  assert.deepEqual(await all(), [corrected], 'A rejected insert must roll back the retirement and barcode move');
  assert.equal((await save(corrected, { ...next, user_id: other })).status, 'changed');
  await db.exec(`set app.owner='${other}'`);
  assert.equal((await save({ ...corrected, user_id: other }, { ...next, user_id: other })).status, 'changed');
  assert.deepEqual(await all(), []);
  await db.exec(`set app.owner='${owner}'`);
  assert.equal((await rows("select has_function_privilege('anon','public.replace_saved_food(jsonb,jsonb,boolean)','execute') allowed"))[0].allowed, false);
  const first = await save(corrected, next);
  assert.equal(first.status, 'saved');
  assert.equal(first.food.external_id, corrected.external_id);
  assert.equal(first.food.external_source, 'barcode');
  assert.equal((await save(corrected, next)).status, 'replayed');
  assert.equal((await save(corrected, { ...next, id: laterId })).status, 'changed');
  assert.equal((await all()).length, 2);
  const historical = (await rows('select foods.* from diary join foods on food_id=foods.id'))[0];
  assert.deepEqual(historical, { ...corrected, source: 'manual_entry', external_source: null, external_id: null });
  await db.exec(`update foods set calories=215 where id='${nextId}'; update foods set calories=120 where id='${id}'`);
  assert.equal(Number((await save(corrected, next)).food.calories), 215, 'A retry cannot revert a later edit');
  assert.equal((await save(first.food, corrected, true)).status, 'saved');
  const [restored, retired] = await all();
  assert.equal(Number(restored.calories), 120);
  assert.equal(Number(retired.calories), 215);
  assert.equal(restored.external_id, corrected.external_id);
  assert.equal(retired.external_id, null);
  assert.equal((await save(first.food, corrected, true)).status, 'replayed');
  await db.exec("update foods set external_source=null, external_id=null");
  const plain = (await all())[0];
  const plainSave = await save(plain, { ...next, id: laterId });
  assert.equal(plainSave.food.external_id, null, 'A caller cannot supply a different barcode');
  assert.equal((await save(corrected, next)).status, 'changed', 'Do not revive retired versions');
  console.log('Saved meals passed. Rejections, stale reads, retries, permissions, diary history, barcode transfers and Undo.');
} finally {
  await db.close();
}
