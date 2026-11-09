begin;

create schema noticas_private;
revoke all on schema noticas_private from public, anon, authenticated;
grant usage on schema noticas_private to authenticated;

create table noticas_private.device_pairings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  request_id uuid not null,
  expires_at timestamptz not null,
  envelope text check (envelope ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{64}$')
);

alter table noticas_private.device_pairings enable row level security;
grant select, insert, update, delete on noticas_private.device_pairings to authenticated;
create policy "Manage own device pairing" on noticas_private.device_pairings
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create function public.noticas_start_pairing(id uuid) returns void
language sql security invoker set search_path = '' as $$
  insert into noticas_private.device_pairings (user_id, request_id, expires_at)
  values ((select auth.uid()), id, statement_timestamp() + interval '5 minutes')
  on conflict (user_id) do update set
    request_id = excluded.request_id, expires_at = excluded.expires_at, envelope = null;
$$;

create function public.noticas_get_pairing(id uuid) returns table (envelope text)
language sql stable security invoker set search_path = '' as $$
  select pairing.envelope from noticas_private.device_pairings pairing
  where pairing.user_id = (select auth.uid()) and pairing.request_id = id
    and pairing.expires_at > statement_timestamp();
$$;

create function public.noticas_approve_pairing(id uuid, response text) returns boolean
language sql security invoker set search_path = '' as $$
  with approved as (
    update noticas_private.device_pairings set envelope = response
    where user_id = (select auth.uid()) and request_id = id
      and expires_at > statement_timestamp() and envelope is null and response is not null
    returning 1
  )
  select exists (select 1 from approved);
$$;

create function public.noticas_finish_pairing(id uuid) returns void
language sql security invoker set search_path = '' as $$
  delete from noticas_private.device_pairings where user_id = (select auth.uid()) and request_id = id;
$$;

revoke execute on function public.noticas_start_pairing(uuid), public.noticas_get_pairing(uuid),
  public.noticas_approve_pairing(uuid, text), public.noticas_finish_pairing(uuid) from public, anon, authenticated;
grant execute on function public.noticas_start_pairing(uuid), public.noticas_get_pairing(uuid),
  public.noticas_approve_pairing(uuid, text), public.noticas_finish_pairing(uuid) to authenticated;

commit;
