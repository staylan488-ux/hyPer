-- One outstanding attempt per account. Only the app gets app_proof at start.
-- Only the browser returning from WHOOP gets the independently generated receipt.
-- Neither an expired attempt nor an abandoned callback grants access to workouts.
create table public.whoop_link_requests (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  nonce uuid not null,
  app_proof uuid not null,
  expires_at timestamptz not null,
  receipt uuid,
  authorization_code text check (char_length(authorization_code) between 1 and 2048),
  claimed boolean not null default false,
  check ((receipt is null) = (authorization_code is null))
);
alter table public.whoop_link_requests enable row level security;
revoke all on public.whoop_link_requests from public, anon, authenticated;
grant select, insert, update, delete on public.whoop_link_requests to service_role;

-- Claim once before exchanging the authorization code. A failed exchange
-- requires a fresh start. The app can never read the stored code.
create function public.claim_whoop_link(p_user uuid, p_proof uuid, p_receipt uuid)
returns text language sql set search_path = '' as $$
  update public.whoop_link_requests set claimed = true
  where user_id = p_user and app_proof = p_proof and receipt = p_receipt
    and not claimed and expires_at > now()
    and exists (select 1 from public.approved_users where user_id = p_user and early_access)
  returning authorization_code;
$$;

-- A disconnect, a new attempt, loss of access or expiry during exchange
-- cancels the old claim. Save both halves of the connection together.
create function public.finish_whoop_link(
  p_user uuid, p_receipt uuid, p_access text, p_refresh text,
  p_expires timestamptz, p_whoop_user text, p_scopes text
) returns boolean language plpgsql set search_path = '' as $$
begin
  delete from public.whoop_link_requests
  where user_id = p_user and receipt = p_receipt and claimed and expires_at > now()
    and exists (select 1 from public.approved_users where user_id = p_user and early_access);
  if not found then return false; end if;

  insert into public.whoop_tokens (user_id, access_token, refresh_token, expires_at)
  values (p_user, p_access, p_refresh, p_expires)
  on conflict (user_id) do update set access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, updated_at = now();

  insert into public.whoop_connections (user_id, whoop_user_id, scopes)
  values (p_user, p_whoop_user, p_scopes)
  on conflict (user_id) do update set whoop_user_id = excluded.whoop_user_id,
    scopes = excluded.scopes, connected_at = now(), updated_at = now();
  return true;
end;
$$;

revoke all on function public.claim_whoop_link(uuid,uuid,uuid),
  public.finish_whoop_link(uuid,uuid,text,text,timestamptz,text,text) from public, anon, authenticated;
grant execute on function public.claim_whoop_link(uuid,uuid,uuid),
  public.finish_whoop_link(uuid,uuid,text,text,timestamptz,text,text) to service_role;
