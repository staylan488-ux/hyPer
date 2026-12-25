-- Lets a connected assistant create and change programs, behind a permission of
-- its own that starts off for every connection. Needs 20261225120000. Run once,
-- transactionally.
alter table public.agent_permissions add column programs text not null default 'off' check (programs in ('off','edit'));

-- agent_access() with the new permission. That one keeps its shape: table
-- policies and released app builds use it. programs is null for a connection
-- from before programs were shared, which has to be made again first.
create function public.agent_grants()
returns table (client_id uuid, granted_at timestamptz, nutrition text, weight text, workouts text, programs text)
language sql stable security definer set search_path = '' as $$
  select a.client_id, a.granted_at, a.nutrition, a.weight, a.workouts,
    case when a.granted_at <= public.agent_details_since() then null else coalesce(p.programs, 'off') end
  from public.agent_access() a
  left join public.agent_permissions p
    on p.user_id = auth.uid() and p.client_id = a.client_id and p.granted_at = a.granted_at
$$;

-- Released app builds send no p_programs: that keeps the choice as it is. With
-- Workouts off it goes off too, so turning Workouts back on cannot revive it.
drop function public.set_agent_access(uuid,uuid,timestamptz,text,text,text);
create function public.set_agent_access(p_user_id uuid, p_client_id uuid, p_granted_at timestamptz,
  p_nutrition text, p_weight text, p_workouts text, p_programs text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.jwt()->>'client_id' is not null or p_user_id is distinct from auth.uid()
     or not exists (select 1 from public.agent_access() where client_id = p_client_id and granted_at = p_granted_at) then
    raise exception 'Active grant required' using errcode = '42501';
  end if;
  insert into public.agent_permissions as kept (user_id,client_id,granted_at,nutrition,weight,workouts,programs)
    values (p_user_id,p_client_id,p_granted_at,p_nutrition,p_weight,p_workouts,
      case when p_workouts = 'off' or p_granted_at <= public.agent_details_since() then 'off' else coalesce(p_programs,'off') end)
  on conflict (user_id, client_id) do update set granted_at = excluded.granted_at,
    nutrition = excluded.nutrition, weight = excluded.weight, workouts = excluded.workouts,
    programs = case when p_programs is null and p_workouts <> 'off' and kept.granted_at = excluded.granted_at
      then kept.programs else excluded.programs end;
end $$;

create function public.agent_edits_programs()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.agent_detail_access('workouts') and exists (select 1 from public.agent_grants() g
    where g.client_id::text = auth.jwt()->>'client_id' and g.programs = 'edit')
$$;

-- ── Reading ─────────────────────────────────────────────────────────────────

-- A program exactly as saved, in order. Its md5 is the program's version. The
-- callers check whose it is.
create function public.agent_program_state(p_program uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', s.name, 'description', s.description, 'days_per_week', s.days_per_week,
    'days', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.day_name,
      'exercises', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'exercise_id', x.exercise_id,
        'target_sets', x.target_sets, 'target_reps_min', x.target_reps_min, 'target_reps_max', x.target_reps_max,
        'notes', x.notes, 'superset_group_id', x.superset_group_id) order by x.exercise_order, x.id)
        from public.split_exercises x where x.split_day_id = d.id), '[]')) order by d.day_order, d.id)
      from public.split_days d where d.split_id = s.id), '[]'))
  from public.splits s where s.id = p_program
$$;

-- The same program for an assistant: movements named, with its version.
create function public.agent_program_view(p_program uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'version', md5(public.agent_program_state(s.id)::text), 'name', s.name,
    'description', s.description, 'days_per_week', s.days_per_week,
    'active', coalesce(s.is_active, false) and not exists (select 1 from public.program_preferences f
      where f.user_id = s.user_id and f.workout_mode = 'flexible'),
    'days', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.day_name,
      'exercises', coalesce((select jsonb_agg(jsonb_build_object('planned_id', x.id, 'exercise_id', x.exercise_id,
        'exercise', e.name, 'muscle_group', e.muscle_group, 'secondary_muscle_group', e.muscle_group_secondary,
        'target_sets', x.target_sets, 'target_reps_min', x.target_reps_min, 'target_reps_max', x.target_reps_max,
        'superset_group_id', x.superset_group_id, 'notes', x.notes) order by x.exercise_order, x.id)
        from public.split_exercises x left join public.exercises e on e.id = x.exercise_id
          and (e.user_id is null or e.user_id = s.user_id)
        where x.split_day_id = d.id), '[]')) order by d.day_order, d.id)
      from public.split_days d where d.split_id = s.id), '[]'))
  from public.splits s where s.id = p_program
$$;

create or replace function public.agent_programs(p_program uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with mode as (
    select coalesce((select f.workout_mode from public.program_preferences f where f.user_id = auth.uid()), 'split') as name
  ), mine as (
    select s.id, s.name, s.days_per_week, s.created_at,
      coalesce(s.is_active, false) and (select name from mode) <> 'flexible' as active
    from public.splits s where s.user_id = auth.uid()
  )
  select jsonb_build_object(
    'workout_mode', (select name from mode),
    'programs', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'active', m.active,
      'days_per_week', m.days_per_week) order by m.active desc, m.created_at desc, m.id) from mine m), '[]'),
    'program', (select public.agent_program_view(m.id) from mine m
      where case when p_program is null then m.active else m.id = p_program end order by m.created_at desc, m.id limit 1))
  where public.agent_detail_access('workouts')
$$;

-- Movements the picker offers: the shared library and the person's own, without
-- retired ones. Every word has to be in the name.
create function public.agent_exercises(p_query text, p_muscle text, p_offset integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(to_jsonb(page) order by page.name, page.exercise_id) from (
      select e.id as exercise_id, e.name, e.muscle_group, e.muscle_group_secondary as secondary_muscle_group, e.equipment
      from public.exercises e
      where (e.user_id is null or e.user_id = auth.uid()) and e.retired_at is null
        and (p_muscle is null or p_muscle in (e.muscle_group, e.muscle_group_secondary))
        and not exists (select 1 from unnest(string_to_array(lower(translate(coalesce(p_query,''), '-', ' ')), ' ')) word
          where strpos(lower(translate(e.name, '-', ' ')), word) = 0)
      order by e.name, e.id limit 51 offset p_offset
    ) page), '[]')
  where public.agent_edits_programs()
$$;

-- ── Changing ────────────────────────────────────────────────────────────────

-- What Undo needs. Kept out of agent_actions, which the phone downloads whole
-- and an assistant with food editing can add rows to.
create table public.agent_program_undo (
  action_id uuid primary key references public.agent_actions(id) on delete cascade,
  program_id uuid not null,
  before jsonb,
  after_version text not null,
  workouts jsonb not null default '[]'
);
alter table public.agent_program_undo enable row level security;
create policy "Private beta: approved users only" on public.agent_program_undo as restrictive for all to public
  using ((select public.is_approved_user())) with check ((select public.is_approved_user()));
revoke all on public.agent_program_undo from public, anon, authenticated;

alter table public.agent_actions drop constraint agent_actions_tool_name_check;
alter table public.agent_actions add constraint agent_actions_tool_name_check check (
  tool_name in ('log_food','update_food_log','delete_food_log','log_body_weight','create_food','update_food',
    'update_workout_set','create_program','update_program')
);
-- As before, with the program tools beside update_workout_set: an assistant
-- cannot write their log entries itself.
alter policy agent_insert on public.agent_actions with check ((select auth.jwt()->>'client_id') is null or (
  client_id = (select auth.jwt()->>'client_id') and exists (select 1 from public.agent_access() a where
    case when tool_name = 'log_body_weight' then a.weight in ('recent_log','edit')
      when tool_name in ('update_workout_set','create_program','update_program') then false
      else a.nutrition = 'edit' end)));

-- Makes a program match a state. Days keep their rows, which workouts point at.
create function public.agent_write_program(p_program uuid, p_state jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.splits set name = p_state->>'name', description = p_state->>'description',
    days_per_week = (p_state->>'days_per_week')::int where id = p_program;
  delete from public.split_exercises x using public.split_days d where d.id = x.split_day_id and d.split_id = p_program;
  delete from public.split_days d where d.split_id = p_program
    and not exists (select 1 from jsonb_array_elements(p_state->'days') t(day) where (t.day->>'id')::uuid = d.id);
  insert into public.split_days as kept (id, split_id, day_name, day_order)
    select (t.day->>'id')::uuid, p_program, t.day->>'name', t.place - 1
    from jsonb_array_elements(p_state->'days') with ordinality t(day, place)
  on conflict (id) do update set day_name = excluded.day_name, day_order = excluded.day_order
    where kept.split_id = p_program;
  insert into public.split_exercises (id, split_day_id, exercise_id, target_sets, target_reps_min, target_reps_max,
      exercise_order, notes, superset_group_id)
    select (r.row->>'id')::uuid, (t.day->>'id')::uuid, (r.row->>'exercise_id')::uuid, (r.row->>'target_sets')::int,
      (r.row->>'target_reps_min')::int, (r.row->>'target_reps_max')::int, r.place - 1, r.row->>'notes',
      (r.row->>'superset_group_id')::uuid
    from jsonb_array_elements(p_state->'days') t(day),
      jsonb_array_elements(t.day->'exercises') with ordinality r(row, place);
end $$;

-- One line for Recent activity, worked out here from what changed: the
-- assistant never words it.
create function public.agent_program_summary(p_before jsonb, p_after jsonb)
returns text language sql stable security definer set search_path = '' as $$
  with old_day as (select d->>'id' as id, d->>'name' as name, d->'exercises' as rows, place
    from jsonb_array_elements(p_before->'days') with ordinality t(d, place)),
  new_day as (select d->>'id' as id, d->>'name' as name, d->'exercises' as rows, place
    from jsonb_array_elements(p_after->'days') with ordinality t(d, place)),
  old_row as (select r->>'id' as id, r->>'exercise_id' as movement, r as body, d.id as day, d.place * 100 + n as place
    from old_day d, jsonb_array_elements(d.rows) with ordinality t(r, n)),
  new_row as (select r->>'id' as id, r->>'exercise_id' as movement, r as body, d.id as day, d.place * 100 + n as place
    from new_day d, jsonb_array_elements(d.rows) with ordinality t(r, n)),
  -- What happened to movements, then to days, then to the program itself.
  movement as (
    select 1 as place, 'added' as did, n.movement from new_row n where not exists (select 1 from old_row o where o.id = n.id)
    union all select 2, 'removed', o.movement from old_row o where not exists (select 1 from new_row n where n.id = o.id)
    union all select 3, 'changed', n.movement from new_row n join old_row o using (id) where n.body <> o.body
    union all select 4, 'moved', n.movement from new_row n join old_row o using (id) where n.day <> o.day
  ), day as (
    select 5 as place, 'added' as did, n.name from new_day n where not exists (select 1 from old_day o where o.id = n.id)
    union all select 6, 'removed', o.name from old_day o where not exists (select 1 from new_day n where n.id = o.id)
    union all select 7, 'renamed', n.name from new_day n join old_day o using (id) where n.name <> o.name
  ), line as (
    select m.place, m.did || ' ' || case when count(*) = 1 then (select e.name from public.exercises e where e.id::text = min(m.movement))
      else count(*) || ' exercises' end as words from movement m group by m.place, m.did
    union all select d.place, d.did || ' ' || case when count(*) = 1 then 'day ' || min(d.name) else count(*) || ' days' end
      from day d group by d.place, d.did
    union all select 8, 'renamed from ' || (p_before->>'name') where p_before->>'name' <> p_after->>'name'
    union all select 9, 'changed the description' where p_before->>'description' is distinct from p_after->>'description'
    union all select 10, 'changed the order' where
      (select string_agg(id, ',' order by o.place) from old_day o join new_day n using (id))
        is distinct from (select string_agg(id, ',' order by n.place) from old_day o join new_day n using (id))
      or (select string_agg(id, ',' order by o.place) from old_row o join new_row n using (id) where o.day = n.day)
        is distinct from (select string_agg(id, ',' order by n.place) from old_row o join new_row n using (id) where o.day = n.day)
  )
  select left(case when p_before is null then 'Created ' || (p_after->>'name')
    else (p_after->>'name') || ': ' || coalesce((select string_agg(words, ', ' order by place) from line), 'changed') end, 300)
$$;

-- Saves a whole program: a new one with no p_program, which is never made
-- active, or the next state of one read at p_version. Rows named by id keep it;
-- rows without one are new; a row left out is removed. Writes the change, its
-- log entry and what Undo needs together, or nothing.
create function public.agent_save_program(p_program uuid, p_version text, p_name text, p_description text, p_days jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved uuid := p_program; old_state jsonb; new_days jsonb; new_state jsonb; removed uuid[] := '{}';
  links jsonb := '[]'; unknown jsonb; entry uuid;
begin
  if not public.agent_edits_programs() then
    raise exception 'Program access required' using errcode = '42501';
  end if;
  if p_program is not null then
    -- The app's own save starts by updating this row, so one waits for the other.
    perform 1 from public.splits s where s.id = p_program and s.user_id = auth.uid() for update;
    if not found then return jsonb_build_object('error', 'missing'); end if;
    -- Nor can an exercise be added to a day, or a workout started on it, until this is done.
    perform 1 from public.split_days d where d.split_id = p_program for update;
    old_state := public.agent_program_state(p_program);
    if md5(old_state::text) is distinct from p_version then return jsonb_build_object('error', 'stale'); end if;
  elsif (select count(*) from public.splits s where s.user_id = auth.uid()) >= 50 then
    return jsonb_build_object('error', 'full');
  end if;

  select jsonb_agg(jsonb_build_object('id', coalesce((t.day->>'id')::uuid, gen_random_uuid()), 'name', btrim(t.day->>'name'),
      'exercises', coalesce((select jsonb_agg(jsonb_build_object('id', coalesce((r.row->>'id')::uuid, gen_random_uuid()),
        'exercise_id', (r.row->>'exercise_id')::uuid, 'target_sets', (r.row->>'target_sets')::int,
        'target_reps_min', (r.row->>'target_reps_min')::int, 'target_reps_max', (r.row->>'target_reps_max')::int,
        'notes', r.row->>'notes', 'superset_group_id', (r.row->>'superset_group_id')::uuid) order by r.place)
        from jsonb_array_elements(t.day->'exercises') with ordinality r(row, place)), '[]')) order by t.place)
    into new_days from jsonb_array_elements(p_days) with ordinality t(day, place);
  new_state := jsonb_build_object('name', btrim(p_name), 'description', nullif(btrim(p_description), ''),
    'days_per_week', jsonb_array_length(new_days), 'days', new_days);

  -- The server refuses these with an explanation first. This is for a caller that skips it.
  if new_days is null or jsonb_array_length(new_days) > 14
     or coalesce(char_length(new_state->>'name'), 0) not between 1 and 120 or char_length(new_state->>'description') > 2000
     or exists (select 1 from jsonb_array_elements(new_days) d
       where coalesce(char_length(d->>'name'), 0) not between 1 and 120 or jsonb_array_length(d->'exercises') > 30)
     or exists (select 1 from jsonb_array_elements(new_days) d, jsonb_array_elements(d->'exercises') r
       group by d->>'id', r->>'exercise_id' having count(*) > 1)
     -- A row saved before these limits may stay as it is.
     or exists (select 1 from jsonb_array_elements(new_days) d, jsonb_array_elements(d->'exercises') r
       where (coalesce((r->>'target_sets')::int, 0) not between 1 and 10
           or coalesce((r->>'target_reps_min')::int, 0) not between 1 and 100
           or coalesce((r->>'target_reps_max')::int, 0) not between (r->>'target_reps_min')::int and 100
           or char_length(r->>'notes') > 2000)
         and not exists (select 1 from jsonb_array_elements(old_state->'days') o, jsonb_array_elements(o->'exercises') x where x = r))
     -- An id has to be one of this program's own.
     or exists (select 1 from jsonb_array_elements(p_days) d where d->>'id' is not null
       and not exists (select 1 from jsonb_array_elements(old_state->'days') o where (o->>'id')::uuid = (d->>'id')::uuid))
     or exists (select 1 from jsonb_array_elements(p_days) d, jsonb_array_elements(d->'exercises') r where r->>'id' is not null
       and not exists (select 1 from jsonb_array_elements(old_state->'days') o, jsonb_array_elements(o->'exercises') x
         where (x->>'id')::uuid = (r->>'id')::uuid)) then
    raise exception 'Invalid program' using errcode = '22023';
  end if;

  -- A retired movement may stay where it is, but not be added.
  select jsonb_agg(distinct r->>'exercise_id') into unknown
    from jsonb_array_elements(new_days) d, jsonb_array_elements(d->'exercises') r
    where not exists (select 1 from public.exercises e where e.id = (r->>'exercise_id')::uuid
      and (e.user_id is null or e.user_id = auth.uid())
      and (e.retired_at is null or exists (select 1 from jsonb_array_elements(old_state->'days') o,
        jsonb_array_elements(o->'exercises') x where x->>'exercise_id' = r->>'exercise_id')));
  if unknown is not null then return jsonb_build_object('error', 'exercise', 'exercise_ids', unknown); end if;

  if p_program is null then
    insert into public.splits (user_id, name, days_per_week, is_active)
      values (auth.uid(), new_state->>'name', jsonb_array_length(new_days), false) returning id into saved;
  else
    if old_state - 'days_per_week' = new_state - 'days_per_week' then
      return jsonb_build_object('changed', false, 'program', public.agent_program_view(saved));
    end if;
    select coalesce(array_agg((o->>'id')::uuid), '{}') into removed from jsonb_array_elements(old_state->'days') o
      where not exists (select 1 from jsonb_array_elements(new_days) d where d->>'id' = o->>'id');
    if exists (select 1 from public.workouts w where w.user_id = auth.uid() and w.split_day_id = any(removed)
        and w.completed is not true) then
      return jsonb_build_object('error', 'in_use');
    end if;
    -- Removing a day takes its name off the workouts done on it. Undo puts it back.
    select coalesce(jsonb_agg(jsonb_build_object('workout_id', w.id, 'day_id', w.split_day_id)), '[]') into links
      from public.workouts w where w.user_id = auth.uid() and w.split_day_id = any(removed);
  end if;

  perform public.agent_write_program(saved, new_state);
  insert into public.agent_actions (user_id, client_id, tool_name, summary, undo_payload)
    values (auth.uid(), auth.jwt()->>'client_id', case when p_program is null then 'create_program' else 'update_program' end,
      public.agent_program_summary(old_state, new_state),
      jsonb_build_object('kind', case when p_program is null then 'create_program' else 'update_program' end, 'program_id', saved))
    returning id into entry;
  insert into public.agent_program_undo values (entry, saved, old_state, md5(public.agent_program_state(saved)::text), links);
  -- Recent activity lists the last 20 entries, so an older copy is out of reach.
  delete from public.agent_program_undo u where u.action_id in (select a.id from public.agent_actions a
    where a.user_id = auth.uid() and a.tool_name in ('create_program','update_program') order by a.created_at desc, a.id offset 20);
  return jsonb_build_object('changed', true, 'action_id', entry, 'workouts_without_day', jsonb_array_length(links),
    'program', public.agent_program_view(saved));
end $$;

-- Owner only. Null when the program has changed since, is gone, or is in use in
-- a way that going back would lose.
create function public.undo_agent_program(p_action uuid)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare act public.agent_actions; kept public.agent_program_undo; is_live boolean; result timestamptz;
begin
  if auth.uid() is null or auth.jwt()->>'client_id' is not null or not public.is_approved_user() then
    raise exception 'Owner only' using errcode = '42501';
  end if;
  select * into act from public.agent_actions a where a.id = p_action and a.user_id = auth.uid()
    and a.tool_name in ('create_program','update_program') for update;
  if not found then return null; end if;
  if act.undone_at is not null then return act.undone_at; end if;
  select * into kept from public.agent_program_undo u where u.action_id = act.id;
  if not found then return null; end if;
  select coalesce(s.is_active, false) into is_live from public.splits s
    where s.id = kept.program_id and s.user_id = auth.uid() for update;
  if not found then return null; end if;
  perform 1 from public.split_days d where d.split_id = kept.program_id for update;
  if md5(public.agent_program_state(kept.program_id)::text) <> kept.after_version then return null; end if;
  -- A day that going back would remove has been trained since.
  if exists (select 1 from public.workouts w join public.split_days d on d.id = w.split_day_id
      where d.split_id = kept.program_id and not exists (select 1 from jsonb_array_elements(kept.before->'days') o
        where (o->>'id')::uuid = d.id)) then
    return null;
  end if;
  if kept.before is null then
    if is_live or exists (select 1 from public.plan_schedules p where p.split_id = kept.program_id) then return null; end if;
    delete from public.splits s where s.id = kept.program_id;
  else
    perform public.agent_write_program(kept.program_id, kept.before);
    update public.workouts w set split_day_id = (l->>'day_id')::uuid from jsonb_array_elements(kept.workouts) l
      where w.id = (l->>'workout_id')::uuid and w.user_id = auth.uid() and w.split_day_id is null;
  end if;
  update public.agent_actions a set undone_at = now() where a.id = act.id returning a.undone_at into result;
  return result;
end $$;

revoke all on function public.agent_grants(), public.set_agent_access(uuid,uuid,timestamptz,text,text,text,text),
  public.agent_edits_programs(), public.agent_program_state(uuid), public.agent_program_view(uuid),
  public.agent_exercises(text,text,integer), public.agent_write_program(uuid,jsonb), public.agent_program_summary(jsonb,jsonb),
  public.agent_save_program(uuid,text,text,text,jsonb), public.undo_agent_program(uuid)
  from public, anon, authenticated;
grant execute on function public.agent_grants(), public.set_agent_access(uuid,uuid,timestamptz,text,text,text,text),
  public.agent_exercises(text,text,integer), public.agent_save_program(uuid,text,text,text,jsonb),
  public.undo_agent_program(uuid) to authenticated;
