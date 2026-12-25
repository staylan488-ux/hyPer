// From the repository root, install @electric-sql/pglite@0.6.3 under a temporary
// npm prefix, then run node tests/sql/agentAccess.mjs <prefix>. No real DB is used.
// These minimal tables deliberately have permissive owner policies to isolate
// the additional restrictions imposed by the MCP migration.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { PGlite } = createRequire(resolve(process.argv[2] ?? '.', 'package.json'))('@electric-sql/pglite');
const db = new PGlite();
const schema = readFileSync('supabase/schema.sql', 'utf8');
/** A table as schema.sql defines it, without its links to other tables. */
const table = (name) => {
  const found = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\([\\s\\S]*?\\n\\);`));
  if (!found) throw new Error(`schema.sql has no ${name}`);
  return found[0].replace(/ REFERENCES \w+\(\w+\)( ON DELETE (CASCADE|SET NULL))?( DEFERRABLE INITIALLY DEFERRED)?/g, '');
};
try {
  await db.exec(`
create role anon;
create role authenticated;
create schema auth;
create table auth.oauth_consents (user_id uuid,client_id uuid,granted_at timestamptz,revoked_at timestamptz,scopes text);
create table auth.sessions (id uuid,user_id uuid,oauth_client_id uuid);
create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
grant usage on schema auth to authenticated;
create table public.profiles(id uuid primary key, timezone text);
create function public.is_approved_user() returns boolean language sql stable as $$select true$$;
create function public.uuid_generate_v4() returns uuid language sql as $$select gen_random_uuid()$$;
${['nutrition_profiles', 'splits', 'split_days', 'split_exercises', 'workouts', 'program_preferences', 'activity_sessions', 'volume_landmarks', 'plan_schedules']
    .map(table).join('\n')}
create table public.workout_day_plans(workout_id uuid,day_label text);
create table public.exercises(id uuid primary key,user_id uuid,name text,muscle_group text,muscle_group_secondary text,equipment text,retired_at timestamptz);
create table public.sets(id uuid primary key,workout_id uuid,exercise_id uuid,completed boolean,weight numeric(10,2),reps int,rpe numeric(3,1),set_number int,completed_at timestamptz);
create table public.foods(id uuid primary key,user_id uuid,name text,external_source text,source text,calories numeric,protein numeric,carbs numeric,fat numeric);
create table public.nutrition_logs(id uuid primary key,user_id uuid,date date,food_id uuid,servings numeric);
create table public.body_weight_measurements(id uuid default gen_random_uuid() primary key,user_id uuid,source text,source_name text,external_id text,measured_at timestamptz,kilograms numeric);
create table public.agent_actions(id uuid default gen_random_uuid() primary key,user_id uuid,client_id text,created_at timestamptz default now(),tool_name text check(tool_name <> ''),summary text,undo_payload jsonb,undone_at timestamptz);
${
    [
      'exercise_rest_preferences',
      'flex_day_templates',
      'activity_segments',
      'whoop_connections',
      'macro_target_changes',
      'nutrition_import_batches',
      'nutrition_groups',
      'macro_targets',
    ].map((t) => 'create table ' + t + '(user_id uuid);').join('\n')
  }
grant select, insert, update, delete on all tables in schema public to authenticated;
do $$ declare t text; begin for t in select tablename from pg_tables where schemaname = 'public' loop
execute format('alter table %I enable row level security',t);
execute format('create policy owner on %I for all to authenticated using (true) with check (true)',t);
end loop; end $$;
insert into profiles values ('10000000-0000-4000-8000-000000000001','UTC');
insert into auth.oauth_consents values ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',now()-interval '1 day',null,'openid');
insert into auth.sessions values ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');`);
  const beta = readFileSync('supabase/migrations/20261109120000_private_beta_and_ai_caps.sql', 'utf8');
  const program = beta.indexOf('CREATE OR REPLACE FUNCTION public.save_split_snapshot(');
  await db.exec(beta.slice(program, beta.indexOf('$$;', program) + 3));
  await db.exec(readFileSync('supabase/migrations/20261212040000_agent_access_and_history.sql', 'utf8'));
  console.log('migration passed');
  await db.exec(readFileSync('tests/sql/agentAccess.sql', 'utf8'));
  console.log('permissions and data assertions passed');
  await db.exec(readFileSync('supabase/migrations/20261225120000_agent_programs_activities_profile.sql', 'utf8'));
  await db.exec(readFileSync('tests/sql/agentDetails.sql', 'utf8'));
  console.log('programs, activities and profile assertions passed');
  await db.exec(`alter table split_days add foreign key (split_id) references splits on delete cascade;
alter table split_exercises add foreign key (split_day_id) references split_days on delete cascade;
alter table workouts add foreign key (split_day_id) references split_days on delete set null;`);
  await db.exec(readFileSync('supabase/migrations/20261226120000_agent_program_changes.sql', 'utf8'));
  await db.exec(readFileSync('tests/sql/agentPrograms.sql', 'utf8'));
  console.log('program change assertions passed');
} catch (e) {
  console.error(e.message, e.hint, e.position, e.where);
  process.exitCode = 1;
}
await db.close();
