import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const migration = read('supabase/migrations/20261228100000_storage_caps.sql');

// tests/sql/storageCaps.sql fills an account against a real database. These
// keep the three written copies of the caps from drifting apart.
describe('storage caps', () => {
  it('are the same in a new database as after the migration', () => {
    const body = migration.slice(migration.indexOf('-- ─── 1. The caps'));
    expect(body.length).toBeGreaterThan(5000);
    const schema = read('supabase/schema.sql');
    expect(schema).toContain(body.trimEnd());
    expect(schema).toContain(migration.slice(migration.indexOf('-- Save the finished program'), migration.indexOf('-- ─── 1. The caps')).trimEnd());
  });

  it('are the numbers the check before applying compares with', () => {
    const caps = (sql: string) => Array.from(sql.matchAll(/\('(\w+)', (\d+), (\d+|null)(?:::bigint)?\)/gi), ([, table, rows, bytes]) => `${table} ${rows} ${bytes.toLowerCase()}`);
    const inMigration = caps(migration);
    expect(inMigration.length).toBeGreaterThanOrEqual(18);
    const docs = read('docs/sign-up-and-limits.md');
    expect(caps(docs.slice(docs.indexOf('### Accounts near a storage cap')))).toEqual(inMigration);
  });
  it('finds old values before installation and checks real program, space and history limits', async () => {
    const db = new PGlite({ extensions: { uuid_ossp } });
    try {
      await db.exec(`
        create role anon;
        create role authenticated;
        create role service_role bypassrls;
        create schema auth;
        create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
        create table auth.identities(provider_id text,user_id uuid,identity_data jsonb,provider text);
        create function auth.jwt() returns jsonb language sql stable as $$
          select nullif(current_setting('request.jwt.claims',true),'')::jsonb$$;
        create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
        grant usage on schema auth to authenticated, anon, service_role;
        alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
        set plpgsql.check_asserts = on;
      `);
      await db.exec(read('supabase/schema.sql').split('-- STORAGE CAPS (20261228100000)')[0]);
      const [, fields, , accounts] = read('docs/sign-up-and-limits.md').split('### Accounts near a storage cap')[1].split('```');
      const preflight = (sql: string) => db.query<{ field: string }>(sql.replace(/^sql\s+/, ''));
      const owner = 'a0000000-0000-4000-8000-00000000000a';
      await db.exec(`
        begin;
        update app_config set signup_mode = 'open';
        insert into auth.users(id,email) values ('${owner}','before@example.com');
        insert into splits(user_id,name) values ('${owner}','Before');
        insert into plan_schedules(user_id,split_id,start_date,weekdays)
          select user_id,id,current_date,array_fill(1,array[8]) from splits;
        insert into volume_landmarks(user_id,muscle_group) values ('${owner}',repeat('z',61));
        insert into activity_sessions(user_id,activity_type,custom_type,date)
          values ('${owner}','other','Yoga'||repeat(' ',100),current_date);
        update profiles set timezone = 'UTC'||repeat(' ',100) where id = '${owner}';
      `);
      expect((await preflight(fields)).rows.map((row) => row.field).sort()).toEqual([
        'activity_sessions.custom_type', 'plan_schedules.weekdays', 'profiles.timezone', 'volume_landmarks.muscle_group',
      ]);
      expect((await preflight(accounts)).rows).toEqual([]);
      await expect(db.exec(migration)).rejects.toMatchObject({ code: '23514' });
      await db.exec('rollback');
      await db.exec(migration);
      await db.exec(migration);
      await db.exec(read('tests/sql/storageCaps.sql'));
      // Also exercise the frozen history path when this branch is tested
      // before the assistant migration has landed.
      await db.exec(`
        alter table agent_actions add column if not exists server_recorded boolean not null default true;
        revoke insert on agent_actions from authenticated;
        create policy storage_test_verified on agent_actions as restrictive for select to authenticated using (server_recorded);
      `);
      await db.exec(read('tests/sql/storageCaps.sql'));
    } finally {
      await db.close();
    }
  }, 30_000);
});
