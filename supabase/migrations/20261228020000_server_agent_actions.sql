-- Run once in a transaction, after the program and saved-food migrations.
-- Keep unverifiable history intact. Only the app can read recorded actions and
-- food and weight entries are marked undone only by the reversal itself.
revoke insert on public.agent_actions from public, anon, authenticated;
drop policy if exists "Users can insert own agent actions" on public.agent_actions;

drop policy agent_insert on public.agent_actions;
alter table public.agent_actions
  add column server_recorded boolean not null default false,
  add column request_key text,
  add column request_hash text;
alter table public.agent_actions alter column server_recorded set default true;
update public.agent_actions set server_recorded = true
  where tool_name in ('update_workout_set','create_program','update_program') and undo_payload->>'kind' = tool_name;
create unique index agent_actions_one_request on public.agent_actions(user_id,client_id,request_key)
  where request_key is not null;
alter table public.agent_actions add constraint agent_actions_matching_undo
  check ((undo_payload->>'kind') is not distinct from tool_name) not valid;
-- One prior recipe may be 65,536 characters. Up to six bytes per character
-- after JSON escaping, plus the rest of the row. Keep the small limit elsewhere.
alter table public.agent_actions drop constraint agent_actions_undo_payload_check;
alter table public.agent_actions add constraint agent_actions_undo_payload_check
  check (octet_length(undo_payload::text) <= case
    when tool_name = 'update_food' and undo_payload->>'mode' = 'in_place' then 524288 else 65536 end) not valid;

-- Older phones perform food/weight Undo as several unchecked client writes.
-- Keep the safe workout/program actions available there. Only the updated app
-- uses the list below, which filters BEFORE the newest-20 limit.
create policy agent_verified on public.agent_actions as restrictive for select to authenticated
  using (server_recorded and tool_name in ('update_workout_set','create_program','update_program'));

-- The existing workout Undo runs with the app user's privileges and needs
-- the original owner-only UPDATE(undone_at) grant, restricted to sets here.
create policy agent_set_marker on public.agent_actions as restrictive for update to authenticated
  using (server_recorded and tool_name = 'update_workout_set');

create function public.recent_agent_actions(p_limit integer default 20)
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select (to_jsonb(a) - array['request_key','request_hash']) #- '{undo_payload,before,description}'
  from public.agent_actions a
  where auth.uid() = a.user_id and a.server_recorded and auth.jwt()->>'client_id' is null
    and public.is_approved_user()
  order by a.created_at desc, a.id desc limit greatest(0,least(p_limit,20));
$$;

-- Only approved changes through these routines may edit the diary. The phone
-- keeps its normal permissions for manual corrections.
alter policy agent_insert on public.body_weight_measurements with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_insert on public.nutrition_logs with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_update on public.nutrition_logs using ((select auth.jwt()->>'client_id') is null);
alter policy agent_delete on public.nutrition_logs using ((select auth.jwt()->>'client_id') is null);
alter policy agent_insert on public.nutrition_groups with check ((select auth.jwt()->>'client_id') is null);
alter policy agent_update on public.nutrition_groups using ((select auth.jwt()->>'client_id') is null);
alter policy agent_delete on public.nutrition_groups using ((select auth.jwt()->>'client_id') is null);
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

create function public.agent_fingerprint(p_value jsonb) returns text
language sql immutable strict set search_path = '' as $$
  select encode(sha256(convert_to(p_value::text,'UTF8')),'hex');
$$;

-- Retrying must use the same request ID even if the transport assigns another
-- message ID, the service clock advances or the day rolls over. Compare the
-- original tool arguments before defaults. Store only their fingerprints.
create function public.agent_replay(p_tool text, p_request jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  key text := public.agent_fingerprint(p_request->'request_id');
  prior public.agent_actions;
begin
  if jsonb_typeof(p_request->'request_id') is distinct from 'string'
    or p_request->>'request_id' !~ '^[a-zA-Z0-9_.:-]{1,128}$' then
    raise exception 'A unique request_id is required for each new entry' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('agent_request:' || auth.uid() || ':' || (auth.jwt()->>'client_id') || ':' || key,0));
  select * into prior from public.agent_actions where user_id = auth.uid() and client_id = auth.jwt()->>'client_id'
    and request_key = key and server_recorded;
  if not found then return null; end if;
  if prior.tool_name <> p_tool or prior.request_hash is distinct from public.agent_fingerprint(p_request) then
    raise exception 'This request_id was used for a different entry. Check Recent activity.' using errcode = '22023';
  end if;
  -- Never recreate a deleted, corrected or undone entry or expose a stale
  -- weight/meal. The original receipt confirms which save succeeded.
  return jsonb_build_object('action_id',prior.id,'replayed',true,'undone',prior.undone_at is not null);
end $$;

create function public.agent_record_change(p_tool text, p_summary text, p_details jsonb, p_request jsonb default null)
returns uuid language plpgsql set search_path = '' as $$
declare entry uuid;
begin
  insert into public.agent_actions(user_id,client_id,tool_name,summary,undo_payload,request_key,request_hash)
  values (auth.uid(), auth.jwt()->>'client_id', p_tool, left(regexp_replace(p_summary,'[[:space:]]+',' ','g'),300),
    p_details || jsonb_build_object('kind', p_tool),public.agent_fingerprint(p_request->'request_id'),
    public.agent_fingerprint(p_request)) returning id into entry;
  -- Even an older cleanup trigger must never leave a save without its Undo.
  if not exists (select from public.agent_actions where id = entry and server_recorded) then
    raise exception 'Could not keep the Undo. Nothing was saved.' using errcode = '23514';
  end if;
  return entry;
end $$;

create function public.agent_new_food(p_food jsonb) returns public.foods
language sql set search_path = '' as $$
  insert into public.foods(user_id,name,calories,protein,carbs,fat,serving_size,serving_unit,description,source)
  select auth.uid(), f.name, f.calories, f.protein, f.carbs, f.fat, f.serving_size, f.serving_unit, f.description,
    case when f.source = 'saved_meal' then 'saved_meal' else 'manual_entry' end
  from jsonb_populate_record(null::public.foods, p_food) f returning *;
$$;

-- A group is created only inside the change that needs it. Preserve unnamed
-- groups and snack slots. Only the three named meals may exchange positions.
create function public.agent_group_version(p_date date) returns text
language sql stable set search_path = '' as $$
  select public.agent_fingerprint(jsonb_agg(jsonb_build_array(g.id,g.kind,g.label,g.sort_order) order by g.id))
  from public.nutrition_groups g where g.user_id = auth.uid() and g.date = p_date;
$$;

create function public.agent_meal_group(p_date date, p_meal text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  bucket public.nutrition_groups;
  prior jsonb;
  slot int;
begin
  if p_date is null or p_meal is null or p_meal not in ('breakfast','lunch','dinner','snack') then
    raise exception 'Invalid meal';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('agent_meals:' || auth.uid() || ':' || p_date,0));
  select * into bucket from public.nutrition_groups g where g.user_id = auth.uid() and g.date = p_date
    and (g.label = p_meal or (p_meal = 'snack' and g.kind = 'snack' and g.label is null))
    order by g.sort_order,g.created_at,g.id limit 1 for update;
  if found then return jsonb_build_object('group',bucket); end if;

  perform 1 from public.nutrition_groups g where g.user_id = auth.uid() and g.date = p_date order by g.id for update;
  select coalesce(max(g.sort_order),-1) + 1,
    coalesce(jsonb_agg(jsonb_build_object('id',g.id,'sort_order',g.sort_order))
      filter (where g.label is not null),'[]'::jsonb)
    into slot,prior from public.nutrition_groups g where g.user_id = auth.uid() and g.date = p_date;
  insert into public.nutrition_groups(user_id,date,kind,label,sort_order)
    values(auth.uid(),p_date,case when p_meal = 'snack' then 'snack' else 'meal' end,nullif(p_meal,'snack'),slot)
    on conflict do nothing returning * into bucket;
  if not found then
    -- A phone may have created the same named group after the first lookup.
    select * into strict bucket from public.nutrition_groups g
      where g.user_id = auth.uid() and g.date = p_date and g.label = p_meal for update;
    return jsonb_build_object('group',bucket);
  end if;
  if p_meal <> 'snack' then
    with ordered as (
      select g.id,row_number() over (order by case g.label when 'breakfast' then 1 when 'lunch' then 2 else 3 end) as place,
        array_agg(g.sort_order) over (order by g.sort_order,g.id rows between unbounded preceding and unbounded following) as slots
      from public.nutrition_groups g where g.user_id = auth.uid() and g.date = p_date and g.label is not null
    )
    update public.nutrition_groups g set sort_order = o.slots[o.place]
      from ordered o where g.id = o.id and g.sort_order <> o.slots[o.place];
    select * into strict bucket from public.nutrition_groups where id = bucket.id;
  end if;
  return jsonb_build_object('group',bucket,'change',jsonb_build_object('created',bucket.id,
    'date',p_date,'before',prior,'version',public.agent_group_version(p_date)));
end $$;

-- Remove only a group created by this action, still empty and untouched. If a
-- later entry needs it, or the user rearranged the day, keep their current order.
create function public.agent_undo_meal_group(p_change jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  day_key date := (p_change->>'date')::date;
  created_id uuid := (p_change->>'created')::uuid;
begin
  if created_id is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('agent_meals:' || auth.uid() || ':' || day_key,0));
  perform 1 from public.nutrition_groups g where g.user_id = auth.uid() and g.date = day_key order by g.id for update;
  if public.agent_group_version(day_key) is distinct from p_change->>'version'
    or exists (select from public.nutrition_logs where group_id = created_id) then return; end if;
  delete from public.nutrition_groups where id = created_id and user_id = auth.uid() and date = day_key;
  update public.nutrition_groups g set sort_order = b.sort_order
    from jsonb_to_recordset(p_change->'before') b(id uuid,sort_order integer)
    where g.id = b.id and g.user_id = auth.uid() and g.date = day_key and g.sort_order <> b.sort_order;
end $$;

create function public.agent_log_weight(p_measured_at timestamptz, p_kilograms numeric, p_request jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  reading_id uuid := gen_random_uuid();
  saved public.body_weight_measurements;
  entry uuid; replay jsonb;
begin
  if not exists (select 1 from public.agent_access() a where a.client_id::text = auth.jwt()->>'client_id'
    and a.weight in ('recent_log','edit')) then
    raise exception 'Weight logging access required' using errcode = '42501';
  end if;
  replay := public.agent_replay('log_body_weight',p_request);
  if replay is not null then return replay; end if;
  insert into public.body_weight_measurements(id,user_id,source,external_id,measured_at,kilograms,source_bundle,source_name)
    values(reading_id,auth.uid(),'manual','agent:' || reading_id,p_measured_at,p_kilograms,'agent','Agent')
    returning * into saved;
  entry := public.agent_record_change('log_body_weight','Logged body weight',
    jsonb_build_object('weight_id',saved.id,'kilograms',saved.kilograms,'measured_at',saved.measured_at,
      'version',public.agent_fingerprint(to_jsonb(saved))),p_request);
  return jsonb_build_object('saved',saved,'action_id',entry);
end $$;

-- One action for the whole meal. New inline foods are inserted with their
-- diary entries. Only IDs returned by these inserts enter the Undo list.
create function public.agent_log_food(p_items jsonb, p_request jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  item jsonb; food public.foods; row_in public.nutrition_logs; saved public.nutrition_logs;
  rows_out jsonb := '[]'; ids uuid[] := '{}'; names text[] := '{}'; calories numeric := 0;
  entry uuid; title text; n int; replay jsonb; placement jsonb; first_slot int;
  keep_meal boolean := false; version text;
begin
  perform public.agent_require_food_edit();
  replay := public.agent_replay('log_food',p_request);
  if replay is not null then return replay; end if;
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
    if cardinality(ids) = 0 then
      placement := public.agent_meal_group(row_in.date,row_in.meal_type);
      select coalesce(max(sort_order),-1)+1 into first_slot from public.nutrition_logs
        where user_id = auth.uid() and group_id = (placement#>>'{group,id}')::uuid;
    elsif (row_in.date,row_in.meal_type,row_in.logged_at) is distinct from
      (saved.date,saved.meal_type,saved.logged_at) then
      raise exception 'All items must belong to the same meal';
    end if;
    row_in.group_id := (placement#>>'{group,id}')::uuid;
    row_in.sort_order := first_slot + cardinality(ids);
    if item ? 'new_food' then
      food := public.agent_new_food(item->'new_food');
      if food.source = 'saved_meal' then keep_meal := true; end if;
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
  select public.agent_fingerprint(jsonb_agg(to_jsonb(l) order by l.id)) into version
    from public.nutrition_logs l where l.id = any(ids) and l.user_id = auth.uid();
  entry := public.agent_record_change('log_food','Logged ' || title,
    jsonb_build_object('date',saved.date,'meal',saved.meal_type,'log_ids',ids,'item_count',n,
      'total_calories',round(calories,1),'first_food_name',names[1],'version',version,
      'group_change',placement->'change','keeps_saved_meals',keep_meal),p_request);
  return jsonb_build_object('saved',rows_out,'group',placement->'group','action_id',entry);
end $$;

-- A null patch removes a diary entry. Lock the actual previous row, so a
-- concurrent edit cannot supply a stale before-image for Undo.
create function public.agent_change_food_log(p_log uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  prior public.nutrition_logs; requested public.nutrition_logs; saved public.nutrition_logs;
  food public.foods; entry uuid; placement jsonb;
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
      or p_patch - array['date','logged_at','servings','meal_type'] <> '{}'::jsonb then
      raise exception 'Invalid diary change';
    end if;
    requested := jsonb_populate_record(prior,p_patch);
    if p_patch ? 'meal_type' or requested.date is distinct from prior.date then
      if requested.meal_type is null then
        requested.group_id := null;
      else
        placement := public.agent_meal_group(requested.date,requested.meal_type);
        requested.group_id := (placement#>>'{group,id}')::uuid;
      end if;
      if requested.group_id is distinct from prior.group_id then
        select coalesce(max(sort_order),-1)+1 into requested.sort_order from public.nutrition_logs
          where user_id = auth.uid() and group_id = requested.group_id;
      end if;
    end if;
    if requested is not distinct from prior then return jsonb_build_object('saved',prior); end if;
    update public.nutrition_logs set date = requested.date, logged_at = requested.logged_at, servings = requested.servings,
      meal_type = requested.meal_type, group_id = requested.group_id, sort_order = requested.sort_order
      where id = prior.id and user_id = auth.uid() returning * into strict saved;
    entry := public.agent_record_change('update_food_log','Updated ' || food.name,
      jsonb_build_object('food_name',food.name,'before',prior,'after',saved,'group_change',placement->'change'));
  end if;
  return jsonb_build_object('saved',saved,'action_id',entry);
end $$;

-- Creation, in-place edits, and replacement (keeping older logs intact) all
-- derive their history from the stored versions. Never take a caller's snapshot
-- as the row to restore. A retry of a committed replacement emits no new action.
create function public.agent_save_food(p_previous jsonb, p_food jsonb, p_replace boolean, p_request jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  expected public.foods; prior public.foods; requested public.foods; saved public.foods;
  result jsonb; details jsonb; entry uuid; retired public.foods;
begin
  perform public.agent_require_food_edit();
  if p_previous is null then
    result := public.agent_replay('create_food',p_request);
    if result is not null then return result; end if;
    saved := public.agent_new_food(p_food || '{"source":"saved_meal"}'::jsonb);
    entry := public.agent_record_change('create_food','Saved ' || saved.name,
      jsonb_build_object('food_id',saved.id,'food_name',saved.name,'calories',saved.calories,
        'version',public.agent_fingerprint(to_jsonb(saved))),p_request);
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
      select * into strict retired from public.foods where id = prior.id and user_id = auth.uid();
      details := jsonb_build_object('mode','snapshot','new_food_id',saved.id,'old_food_id',prior.id,'old_source',prior.source,
        'retired_version',public.agent_fingerprint(to_jsonb(retired)));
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
      jsonb_build_object('food_name',saved.name,'old_calories',prior.calories,'new_calories',saved.calories,
        'version',public.agent_fingerprint(to_jsonb(saved))));
  end if;
  return jsonb_build_object('food',saved,'action_id',entry,'status','saved');
end $$;

-- Lock the action first. A second phone (or a retry after a lost response)
-- receives the original confirmation. All target rows must still be the
-- versions this action wrote before ANY of a multi-item meal is removed.
create function public.undo_agent_entry(p_action uuid)
returns timestamptz language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  act public.agent_actions; payload jsonb; done timestamptz;
  ids uuid[]; version text; affected integer;
  current_log public.nutrition_logs; prior_log public.nutrition_logs;
  reading public.body_weight_measurements;
  product public.foods; previous public.foods; restored public.foods;
  product_id uuid; previous_id uuid; result jsonb;
begin
  if auth.uid() is null or auth.jwt()->>'client_id' is not null or not public.is_approved_user() then
    raise exception 'Owner only' using errcode = '42501';
  end if;
  select * into act from public.agent_actions where id = p_action and user_id = auth.uid() and server_recorded
    and tool_name in ('log_food','update_food_log','delete_food_log','log_body_weight','create_food','update_food') for update;
  if not found or act.undo_payload->>'kind' is distinct from act.tool_name then return null; end if;
  if act.undone_at is not null then return act.undone_at; end if;
  payload := act.undo_payload;

  if act.tool_name = 'log_food' then
    ids := array(select value::uuid from jsonb_array_elements_text(payload->'log_ids'));
    perform 1 from public.nutrition_logs where id = any(ids) and user_id = auth.uid() order by id for update;
    get diagnostics affected = row_count;
    if affected = 0 or affected <> cardinality(ids) then return null; end if;
    select public.agent_fingerprint(jsonb_agg(to_jsonb(l) order by l.id)) into version
      from public.nutrition_logs l where l.id = any(ids) and l.user_id = auth.uid();
    if version is distinct from payload->>'version' then return null; end if;
    -- Reusable meals saved while logging stay in the library, as advertised.
    delete from public.nutrition_logs where id = any(ids) and user_id = auth.uid();
    get diagnostics affected = row_count;
    if affected <> cardinality(ids) then raise exception 'Could not undo every item'; end if;
    perform public.agent_undo_meal_group(payload->'group_change');

  elsif act.tool_name in ('update_food_log','delete_food_log') then
    prior_log := jsonb_populate_record(null::public.nutrition_logs,
      case act.tool_name when 'update_food_log' then payload->'before' else payload->'deleted_row' end);
    if prior_log.user_id is distinct from auth.uid() then return null; end if;
    if prior_log.group_id is not null and not exists (select from public.nutrition_groups g
      where g.id = prior_log.group_id and g.user_id = auth.uid() and g.date = prior_log.date) then
      prior_log.group_id := null;
    end if;
    if act.tool_name = 'update_food_log' then
      select * into current_log from public.nutrition_logs where id = prior_log.id and user_id = auth.uid() for update;
      if not found or to_jsonb(current_log) is distinct from payload->'after' then return null; end if;
      update public.nutrition_logs set date = prior_log.date, logged_at = prior_log.logged_at,
        servings = prior_log.servings, meal_type = prior_log.meal_type, group_id = prior_log.group_id,
        sort_order = prior_log.sort_order where id = prior_log.id and user_id = auth.uid();
      if not found then raise exception 'Could not restore the entry'; end if;
      perform public.agent_undo_meal_group(payload->'group_change');
    else
      -- A later restore or reuse of the same ID must not be overwritten.
      insert into public.nutrition_logs select (prior_log).* on conflict do nothing;
      if not found then return null; end if;
    end if;

  elsif act.tool_name = 'log_body_weight' then
    select * into reading from public.body_weight_measurements where id = (payload->>'weight_id')::uuid
      and user_id = auth.uid() and source = 'manual' and source_bundle = 'agent' and external_id = 'agent:' || id for update;
    if not found or public.agent_fingerprint(to_jsonb(reading)) is distinct from payload->>'version' then return null; end if;
    delete from public.body_weight_measurements where id = reading.id and user_id = auth.uid();
    if not found then raise exception 'Could not undo the weigh-in'; end if;

  else
    product_id := coalesce(payload->>'food_id',payload->>'new_food_id')::uuid;
    previous_id := (payload->>'old_food_id')::uuid;
    perform 1 from public.foods where id in (product_id,previous_id) and user_id = auth.uid() order by id for update;
    select * into product from public.foods where id = product_id and user_id = auth.uid();
    if not found or public.agent_fingerprint(to_jsonb(product)) is distinct from payload->>'version' then return null; end if;
    if act.tool_name = 'create_food' then
      update public.foods set source = 'manual_entry',external_source = null,external_id = null
        where id = product_id and user_id = auth.uid();
    elsif payload->>'mode' = 'in_place' then
      restored := jsonb_populate_record(null::public.foods,payload->'before');
      update public.foods set name = restored.name, calories = restored.calories, protein = restored.protein,
        carbs = restored.carbs, fat = restored.fat, serving_size = restored.serving_size,
        serving_unit = restored.serving_unit, description = restored.description
        where id = product_id and user_id = auth.uid();
    elsif payload->>'mode' in ('snapshot','barcode_snapshot') then
      select * into previous from public.foods where id = previous_id and user_id = auth.uid();
      if not found or public.agent_fingerprint(to_jsonb(previous)) is distinct from payload->>'retired_version' then return null; end if;
      if payload->>'mode' = 'barcode_snapshot' then
        result := public.replace_saved_food(to_jsonb(product),
          to_jsonb(previous) || jsonb_build_object('source',payload->>'old_source'),true);
        if result->>'status' is distinct from 'saved' then raise exception 'Could not restore the barcode'; end if;
      else
        update public.foods set source = 'manual_entry' where id = product_id and user_id = auth.uid();
        if not found then raise exception 'Could not retire the listing'; end if;
        update public.foods set source = payload->>'old_source' where id = previous_id and user_id = auth.uid();
      end if;
    else
      return null;
    end if;
    if not found then raise exception 'Could not restore the food'; end if;
  end if;
  update public.agent_actions set undone_at = clock_timestamp() where id = act.id and user_id = auth.uid()
    returning undone_at into strict done;
  return done;
end $$;

revoke all on function public.agent_require_food_edit(), public.agent_fingerprint(jsonb), public.agent_replay(text,jsonb),
  public.agent_record_change(text,text,jsonb,jsonb), public.agent_new_food(jsonb), public.agent_group_version(date),
  public.agent_meal_group(date,text), public.agent_undo_meal_group(jsonb), public.agent_log_weight(timestamptz,numeric,jsonb),
  public.agent_log_food(jsonb,jsonb), public.agent_change_food_log(uuid,jsonb), public.agent_save_food(jsonb,jsonb,boolean,jsonb),
  public.recent_agent_actions(integer), public.undo_agent_entry(uuid) from public, anon, authenticated;
grant execute on function public.agent_log_weight(timestamptz,numeric,jsonb), public.agent_log_food(jsonb,jsonb),
  public.agent_change_food_log(uuid,jsonb), public.agent_save_food(jsonb,jsonb,boolean,jsonb),
  public.recent_agent_actions(integer), public.undo_agent_entry(uuid) to authenticated;
