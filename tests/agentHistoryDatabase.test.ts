// Exercise the real permissions, writes and activity rows in disposable PostgreSQL.
// No network, credentials, device or running Supabase project.
import { existsSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { normalizeAgentAction } from '@/lib/agentActions';
import { decodeMealComposition, encodeMealComposition } from '@/lib/mealComposition';
import { agentHistoryMigration, prepareAgentDb } from './sql/agentAccess.mjs';

const db = new PGlite();
const owner = '10000000-0000-4000-8000-000000000001';
const client = '20000000-0000-4000-8000-000000000001';
const assistant = { sub: owner, client_id: client, session_id: '30000000-0000-4000-8000-000000000001' };
const person = { sub: owner };
const time = '2026-11-22T12:00:00Z';
const food = { name: 'Toast', calories: 110, protein: 4, carbs: 20, fat: 1, serving_size: 1, serving_unit: 'slice' };
const breakfast = { date: '2026-11-22', logged_at: time, servings: 1, meal_type: 'breakfast', sort_order: 0, source: 'manual' };

async function as(claims: object) {
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
}
async function allow(nutrition: string, weight: string) {
  await as(person);
  await db.query("select set_agent_access(auth.uid(), client_id, granted_at, $1, $2, 'off') from agent_access()", [nutrition, weight]);
  await as(assistant);
}
async function reject(sql: string, args: unknown[] = [], code = '42501') {
  await db.exec('savepoint refusal');
  await expect(db.query(sql, args)).rejects.toMatchObject({ code });
  await db.exec('rollback to refusal; release refusal');
}
async function result<T>(sql: string, args: unknown[] = []) {
  return (await db.query<{ value: T }>('select (select ' + sql + ') as value', args)).rows[0].value;
}
async function history() {
  await as(person);
  const { rows } = await db.query<{ item: Record<string, unknown> }>(
    "select item from recent_agent_actions() item where item->>'tool_name' <> 'update_workout_set'",
  );
  await as(assistant);
  return rows.map(({ item }) => {
    const action = normalizeAgentAction(item);
    expect(action).toMatchObject({ server_recorded: true, client_id: client, user_id: owner, agent_name: null, undone_at: null });
    expect(Date.parse(action!.created_at)).toBeLessThanOrEqual(Date.now() + 1000);
    return action!;
  });
}

beforeAll(async () => {
  await prepareAgentDb(db);
  await db.exec(`
    insert into agent_actions(user_id, tool_name, summary, undo_payload, created_at) values
      ('${owner}','log_food','Older entry','{"kind":"log_food","log_ids":["old"]}',now()),
      ('${owner}','log_food','Unverified','{"kind":"log_body_weight","weight_id":"old","kilograms":80}',now()+interval '1 year'),
      ('${owner}','log_body_weight','Older weight','{"kind":"log_body_weight","weight_id":"old","kilograms":80}',now()),
      ('${owner}','update_workout_set','Corrected a set','{"kind":"update_workout_set","workout_id":"workout","set_id":"set"}',now());
    ${agentHistoryMigration}
  `);
}, 30_000);
beforeEach(async () => {
  await db.exec('begin; set local role authenticated');
  await as(assistant);
});
afterEach(async () => { await db.exec('rollback'); });
afterAll(async () => { await db.close(); });

it('rejects a food entry with a weight Undo, a future entry and even an ordinary direct history insert', async () => {
  await allow('edit', 'recent');
  const insert = `insert into agent_actions(user_id,client_id,tool_name,summary,undo_payload,created_at)
    values(auth.uid(),auth.jwt()->>'client_id','log_food','Logged toast',$1,$2)`;
  const meal = { kind: 'log_food', log_ids: [crypto.randomUUID()] };
  await reject(insert, [{ kind: 'log_body_weight', weight_id: crypto.randomUUID(), kilograms: 80, measured_at: time }, time]);
  await reject(insert, [meal, '2099-01-01']);
  await reject(insert, [meal, time]);
  await reject("select agent_record_change('log_food','Logged toast',$1)", [meal]);
  await reject('select agent_log_weight(now(),80,jsonb_build_object(\'request_id\',gen_random_uuid()))');
  await reject("insert into nutrition_logs(user_id,food_id) values(auth.uid(),gen_random_uuid())");
  await reject("select agent_new_food($1)", [food]);
  expect(await history()).toEqual([]);
  // Already stored, unverifiable entries must not displace legitimate activity.
  await as(person);
  expect((await db.query('select tool_name from agent_actions order by created_at desc limit 1')).rows)
    .toEqual([{ tool_name: 'update_workout_set' }]);
  await db.exec('reset role');
  expect(await result('count(*)::int from agent_actions where not server_recorded')).toBe(3);
  await reject(insert, [{ kind: 'log_body_weight' }, time], '23514');
  await reject(insert, [{}, time], '23514');
});

it('binds each diary action to the actual rows, including multi-item meals and the saved time', async () => {
  const logged = await result<{ action_id: string; saved: { id: string }[] }>(
    'agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...breakfast, new_food: food },
      { ...breakfast, new_food: { ...food, name: 'Jam', calories: 50 }, sort_order: 1 }])]);
  const [first, second] = logged.saved;
  expect((await db.query('update nutrition_logs set servings=2 where id=$1', [first.id])).affectedRows).toBe(0);
  expect((await db.query('delete from nutrition_logs where id=$1', [first.id])).affectedRows).toBe(0);
  const updated = await result<{ action_id: string }>('agent_change_food_log($1,$2)', [first.id, { servings: 1.5 }]);
  expect(await result('agent_change_food_log($1,$2)', [first.id, { servings: 1.5 }])).not.toHaveProperty('action_id');
  const removed = await result<{ action_id: string }>('agent_change_food_log($1,null)', [first.id]);
  expect(await result('count(*)::int from agent_actions')).toBe(0);
  const actions = await history();
  expect(actions).toHaveLength(3);
  expect(actions.find(a => a.id === logged.action_id)).toMatchObject({
    tool_name: 'log_food', summary: 'Logged Toast and Jam',
    undo_payload: { kind: 'log_food', log_ids: [first.id, second.id], item_count: 2, total_calories: 160, meal: 'breakfast' },
  });
  expect(actions.find(a => a.id === updated.action_id)).toMatchObject({
    tool_name: 'update_food_log', summary: 'Updated Toast',
    undo_payload: { before: { id: first.id, servings: 1, logged_at: '2026-11-22T12:00:00+00:00' }, after: { servings: 1.5 } },
  });
  expect(actions.find(a => a.id === removed.action_id)).toMatchObject({
    tool_name: 'delete_food_log', summary: 'Removed Toast',
    undo_payload: { calories: 165, deleted_row: { id: first.id, servings: 1.5 } },
  });
});

it('rejects caller-supplied identifiers, mixed meals and changes to another account', async () => {
  const item = { ...breakfast, new_food: food };
  await reject('select agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...item, id: crypto.randomUUID() }])], 'P0001');
  await reject('select agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([item, { ...item, meal_type: 'lunch' }])], 'P0001');
  expect(await result('count(*)::int from foods')).toBe(0);
  const other = crypto.randomUUID();
  const foodId = crypto.randomUUID();
  const logId = crypto.randomUUID();
  await as({ sub: other });
  await db.query("insert into foods(id,name,calories,protein,carbs,fat) values($1,'Fruit',50,0,10,0)", [foodId]);
  await db.query('insert into nutrition_logs(id,user_id,food_id) values($1,auth.uid(),$2)', [logId, foodId]);
  await as(assistant);
  await reject('select agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...breakfast, food_id: foodId }])], 'P0002');
  expect(await result('agent_change_food_log($1,null)', [logId])).toBeNull();
  expect(await result('agent_save_food($1,$2,false)', [{ id: foodId }, { calories: 1 }])).toBeNull();
  expect(await history()).toEqual([]);
  await as({ sub: other });
  expect(await result('food_id from nutrition_logs where id=$1', [logId])).toBe(foodId);
});

it('keeps branded food details out of history when logging, editing and removing a meal', async () => {
  await as(person);
  const foodId = crypto.randomUUID();
  await db.query(`insert into foods(id,name,calories,protein,carbs,fat,external_source)
    values($1,'Private label',900,12,120,20,'fatsecret')`, [foodId]);
  await as(assistant);
  const logged = await result<{ saved: { id: string }[] }>('agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...breakfast, food_id: foodId }])]);
  await result('agent_change_food_log($1,$2)', [logged.saved[0].id, { servings: 2 }]);
  await result('agent_change_food_log($1,null)', [logged.saved[0].id]);
  const actions = await history();
  expect(actions).toHaveLength(3);
  expect(actions.every(a => a.summary.endsWith('Brand food'))).toBe(true);
  expect(actions.map(a => a.undo_payload)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'log_food', first_food_name: 'Brand food', total_calories: 0 }),
    expect.objectContaining({ kind: 'update_food_log', food_name: 'Brand food' }),
    expect.objectContaining({ kind: 'delete_food_log', food_name: 'Brand food', calories: 0 }),
  ]));
});

it('records the new assistant weight only and keeps it distinct from manual entries after disconnect', async () => {
  await as(person);
  await db.exec("insert into body_weight_measurements(user_id,source,external_id,measured_at,kilograms) values(auth.uid(),'manual','mine',now(),80)");
  await allow('off', 'recent_log');
  await reject("insert into body_weight_measurements(user_id,source,external_id,measured_at,kilograms) values(auth.uid(),'manual','test',now(),80)");
  await reject('select agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...breakfast, new_food: food }])]);
  const weight = await result<{ action_id: string; saved: { id: string } }>('agent_log_weight($1,81.5,jsonb_build_object(\'request_id\',gen_random_uuid()))', [time]);
  await db.exec('reset role; update auth.oauth_consents set revoked_at=now(); set local role authenticated');
  await reject('select agent_log_weight(now(),82,jsonb_build_object(\'request_id\',gen_random_uuid()))');
  expect(await history()).toMatchObject([{
    id: weight.action_id, tool_name: 'log_body_weight', undo_payload: { weight_id: weight.saved.id, kilograms: 81.5 },
  }]);
  await as(person);
  expect(await result('external_id from body_weight_measurements where id=$1', [weight.saved.id])).toBe('agent:' + weight.saved.id);
  expect(await result("count(*)::int from body_weight_measurements where external_id='mine'")).toBe(1);
});

it('records the prior food version, preserves barcode ownership and creates no duplicate action on retry', async () => {
  type FoodResult = { action_id: string; food: { id: string } };
  const created = await result<FoodResult>('agent_save_food(null,$1,false,jsonb_build_object(\'request_id\',gen_random_uuid()))', [food]);
  expect(await result('agent_save_food($1,$2,false)', [created.food, { calories: 110 }])).not.toHaveProperty('action_id');
  const edited = await result<FoodResult>('agent_save_food($1,$2,false)', [created.food, { calories: 130 }]);
  await as(person);
  const barcode = { external_source: 'barcode', external_id: '012345678905' };
  await db.query('update foods set external_source=$1, external_id=$2 where id=$3',
    [barcode.external_source, barcode.external_id, edited.food.id]);
  await as(assistant);
  const prior = { ...edited.food, ...barcode };
  const next = { ...edited.food, id: crypto.randomUUID(), calories: 150 };
  const replace = () => result<FoodResult>('agent_save_food($1,$2,true)', [prior, next]);
  const changed = await replace();
  expect(await replace()).toMatchObject({ status: 'replayed' });
  const actions = await history();
  expect(actions).toHaveLength(3);
  expect(actions.find(a => a.id === created.action_id)).toMatchObject({
    summary: 'Saved Toast', undo_payload: { kind: 'create_food', food_id: created.food.id, calories: 110 },
  });
  expect(actions.find(a => a.id === edited.action_id)?.undo_payload).toMatchObject({
    kind: 'update_food', mode: 'in_place', food_id: created.food.id, before: { calories: 110 }, new_calories: 130,
  });
  expect(actions.find(a => a.id === changed.action_id)?.undo_payload).toMatchObject({
    kind: 'update_food', mode: 'barcode_snapshot', old_food_id: prior.id, new_food_id: next.id, barcode,
  });
});

it('ties a saved meal replacement to both stored versions', async () => {
  const { food: prior } = await result<{ food: { id: string } }>('agent_save_food(null,$1,false,jsonb_build_object(\'request_id\',gen_random_uuid()))', [food]);
  const next = { ...prior, id: crypto.randomUUID(), calories: 180 };
  await result('agent_save_food($1,$2,true)', [prior, next]);
  const actions = await history();
  expect(actions.find(a => a.tool_name === 'update_food')?.undo_payload).toMatchObject({
    mode: 'snapshot', old_food_id: prior.id, new_food_id: next.id, old_calories: 110, new_calories: 180,
  });
});

it('rolls back an entire meal if history cannot be recorded', async () => {
  await db.exec("reset role; alter table agent_actions add constraint test_failure check (tool_name <> 'log_food') not valid; set local role authenticated");
  await reject('select agent_log_food($1,jsonb_build_object(\'request_id\',gen_random_uuid()))', [JSON.stringify([{ ...breakfast, new_food: food }])], '23514');
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
  expect(await result('count(*)::int from foods')).toBe(0);
  expect(await history()).toEqual([]);
});

type Logged = { action_id: string; saved: { id: string; food_id: string; group_id: string }[] };
type Weighed = { action_id: string; saved: { id: string } };
type SavedFood = { action_id: string; food: typeof food & { id: string } };
const log = (items: unknown[], request: object = { request_id: crypto.randomUUID() }) =>
  result<Logged>('agent_log_food($1,$2)', [JSON.stringify(items), request]);
const weigh = (at: string, request: object) => result<Weighed>('agent_log_weight($1,81.5,$2)', [at, request]);
const undo = (id: string) => result<string | null>('undo_agent_entry($1)', [id]);
const savedFood = (value: object, request: object = { request_id: crypto.randomUUID() }) =>
  result<SavedFood>('agent_save_food(null,$1,false,$2)', [value, request]);

it('protects a later manual correction on both the edit and the original multi-item addition', async () => {
  const meal = await log([{ ...breakfast, new_food: food }, { ...breakfast, new_food: { ...food, name: 'Jam' } }]);
  const first = meal.saved[0].id;
  const change = await result<{ action_id: string }>('agent_change_food_log($1,$2)', [first, { servings: 2 }]);
  await reject('select undo_agent_entry($1)', [change.action_id]);
  await as(person);
  await db.query('update nutrition_logs set servings = 3 where id=$1', [first]);
  expect(await undo(change.action_id)).toBeNull();
  expect(await undo(meal.action_id)).toBeNull();
  expect(await result('servings::int from nutrition_logs where id=$1', [first])).toBe(3);
  expect(await result('count(*)::int from nutrition_logs')).toBe(2);
  expect(await result("count(*)::int from recent_agent_actions() a where a->>'undone_at' is not null")).toBe(0);
});

it('rolls back an interrupted Undo and returns the same result to a second phone without applying it again', async () => {
  const meal = await log([{ ...breakfast, new_food: food }]);
  const first = meal.saved[0].id;
  const change = await result<{ action_id: string }>('agent_change_food_log($1,$2)', [first, { servings: 2 }]);
  await as(person);
  await db.exec(`reset role;
    alter table agent_actions add constraint fail_confirmation check (undone_at is null) not valid;
    set local role authenticated`);
  await reject('select undo_agent_entry($1)', [change.action_id], '23514');
  expect(await result('servings::int from nutrition_logs where id=$1', [first])).toBe(2);
  await db.exec('reset role; alter table agent_actions drop constraint fail_confirmation; set local role authenticated');
  const when = await undo(change.action_id);
  expect(when).toBeTruthy();
  expect(await result('servings::int from nutrition_logs where id=$1', [first])).toBe(1);
  await db.query('update nutrition_logs set servings = 3 where id=$1', [first]);
  expect(await undo(change.action_id)).toEqual(when);
  expect(await result('servings::int from nutrition_logs where id=$1', [first])).toBe(3);
});

it('replays a lost meal reply across midnight just once, rejects changed inputs and permits an intentional second meal', async () => {
  const request = { request_id: 'meal-1', name: 'Toast', servings: 1 };
  const items = [{ ...breakfast, new_food: food }];
  const first = await log(items, request);
  const retry = await log([{ ...items[0], date: '2026-11-23', logged_at: '2026-11-23T00:01:00Z' }], request);
  expect(retry).toEqual({ action_id: first.action_id, replayed: true, undone: false });
  await reject('select agent_log_food($1,$2)', [JSON.stringify(items), { ...request, servings: 2 }], '22023');
  await reject('select agent_log_food($1,$2)', [JSON.stringify(items), {}], '22023');
  expect(await result('count(*)::int from nutrition_logs')).toBe(1);
  expect(await result('count(*)::int from foods')).toBe(1);
  expect(await result('count(*)::int from nutrition_groups')).toBe(1);
  const second = await log(items, { ...request, request_id: 'meal-2' });
  expect(second.action_id).not.toEqual(first.action_id);
  expect(await history()).toHaveLength(2);
  await as(person);
  expect(await undo(first.action_id)).toBeTruthy();
  await as(assistant);
  expect(await log(items, request)).toMatchObject({ action_id: first.action_id, replayed: true, undone: true });
  expect(await result('count(*)::int from nutrition_logs')).toBe(1);
  expect(await result('count(*)::int from nutrition_groups')).toBe(1);
});

it('replays a weigh-in even with a new clock, preserves newer weight edits and never revives an Undo', async () => {
  await allow('off', 'recent_log');
  const request = { request_id: 'reading', weight: 81.5, unit: 'kg' };
  const first = await weigh(time,request);
  expect(await weigh('2026-11-22T12:01:12Z',request)).toEqual({ action_id: first.action_id, replayed: true, undone: false });
  const second = await weigh(time, { ...request, request_id: 'another' });
  expect(await history()).toHaveLength(2);
  await as(person);
  await db.query('update body_weight_measurements set kilograms=83 where id=$1',[first.saved.id]);
  expect(await undo(first.action_id)).toBeNull();
  expect(await undo(second.action_id)).toBeTruthy();
  expect(await result('kilograms::int from body_weight_measurements')).toBe(83);
  await as(assistant);
  expect(await weigh(time,{ ...request, request_id: 'another' })).toMatchObject({ replayed: true, undone: true });
  await allow('off','off');
  await reject('select agent_log_weight($1,81.5,$2)', [time,request]);
});

it('creates, orders and undoes groups together with the diary and keeps a reusable meal', async () => {
  await as(person);
  await db.exec(`insert into nutrition_groups(user_id,date,kind,label,sort_order) values(auth.uid(),'2026-11-22','meal','dinner',0)`);
  await as(assistant);
  await reject(`insert into nutrition_groups(user_id,date,kind,label,sort_order) values(auth.uid(),'2026-11-22','meal','lunch',1)`);
  expect((await db.query('update nutrition_groups set sort_order=99')).affectedRows).toBe(0);
  await reject("select agent_meal_group('2026-11-22','breakfast')");
  const meal = await log([{ ...breakfast, new_food: { ...food, source: 'saved_meal' } }]);
  expect(await result("array_agg(label order by sort_order) from nutrition_groups")).toEqual(['breakfast','dinner']);
  expect(await history()).toMatchObject([{ undo_payload: { keeps_saved_meals: true } }]);
  expect(await result('count(*)::int from recent_agent_actions()')).toBe(0);
  await as(person);
  expect(await result("count(*)::int from agent_actions where tool_name='log_food'")).toBe(0);
  expect((await db.query('update agent_actions set undone_at=now() where id=$1',[meal.action_id])).affectedRows).toBe(0);
  expect(await undo(meal.action_id)).toBeTruthy();
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
  expect(await result("count(*)::int from foods where source='saved_meal'")).toBe(1);
  expect((await db.query("select label,sort_order from nutrition_groups")).rows).toEqual([{ label: 'dinner', sort_order: 0 }]);
});

it('leaves no group or ordering side effect if the activity disappears inside a cleanup trigger', async () => {
  await as(person);
  await db.exec(`insert into nutrition_groups(user_id,date,kind,label,sort_order) values(auth.uid(),'2026-11-22','meal','dinner',0);
    reset role;
    create function pg_temp.drop_action() returns trigger language plpgsql as $$
    begin delete from public.agent_actions where id=new.id; return null; end $$;
    create trigger test_old_cleanup after insert on agent_actions for each row execute function pg_temp.drop_action();
    set local role authenticated;`);
  await as(assistant);
  await reject("select agent_log_food($1,$2)", [JSON.stringify([{ ...breakfast, new_food: food }]),{ request_id: 'discarded' }], '23514');
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
  expect(await result('count(*)::int from foods')).toBe(0);
  expect((await db.query("select label,sort_order from nutrition_groups")).rows).toEqual([{ label: 'dinner', sort_order: 0 }]);
});

it('restores the original time and group after a move without overwriting a later restore', async () => {
  const meal = await log([{ ...breakfast, new_food: food }]);
  const row = meal.saved[0];
  const moved = await result<{ action_id: string }>('agent_change_food_log($1,$2)',
    [row.id,{ date: '2026-11-23', meal_type: 'lunch', logged_at: '2026-11-23T13:00:00Z' }]);
  await as(person);
  expect(await undo(moved.action_id)).toBeTruthy();
  expect(await result('count(*)::int from nutrition_groups')).toBe(1);
  expect(await result('to_jsonb(l) from nutrition_logs l')).toMatchObject({ id: row.id, group_id: row.group_id, logged_at: '2026-11-22T12:00:00+00:00' });
  await as(assistant);
  const removed = await result<{ action_id: string }>('agent_change_food_log($1,null)', [row.id]);
  await as(person);
  await db.query('insert into nutrition_logs(id,user_id,food_id,servings) values($1,auth.uid(),$2,3)',[row.id,row.food_id]);
  expect(await undo(removed.action_id)).toBeNull();
  expect(await result('servings::int from nutrition_logs')).toBe(3);
  await db.query('delete from nutrition_logs where id=$1',[row.id]);
  expect(await undo(removed.action_id)).toBeTruthy();
  expect(await result('to_jsonb(l) from nutrition_logs l')).toMatchObject({ id: row.id, group_id: row.group_id, servings: 1 });
});

it.each([185, 200])('restores a full-sized recipe with %i ingredients and protects later edits', async (count) => {
  // Existing meals support up to 65,536 characters, including JSON that
  // expands on another round of escaping in the history row.
  const ingredients = Array.from({ length: count }, () => ({
    id: crypto.randomUUID(), servings: 1,
    food: { ...food, id: crypto.randomUUID(), user_id: null, source: 'custom' as const, fdc_id: null, description: '' },
  }));
  ingredients[0].food.description = 'x'.repeat(65536 - encodeMealComposition(ingredients).length);
  const description = encodeMealComposition(ingredients);
  expect(description).toHaveLength(65536);
  expect(decodeMealComposition(description)?.ingredients).toHaveLength(count);
  const create = await savedFood({ ...food,description },{ request_id: 'recipe' });
  expect(await savedFood({ ...food,description },{ request_id: 'recipe' })).toMatchObject({ replayed: true, action_id: create.action_id });
  const edit = await result<SavedFood>('agent_save_food($1,$2,false)', [create.food,{ name: 'Renamed' }]);
  await as(person);
  expect(await result("item#>>'{undo_payload,before,description}' from recent_agent_actions() item where item->>'id'=$1", [edit.action_id])).toBeNull();
  expect(await undo(edit.action_id)).toBeTruthy();
  expect(await result('description from foods where id=$1',[create.food.id])).toBe(description);
  await as(assistant);
  const another = await result<SavedFood>('agent_save_food($1,$2,false)', [create.food,{ calories: 125 }]);
  await as(person);
  await db.query("update foods set name='My meal' where id=$1",[create.food.id]);
  expect(await undo(another.action_id)).toBeNull();
  expect(await undo(create.action_id)).toBeNull();
  expect(await result('name from foods where id=$1',[create.food.id])).toBe('My meal');
});

it.each([true,false])('checks both sides of a saved-food replacement (barcode %s)', async (barcode) => {
  const { food: created } = await savedFood(food);
  const link = barcode ? { external_source: 'barcode', external_id: '012345678905' } : {};
  await as(person);
  if (barcode) await db.query("update foods set external_source='barcode',external_id='012345678905' where id=$1",[created.id]);
  await as(assistant);
  const before = { ...created,...link };
  const after = { ...before,id: crypto.randomUUID(),name: 'New toast' };
  const edit = await result<SavedFood>('agent_save_food($1,$2,true)',[before,after]);
  await as(person);
  await db.exec('savepoint untouched');
  for (const id of [before.id,after.id]) {
    await db.query("update foods set calories=160 where id=$1",[id]);
    expect(await undo(edit.action_id)).toBeNull();
    expect(await result('calories::int from foods where id=$1',[id])).toBe(160);
    await db.exec('rollback to untouched');
  }
  expect(await undo(edit.action_id)).toBeTruthy();
  expect(await result('to_jsonb(f) from foods f where id=$1',[before.id])).toMatchObject({ source: 'saved_meal', ...link });
  expect(await result('to_jsonb(f) from foods f where id=$1',[after.id])).toMatchObject({ source: 'manual_entry', external_id: null });
});

// The caps ship independently. Once both migrations are present, exercise
// the real triggers and the same RPCs the assistant and the two apps use.
const caps = 'supabase/migrations/20261228100000_storage_caps.sql';
if (existsSync(caps)) {
  it('keeps a new Undo ahead of 2,000 hidden rows and rolls back the entire write at either cap', async () => {
    await allow('edit', 'recent_log');
    await db.exec(`reset role;
      insert into agent_actions(user_id,tool_name,summary,undo_payload,created_at,server_recorded)
        select auth.uid(),'log_food','Hidden','{"kind":"log_food"}',now()+interval '1 year',false from generate_series(1,2000)`);
    await db.exec(readFileSync(caps, 'utf8'));
    await db.exec('set local role authenticated');
    const request = { request_id: 'saved-before-cap' };
    const reading = await weigh(time, request);
    expect(await history()).toMatchObject([{ id: reading.action_id }]);
    // One verified workout from setup and the weigh-in fill these two slots.
    for (const setting of ['max_rows=2', 'max_rows=2000,max_bytes=1']) {
      await db.exec(`reset role; update storage_caps set ${setting} where table_name='agent_actions'; set local role authenticated`);
      expect(await weigh(time, request)).toMatchObject({ replayed: true, action_id: reading.action_id });
      await reject('select agent_log_weight($1,82,$2)', [time, { request_id: 'another' }], '23514');
      await reject('select agent_log_food($1,$2)', [JSON.stringify([{ ...breakfast, new_food: food }]), { request_id: 'meal' }], '23514');
      await as(person);
      expect(await result('count(*)::int from body_weight_measurements')).toBe(1);
      expect(await result('count(*)::int from foods')).toBe(0);
      expect(await result('count(*)::int from nutrition_logs')).toBe(0);
      expect(await result('count(*)::int from nutrition_groups')).toBe(0);
      await as(assistant);
    }
    await as(person);
    expect(await undo(reading.action_id)).toBeTruthy();
  });
}

it('allows only the owning app to read or reverse the activity, including after disconnect', async () => {
  const meal = await log([{ ...breakfast, new_food: food }]);
  await as({ sub: crypto.randomUUID() });
  expect(await result('count(*)::int from recent_agent_actions()')).toBe(0);
  expect(await undo(meal.action_id)).toBeNull();
  await as(assistant);
  await reject('select undo_agent_entry($1)', [meal.action_id]);
  await db.exec('reset role; update auth.oauth_consents set revoked_at=now(); set local role authenticated');
  await as(person);
  expect(await result("count(*)::int from recent_agent_actions() a where a->>'id'=$1",[meal.action_id])).toBe(1);
  expect(await undo(meal.action_id)).toBeTruthy();
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
});

it('keeps a manually rearranged day and reverses only the logged entry', async () => {
  const meal = await log([{ ...breakfast, new_food: food }]);
  await as(person);
  await db.query('update nutrition_groups set sort_order = 7 where id=$1',[meal.saved[0].group_id]);
  expect(await undo(meal.action_id)).toBeTruthy();
  expect(await result('sort_order from nutrition_groups where id=$1',[meal.saved[0].group_id])).toBe(7);
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
});
