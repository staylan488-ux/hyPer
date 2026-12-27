-- Keep the existing food id (and its exact nutrition) on past entries. Move
-- only the listing and any scannable barcode. Undo can restore the earlier
-- listing, but must not rewrite either version's nutrients.
create or replace function public.replace_saved_food(
  p_previous jsonb, p_replacement jsonb, p_restore boolean default false
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  expected public.foods := jsonb_populate_record(null::public.foods, p_previous);
  requested public.foods := jsonb_populate_record(null::public.foods, p_replacement);
  prior public.foods;
  saved public.foods;
  barcode_source text;
  barcode_id text;
  changed constant jsonb := '{"status":"changed"}';
begin
  if owner_id is null or expected.user_id is distinct from owner_id
    or requested.user_id is distinct from owner_id or expected.id is null
    or requested.id is null or expected.id = requested.id or p_restore is null then
    return changed;
  end if;

  -- Lock existing versions in the same order for Edit and Undo. After a
  -- wait, the following reads see the other writer's committed result.
  perform 1 from public.foods where id in (expected.id, requested.id) and user_id = owner_id order by id for update;
  select * into prior from public.foods where id = expected.id and user_id = owner_id;
  if not found then return changed; end if;
  select * into saved from public.foods where id = requested.id and user_id = owner_id for update;
  if prior.source = 'manual_entry' then
    if saved.id is not null and saved.source = requested.source and
       (p_restore or saved.source = 'saved_meal') then
      return jsonb_build_object('status', 'replayed', 'food', to_jsonb(saved));
    end if;
    return changed;
  end if;
  if prior.source in ('usda','open_food_facts','fatsecret') or
     (prior.source, prior.external_source, prior.external_id) is distinct from
     (expected.source, expected.external_source, expected.external_id) then
    return changed;
  end if;
  if prior.external_source in ('barcode','open_food_facts') and coalesce(prior.external_id, '') <> '' then
    barcode_source := prior.external_source;
    barcode_id := prior.external_id;
  end if;
  if p_restore then
    if saved.id is null or saved.source is distinct from 'manual_entry'
      or saved.external_id is not null or saved.external_source is not null
      or requested.source is null or requested.source not in ('saved_meal','custom','photo','cronometer')
      or prior.source is distinct from 'saved_meal' or barcode_id is null then
      return changed;
    end if;
  elsif saved.id is not null or requested.source is distinct from 'saved_meal'
    or (prior.name,prior.calories,prior.protein,prior.carbs,prior.fat,prior.serving_size,prior.serving_unit,prior.description)
       is distinct from
       (expected.name,expected.calories,expected.protein,expected.carbs,expected.fat,expected.serving_size,expected.serving_unit,expected.description) then
    return changed;
  end if;

  update public.foods set source = 'manual_entry',
    external_source = case when barcode_id is null then prior.external_source end,
    external_id = case when barcode_id is null then prior.external_id end
    where id = prior.id and user_id = owner_id;
  if not found then return changed; end if;
  if p_restore then
    update public.foods set source = requested.source, external_source = barcode_source, external_id = barcode_id
      where id = requested.id and user_id = owner_id returning * into saved;
    if not found then raise exception 'Could not restore saved food'; end if;
  else
    insert into public.foods (id,user_id,name,calories,protein,carbs,fat,serving_size,serving_unit,description,
                              source,external_source,external_id)
      values (requested.id,owner_id,requested.name,requested.calories,requested.protein,requested.carbs,requested.fat,
              requested.serving_size,requested.serving_unit,requested.description,'saved_meal',barcode_source,barcode_id)
      returning * into saved;
  end if;
  return jsonb_build_object('status', 'saved', 'food', to_jsonb(saved));
end;
$$;
revoke all on function public.replace_saved_food(jsonb,jsonb,boolean) from public, anon;
grant execute on function public.replace_saved_food(jsonb,jsonb,boolean) to authenticated;
