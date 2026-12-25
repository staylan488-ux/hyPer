-- Disposable PostgreSQL fixture (agentAccess.mjs). No real account or network.
-- User 1 has everything twice over; user 2's rows must never show.
begin;
insert into exercises values ('50000000-0000-4000-8000-000000000001',null,'Bench press','chest','triceps'),
  ('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','My curl','biceps',null),
  ('50000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','Their curl','biceps',null);
insert into splits(id,user_id,name,description,days_per_week,is_active,created_at) values
  ('70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Upper lower','Four days',4,true,'2026-02-01'),
  ('70000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Old plan',null,3,false,'2026-03-01'),
  ('70000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','Theirs',null,5,true,'2026-04-01');
insert into split_days(id,split_id,day_name,day_order) values
  ('71000000-0000-4000-8000-000000000002','70000000-0000-4000-8000-000000000001','Lower',1),
  ('71000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','Upper',0),
  ('71000000-0000-4000-8000-000000000003','70000000-0000-4000-8000-000000000003','Their day',0);
insert into split_exercises(split_day_id,exercise_id,exercise_order,target_sets,notes) values
  ('71000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000002',1,2,null),
  ('71000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001',0,3,'Pause'),
  ('71000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000003',2,3,null);
insert into activity_sessions(user_id,activity_type,date,title,strain,avg_hr,distance_m,source,dismissed_at)
  select '10000000-0000-4000-8000-000000000001','run','2026-03-01'::date + n % 28,'Run ' || n,9.5,150,5000,'whoop',null from generate_series(1,102) n;
insert into activity_sessions(user_id,activity_type,date,title,source,dismissed_at) values
  ('10000000-0000-4000-8000-000000000001','run','2026-03-05','Hidden','gps',now()),
  ('10000000-0000-4000-8000-000000000001','run','2026-04-01','Later','manual',null),
  ('10000000-0000-4000-8000-000000000002','run','2026-03-05','Theirs','manual',null);
insert into workouts(id,user_id,date,completed,notes,strain,avg_hr) values
  ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','2026-03-08',true,'Felt good',11.2,128),
  ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','2026-03-08',false,'Still going',null,null),
  ('40000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','2026-03-08',true,'Theirs',null,null);
insert into volume_landmarks(user_id,muscle_group,mv,mev,mav_low,mav_high,mrv) values
  ('10000000-0000-4000-8000-000000000001','chest',0,8,10,16,22),('10000000-0000-4000-8000-000000000002','back',0,8,12,18,25);
insert into nutrition_profiles(user_id,sex,birth_year,height_cm,body_fat_pct,activity,goal,rate_pct_per_week,expenditure_kcal) values
  ('10000000-0000-4000-8000-000000000001','male',1990,180,15,'very_active','cut',-0.5,2800),
  ('10000000-0000-4000-8000-000000000002','female',1991,165,20,'sedentary','bulk',0.25,1900);

create function pg_temp.act_as(p_client boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_client
    then '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000001"}'
    else '{"sub":"10000000-0000-4000-8000-000000000001"}' end, true)
$$;
create function pg_temp.allow(p_nutrition text, p_weight text, p_workouts text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as(false);
  perform public.set_agent_access(auth.uid(),client_id,granted_at,p_nutrition,p_weight,p_workouts) from public.agent_access();
  perform pg_temp.act_as(true);
end $$;
create function pg_temp.shares_nothing_new() returns boolean language sql as $$
  select agent_programs(null) is null and agent_activities('2026-03-01','2026-03-31',0) is null
    and agent_workout_details(array['40000000-0000-4000-8000-000000000001'::uuid]) is null
    and agent_set_limits() is null and agent_nutrition_profile() is null
$$;
grant execute on all functions in schema pg_temp to authenticated;

-- Connected before the migration: full permissions still share only what they did.
set local role authenticated;
do $$ begin
  perform pg_temp.allow('edit','edit','edit');
  assert (select workouts = 'edit' from agent_access());
  assert pg_temp.shares_nothing_new(), 'an earlier connection sees the new data';
end $$;

-- Disconnected and connected again after it.
reset role;
update auth.oauth_consents set granted_at = agent_details_since() + interval '1 minute';
set local role authenticated;
do $$ declare plan jsonb; page jsonb; begin
  assert pg_temp.shares_nothing_new(), 'a new connection sees data before a choice is saved';

  perform pg_temp.allow('off','edit','read');
  assert agent_nutrition_profile() is null;
  plan := agent_programs(null);
  assert plan->>'workout_mode' = 'split';
  assert plan->'programs' @> '[{"name":"Upper lower","active":true},{"name":"Old plan","active":false}]';
  assert jsonb_array_length(plan->'programs') = 2;
  assert plan#>>'{program,name}' = 'Upper lower';
  assert plan#>>'{program,days,0,name}' = 'Upper' and plan#>>'{program,days,1,name}' = 'Lower';
  assert plan#>'{program,days,1,exercises}' = '[]';
  assert jsonb_array_length(plan#>'{program,days,0,exercises}') = 2;
  assert plan#>'{program,days,0,exercises,0}' @> '{"exercise":"Bench press","secondary_muscle_group":"triceps","target_sets":3,"target_reps_min":8,"notes":"Pause"}';
  assert plan#>>'{program,days,0,exercises,1,exercise}' = 'My curl';
  assert agent_programs('70000000-0000-4000-8000-000000000002')#>>'{program,name}' = 'Old plan';
  assert agent_programs('70000000-0000-4000-8000-000000000003')->'program' = 'null';

  page := agent_activities('2026-03-01','2026-03-31',0);
  assert jsonb_array_length(page) = 101;
  assert page#>>'{0,date}' = '2026-03-28';
  assert page->0 @> '{"activity_type":"run","strain":9.5,"avg_hr":150,"distance_m":5000,"source":"whoop"}';
  assert not page @> '[{"title":"Hidden"}]' and not page @> '[{"title":"Theirs"}]' and not page @> '[{"title":"Later"}]';
  assert not page->0 ? 'user_id';
  assert jsonb_array_length(agent_activities('2026-03-01','2026-03-31',100)) = 2;
  assert agent_activities('2025-01-01','2026-12-31',0) = '[]';

  page := agent_workout_details(array['40000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000003']::uuid[]);
  assert jsonb_array_length(page) = 1;
  assert page->0 @> '{"notes":"Felt good","strain":11.2,"avg_hr":128}';

  assert agent_set_limits() = '[{"muscle_group":"chest","maintenance_sets":0,"minimum_effective_sets":8,"target_sets_low":10,"target_sets_high":16,"maximum_recoverable_sets":22}]';

  -- The tables themselves stay closed, and so do the two helpers.
  assert not exists(select from splits) and not exists(select from activity_sessions) and not exists(select from nutrition_profiles);
  begin
    perform agent_detail_access('workouts');
    raise exception 'helper is callable';
  exception when insufficient_privilege then null; end;

  -- Food alone shares the goal; body details need the full weight history too.
  perform pg_temp.allow('read','recent_log','off');
  assert agent_programs(null) is null and agent_activities('2026-03-01','2026-03-31',0) is null and agent_set_limits() is null;
  assert agent_workout_details(array['40000000-0000-4000-8000-000000000001'::uuid]) is null;
  assert agent_nutrition_profile()->'profile' @> '{"goal":"cut","rate_pct_per_week":-0.5,"activity":"very_active","expenditure_kcal":2800,"body":null}';
  perform pg_temp.allow('read','read','off');
  assert agent_nutrition_profile()#>'{profile,body}' = '{"sex":"male","birth_year":1990,"height_cm":180,"body_fat_pct":15}';

  -- The app's own sign-in is not an assistant.
  perform pg_temp.act_as(false);
  assert pg_temp.shares_nothing_new();
end $$;

-- Flexible mode shows no program as active; nothing saved is not the same as not shared.
reset role;
insert into program_preferences(user_id,workout_mode) values ('10000000-0000-4000-8000-000000000001','flexible');
delete from nutrition_profiles; delete from volume_landmarks;
set local role authenticated;
do $$ begin
  perform pg_temp.allow('read','off','read');
  assert agent_programs(null)->'program' = 'null' and agent_programs(null)->>'workout_mode' = 'flexible';
  assert not agent_programs(null)->'programs' @> '[{"active":true}]';
  assert agent_programs('70000000-0000-4000-8000-000000000001')#>>'{program,active}' = 'false';
  assert agent_nutrition_profile() = '{"profile":null}';
  assert agent_set_limits() = '[]';
end $$;

-- Disconnected.
reset role;
update auth.oauth_consents set revoked_at = now();
set local role authenticated;
do $$ begin assert pg_temp.shares_nothing_new(); end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform public.agent_programs(null);
    raise exception 'signed-out caller could ask';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
