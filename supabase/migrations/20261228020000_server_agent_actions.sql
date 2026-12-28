-- Run once in a transaction, after the program and saved-food migrations.
-- Only the routines that perform a change may create history. Keep pre-cutover
-- rows, but do not offer Undo on food/weight records of unverifiable origin.
-- Apply this filter before the phone's newest-20 limit, including on old builds.
revoke insert on public.agent_actions from public, anon, authenticated;
drop policy if exists "Users can insert own agent actions" on public.agent_actions;
drop policy agent_insert on public.agent_actions;
alter table public.agent_actions add column server_recorded boolean not null default false;
alter table public.agent_actions alter column server_recorded set default true;
update public.agent_actions set server_recorded = true
  where tool_name in ('update_workout_set','create_program','update_program') and undo_payload->>'kind' = tool_name;
create policy agent_verified on public.agent_actions as restrictive for select to authenticated
  using (server_recorded);
-- Enforce the match on every new write, without trusting or rewriting old rows.
alter table public.agent_actions add constraint agent_actions_matching_undo
  check ((undo_payload->>'kind') is not distinct from tool_name) not valid;

-- Keep phone writes unchanged. An assistant must use the audited entry points
-- below even when calling the data API directly. Existing read rules still apply.
alter policy agent_insert on public.body_weight_measurements with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_insert on public.nutrition_logs with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_update on public.nutrition_logs using ((select auth.jwt()->>'client_id') is null);
alter policy agent_delete on public.nutrition_logs using ((select auth.jwt()->>'client_id') is null);
alter policy agent_insert on public.foods with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_update on public.foods using ((select auth.jwt()->>'client_id') is null);

-- Private helpers run with the calling routine's privileges. Neither the phone
-- nor an assistant can pass an arbitrary summary or Undo instruction to them.
create function public.agent_require_food_edit() returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.agent_access() a
    where a.client_id::text = auth.jwt()->>'client_id' and a.nutrition = 'edit') then
    raise exception 'Food edit access required' using errcode = '42501';
  end if;
end $$;

create function public.agent_record_change(p_tool text, p_summary text, p_details jsonb)
returns uuid language sql set search_path = '' as $$
  insert into public.agent_actions(user_id,client_id,tool_name,summary,undo_payload)
  values (auth.uid(), auth.jwt()->>'client_id', p_tool, left(regexp_replace(p_summary,'[[:space:]]+',' ','g'),300),
    p_details || jsonb_build_object('kind', p_tool))
  returning id;
$$;

create function public.agent_new_food(p_food jsonb) returns public.foods
language sql set search_path = '' as $$
  insert into public.foods(user_id,name,calories,protein,carbs,fat,serving_size,serving_unit,description,source)
  select auth.uid(), f.name, f.calories, f.protein, f.carbs, f.fat, f.serving_size, f.serving_unit, f.description,
    case when f.source = 'saved_meal' then 'saved_meal' else 'manual_entry' end
  from jsonb_populate_record(null::public.foods, p_food) f returning *;
$$;

create function public.agent_log_weight(p_measured_at timestamptz, p_kilograms numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  reading_id uuid := gen_random_uuid();
  saved public.body_weight_measurements;
  entry uuid;
begin
  if not exists (select 1 from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id'
    and a.weight in ('recent_log','edit')) then
    raise exception 'Weight logging access required' using errcode = '42501';
  end if;
  insert into public.body_weight_measurements(id,user_id,source,external_id,measured_at,kilograms,source_bundle,source_name)
    values(reading_id,auth.uid(),'manual','agent:' || reading_id,p_measured_at,p_kilograms,'agent','Agent')
    returning * into saved;
  entry := public.agent_record_change('log_body_weight','Logged body weight',
    jsonb_build_object('weight_id',saved.id,'kilograms',saved.kilograms,'measured_at',saved.measured_at));
  return jsonb_build_object('saved',saved,'action_id',entry);
end $$;

-- One action for the whole meal. New inline foods are inserted with their
-- diary entries. Only IDs returned by these inserts enter the Undo list.
create function public.agent_log_food(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item jsonb; food public.foods; row_in public.nutrition_logs; saved public.nutrition_logs;
  rows_out jsonb := '[]'; ids uuid[] := '{}'; names text[] := '{}'; calories numeric := 0;
  entry uuid; title text; n int;
begin
  perform public.agent_require_food_edit();
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 25 then
    raise exception 'Expected a meal with 1 to 25 items';
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item) <> 'object' or (item ? 'new_food') = (item ? 'food_id')
      or item - array['user_id','date','logged_at','servings','meal_type','group_id','sort_order','source',
        'new_food','food_id'] <> '{}'::jsonb then
      raise exception 'Invalid meal entry';
    end if;
    row_in := jsonb_populate_record(null::public.nutrition_logs,item);
    if cardinality(ids) > 0 and (row_in.date,row_in.meal_type,row_in.group_id,row_in.logged_at) is distinct from
      (saved.date,saved.meal_type,saved.group_id,saved.logged_at) then
      raise exception 'All items must belong to the same meal';
    end if;
    if item ? 'new_food' then
      food := public.agent_new_food(item->'new_food');
    else
      select * into strict food from public.foods f
        where f.id = row_in.food_id and (f.user_id = auth.uid() or f.user_id is null);
      if food.external_source = 'fatsecret' or food.source = 'fatsecret' then
        food.name := 'Brand food';
        food.calories := 0;
      end if;
    end if;
    insert into public.nutrition_logs(user_id,date,logged_at,food_id,servings,meal_type,group_id,sort_order,source)
      values(auth.uid(),row_in.date,row_in.logged_at,food.id,row_in.servings,row_in.meal_type,row_in.group_id,
        row_in.sort_order,row_in.source) returning * into saved;
    ids := array_append(ids,saved.id);
    names := array_append(names,food.name);
    -- Use the stored food only. Device-only branded items are zero-value stubs.
    calories := calories + food.calories * saved.servings;
    rows_out := rows_out || (to_jsonb(saved) || case when item ? 'new_food'
      then jsonb_build_object('food',food) else '{}'::jsonb end);
  end loop;
  n := cardinality(ids);
  title := case n when 1 then names[1] when 2 then names[1] || ' and ' || names[2] else n || ' items' end;
  entry := public.agent_record_change('log_food','Logged ' || title,
    jsonb_build_object('date',saved.date,'meal',saved.meal_type,'log_ids',ids,'item_count',n,
      'total_calories',round(calories,1),'first_food_name',names[1]));
  return jsonb_build_object('saved',rows_out,'action_id',entry);
end $$;

-- A null patch removes a diary entry. Lock the actual previous row, so a
-- concurrent edit cannot supply a stale before-image for Undo.
create function public.agent_change_food_log(p_log uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  prior public.nutrition_logs; requested public.nutrition_logs; saved public.nutrition_logs;
  food public.foods; entry uuid;
begin
  perform public.agent_require_food_edit();
  select * into prior from public.nutrition_logs where id = p_log and user_id = auth.uid() for update;
  if not found then return null; end if;
  select * into strict food from public.foods where id = prior.food_id and (user_id = auth.uid() or user_id is null);
  if food.external_source = 'fatsecret' or food.source = 'fatsecret' then
    food.name := 'Brand food';
    food.calories := 0;
  end if;
  if p_patch is null then
    delete from public.nutrition_logs where id = prior.id and user_id = auth.uid() returning * into strict saved;
    entry := public.agent_record_change('delete_food_log','Removed ' || food.name,
      jsonb_build_object('food_name',food.name,'calories',round(food.calories * saved.servings,1),'deleted_row',saved));
  else
    if jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb
      or p_patch - array['date','logged_at','servings','meal_type','group_id','sort_order'] <> '{}'::jsonb then
      raise exception 'Invalid diary change';
    end if;
    requested := jsonb_populate_record(prior,p_patch);
    if requested is not distinct from prior then return jsonb_build_object('saved',prior); end if;
    update public.nutrition_logs set date = requested.date, logged_at = requested.logged_at, servings = requested.servings,
      meal_type = requested.meal_type, group_id = requested.group_id, sort_order = requested.sort_order
      where id = prior.id and user_id = auth.uid() returning * into strict saved;
    entry := public.agent_record_change('update_food_log','Updated ' || food.name,
      jsonb_build_object('food_name',food.name,'before',prior,'after',saved));
  end if;
  return jsonb_build_object('saved',saved,'action_id',entry);
end $$;

-- Creation, in-place edits, and replacement (keeping older logs intact) all
-- derive their history from the stored versions. Never take a caller's snapshot
-- as the row to restore. A retry of a committed replacement emits no new action.
create function public.agent_save_food(p_previous jsonb, p_food jsonb, p_replace boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  expected public.foods; prior public.foods; requested public.foods; saved public.foods;
  result jsonb; details jsonb; entry uuid;
begin
  perform public.agent_require_food_edit();
  if p_previous is null then
    saved := public.agent_new_food(p_food || '{"source":"saved_meal"}'::jsonb);
    entry := public.agent_record_change('create_food','Saved ' || saved.name,
      jsonb_build_object('food_id',saved.id,'food_name',saved.name,'calories',saved.calories));
  else
    expected := jsonb_populate_record(null::public.foods,p_previous);
    select * into prior from public.foods where id = expected.id and user_id = auth.uid() for update;
    if not found or prior.source in ('usda','fatsecret','open_food_facts') or prior.external_source = 'fatsecret' then
      return null;
    end if;
    if p_replace then
      result := public.replace_saved_food(p_previous,p_food,false);
      if result->>'status' = 'replayed' then return result; end if;
      if result->>'status' is distinct from 'saved' then return null; end if;
      saved := jsonb_populate_record(null::public.foods, result->'food');
      details := jsonb_build_object('mode','snapshot','new_food_id',saved.id,'old_food_id',prior.id,'old_source',prior.source);
      if saved.external_source in ('barcode','open_food_facts') and saved.external_id is not null then
        details := details || jsonb_build_object('mode','barcode_snapshot','barcode',
          jsonb_build_object('external_source',saved.external_source,'external_id',saved.external_id));
      end if;
    else
      if (prior.source,prior.external_source,prior.external_id,prior.name,prior.calories,prior.protein,prior.carbs,
          prior.fat,prior.serving_size,prior.serving_unit,prior.description) is distinct from
         (expected.source,expected.external_source,expected.external_id,expected.name,expected.calories,expected.protein,
          expected.carbs,expected.fat,expected.serving_size,expected.serving_unit,expected.description) then return null; end if;
      if jsonb_typeof(p_food) is distinct from 'object' or p_food = '{}'::jsonb
        or p_food - array['name','calories','protein','carbs','fat','serving_size','serving_unit','description'] <> '{}'::jsonb then
        raise exception 'Invalid food change';
      end if;
      requested := jsonb_populate_record(prior,p_food);
      if requested is not distinct from prior then return jsonb_build_object('food',prior,'status','unchanged'); end if;
      update public.foods set name = requested.name, calories = requested.calories, protein = requested.protein,
        carbs = requested.carbs, fat = requested.fat, serving_size = requested.serving_size,
        serving_unit = requested.serving_unit, description = requested.description
        where id = prior.id and user_id = auth.uid() returning * into strict saved;
      details := jsonb_build_object('mode','in_place','food_id',saved.id,'before',prior);
    end if;
    entry := public.agent_record_change('update_food','Updated ' || saved.name, details ||
      jsonb_build_object('food_name',saved.name,'old_calories',prior.calories,'new_calories',saved.calories));
  end if;
  return jsonb_build_object('food',saved,'action_id',entry,'status','saved');
end $$;

revoke all on function public.agent_require_food_edit(), public.agent_record_change(text,text,jsonb),
  public.agent_new_food(jsonb), public.agent_log_weight(timestamptz,numeric), public.agent_log_food(jsonb),
  public.agent_change_food_log(uuid,jsonb), public.agent_save_food(jsonb,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.agent_log_weight(timestamptz,numeric), public.agent_log_food(jsonb),
  public.agent_change_food_log(uuid,jsonb), public.agent_save_food(jsonb,jsonb,boolean) to authenticated;
