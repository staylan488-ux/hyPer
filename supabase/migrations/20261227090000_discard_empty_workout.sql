-- Starting again must never delete work based on a phone's earlier read.
-- The parent lock waits for existing note writes and foreign-key checks on
-- sets and day plans. A new child cannot commit until this decision finishes.
create or replace function public.discard_empty_workout(
  p_workout_id uuid, p_split_day_id uuid
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null then return false; end if;
  perform 1 from public.workouts
    where id = p_workout_id and user_id = owner_id and completed is false
      and split_day_id is not distinct from p_split_day_id
    for update;
  if not found then return false; end if;

  -- This separate statement sees a set or plan that committed while the
  -- first statement waited. Treat even an unfinished set as meaningful.
  delete from public.workouts w
    where w.id = p_workout_id and w.user_id = owner_id
      and w.split_day_id is not distinct from p_split_day_id
      and w.completed is false and w.completed_at is null
      and coalesce(w.notes,'') !~ '[^[:space:]]'
      and not exists (select 1 from public.sets s where s.workout_id = w.id)
      and not exists (select 1 from public.workout_day_plans p where p.workout_id = w.id);
  return found;
end;
$$;
revoke all on function public.discard_empty_workout(uuid,uuid) from public, anon;
grant execute on function public.discard_empty_workout(uuid,uuid) to authenticated;

-- A customized start saves its plan and its matching slots together. A plan
-- without any slots can be intentional, so never try to fill one on a read.
create or replace function public.start_planned_workout(
  p_workout_id uuid, p_day_label text, p_items jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  plan public.workout_day_plans;
  slots jsonb;
begin
  perform 1 from public.workouts
    where id = p_workout_id and user_id = auth.uid()
      and completed is false and completed_at is null for update;
  if not found or jsonb_typeof(p_items) is distinct from 'array' then return null; end if;
  -- Never add a second set of slots to a workout picked up by another phone.
  if exists (select 1 from public.sets where workout_id = p_workout_id)
    or exists (select 1 from public.workout_day_plans where workout_id = p_workout_id)
    then return null; end if;

  insert into public.workout_day_plans(workout_id, day_label, items)
    values(p_workout_id, p_day_label, p_items) returning * into plan;
  -- Match normalizeTargetSets and keep one run of set numbers per movement.
  with movements as (
    select distinct on ((item->>'exercise_id')::uuid)
      (item->>'exercise_id')::uuid as exercise_id, position,
      case when jsonb_typeof(item->'target_sets') = 'number'
        then greatest(1, least(12, round(coalesce(nullif((item->>'target_sets')::numeric, 0), 3))))::int
        else 3 end as target
    from jsonb_array_elements(p_items) with ordinality as items(item, position)
    where (item->'hidden') is distinct from 'true'::jsonb
    order by (item->>'exercise_id')::uuid, position
  ), added as (
    insert into public.sets(workout_id, exercise_id, set_number, completed)
      select p_workout_id, m.exercise_id, n, false
      from movements m cross join lateral generate_series(1, m.target) n
      returning *
  )
  select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('exercise', to_jsonb(e))
    order by m.position, s.set_number), '[]'::jsonb)
    into slots from added s join movements m using (exercise_id)
    left join public.exercises e on e.id = s.exercise_id;
  return jsonb_build_object('plan', to_jsonb(plan), 'sets', slots);
end;
$$;
revoke all on function public.start_planned_workout(uuid,text,jsonb) from public, anon;
grant execute on function public.start_planned_workout(uuid,text,jsonb) to authenticated;
