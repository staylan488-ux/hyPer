-- One grant per OAuth client and account. A reconnect must never inherit the
-- previous grant's workout or weight history access. Run once, transactionally.
create table public.agent_permissions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null,
  granted_at timestamptz not null,
  nutrition text not null check (nutrition in ('off','read','edit')),
  weight text not null check (weight in ('off','recent','recent_log','read','edit')),
  workouts text not null check (workouts in ('off','read','edit')),
  primary key (user_id, client_id)
);
alter table public.agent_permissions enable row level security;
create policy "Private beta: approved users only" on public.agent_permissions as restrictive for all to public
  using ((select public.is_approved_user())) with check ((select public.is_approved_user()));
revoke all on public.agent_permissions from public, anon, authenticated;

-- Only existing grants keep the original access. A new consent has no tools
-- until the signed-in owner saves a choice, even if the browser is interrupted.
insert into public.agent_permissions
select c.user_id, c.client_id, c.granted_at, 'edit', 'recent_log', 'off'
from auth.oauth_consents c join public.profiles p on p.id = c.user_id
where c.revoked_at is null;

create function public.agent_access()
returns table (client_id uuid, granted_at timestamptz, nutrition text, weight text, workouts text)
language sql stable security definer set search_path = '' as $$
  select c.client_id, c.granted_at, coalesce(p.nutrition,'off'), coalesce(p.weight,'off'), coalesce(p.workouts,'off')
  from auth.oauth_consents c
  left join public.agent_permissions p using (user_id, client_id, granted_at)
  where c.user_id = auth.uid() and c.revoked_at is null and public.is_approved_user()
    and (auth.jwt()->>'client_id' is null or (
      c.client_id::text = auth.jwt()->>'client_id'
      and exists (select 1 from auth.sessions s where s.id = (auth.jwt()->>'session_id')::uuid
        and s.user_id = c.user_id and s.oauth_client_id = c.client_id)
    ))
$$;

create function public.set_agent_access(p_user_id uuid, p_client_id uuid, p_granted_at timestamptz,
  p_nutrition text, p_weight text, p_workouts text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.jwt()->>'client_id' is not null or p_user_id is distinct from auth.uid()
     or not exists (select 1 from public.agent_access() where client_id = p_client_id and granted_at = p_granted_at) then
    raise exception 'Active grant required' using errcode = '42501';
  end if;
  insert into public.agent_permissions values (p_user_id,p_client_id,p_granted_at,p_nutrition,p_weight,p_workouts)
  on conflict (user_id, client_id) do update set granted_at = excluded.granted_at,
    nutrition = excluded.nutrition, weight = excluded.weight, workouts = excluded.workouts;
end $$;

-- Restrictive policies are ANDed with existing owner and approval checks.
-- OAuth tokens cannot use ordinary table access for workouts or weight history.
-- Narrow functions below return only the approved fields. Phone access is unchanged.
do $$
declare t text;
begin
  foreach t in array array['workouts','sets','workout_day_plans','split_days','splits','split_exercises',
      'exercises','exercise_rest_preferences','flex_day_templates','plan_schedules','program_preferences',
      'activity_sessions','activity_segments','volume_landmarks','whoop_connections','macro_target_changes',
      'nutrition_import_batches','profiles','nutrition_profiles'] loop
    execute format('create policy agent_private on public.%I as restrictive for all to authenticated
      using ((select auth.jwt()->>''client_id'') is null) with check ((select auth.jwt()->>''client_id'') is null)', t);
  end loop;
  foreach t in array array['foods','nutrition_groups','nutrition_logs','macro_targets',
      'agent_actions','body_weight_measurements'] loop
    execute format('create policy agent_read on public.%I as restrictive for select to authenticated
      using ((select auth.jwt()->>''client_id'') is null or (%s))', t, case
        when t in ('body_weight_measurements','agent_actions') then 'false'
        else 'exists (select 1 from public.agent_access() where nutrition <> ''off'')' end);
    execute format('create policy agent_insert on public.%I as restrictive for insert to authenticated
      with check ((select auth.jwt()->>''client_id'') is null or (%s))', t, case
        when t = 'body_weight_measurements' then 'source = ''manual'' and exists
          (select 1 from public.agent_access() where weight in (''recent_log'',''edit''))'
        when t = 'agent_actions' then 'client_id = (select auth.jwt()->>''client_id'') and
          exists (select 1 from public.agent_access() a where
            case when tool_name = ''log_body_weight'' then a.weight in (''recent_log'',''edit'')
              when tool_name = ''update_workout_set'' then false else a.nutrition = ''edit'' end)'
        when t in ('foods','nutrition_logs','nutrition_groups') then
          'exists (select 1 from public.agent_access() where nutrition = ''edit'')'
        else 'false' end);
    execute format('create policy agent_update on public.%I as restrictive for update to authenticated
      using ((select auth.jwt()->>''client_id'') is null or (%s))', t, case
        when t in ('foods','nutrition_logs','nutrition_groups') then
          'exists (select 1 from public.agent_access() where nutrition = ''edit'')'
        else 'false' end);
    execute format('create policy agent_delete on public.%I as restrictive for delete to authenticated
      using ((select auth.jwt()->>''client_id'') is null or (%s))', t, case
        when t = 'nutrition_logs' then 'exists (select 1 from public.agent_access() where nutrition = ''edit'')'
        else 'false' end);
  end loop;
end $$;

-- Program saves run with the function owner's privileges, bypassing table
-- policies. Guard the existing routine as well, preserving its body and grants.
do $guard$
declare
  routine text := pg_get_functiondef('public.save_split_snapshot(uuid,text,text,integer,jsonb)'::regprocedure);
  approval text := 'IF NOT public.is_approved_user() THEN';
begin
  if strpos(routine, approval) = 0 then
    raise exception 'Expected the approved-user guard in save_split_snapshot';
  end if;
  execute replace(routine, approval, $check$IF auth.jwt()->>'client_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Program changes require the app' USING ERRCODE = '42501';
  END IF;
  IF NOT public.is_approved_user() THEN$check$);
end $guard$;

-- Never expose the raw profile (birth year, height, etc.) or action log.
create function public.agent_preferences()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('timezone', p.timezone, 'nutrition',
    case when a.nutrition <> 'off' and n.user_id is not null then jsonb_build_object(
      'unit_system', n.unit_system, 'goal', n.goal, 'adaptive_enabled', n.adaptive_enabled) end)
  from public.profiles p left join public.nutrition_profiles n on n.user_id = p.id
    cross join public.agent_access() a
  where p.id = auth.uid() and a.client_id::text = auth.jwt()->>'client_id'
    and (a.nutrition <> 'off' or a.weight <> 'off')
$$;

create function public.agent_save_timezone(p_timezone text)
returns void language sql security definer set search_path = '' as $$
  update public.profiles set timezone = p_timezone where id = auth.uid()
    and exists (select 1 from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id'
      and a.nutrition = 'edit')
    and exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone)
$$;

-- Aggregate before the PostgREST row limit. Missing data stays distinct from
-- a real zero. Device-only branded foods have no usable macros on the server.
create function public.agent_nutrition_days(p_start date, p_end date)
returns table (date date, entries bigint, calories numeric, protein numeric, carbs numeric, fat numeric, incomplete boolean)
language sql stable security invoker set search_path = '' as $$
  with items as (
    select l.date, l.servings, f.calories, f.protein, f.carbs, f.fat,
      (f.id is null or (coalesce(f.external_source,f.source,'') = 'fatsecret' and f.name = 'Brand food')) as missing
    from public.nutrition_logs l left join public.foods f on l.food_id = f.id
    where l.user_id = auth.uid() and l.date between p_start and p_end and p_end - p_start between 0 and 91
  )
  select i.date, count(*),
    round(sum(i.calories * i.servings) filter (where not missing)::numeric,1),
    round(sum(i.protein * i.servings) filter (where not missing)::numeric,1),
    round(sum(i.carbs * i.servings) filter (where not missing)::numeric,1),
    round(sum(i.fat * i.servings) filter (where not missing)::numeric,1), bool_or(missing)
  from items i group by i.date order by i.date
$$;

create function public.agent_weights(p_start date, p_end date, p_timezone text, p_offset integer)
returns table (id uuid, measured_at timestamptz, kilograms numeric, source text, source_name text)
language plpgsql stable security definer set search_path = '' as $$
declare mode text;
begin
  select a.weight into mode from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id';
  if mode is null or mode = 'off' then raise exception 'Weight access required' using errcode = '42501'; end if;
  if p_start is null and p_end is null then
    return query select w.id,w.measured_at,w.kilograms,w.source,w.source_name
      from public.body_weight_measurements w where w.user_id = auth.uid()
      order by w.measured_at desc,w.id limit 7;
  elsif mode in ('read','edit') and p_end - p_start between 0 and 365 and p_offset >= 0 then
    return query select w.id,w.measured_at,w.kilograms,w.source,w.source_name
      from public.body_weight_measurements w where w.user_id = auth.uid()
        and w.measured_at >= (p_start::timestamp at time zone p_timezone)
        and w.measured_at < ((p_end + 1)::timestamp at time zone p_timezone)
      order by w.measured_at desc,w.id limit 101 offset p_offset;
  else raise exception 'Invalid weight range or permission' using errcode = '42501';
  end if;
end $$;

-- A version identifies the entire set as it was read, including its exercise.
create function public.agent_workout_sets(p_start date, p_end date, p_offset integer)
returns table (workout_id uuid, date date, workout_name text, set_id uuid, exercise_id uuid,
  exercise text, muscle_group text, set_number integer, weight_lb numeric, reps integer,
  rpe numeric, completed_at timestamptz, version text)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select w.id, w.date, coalesce(p.day_label, d.day_name), s.id, s.exercise_id,
    e.name,e.muscle_group,s.set_number,s.weight,s.reps,s.rpe,s.completed_at,md5(to_jsonb(s)::text)
  from public.workouts w join public.sets s on w.id = s.workout_id
  join public.exercises e on s.exercise_id = e.id and (e.user_id is null or e.user_id = w.user_id)
  left join public.workout_day_plans p on p.workout_id = w.id
  left join public.split_days d on d.id = w.split_day_id and exists
    (select 1 from public.splits b where b.id = d.split_id and b.user_id = w.user_id)
  where w.user_id = auth.uid() and w.completed and s.completed and w.date between p_start and p_end
    and p_end - p_start between 0 and 365 and p_offset >= 0
    and exists (select 1 from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id'
      and a.workouts in ('read','edit'))
  order by w.date desc, w.id, s.exercise_id, s.set_number, s.id limit 101 offset p_offset
$$;

alter table public.agent_actions drop constraint agent_actions_tool_name_check;
alter table public.agent_actions add constraint agent_actions_tool_name_check check (
  tool_name in ('log_food','update_food_log','delete_food_log','log_body_weight','create_food','update_food','update_workout_set')
);

-- Correct and audit together, or roll back both. Live workouts, completion
-- state, timestamps, programs and exercise identity are never changed.
create function public.agent_edit_set(p_workout uuid, p_set uuid, p_version text, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  prior public.sets; saved public.sets; movement text; action_id uuid; after_version text;
begin
  if not exists (select 1 from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id'
    and a.workouts = 'edit') then raise exception 'Edit access required' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb
     or p_patch - array['weight_lb','reps','rpe'] <> '{}'::jsonb
     or (p_patch ? 'weight_lb' and jsonb_typeof(p_patch->'weight_lb') <> 'number')
     or (p_patch ? 'reps' and jsonb_typeof(p_patch->'reps') <> 'number')
     or (p_patch ? 'rpe' and jsonb_typeof(p_patch->'rpe') not in ('number','null')) then
    raise exception 'Invalid set patch';
  end if;
  select s.* into prior from public.sets s join public.workouts w on w.id = s.workout_id
    where w.user_id = auth.uid() and w.id = p_workout and w.completed and s.completed and s.id = p_set
    for update of w,s;
  if not found or md5(to_jsonb(prior)::text) is distinct from p_version then return null; end if;
  select e.name into movement from public.exercises e where e.id = prior.exercise_id and (e.user_id is null or e.user_id = auth.uid());
  if not found then return null; end if;
  if (p_patch->>'reps')::numeric <> trunc((p_patch->>'reps')::numeric)
     or (p_patch->>'weight_lb')::numeric <> round((p_patch->>'weight_lb')::numeric,2)
     or (p_patch->>'rpe')::numeric <> round((p_patch->>'rpe')::numeric,1) then raise exception 'Invalid precision'; end if;
  update public.sets set weight = coalesce((p_patch->>'weight_lb')::numeric,prior.weight),
    reps = coalesce((p_patch->>'reps')::numeric::int,prior.reps),
    rpe = case when p_patch ? 'rpe' then (p_patch->>'rpe')::numeric else prior.rpe end
    where id = prior.id returning * into saved;
  if saved.weight is null or saved.weight < 0 or saved.reps is null or saved.reps < 0
     or saved.rpe not between 1 and 10 then raise exception 'Invalid logged set'; end if;
  after_version := md5(to_jsonb(saved)::text);
  if after_version = p_version then return jsonb_build_object('changed',false,'version',after_version); end if;
  insert into public.agent_actions(user_id,client_id,tool_name,summary,undo_payload)
    values(auth.uid(),auth.jwt()->>'client_id','update_workout_set',left('Corrected ' || movement || ' · Set ' || prior.set_number,300),
      jsonb_build_object('kind','update_workout_set','workout_id',p_workout,'set_id',p_set,
        'before',jsonb_build_object('weight_lb',prior.weight,'reps',prior.reps,'rpe',prior.rpe),
        'after',jsonb_build_object('weight_lb',saved.weight,'reps',saved.reps,'rpe',saved.rpe),'version',after_version))
    returning id into action_id;
  return jsonb_build_object('changed',true,'action_id',action_id,'version',after_version,
    'weight_lb',saved.weight,'reps',saved.reps,'rpe',saved.rpe);
end $$;

create function public.undo_agent_set(p_action uuid)
returns timestamptz language plpgsql security invoker set search_path = '' set timezone = 'UTC' as $$
declare act public.agent_actions; s public.sets; result timestamptz;
begin
  if auth.jwt()->>'client_id' is not null then raise exception 'Owner only' using errcode = '42501'; end if;
  select * into act from public.agent_actions where id = p_action and user_id = auth.uid()
    and tool_name = 'update_workout_set' for update;
  if not found then return null; end if;
  if act.undone_at is not null then return act.undone_at; end if;
  select x.* into s from public.sets x join public.workouts w on w.id = x.workout_id
    where w.user_id = auth.uid() and w.id = (act.undo_payload->>'workout_id')::uuid and w.completed and x.completed
      and x.id = (act.undo_payload->>'set_id')::uuid for update of w,x;
  if not found or md5(to_jsonb(s)::text) is distinct from act.undo_payload->>'version' then return null; end if;
  update public.sets set weight = (act.undo_payload#>>'{before,weight_lb}')::numeric,
    reps = (act.undo_payload#>>'{before,reps}')::int, rpe = (act.undo_payload#>>'{before,rpe}')::numeric
    where id = s.id;
  if not found then raise exception 'Set unavailable'; end if;
  update public.agent_actions set undone_at = now() where id = act.id returning undone_at into result;
  if not found then raise exception 'Action unavailable'; end if;
  return result;
end $$;

revoke all on function public.agent_access(), public.set_agent_access(uuid,uuid,timestamptz,text,text,text),
  public.agent_preferences(), public.agent_save_timezone(text), public.agent_nutrition_days(date,date), public.agent_weights(date,date,text,integer),
  public.agent_workout_sets(date,date,integer), public.agent_edit_set(uuid,uuid,text,jsonb), public.undo_agent_set(uuid)
  from public, anon;
grant execute on function public.agent_access(), public.set_agent_access(uuid,uuid,timestamptz,text,text,text),
  public.agent_preferences(), public.agent_save_timezone(text), public.agent_nutrition_days(date,date), public.agent_weights(date,date,text,integer),
  public.agent_workout_sets(date,date,integer), public.agent_edit_set(uuid,uuid,text,jsonb), public.undo_agent_set(uuid)
  to authenticated;
