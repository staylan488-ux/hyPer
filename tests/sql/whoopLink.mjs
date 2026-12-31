// node tests/sql/whoopLink.mjs <temporary npm prefix containing @electric-sql/pglite>
// The database and all accounts and credentials here are disposable fixtures.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const read = name => readFileSync('supabase/migrations/' + name, 'utf8');
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const proof = crypto.randomUUID();
const receipt = crypto.randomUUID();
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const claim = (user = owner, start = proof, returned = receipt) =>
  scalar('select public.claim_whoop_link($1,$2,$3)', [user, start, returned]);
const finish = () => scalar(`select public.finish_whoop_link($1,$2,'test','test',now() + interval '1 hour','42','read:workout')`, [owner, receipt]);
const status = (start = proof, returned = receipt) =>
  scalar('select public.whoop_link_status($1,$2,$3)', [owner, start, returned]);
const disconnect = () => scalar('select public.disconnect_whoop($1)', [owner]);
const credentials = () => scalar('select (select connection_id from public.whoop_sync_tokens($1))', [owner]);
const rotate = id => scalar("select public.rotate_whoop_tokens($1,$2,'test','new','new',now()+interval '1 hour')", [owner, id]);
const page = id => scalar('select public.finish_whoop_page($1,$2,true)', [owner, id]);
const stage = () => db.query(`insert into public.whoop_link_requests (user_id,nonce,app_proof,expires_at,receipt,authorization_code)
  values ($1,gen_random_uuid(),$2,now() + interval '10 minutes',$3,'test-code')`, [owner, proof, receipt]);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table profiles(id uuid primary key);
    create table approved_users(user_id uuid primary key, early_access boolean);
    insert into profiles values ('${owner}'),('${other}');
    insert into approved_users select id, true from profiles;
    ${read('20260710091000_add_whoop_connections.sql')}
    grant all on all tables in schema public to service_role;
    insert into whoop_connections(user_id) values ('${owner}');
    insert into whoop_tokens(user_id,access_token,refresh_token,expires_at)
      values ('${owner}','existing','existing',now()+interval '1 hour');
    ${read('20261228010000_confirm_whoop_link.sql')}
    set role service_role;
  `);
  assert.ok(await credentials(), 'Existing links still sync');
  assert.equal(await status(), 'invalid', 'An existing link is not a receipt for a new attempt');
  assert.equal(await disconnect(), 'existing');
  await stage();
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    await assert.rejects(db.exec('select * from whoop_link_requests'), /permission denied/);
    await assert.rejects(claim(), /permission denied/);
    await assert.rejects(finish(), /permission denied/);
    await assert.rejects(status(), /permission denied/);
    await assert.rejects(disconnect(), /permission denied/);
    await assert.rejects(credentials(), /permission denied/);
    await assert.rejects(rotate(other), /permission denied/);
    await assert.rejects(page(other), /permission denied/);
  }
  await db.exec('set role service_role');
  assert.equal(await claim(other), null);
  assert.equal(await claim(owner, crypto.randomUUID()), null);
  assert.equal(await claim(owner, proof, crypto.randomUUID()), null);
  assert.equal(await finish(), false, 'A browser return cannot create a connection');
  await db.exec("update whoop_link_requests set expires_at = now() - interval '1 second'");
  assert.equal(await claim(), null);
  assert.equal(await scalar('select count(*)::int from whoop_link_requests'), 0, 'Expired code removed');
  await stage();
  await db.exec('update approved_users set early_access = false');
  assert.equal(await claim(), null);
  await db.exec('update approved_users set early_access = true');
  assert.equal(await claim(), 'test-code');
  assert.equal(await claim(), null, 'The code can only be claimed once');
  assert.equal(await scalar('select authorization_code from whoop_link_requests'), null);
  assert.equal(await status(), 'pending');
  await db.exec('update approved_users set early_access = false');
  assert.equal(await finish(), false);
  await db.exec('update approved_users set early_access = true');
  await disconnect();
  assert.equal(await finish(), false, 'Disconnect cancels a claim in flight');
  assert.equal(await scalar('select count(*)::int from whoop_tokens'), 0);
  assert.equal(await scalar('select count(*)::int from whoop_connections'), 0);

  await stage();
  assert.equal(await status(), 'pending', 'The status check can arrive ahead of the original confirmation');
  assert.equal(await status(other), 'invalid', 'A pending receipt still needs the matching app proof');
  assert.equal(await claim(), 'test-code');
  assert.equal(await finish(), true);
  assert.equal(await finish(), false);
  assert.equal(await scalar('select user_id from whoop_tokens join whoop_connections using(user_id)'), owner);
  assert.equal(await scalar('select count(*)::int from whoop_link_requests'), 0);
  assert.equal(await status(), 'connected');
  assert.equal(await status(other), 'invalid');
  assert.equal(await status(proof, other), 'invalid');
  const first = await credentials();
  assert.ok(first);
  assert.equal(await rotate(first), true);
  assert.equal(await rotate(first), false, 'stale refresh cannot overwrite a rotated pair');
  assert.equal(await page(first), true);
  assert.equal(await status(), 'connected', 'receipt survives refresh');

  await stage();
  await db.query('update whoop_link_requests set app_proof = $1', [other]);
  assert.equal(await claim(owner, other), 'test-code');
  assert.equal(await finish(), true);
  const replacement = await credentials();
  assert.notEqual(replacement, first);
  assert.equal(await status(), 'invalid');
  assert.equal(await rotate(first), false, 'stale sync cannot replace a new link');
  assert.equal(await page(first), false);
  assert.equal(await scalar('select last_synced_at from whoop_connections'), null);
  assert.equal(await disconnect(), 'test');
  assert.equal(await rotate(replacement), false, 'late sync cannot restore access after disconnect');
  assert.equal(await page(replacement), false);
  assert.equal(await status(other), 'invalid');
  assert.equal(await scalar('select count(*)::int from whoop_tokens'), 0);
  await stage();
  await db.exec("update whoop_link_requests set expires_at = now() - interval '1 minute'");
  await credentials();
  assert.equal(await scalar('select count(*)::int from whoop_link_requests'), 0);
  console.log('WHOOP confirmation passed. Permissions, account, proof, receipt, expiry, cancellation and single use.');
} finally {
  await db.close();
}
