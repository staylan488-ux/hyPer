-- Disposable PostgreSQL fixture (agentAccess.mjs). No real account or network.
begin;
insert into workouts (id,user_id,date,completed) values
 ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','2026-03-08',true),
 ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','2026-03-08',false),
 ('40000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','2026-03-08',true);
insert into exercises values ('50000000-0000-4000-8000-000000000001',null,'Bench press','chest');
insert into sets select gen_random_uuid(),id,'50000000-0000-4000-8000-000000000001',true,100,8,8.5,1,now() from workouts;
insert into body_weight_measurements(user_id,source,measured_at,kilograms,external_id)
  select '10000000-0000-4000-8000-000000000001','manual','2026-03-08 07:00Z'::timestamptz + n * interval '1 hour',80,n::text
  from generate_series(0,24) n;
insert into foods(id,user_id,name,external_source,source,calories,protein,carbs,fat) values ('60000000-0000-4000-8000-000000000001',null,'Food',null,'custom',100,12,10,2),
  ('60000000-0000-4000-8000-000000000002',null,'Brand food','fatsecret',null,900,120,100,20);
insert into nutrition_logs(id,user_id,date,food_id,servings) select gen_random_uuid(),'10000000-0000-4000-8000-000000000001','2026-03-08',id,1.5 from foods;

set local role authenticated;
-- A grant alone isn't enough. The calling session must still belong to it.
set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000099"}';
do $$ begin
  assert not exists(select from agent_access());
  assert not exists(select from nutrition_logs);
  assert agent_preferences() is null;
end $$;
set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000001"}';
do $$
begin
  assert (select nutrition = 'edit' and workouts = 'off' and weight = 'recent_log' from agent_access());
  assert not exists(select from sets);
  assert not exists(select from body_weight_measurements);
  assert not exists(select from agent_workout_sets('2026-03-08','2026-03-08',0));
  assert (select count(*) = 7 from agent_weights(null,null,'UTC',0));
  assert (select calories = 150 and protein = 18 and incomplete from agent_nutrition_days('2026-03-08','2026-03-08'));
  begin
    perform agent_weights('2026-03-08','2026-03-08','UTC',0);
    raise exception 'recent grant read history';
  exception when insufficient_privilege then null; end;
  begin
    perform set_agent_access(auth.uid(),client_id,granted_at,'edit','edit','edit') from agent_access();
    raise exception 'agent escalated its own permissions';
  exception when insufficient_privilege then null; end;
  perform agent_log_weight(now(),80,'{"request_id":"permission-check"}');
  begin
    insert into agent_actions(user_id,client_id,tool_name,summary,undo_payload)
      values(auth.uid(),auth.jwt()->>'client_id','log_food','Logged','{}');
    raise exception 'Direct history write succeeded';
  exception when insufficient_privilege then null; end;
  assert not exists(select from agent_actions);
  assert not exists(select from profiles);
  perform agent_save_timezone('Europe/Paris');
  assert agent_preferences()->>'timezone' = 'Europe/Paris';
end $$;

set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001"}';
do $$ begin
  begin
    perform set_agent_access(auth.uid(),client_id,granted_at - interval '1 second','off','off','edit') from agent_access();
    raise exception 'stale grant changed access';
  exception when insufficient_privilege then null; end;
  begin
    perform set_agent_access('10000000-0000-4000-8000-000000000002',client_id,granted_at,'off','off','edit') from agent_access();
    raise exception 'changed access for another user';
  exception when insufficient_privilege then null; end;
end $$;
select set_agent_access(auth.uid(),client_id,granted_at,'read','read','read') from agent_access();
set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000001"}';
do $$ declare item record; begin
  assert (select count(*) = 23 from agent_weights('2026-03-08','2026-03-08','America/Los_Angeles',0));
  assert (select count(*) = 1 from agent_workout_sets('2026-03-08','2026-03-08',0));
  select * into strict item from agent_workout_sets('2026-03-08','2026-03-08',0);
  begin
    perform agent_edit_set(item.workout_id,item.set_id,item.version,'{"reps":9}');
    raise exception 'read-only edit succeeded';
  exception when insufficient_privilege then null; end;
  perform agent_save_timezone('UTC');
  assert agent_preferences()->>'timezone' = 'Europe/Paris';
  delete from nutrition_logs;
  assert not found;
  assert not exists(select from agent_actions);
end $$;

set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001"}';
select set_agent_access(auth.uid(),client_id,granted_at,'off','off','edit') from agent_access();
set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001","client_id":"20000000-0000-4000-8000-000000000001","session_id":"30000000-0000-4000-8000-000000000001"}';
do $$ declare item record; changed jsonb; begin
  assert not exists(select from nutrition_logs);
  begin
    perform save_split_snapshot(null,'Program','',1,'[]');
    raise exception 'agent with set editing access could change a program';
  exception when insufficient_privilege then null; end;
  select * into strict item from agent_workout_sets('2026-03-08','2026-03-08',0);
  changed := agent_edit_set(item.workout_id,item.set_id,item.version,'{"weight_lb":105.25,"reps":0,"rpe":null}');
  assert changed->>'changed' = 'true' and changed->>'reps' = '0';
  assert agent_edit_set(item.workout_id,item.set_id,item.version,'{"reps":10}') is null;
  assert (select reps = 0 and weight_lb = 105.25 and rpe is null from agent_workout_sets('2026-03-08','2026-03-08',0));
end $$;
set local request.jwt.claims = '{"sub":"10000000-0000-4000-8000-000000000001"}';
do $$ declare item public.agent_actions; begin
  select * into strict item from agent_actions where tool_name='update_workout_set';
  update sets set reps=11 where id=(item.undo_payload->>'set_id')::uuid;
  assert undo_agent_set(item.id) is null;
  update sets set reps=0 where id=(item.undo_payload->>'set_id')::uuid;
  assert undo_agent_set(item.id) is not null;
  assert (select reps=8 and weight=100 and rpe=8.5 from sets where id=(item.undo_payload->>'set_id')::uuid);
end $$;
reset role;
update auth.oauth_consents set revoked_at=now();
set local role authenticated;
do $$ begin assert not exists(select from agent_access()); end $$;
reset role;
update auth.oauth_consents set revoked_at=null,granted_at=now();
set local role authenticated;
do $$ begin assert (select workouts='off' and weight='off' and nutrition='off' from agent_access()); end $$;
rollback;
