-- Existing pairs keep their credentials. A new connection gets a new identity,
-- even when reconnecting the same WHOOP account in the same transaction.
alter table public.whoop_tokens
  add column connection_id uuid not null default gen_random_uuid(),
  add column confirmation_hash bytea;

-- One outstanding attempt per account. Only the app gets app_proof at start.
-- Only the browser returning from WHOOP gets the independently generated receipt.
create table public.whoop_link_requests (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  nonce uuid not null,
  app_proof uuid not null,
  expires_at timestamptz not null,
  receipt uuid,
  authorization_code text check (char_length(authorization_code) between 1 and 2048),
  claimed boolean not null default false,
  check ((receipt is not null) = (authorization_code is not null or claimed)),
  check (not claimed or authorization_code is null)
);
create index whoop_link_expiry on public.whoop_link_requests(expires_at);
alter table public.whoop_link_requests enable row level security;
revoke all on public.whoop_link_requests from public, anon, authenticated;
grant select, insert, update, delete on public.whoop_link_requests to service_role;

-- Expiry is enforced even with no traffic. The next start or sync also clears
-- abandoned attempts across accounts, including accounts that never return.
create function public.clear_expired_whoop_links()
returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.whoop_link_requests where expires_at <= now();
  return null;
end $$;
create trigger clear_expired_whoop_links before insert on public.whoop_link_requests
  for each statement execute function public.clear_expired_whoop_links();

-- Remove the code when it is claimed. A failed exchange requires a fresh start.
create function public.claim_whoop_link(p_user uuid, p_proof uuid, p_receipt uuid)
returns text language plpgsql set search_path = '' as $$
declare code text;
begin
  delete from public.whoop_link_requests where user_id = p_user and expires_at <= now();
  select authorization_code into code from public.whoop_link_requests
  where user_id = p_user and app_proof = p_proof and receipt = p_receipt
    and not claimed and expires_at > now()
    and exists (select 1 from public.approved_users where user_id = p_user and early_access)
  for update;
  if not found then return null; end if;
  update public.whoop_link_requests set claimed = true, authorization_code = null where user_id = p_user;
  return code;
end $$;

-- Disconnect and finish take locks in the same order. A new attempt, loss of
-- access or expiry during exchange cancels the old claim.
create function public.finish_whoop_link(
  p_user uuid, p_receipt uuid, p_access text, p_refresh text,
  p_expires timestamptz, p_whoop_user text, p_scopes text
) returns boolean language plpgsql set search_path = '' as $$
declare proof uuid;
begin
  delete from public.whoop_link_requests
  where user_id = p_user and receipt = p_receipt and claimed and expires_at > now()
    and exists (select 1 from public.approved_users where user_id = p_user and early_access)
  returning app_proof into proof;
  if not found then return false; end if;

  insert into public.whoop_tokens (user_id, access_token, refresh_token, expires_at, confirmation_hash)
  values (p_user, p_access, p_refresh, p_expires, sha256(uuid_send(proof) || uuid_send(p_receipt)))
  on conflict (user_id) do update set access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, updated_at = now(),
    connection_id = excluded.connection_id, confirmation_hash = excluded.confirmation_hash;

  insert into public.whoop_connections (user_id, whoop_user_id, scopes)
  values (p_user, p_whoop_user, p_scopes)
  on conflict (user_id) do update set whoop_user_id = excluded.whoop_user_id,
    scopes = excluded.scopes, connected_at = now(), updated_at = now(),
    last_synced_at = null, last_sync_status = null;
  return true;
end $$;

-- Read-only outcome for this exact confirmation, never another code exchange.
create function public.whoop_link_status(p_user uuid, p_proof uuid, p_receipt uuid)
returns text language plpgsql set search_path = '' as $$
begin
  delete from public.whoop_link_requests where user_id = p_user and expires_at <= now();
  return (select case
    when exists (select 1 from public.whoop_tokens t join public.whoop_connections using (user_id)
      where user_id = p_user and t.confirmation_hash = sha256(uuid_send(p_proof) || uuid_send(p_receipt)))
      then 'connected'
    -- A read can overtake the original confirmation before it claims the
    -- approval. A matching, live receipt is still pending on either side.
    when exists (select 1 from public.whoop_link_requests where user_id = p_user and app_proof = p_proof
      and receipt = p_receipt and expires_at > now()) then 'pending'
    else 'invalid' end);
end $$;

-- Revoke remotely only after removing local access in one transaction.
create function public.disconnect_whoop(p_user uuid)
returns text language plpgsql set search_path = '' as $$
declare previous text;
begin
  delete from public.whoop_link_requests where user_id = p_user;
  delete from public.whoop_tokens where user_id = p_user returning access_token into previous;
  delete from public.whoop_connections where user_id = p_user;
  return previous;
end $$;

create function public.whoop_sync_tokens(p_user uuid)
returns table(connection_id uuid, access_token text, refresh_token text, expires_at timestamptz)
language plpgsql set search_path = '' as $$
begin
  delete from public.whoop_link_requests where whoop_link_requests.expires_at <= now();
  return query select t.connection_id, t.access_token, t.refresh_token, t.expires_at
    from public.whoop_tokens t join public.whoop_connections using (user_id) where user_id = p_user;
end $$;

-- A refresh may only replace the pair it actually used. In particular there
-- is no INSERT path and the previous refresh token never goes in a URL.
create function public.rotate_whoop_tokens(p_user uuid, p_connection uuid, p_previous text,
  p_access text, p_refresh text, p_expires timestamptz)
returns boolean language plpgsql set search_path = '' as $$
begin
  update public.whoop_tokens set access_token = p_access, refresh_token = p_refresh,
    expires_at = p_expires, updated_at = now()
  where user_id = p_user and connection_id = p_connection and refresh_token = p_previous
    and exists (select 1 from public.whoop_connections where user_id = p_user);
  return found;
end $$;

-- Discard a page that arrived after the link changed. Lock the pair before
-- stamping metadata so the old sync cannot mark a replacement as up to date.
create function public.finish_whoop_page(p_user uuid, p_connection uuid, p_last boolean)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from public.whoop_tokens where user_id = p_user and connection_id = p_connection for share;
  if not found then return false; end if;
  if not p_last then return exists(select 1 from public.whoop_connections where user_id = p_user); end if;
  update public.whoop_connections set last_synced_at = now(), last_sync_status = 'ok', updated_at = now()
    where user_id = p_user;
  return found;
end $$;

revoke all on function public.clear_expired_whoop_links(),
  public.claim_whoop_link(uuid,uuid,uuid), public.finish_whoop_link(uuid,uuid,text,text,timestamptz,text,text),
  public.whoop_link_status(uuid,uuid,uuid), public.disconnect_whoop(uuid), public.whoop_sync_tokens(uuid),
  public.rotate_whoop_tokens(uuid,uuid,text,text,text,timestamptz), public.finish_whoop_page(uuid,uuid,boolean)
  from public, anon, authenticated;
grant execute on function public.claim_whoop_link(uuid,uuid,uuid), public.finish_whoop_link(uuid,uuid,text,text,timestamptz,text,text),
  public.whoop_link_status(uuid,uuid,uuid), public.disconnect_whoop(uuid), public.whoop_sync_tokens(uuid),
  public.rotate_whoop_tokens(uuid,uuid,text,text,text,timestamptz), public.finish_whoop_page(uuid,uuid,boolean)
  to service_role;
