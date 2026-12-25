-- Programs, activities, workout notes, weekly set limits and the nutrition
-- profile for connected assistants. Read only, and functions only: no table,
-- policy or existing function changes. Run once, transactionally.
--
-- The three permissions stay as they are, but each now shares more. Earlier
-- connections were approved on a page that said "completed lifting sets only",
-- so they keep exactly that until their owner connects them again. The moment
-- this file runs is the dividing line: publish the new consent page first.
do $$ begin
  execute format('create function public.agent_details_since() returns timestamptz
    language sql immutable set search_path = '''' as %L', format('select %L::timestamptz', now()));
end $$;

create function public.agent_detail_access(p_area text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.agent_access() a
    where a.client_id::text = auth.jwt()->>'client_id' and a.granted_at > public.agent_details_since()
      and case p_area
        when 'workouts' then a.workouts in ('read','edit')
        when 'nutrition' then a.nutrition in ('read','edit')
        -- Height, sex, birth year and body fat need the full weight history as well.
        when 'body' then a.nutrition in ('read','edit') and a.weight in ('read','edit')
        else false end)
$$;

-- Every reader below answers null when this connection may not read the area,
-- which is never the same as having nothing saved.

-- Every program by name, and one in full: the one asked for, else the active one.
-- Flexible mode leaves is_active as it was, and the app then shows none as active.
create function public.agent_programs(p_program uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with mode as (
    select coalesce((select f.workout_mode from public.program_preferences f where f.user_id = auth.uid()), 'split') as name
  ), mine as (
    select s.id, s.name, s.description, s.days_per_week, s.created_at,
      coalesce(s.is_active, false) and (select name from mode) <> 'flexible' as active
    from public.splits s where s.user_id = auth.uid()
  ), shown as (
    select * from mine where case when p_program is null then active else id = p_program end
    order by created_at desc, id limit 1
  )
  select jsonb_build_object(
    'workout_mode', (select name from mode),
    'programs', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'active', m.active,
      'days_per_week', m.days_per_week) order by m.active desc, m.created_at desc, m.id) from mine m), '[]'),
    'program', (select jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description,
      'active', p.active, 'days_per_week', p.days_per_week,
      'days', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.day_name,
        'exercises', coalesce((select jsonb_agg(jsonb_build_object('exercise_id', x.exercise_id,
          'exercise', e.name, 'muscle_group', e.muscle_group, 'secondary_muscle_group', e.muscle_group_secondary,
          'target_sets', x.target_sets, 'target_reps_min', x.target_reps_min, 'target_reps_max', x.target_reps_max,
          'superset_group_id', x.superset_group_id, 'notes', x.notes) order by x.exercise_order, x.id)
          from public.split_exercises x join public.exercises e on e.id = x.exercise_id
            and (e.user_id is null or e.user_id = auth.uid())
          where x.split_day_id = d.id), '[]')) order by d.day_order, d.id)
        from public.split_days d where d.split_id = p.id), '[]')) from shown p))
  where public.agent_detail_access('workouts')
$$;

-- Runs, sports and WHOOP imports. A dismissed one is hidden in the app, was
-- folded into a lifting workout, or is a run still being saved.
create function public.agent_activities(p_start date, p_end date, p_offset integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(to_jsonb(page) order by page.date desc, page.started_at desc nulls last, page.id)
    from (
      select s.id, s.date, s.activity_type, s.custom_type, s.title, s.source, s.started_at, s.ended_at,
        s.duration_seconds, s.distance_m, s.strain, s.avg_hr, s.max_hr, s.energy_kcal, s.notes
      from public.activity_sessions s
      where s.user_id = auth.uid() and s.dismissed_at is null and s.date between p_start and p_end
        and p_end - p_start between 0 and 365
      order by s.date desc, s.started_at desc nulls last, s.id limit 101 offset p_offset
    ) page), '[]')
  where public.agent_detail_access('workouts')
$$;

-- What a lifting workout holds beside its sets: notes, and what WHOOP measured.
create function public.agent_workout_details(p_workouts uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_build_object('workout_id', w.id, 'completed_at', w.completed_at,
      'strain', w.strain, 'avg_hr', w.avg_hr, 'max_hr', w.max_hr, 'energy_kcal', w.energy_kcal, 'notes', w.notes)
      order by w.date desc, w.id)
    from public.workouts w
    where w.user_id = auth.uid() and w.completed and w.id = any(p_workouts) and cardinality(p_workouts) <= 100), '[]')
  where public.agent_detail_access('workouts')
$$;

create function public.agent_set_limits()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_agg(jsonb_build_object('muscle_group', v.muscle_group,
      'maintenance_sets', v.mv, 'minimum_effective_sets', v.mev, 'target_sets_low', v.mav_low,
      'target_sets_high', v.mav_high, 'maximum_recoverable_sets', v.mrv) order by v.muscle_group)
    from public.volume_landmarks v where v.user_id = auth.uid()), '[]')
  where public.agent_detail_access('workouts')
$$;

create function public.agent_nutrition_profile()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('profile', (
    select jsonb_build_object('goal', n.goal, 'rate_pct_per_week', n.rate_pct_per_week,
      'phase_started_on', n.phase_started_on, 'activity', n.activity, 'adaptive_enabled', n.adaptive_enabled,
      'expenditure_kcal', n.expenditure_kcal, 'expenditure_confidence', n.expenditure_confidence,
      'expenditure_updated_at', n.expenditure_updated_at, 'unit_system', n.unit_system,
      'body', case when public.agent_detail_access('body') then jsonb_build_object('sex', n.sex,
        'birth_year', n.birth_year, 'height_cm', n.height_cm, 'body_fat_pct', n.body_fat_pct) end)
    from public.nutrition_profiles n where n.user_id = auth.uid()))
  where public.agent_detail_access('nutrition')
$$;

revoke all on function public.agent_details_since(), public.agent_detail_access(text), public.agent_programs(uuid),
  public.agent_activities(date,date,integer), public.agent_workout_details(uuid[]), public.agent_set_limits(),
  public.agent_nutrition_profile() from public, anon, authenticated;
grant execute on function public.agent_programs(uuid), public.agent_activities(date,date,integer),
  public.agent_workout_details(uuid[]), public.agent_set_limits(), public.agent_nutrition_profile() to authenticated;
