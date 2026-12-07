-- Shared lists: a list passes to someone only once they have said yes.
--
-- Before, an owner who deleted a list for themself handed it to the person longest on it at once, without
-- asking them (review finding S16): the list took one of that person's 20 owned lists and their storage, and
-- the owner could pick who it went to by making everyone else a viewer. The server kept a signature it can't
-- check, so a bad one left the new owner with a list their devices refused, which they could neither read,
-- leave nor delete.
--
-- Now the owner asks one person, any of the people on the list who have accepted it and can edit. Their device
-- signs the handover when it asks, as it did for the handover itself, and the request keeps it for 7 days. The
-- person's device checks the signature against the owner it has pinned before it offers the request, and their
-- yes sends back the handover and the signature it checked. The owner changes in the same step as the yes, only
-- for that handover and signature, both, and only while the handover still matches the list: at rest, at the
-- epoch it names, with exactly the people it names. So a handover the new owner's device would refuse never goes through, and nobody owns a
-- list they did not agree to take. noticas_hand_over_list, which handed a list over on the owner's word alone,
-- is dropped.
--
-- When the list's people or key change while a request waits, the handover no longer matches. A yes given
-- meanwhile is kept; the owner's device signs the handover again, which keeps the request's deadline, and the
-- new owner's device finishes once it has checked the new signature.
--
-- The yes is held to the person's limits as they stand at the yes, with their account held while it is
-- checked, so that two lists taken at once can't pass a limit together. Invites nobody has answered go with
-- the old owner, who sent them, instead of being rewritten to name the new owner as their sender. One someone
-- has said yes to stays for the new owner's device to finish, since the handover names that person; the
-- old owner stays its sender.
--
-- The old owner is told the list was taken over, and by whom: the notice names the new owner.
begin;

create function public.noticas_list_handover_days() returns integer
language sql immutable set search_path = '' as $$ select 7 $$;
revoke all on function public.noticas_list_handover_days() from public, anon, authenticated;

-- One request for each list, from its owner to one person on it.
create table public.noticas_list_handover_requests (
  list_id uuid primary key references public.noticas_shared_lists(id) on delete cascade,
  from_owner uuid not null references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  -- The handover as the owner's device signed it, as in noticas_list_handovers.
  epoch integer not null check (epoch >= 1),
  payload text not null check (octet_length(payload) between 2 and 32768),
  signature text not null check (signature ~ '^v1\.[A-Za-z0-9_-]{86}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  declined_at timestamptz,
  -- When the person asked was told.
  told_at timestamptz
);
create index noticas_list_handover_requests_to_user on public.noticas_list_handover_requests (to_user);
create index noticas_list_handover_requests_from_owner on public.noticas_list_handover_requests (from_owner);

-- When an owner last had someone told that they were asked to take a list over. It outlives the requests, so
-- that asking, withdrawing and asking again doesn't tell the person more than once an hour.
create table public.noticas_list_handover_notice_times (
  from_owner uuid not null references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  told_at timestamptz not null,
  primary key (from_owner, to_user)
);
alter table public.noticas_list_handover_notice_times enable row level security;
revoke all on public.noticas_list_handover_notice_times from public, anon, authenticated;

alter table public.noticas_list_handover_requests enable row level security;
revoke all on public.noticas_list_handover_requests from public, anon, authenticated;
grant select on public.noticas_list_handover_requests to authenticated;
create policy "Read the handover requests this account made or was sent" on public.noticas_list_handover_requests
  for select to authenticated using (from_owner = (select auth.uid()) or to_user = (select auth.uid()));

-- The old owner is told why the list went from their board, and who took it.
alter table public.noticas_list_notices add column other_user uuid references auth.users(id) on delete set null;
alter table public.noticas_list_notices drop constraint noticas_list_notices_reason_check;
alter table public.noticas_list_notices add constraint noticas_list_notices_reason_check
  check (reason in ('removed', 'list_deleted', 'owner_deleted', 'handed_over'));

-- The people an owner can ask to take a list, the person longest on it first: those who have accepted it and
-- can edit, whose account has a key to sign with. It no longer says anything about their storage or how many
-- lists they own: those are checked at their yes.
create or replace function public.noticas_list_heir(p_list_id uuid)
returns table (user_id uuid, signing_key text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_lists l
  join public.noticas_list_members m on m.list_id = l.id
  join auth.users u on u.id = m.user_id
  where l.id = p_list_id and l.owner_id = (select auth.uid())
    and m.user_id <> l.owner_id and m.accepted_at is not null and m.role = 'editor'
    and u.raw_user_meta_data->>'noticas_signing_public_key' is not null
  order by m.accepted_at, m.user_id
$$;

-- What keeps a handover from the list's owner to someone from going through now, or null when nothing does:
-- 'rest' when the list is not at rest at the epoch named, 'heir' when that person can't be asked, 'invalid'
-- when the handover doesn't say what it must, 'people' when the people on the list are not the ones it names.
-- The caller holds the list's row.
create function public.noticas_list_handover_problem(p_list_id uuid, p_from uuid, p_to uuid, p_epoch integer, p_payload text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  saved public.noticas_shared_lists;
  heir_key text;
  handover jsonb;
begin
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id;
  if not found or saved.owner_id is distinct from p_from or saved.rotation_due or saved.epoch is distinct from p_epoch
    or not exists (
      select 1 from public.noticas_list_members m
      where m.list_id = p_list_id and m.user_id = p_from and m.role = 'owner' and m.epoch = saved.epoch
    ) then
    return 'rest';
  end if;
  select u.raw_user_meta_data->>'noticas_signing_public_key' into heir_key
  from public.noticas_list_members m join auth.users u on u.id = m.user_id
  where m.list_id = p_list_id and m.user_id = p_to and m.user_id <> p_from and m.accepted_at is not null and m.role = 'editor';
  if heir_key is null then return 'heir'; end if;

  begin
    handover := p_payload::jsonb;
  exception when others then
    return 'invalid';
  end;
  if jsonb_typeof(handover) is distinct from 'object'
    or handover->>'list' is distinct from p_list_id::text or handover->>'epoch' is distinct from saved.epoch::text
    or handover->>'from' is distinct from p_from::text or handover->>'to' is distinct from p_to::text
    or handover->>'signingKey' is distinct from heir_key
    or jsonb_typeof(handover->'members') is distinct from 'array' then
    return 'invalid';
  end if;
  -- Everyone on the list is named, and nobody is named as on it who isn't. An address still waiting for its
  -- account is named with `pending` and has no row here.
  if exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id <> p_from and not exists (
      select 1 from jsonb_array_elements(handover->'members') e where e->>'id' = m.user_id::text and e->'pending' is null
    )
  ) or exists (
    select 1 from jsonb_array_elements(handover->'members') e
    where e->'pending' is null and not exists (
      select 1 from public.noticas_list_members m
      where m.list_id = p_list_id and m.user_id <> p_from and m.user_id::text = e->>'id'
    )
  ) then
    return 'people';
  end if;
  return null;
end $$;
revoke all on function public.noticas_list_handover_problem(uuid, uuid, uuid, integer, text) from public, anon, authenticated;

-- Asks someone on a list the caller owns to take it over, with the handover the caller's device signed. Asking
-- the same person again replaces the handover and keeps the request's deadline and any yes, which is how the
-- owner's device renews a handover the list has moved on from. Asking someone else starts a new request, as
-- does asking after a request ended, except with `p_renew`, which only renews an open request: a device whose
-- clock is wrong can't start one again by renewing it. NS001: the list is not at rest, or its people are not
-- the ones named. NS003: that person can't be asked. NS005: with `p_renew`, no open request to renew.
create function public.noticas_ask_to_take_list(p_list_id uuid, p_to uuid, p_epoch integer, p_payload text, p_signature text, p_renew boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
  problem text;
  request public.noticas_list_handover_requests;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or owner <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if p_signature is null or p_signature !~ '^v1\.[A-Za-z0-9_-]{86}$' or p_payload is null or octet_length(p_payload) > 32768 then
    raise exception 'Invalid handover' using errcode = '22023';
  end if;
  problem := public.noticas_list_handover_problem(p_list_id, caller, p_to, p_epoch, p_payload);
  if problem = 'heir' then raise exception 'That person can''t take this list' using errcode = 'NS003'; end if;
  if problem = 'invalid' then raise exception 'Invalid handover' using errcode = '22023'; end if;
  if problem is not null then raise exception 'The list is not at rest' using errcode = 'NS001'; end if;

  select r.* into request from public.noticas_list_handover_requests r where r.list_id = p_list_id for update;
  if found and request.from_owner = caller and request.to_user = p_to and request.declined_at is null and request.expires_at > now() then
    update public.noticas_list_handover_requests r set epoch = p_epoch, payload = p_payload, signature = p_signature
    where r.list_id = p_list_id;
    return;
  end if;
  if coalesce(p_renew, false) then
    raise exception 'That request is no longer open' using errcode = 'NS005';
  end if;
  delete from public.noticas_list_handover_requests r where r.list_id = p_list_id;
  insert into public.noticas_list_handover_requests (list_id, from_owner, to_user, epoch, payload, signature, expires_at)
  values (p_list_id, caller, p_to, p_epoch, p_payload, p_signature, now() + make_interval(days => public.noticas_list_handover_days()));
end $$;

-- Takes back a request the caller made. With `p_ended`, only one that was declined or has run out by the
-- server's clock, which is what the owner's app takes back once it has said so: a device whose clock is ahead
-- can't end a request that is still open. Answers whether a request was taken back.
create function public.noticas_withdraw_list_handover(p_list_id uuid, p_ended boolean default false)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_list_handover_requests r
  where r.list_id = p_list_id and r.from_owner = (select auth.uid())
    and (not coalesce(p_ended, false) or r.declined_at is not null or r.expires_at <= now());
  return found;
end $$;

-- The answer of the person asked to take a list over. No ends the request. Yes needs room for the list in
-- their limits: NL001 when they own as many shared lists as an account may, NL005 when their image storage has
-- no room for the list's files. It is kept, and the list is theirs at once when `p_payload` and `p_signature`
-- are the handover's, both, which is what their device checked, and the handover still matches the list. The
-- signature alone is not enough: the owner can replace the handover while keeping the signature, and a
-- handover nobody's device checked never goes through. Answers 'declined', 'taken', or 'waiting' when the yes
-- is kept and the owner's device has to sign the handover again. NS005: no open request for the caller.
create function public.noticas_answer_list_handover(p_list_id uuid, p_accept boolean, p_signature text, p_payload text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  request public.noticas_list_handover_requests;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  select r.* into request from public.noticas_list_handover_requests r where r.list_id = p_list_id for update;
  if saved.id is null or request.list_id is null or request.to_user <> caller or request.from_owner <> saved.owner_id
    or request.declined_at is not null or request.expires_at <= now() then
    raise exception 'That request is no longer open' using errcode = 'NS005';
  end if;
  if not p_accept then
    update public.noticas_list_handover_requests r set declined_at = now() where r.list_id = p_list_id;
    return 'declined';
  end if;

  -- One at a time for each account, so that two lists taken at once, or a list taken while one is made or a
  -- picture uploaded, don't pass a limit together.
  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_lists:' || caller::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('noticas-images:' || caller::text, 0));
  if (select count(*) from public.noticas_shared_lists o where o.owner_id = caller) >= public.noticas_max_owned_shared_lists() then
    raise exception 'Shared list limit reached' using errcode = 'NL001';
  end if;
  if public.noticas_image_bytes_of(caller) + public.noticas_image_folder_bytes(p_list_id::text) > 104857600
    or public.noticas_image_files_of(caller) + public.noticas_image_folder_files(p_list_id::text) > 2000 then
    raise exception 'Image storage is full' using errcode = 'NL005';
  end if;
  update public.noticas_list_handover_requests r set accepted_at = coalesce(r.accepted_at, now()) where r.list_id = p_list_id;
  if p_signature is distinct from request.signature or p_payload is distinct from request.payload
    or public.noticas_list_handover_problem(p_list_id, request.from_owner, caller, request.epoch, request.payload) is not null then
    return 'waiting';
  end if;

  insert into public.noticas_list_handovers (list_id, epoch, from_owner, to_owner, payload, signature)
  values (p_list_id, request.epoch, request.from_owner, caller, request.payload, request.signature);
  update public.noticas_shared_lists l set owner_id = caller, rotation_due = true where l.id = p_list_id;
  delete from public.noticas_list_handover_requests r where r.list_id = p_list_id;
  -- The trigger on this marks the list for a change of key, as it does when anyone leaves.
  delete from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = request.from_owner;
  -- Invites nobody has said yes to go with the old owner; the new owner's device finishes the others.
  delete from public.noticas_list_invites i where i.list_id = p_list_id and i.accepted_by is null;
  insert into public.noticas_list_notices as n (user_id, list_id, reason, other_user)
  values (request.from_owner, p_list_id, 'handed_over', caller)
  on conflict (user_id, list_id) do update set reason = excluded.reason, other_user = excluded.other_user, created_at = now();
  return 'taken';
end $$;

-- Someone asked to take a list who goes from it, by leaving, being removed or deleting their account, ends the
-- request.
create function public.noticas_list_handover_member_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_list_handover_requests r where r.list_id = old.list_id and r.to_user = old.user_id;
  return null;
end $$;
revoke all on function public.noticas_list_handover_member_gone() from public, anon, authenticated;
create trigger noticas_list_handover_member_gone
  after delete on public.noticas_list_members
  for each row execute function public.noticas_list_handover_member_gone();

-- Someone whose role changes to view-only can't be asked any more, and their request ends too.
create function public.noticas_list_handover_member_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role <> 'editor' then
    delete from public.noticas_list_handover_requests r where r.list_id = new.list_id and r.to_user = new.user_id;
  end if;
  return null;
end $$;
revoke all on function public.noticas_list_handover_member_changed() from public, anon, authenticated;
create trigger noticas_list_handover_member_changed
  after update of role on public.noticas_list_members
  for each row when (old.role is distinct from new.role)
  execute function public.noticas_list_handover_member_changed();

drop function public.noticas_hand_over_list(uuid, uuid, integer, text, text);

-- As in the handover_notices migration, with `asked`: from a list's owner, for the person they asked to take it
-- over, within an hour of asking, once per request, and once an hour between the two, counted in
-- noticas_list_handover_notice_times so that withdrawing a request doesn't reset it.
create or replace function public.noticas_claim_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
returns table (recipient_id uuid, recipient_email text, other_email text)
language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  other text;
  first_this_hour boolean;
begin
  if p_caller is null or p_list_id is null then return; end if;
  select u.email::text into other from auth.users u where u.id = p_caller and u.email_confirmed_at is not null;
  if other is null then return; end if;

  if p_kind = 'accepted' then
    select i.invited_by into recipient
    from public.noticas_list_invites i
    join public.noticas_shared_lists l on l.id = i.list_id and l.owner_id = i.invited_by
    where i.list_id = p_list_id and i.accepted_by = p_caller and i.expires_at > now() and i.owner_told_at is null
    for update of i;
    if not found then return; end if;
    first_this_hour := not exists (
      select 1 from public.noticas_list_invites i
      where i.invited_by = recipient and i.accepted_by = p_caller and i.owner_told_at > now() - interval '1 hour'
    );
    update public.noticas_list_invites i set owner_told_at = now()
    where i.list_id = p_list_id and i.accepted_by = p_caller;
  elsif p_kind = 'ready' then
    if p_user_id is null or not exists (
      select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = p_caller
    ) then
      return;
    end if;
    -- Only someone whose yes came before the grant: their row is accepted from the moment it is made.
    perform 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = p_user_id and m.role <> 'owner' and m.ready_told_at is null
      and m.accepted_at > now() - interval '1 hour'
    for update;
    if not found then return; end if;
    recipient := p_user_id;
    first_this_hour := not exists (
      select 1 from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id and l.owner_id = p_caller
      where m.user_id = p_user_id and m.ready_told_at > now() - interval '1 hour'
    );
    update public.noticas_list_members m set ready_told_at = now()
    where m.list_id = p_list_id and m.user_id = p_user_id;
  elsif p_kind = 'owned' then
    -- Only for a handover the caller made in the last hour, to the person it names, while they own the list.
    if p_user_id is null then return; end if;
    perform 1 from public.noticas_list_handovers h
    join public.noticas_shared_lists l on l.id = h.list_id and l.owner_id = h.to_owner
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at is null
      and h.created_at > now() - interval '1 hour'
    for update of h;
    if not found then return; end if;
    recipient := p_user_id;
    first_this_hour := not exists (
      select 1 from public.noticas_list_handovers h
      where h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at > now() - interval '1 hour'
    );
    update public.noticas_list_handovers h set told_at = now()
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at is null;
  elsif p_kind = 'asked' then
    -- Only for an open request the caller made in the last hour, to the person it names, while they own the list.
    if p_user_id is null then return; end if;
    perform 1 from public.noticas_list_handover_requests r
    join public.noticas_shared_lists l on l.id = r.list_id and l.owner_id = r.from_owner
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id and r.told_at is null
      and r.declined_at is null and r.created_at > now() - interval '1 hour'
    for update of r;
    if not found then return; end if;
    recipient := p_user_id;
    perform pg_advisory_xact_lock(hashtextextended('noticas-handover-notice:' || p_caller::text || ':' || p_user_id::text, 0));
    first_this_hour := not exists (
      select 1 from public.noticas_list_handover_notice_times t
      where t.from_owner = p_caller and t.to_user = p_user_id and t.told_at > now() - interval '1 hour'
    );
    update public.noticas_list_handover_requests r set told_at = now()
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id and r.told_at is null;
    if first_this_hour then
      insert into public.noticas_list_handover_notice_times as t (from_owner, to_user, told_at)
      values (p_caller, p_user_id, now())
      on conflict (from_owner, to_user) do update set told_at = excluded.told_at;
    end if;
  else
    return;
  end if;

  if not first_this_hour then return; end if;
  return query
    select u.id, u.email::text, other from auth.users u
    where u.id = recipient and u.email_confirmed_at is not null;
end $$;

create or replace function public.noticas_release_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'accepted' then
    update public.noticas_list_invites i set owner_told_at = null
    where i.list_id = p_list_id and i.accepted_by = p_caller;
  elsif p_kind = 'ready' then
    update public.noticas_list_members m set ready_told_at = null
    where m.list_id = p_list_id and m.user_id = p_user_id
      and exists (select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = p_caller);
  elsif p_kind = 'owned' then
    update public.noticas_list_handovers h set told_at = null
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id
      and h.created_at > now() - interval '1 hour';
  elsif p_kind = 'asked' then
    update public.noticas_list_handover_requests r set told_at = null
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id
      and r.created_at > now() - interval '1 hour';
    delete from public.noticas_list_handover_notice_times t
    where t.from_owner = p_caller and t.to_user = p_user_id and t.told_at > now() - interval '1 hour';
  end if;
end $$;

revoke all on function public.noticas_ask_to_take_list(uuid, uuid, integer, text, text, boolean) from public, anon;
revoke all on function public.noticas_withdraw_list_handover(uuid, boolean) from public, anon;
revoke all on function public.noticas_answer_list_handover(uuid, boolean, text, text) from public, anon;
grant execute on function public.noticas_ask_to_take_list(uuid, uuid, integer, text, text, boolean) to authenticated;
grant execute on function public.noticas_withdraw_list_handover(uuid, boolean) to authenticated;
grant execute on function public.noticas_answer_list_handover(uuid, boolean, text, text) to authenticated;

commit;
