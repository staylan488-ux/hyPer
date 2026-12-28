// Exercise the real permissions, writes and activity rows in disposable PostgreSQL.
// No network, credentials, device or running Supabase project.
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { normalizeAgentAction } from '@/lib/agentActions';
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
    "select to_jsonb(a) as item from agent_actions a where tool_name <> 'update_workout_set' order by created_at desc limit 20",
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
  await reject('select agent_log_weight(now(),80)');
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
    'agent_log_food($1)', [JSON.stringify([{ ...breakfast, new_food: food },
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
  await reject('select agent_log_food($1)', [JSON.stringify([{ ...item, id: crypto.randomUUID() }])], 'P0001');
  await reject('select agent_log_food($1)', [JSON.stringify([item, { ...item, meal_type: 'lunch' }])], 'P0001');
  expect(await result('count(*)::int from foods')).toBe(0);
  const other = crypto.randomUUID();
  const foodId = crypto.randomUUID();
  const logId = crypto.randomUUID();
  await as({ sub: other });
  await db.query("insert into foods(id,name,calories,protein,carbs,fat) values($1,'Fruit',50,0,10,0)", [foodId]);
  await db.query('insert into nutrition_logs(id,user_id,food_id) values($1,auth.uid(),$2)', [logId, foodId]);
  await as(assistant);
  await reject('select agent_log_food($1)', [JSON.stringify([{ ...breakfast, food_id: foodId }])], 'P0002');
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
  const logged = await result<{ saved: { id: string }[] }>('agent_log_food($1)', [JSON.stringify([{ ...breakfast, food_id: foodId }])]);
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
  await reject('select agent_log_food($1)', [JSON.stringify([{ ...breakfast, new_food: food }])]);
  const weight = await result<{ action_id: string; saved: { id: string } }>('agent_log_weight($1,81.5)', [time]);
  await db.exec('reset role; update auth.oauth_consents set revoked_at=now(); set local role authenticated');
  await reject('select agent_log_weight(now(),82)');
  expect(await history()).toMatchObject([{
    id: weight.action_id, tool_name: 'log_body_weight', undo_payload: { weight_id: weight.saved.id, kilograms: 81.5 },
  }]);
  await as(person);
  expect(await result('external_id from body_weight_measurements where id=$1', [weight.saved.id])).toBe('agent:' + weight.saved.id);
  expect(await result("count(*)::int from body_weight_measurements where external_id='mine'")).toBe(1);
});

it('records the prior food version, preserves barcode ownership and creates no duplicate action on retry', async () => {
  type FoodResult = { action_id: string; food: { id: string } };
  const created = await result<FoodResult>('agent_save_food(null,$1,false)', [food]);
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
  const { food: prior } = await result<{ food: { id: string } }>('agent_save_food(null,$1,false)', [food]);
  const next = { ...prior, id: crypto.randomUUID(), calories: 180 };
  await result('agent_save_food($1,$2,true)', [prior, next]);
  const actions = await history();
  expect(actions.find(a => a.tool_name === 'update_food')?.undo_payload).toMatchObject({
    mode: 'snapshot', old_food_id: prior.id, new_food_id: next.id, old_calories: 110, new_calories: 180,
  });
});

it('rolls back an entire meal if history cannot be recorded', async () => {
  await db.exec("reset role; alter table agent_actions add constraint test_failure check (tool_name <> 'log_food') not valid; set local role authenticated");
  await reject('select agent_log_food($1)', [JSON.stringify([{ ...breakfast, new_food: food }])], '23514');
  expect(await result('count(*)::int from nutrition_logs')).toBe(0);
  expect(await result('count(*)::int from foods')).toBe(0);
  expect(await history()).toEqual([]);
});
