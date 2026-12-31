-- Disposable PostgreSQL fixture (agentAccess.mjs). No real account or network.
-- Everything here is called as PostgREST would call it, without the MCP server
-- in front: these functions are the lock, not its checks.
begin;
insert into exercises(id,user_id,name,muscle_group,muscle_group_secondary,equipment,retired_at) values
  ('50000000-0000-4000-8000-000000000001',null,'Bench press','chest','triceps','barbell',null),
  ('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','My curl','biceps',null,null,null),
  ('50000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','Their curl','biceps',null,null,null),
  ('50000000-0000-4000-8000-000000000004',null,'T-Bar row','back',null,null,null),
  ('50000000-0000-4000-8000-000000000005',null,'Old press','chest',null,null,now()),
  ('50000000-0000-4000-8000-000000000006',null,'Older press','chest',null,null,now());
insert into splits(id,user_id,name,description,days_per_week,is_active) values
  ('70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Upper lower','Two days',2,true),
  ('70000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','Theirs',null,1,true);
insert into split_days(id,split_id,day_name,day_order) values
  ('71000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','Upper',0),
  ('71000000-0000-4000-8000-000000000002','70000000-0000-4000-8000-000000000001','Lower',1),
  ('71000000-0000-4000-8000-000000000003','70000000-0000-4000-8000-000000000003','Their day',0);
insert into split_exercises(id,split_day_id,exercise_id,exercise_order,target_sets,notes) values
  ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001',0,3,'Pause'),
  ('72000000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000005',1,12,null),
  ('72000000-0000-4000-8000-000000000003','71000000-0000-4000-8000-000000000003','50000000-0000-4000-8000-000000000003',0,3,null);
insert into workouts(id,user_id,date,completed,split_day_id) values
  ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','2026-03-08',true,'71000000-0000-4000-8000-000000000002');

create function pg_temp.act_as(p_client boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_client
    then '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000001"}'
    else '{"sub":"10000000-0000-4000-8000-000000000001"}' end, true)
$$;
-- As the current app does it, and as builds from before this permission do.
create function pg_temp.allow(p_workouts text, p_programs text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as(false);
  perform public.set_agent_access(auth.uid(),client_id,granted_at,'edit','edit',p_workouts,p_programs) from public.agent_access();
  perform pg_temp.act_as(true);
end $$;
create function pg_temp.allow_from_old_app(p_workouts text) returns void language plpgsql as $$
begin
  perform pg_temp.act_as(false);
  perform public.set_agent_access(p_user_id => auth.uid(), p_client_id => client_id, p_granted_at => granted_at,
    p_nutrition => 'edit', p_weight => 'edit', p_workouts => p_workouts) from public.agent_access();
  perform pg_temp.act_as(true);
end $$;
create function pg_temp.plan() returns jsonb language sql as $$
  select public.agent_programs('70000000-0000-4000-8000-000000000001')->'program'
$$;
-- The saved days as agent_save_program takes them back.
create function pg_temp.days() returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id', d->'id', 'name', d->'name', 'exercises',
    coalesce((select jsonb_agg(jsonb_build_object('id', r->'planned_id') || (r - 'planned_id') order by n) from jsonb_array_elements(d->'exercises') with ordinality x(r, n)), '[]'))
    order by place) from jsonb_array_elements(pg_temp.plan()->'days') with ordinality t(d, place)
$$;
create function pg_temp.save(p_days jsonb) returns jsonb language sql as $$
  select public.agent_save_program('70000000-0000-4000-8000-000000000001', pg_temp.plan()->>'version', 'Upper lower', 'Two days', p_days)
$$;
create function pg_temp.refused(p_call text, p_state text) returns boolean language plpgsql as $$
begin
  execute p_call;
  return false;
exception when others then
  if sqlstate <> p_state then raise; end if;
  return true;
end $$;
create function pg_temp.cannot_change() returns boolean language sql as $$
  select agent_exercises(null,null,0) is null
    and pg_temp.refused($q$select agent_save_program(null,null,'New',null,'[{"name":"A","exercises":[]}]')$q$, '42501')
    and pg_temp.refused($q$select agent_save_program('70000000-0000-4000-8000-000000000001','x','New',null,'[{"name":"A","exercises":[]}]')$q$, '42501')
$$;
grant execute on all functions in schema pg_temp to authenticated;

-- Connected before programs were shared: nothing turns it on but connecting again.
set local role authenticated;
do $$ begin
  perform pg_temp.allow('edit','edit');
  assert (select g.workouts = 'edit' and g.programs is null from agent_grants() g);
  assert pg_temp.cannot_change(), 'an earlier connection can change programs';
end $$;
reset role;
do $$ begin assert (select programs = 'off' from agent_permissions), 'the choice waits for a later connection'; end $$;

update auth.oauth_consents set granted_at = agent_details_since() + interval '1 minute';
set local role authenticated;
do $$ begin
  assert (select g.programs = 'off' from agent_grants() g) and pg_temp.cannot_change();
  -- Editing logged sets is not editing programs, and neither is everything an older build can allow.
  perform pg_temp.allow('edit','off');
  assert pg_temp.plan() is not null and pg_temp.cannot_change();
  perform pg_temp.allow_from_old_app('edit');
  assert (select g.programs = 'off' from agent_grants() g) and pg_temp.cannot_change();
  assert pg_temp.refused($q$select set_agent_access(auth.uid(),client_id,granted_at,'edit','edit','edit','edit') from agent_access()$q$, '42501'),
    'an assistant allowed itself';

  perform pg_temp.allow('read','edit');
  assert (select g.programs = 'edit' from agent_grants() g) and not pg_temp.cannot_change();
  -- An older build saving another choice leaves this one alone, until Workouts goes off.
  perform pg_temp.allow_from_old_app('edit');
  assert (select g.programs = 'edit' from agent_grants() g);
  perform pg_temp.allow_from_old_app('off');
  assert (select g.programs = 'off' from agent_grants() g) and pg_temp.cannot_change();
  perform pg_temp.allow_from_old_app('edit');
  assert pg_temp.cannot_change(), 'turning Workouts back on brought program changes back';
  perform pg_temp.allow('off','edit');
  assert pg_temp.cannot_change();
  perform pg_temp.allow('read','edit');
  -- The app's own sign-in is not an assistant.
  perform pg_temp.act_as(false);
  assert pg_temp.cannot_change();
end $$;

-- Connected again: off until chosen again, whichever build does the choosing.
reset role;
update auth.oauth_consents set granted_at = granted_at + interval '1 minute';
set local role authenticated;
do $$ begin
  perform pg_temp.allow_from_old_app('edit');
  assert (select g.programs = 'off' from agent_grants() g) and pg_temp.cannot_change(), 'a new connection kept the old choice';
  perform pg_temp.allow('read','edit');
end $$;

-- Which exercises can be planned.
do $$ declare found jsonb := agent_exercises(null,null,0); begin
  assert (select string_agg(e->>'name', '|') = 'Bench press|My curl|T-Bar row' from jsonb_array_elements(found) e);
  assert found->0 = '{"exercise_id":"50000000-0000-4000-8000-000000000001","name":"Bench press","muscle_group":"chest","secondary_muscle_group":"triceps","equipment":"barbell"}';
  assert agent_exercises('row t bar',null,0)#>>'{0,name}' = 'T-Bar row' and agent_exercises('100%',null,0) = '[]';
  assert jsonb_array_length(agent_exercises(null,'triceps',0)) = 1 and jsonb_array_length(agent_exercises(null,null,2)) = 1;
end $$;

-- Refused, and nothing saved.
do $$ declare
  version text := pg_temp.plan()->>'version'; days jsonb := pg_temp.days(); bad jsonb;
begin
  assert version ~ '^[a-f0-9]{32}$' and pg_temp.save(days) @> '{"changed":false}';
  assert agent_save_program('70000000-0000-4000-8000-000000000003',version,'Mine now',null,days) = '{"error":"missing"}';
  assert agent_save_program('70000000-0000-4000-8000-000000000001',md5('old'),'X',null,days) = '{"error":"stale"}';
  assert agent_save_program('70000000-0000-4000-8000-000000000001',null,'X',null,days) = '{"error":"stale"}';
  -- Another person's movement, a retired one that was not there, one that does not exist.
  foreach bad in array array['3','6','9']::jsonb[] loop
    assert pg_temp.save(jsonb_set(days,'{1,exercises}',format('[{"exercise_id":"50000000-0000-4000-8000-00000000000%s","target_sets":3,"target_reps_min":8,"target_reps_max":12}]',bad)::jsonb))
      = format('{"error":"exercise","exercise_ids":["50000000-0000-4000-8000-00000000000%s"]}',bad)::jsonb;
  end loop;
  foreach bad in array array[
    '[]', 'null',
    jsonb_set(days,'{0,id}','"71000000-0000-4000-8000-000000000003"'), -- another program's day
    jsonb_set(days,'{0,exercises,0,id}','"72000000-0000-4000-8000-000000000003"'), -- and its row
    jsonb_set(days,'{0,exercises,1}',(days#>'{0,exercises,0}') - 'id'), -- twice in a day
    jsonb_set(days,'{0,exercises,0,target_sets}','11'), jsonb_set(days,'{0,exercises,0,target_sets}','null'),
    jsonb_set(days,'{0,exercises,0,target_reps_min}','0'), jsonb_set(days,'{0,exercises,0,target_reps_max}','101'),
    jsonb_set(days,'{0,exercises,0,target_reps_max}','7'),
    jsonb_set(days,'{0,exercises,0,notes}',to_jsonb(repeat('x',2001))),
    jsonb_set(days,'{0,name}','"  "'), jsonb_set(days,'{0,name}',to_jsonb(repeat('x',121))),
    (select jsonb_agg('{"name":"Day","exercises":[]}'::jsonb) from generate_series(1,15)),
    jsonb_set(days,'{1,exercises}',(select jsonb_agg(jsonb_build_object('exercise_id',gen_random_uuid(),'target_sets',3,'target_reps_min',8,'target_reps_max',12)) from generate_series(1,31)))
  ]::jsonb[] loop
    assert pg_temp.refused(format('select pg_temp.save(%L)', bad), '22023'), left(bad::text, 300);
  end loop;
  assert pg_temp.refused($q$select agent_save_program(null,null,repeat('x',121),null,'[{"name":"A","exercises":[]}]')$q$, '22023');
  assert pg_temp.refused($q$select agent_save_program(null,null,'New',repeat('x',2001),'[{"name":"A","exercises":[]}]')$q$, '22023');
  assert pg_temp.plan()->>'version' = version;
end $$;
reset role;
do $$ begin
  assert not exists (select from agent_actions where tool_name like '%program') and not exists (select from agent_program_undo);
  -- A day in a workout that is not finished stays.
  insert into workouts(user_id,date,completed,split_day_id) values ('10000000-0000-4000-8000-000000000001','2026-03-09',false,'71000000-0000-4000-8000-000000000002');
end $$;
set local role authenticated;
do $$ begin assert pg_temp.save(pg_temp.days() - 1) = '{"error":"in_use"}'; end $$;
reset role;
delete from workouts where not completed;

-- One change of everything, undone. Rows keep their ids; the over-limit row from before stays as it is.
set local role authenticated;
do $$ declare before jsonb := pg_temp.plan(); days jsonb := pg_temp.days(); saved jsonb; act uuid; begin
  days := jsonb_build_array(
    '{"name":" Arms ","exercises":[{"exercise_id":"50000000-0000-4000-8000-000000000002","target_sets":4,"target_reps_min":10,"target_reps_max":15,"superset_group_id":"73000000-0000-4000-8000-000000000001"},{"exercise_id":"50000000-0000-4000-8000-000000000004","target_sets":4,"target_reps_min":10,"target_reps_max":15,"superset_group_id":"73000000-0000-4000-8000-000000000001"}]}'::jsonb,
    jsonb_set(jsonb_set(days->0,'{name}','"Upper A"'),'{exercises}',jsonb_build_array(days#>'{0,exercises,1}',jsonb_set(days#>'{0,exercises,0}','{target_sets}','5'))));
  saved := agent_save_program('70000000-0000-4000-8000-000000000001',before->>'version','Upper lower 2',' ',days);
  assert saved @> '{"changed":true,"workouts_without_day":1}' and saved->'program' = pg_temp.plan();
  assert saved#>>'{program,version}' <> before->>'version';
  assert saved->'program' @> '{"name":"Upper lower 2","description":null,"active":true,"days_per_week":2}';
  assert saved#>>'{program,days,0,name}' = 'Arms' and saved#>>'{program,days,0,exercises,1,exercise}' = 'T-Bar row';
  assert saved#>>'{program,days,0,exercises,0,superset_group_id}' = saved#>>'{program,days,0,exercises,1,superset_group_id}';
  assert saved#>'{program,days,1}' @> '{"id":"71000000-0000-4000-8000-000000000001","name":"Upper A","exercises":[{"planned_id":"72000000-0000-4000-8000-000000000002","target_sets":12},{"planned_id":"72000000-0000-4000-8000-000000000001","target_sets":5,"notes":"Pause"}]}';
  act := (saved->>'action_id')::uuid;
  assert pg_temp.refused(format('select undo_agent_program(%L)', act), '42501'), 'an assistant undid its change';

  perform pg_temp.act_as(false);
  assert (select tool_name = 'update_program' and client_id = '20000000-0000-4000-8000-000000000001' and summary =
      'Upper lower 2: added 2 exercises, changed Bench press, added day Arms, removed day Lower, renamed day Upper A, renamed from Upper lower, changed the description, changed the order'
    from agent_actions where id = act);
  assert undo_agent_program(gen_random_uuid()) is null;
  perform set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000002"}', true);
  assert undo_agent_program(act) is null, 'someone else undid it';
  perform pg_temp.act_as(false);
  assert undo_agent_program(act) is not null and undo_agent_program(act) is not null;
  assert (select undone_at is not null from agent_actions where id = act);
  assert (select split_day_id = '71000000-0000-4000-8000-000000000002' from workouts), 'the past workout lost its day';
  perform pg_temp.act_as(true);
  assert pg_temp.plan() = before, 'undo did not restore the program';
end $$;

-- Newest first, and never over a change made in the app.
do $$ declare first uuid; second uuid; begin
  first := (pg_temp.save(jsonb_set(pg_temp.days(),'{0,exercises,0,target_sets}','4'))->>'action_id')::uuid;
  second := (pg_temp.save(jsonb_build_array(pg_temp.days()->1,pg_temp.days()->0))->>'action_id')::uuid;
  perform pg_temp.act_as(false);
  assert (select summary = 'Upper lower: changed the order' from agent_actions where id = second);
  assert undo_agent_program(first) is null and undo_agent_program(second) is not null;
  update split_days set day_name = 'Mine' where day_name = 'Lower';
  assert undo_agent_program(first) is null;
  update split_days set day_name = 'Lower' where day_name = 'Mine';
  assert undo_agent_program(first) is not null;
  perform pg_temp.act_as(true);
  -- To another day.
  first := (pg_temp.save(jsonb_set(pg_temp.days() #- '{0,exercises,0}','{1,exercises}',jsonb_build_array(pg_temp.days()#>'{0,exercises,0}')))->>'action_id')::uuid;
  perform pg_temp.act_as(false);
  assert (select summary = 'Upper lower: moved Bench press' from agent_actions where id = first);
  assert undo_agent_program(first) is not null;
  perform pg_temp.act_as(true);
end $$;

-- A new program: never active. Undo removes it while nothing uses it.
do $$ declare saved jsonb; act uuid; program uuid; begin
  saved := agent_save_program(null,null,'New plan',null,'[{"name":"A","exercises":[{"exercise_id":"50000000-0000-4000-8000-000000000001","target_sets":3,"target_reps_min":5,"target_reps_max":5}]}]');
  act := (saved->>'action_id')::uuid; program := (saved#>>'{program,id}')::uuid;
  assert saved->'program' @> '{"active":false,"days_per_week":1}' and agent_programs(null)#>>'{program,name}' = 'Upper lower';
  perform pg_temp.act_as(false);
  assert (select tool_name = 'create_program' and summary = 'Created New plan' from agent_actions where id = act);
  update splits set is_active = true where id = program;
  assert undo_agent_program(act) is null;
  update splits set is_active = false where id = program;
  insert into plan_schedules(user_id,split_id,start_date) values (auth.uid(),program,'2026-03-10');
  assert undo_agent_program(act) is null;
  delete from plan_schedules;
  insert into workouts(user_id,date,completed,split_day_id) select auth.uid(),'2026-03-10',true,id from split_days where split_id = program;
  assert undo_agent_program(act) is null, 'undo removed a day that was trained';
  delete from workouts where date = '2026-03-10';
  assert undo_agent_program(act) is not null;
  assert not exists (select from splits where id = program);
  perform pg_temp.act_as(true);
end $$;

-- The way around it: tables, helpers and a made-up log entry are all closed.
do $$ declare call text; begin
  foreach call in array array[
    'select agent_edits_programs()', 'select agent_program_state(gen_random_uuid())', 'select agent_program_view(gen_random_uuid())',
    'select agent_write_program(gen_random_uuid(),''{}'')', 'select agent_program_summary(null,''{}'')', 'select * from agent_program_undo',
    $q$insert into agent_program_undo values (gen_random_uuid(),gen_random_uuid(),null,'x')$q$,
    $q$insert into agent_actions(user_id,client_id,tool_name,summary,undo_payload) values(auth.uid(),auth.jwt()->>'client_id','update_program','Nothing','{}')$q$,
    $q$insert into agent_actions(user_id,client_id,tool_name,summary,undo_payload) values(auth.uid(),auth.jwt()->>'client_id','create_program','Nothing','{}')$q$,
    $q$insert into agent_actions(user_id,client_id,tool_name,summary,undo_payload) values(auth.uid(),auth.jwt()->>'client_id','log_food','Logged','{"kind":"log_food"}')$q$,
    $q$insert into splits(user_id,name,days_per_week) values(auth.uid(),'Direct',1)$q$
  ] loop
    assert pg_temp.refused(call, '42501'), call;
  end loop;
  assert not exists (select from splits);
end $$;

-- Copies of a program are kept for as long as Undo can be reached.
do $$ begin
  for n in 1..25 loop
    perform pg_temp.save(jsonb_set(pg_temp.days(),'{0,name}',to_jsonb('Upper ' || n)));
  end loop;
end $$;
reset role;
do $$ begin
  assert (select count(*) from agent_program_undo) = 20 and (select count(*) > 25 from agent_actions where tool_name like '%program');
end $$;

-- Fifty programs is the end of it.
insert into splits(user_id,name,days_per_week) select '10000000-0000-4000-8000-000000000001','Plan ' || n,1 from generate_series(1,49) n;
set local role authenticated;
do $$ begin assert agent_save_program(null,null,'One more',null,'[{"name":"A","exercises":[]}]') = '{"error":"full"}'; end $$;

-- Turned off, then disconnected.
do $$ begin
  perform pg_temp.allow('edit','off');
  assert pg_temp.cannot_change();
  perform pg_temp.allow('edit','edit');
end $$;
reset role;
update auth.oauth_consents set revoked_at = now();
set local role authenticated;
do $$ begin assert pg_temp.cannot_change() and not exists (select from agent_grants()); end $$;
reset role;
set local role anon;
do $$ declare call text; begin
  foreach call in array array['agent_grants()', 'agent_exercises(null,null,0)', 'agent_save_program(null,null,null,null,null)', 'undo_agent_program(gen_random_uuid())'] loop
    assert pg_temp.refused('select ' || call, '42501'), call;
  end loop;
end $$;
rollback;
