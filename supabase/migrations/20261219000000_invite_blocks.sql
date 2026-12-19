-- Invite sender blocklist: lets a recipient block a sender from sending further list or category invites,
-- immediately sweeps any pending invites from that sender, and lets the recipient view and unblock people
-- from Account settings.
--
-- Error codes: NL009 when the invited account has blocked the sender; NL010 when the blocklist is full.
begin;

create function public.noticas_max_invite_blocks() returns integer
language sql immutable set search_path = '' as $$ select 500 $$;
revoke all on function public.noticas_max_invite_blocks() from public, anon, authenticated;

create table public.noticas_invite_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create index noticas_invite_blocks_blocked_idx on public.noticas_invite_blocks (blocked_id);

alter table public.noticas_invite_blocks enable row level security;

create policy "Read own invite blocks" on public.noticas_invite_blocks
  for select to authenticated
  using (blocker_id = (select auth.uid()));

create policy "Delete own invite blocks" on public.noticas_invite_blocks
  for delete to authenticated
  using (blocker_id = (select auth.uid()));

-- Blocks a sender from inviting the caller to lists or categories, and removes any open invites from them.
create function public.noticas_block_invite_sender(p_sender_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  caller_email text;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_sender_id is null or p_sender_id = caller then
    raise exception 'Invalid sender' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_sender_id) then
    raise exception 'Unknown sender' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('noticas_invite_blocks:' || caller::text, 0));
  if not exists (
    select 1 from public.noticas_invite_blocks b
    where b.blocker_id = caller and b.blocked_id = p_sender_id
  ) then
    if (select count(*) from public.noticas_invite_blocks b where b.blocker_id = caller)
      >= public.noticas_max_invite_blocks() then
      raise exception 'Block limit reached' using errcode = 'NL010';
    end if;
    insert into public.noticas_invite_blocks (blocker_id, blocked_id)
    values (caller, p_sender_id)
    on conflict do nothing;
  end if;

  select lower(btrim(u.email)) into caller_email
  from auth.users u where u.id = caller and u.email_confirmed_at is not null;

  -- Sweep any pending list or category invites from the blocked sender so they vanish at once.
  delete from public.noticas_list_members m
  using public.noticas_shared_lists l
  where m.list_id = l.id and l.owner_id = p_sender_id
    and m.user_id = caller and m.accepted_at is null;

  delete from public.noticas_list_invites i
  where i.invited_by = p_sender_id
    and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email));

  delete from public.noticas_category_members m
  using public.noticas_shared_categories c
  where m.category_id = c.id and c.owner_id = p_sender_id
    and m.user_id = caller and m.accepted_at is null;

  delete from public.noticas_category_invites i
  where i.invited_by = p_sender_id
    and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email));
end $$;

create function public.noticas_unblock_invite_sender(p_sender_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_sender_id is null then return; end if;
  delete from public.noticas_invite_blocks b
  where b.blocker_id = caller and b.blocked_id = p_sender_id;
end $$;

create function public.noticas_blocked_invite_senders()
returns table (user_id uuid, email text, name text, blocked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select b.blocked_id, coalesce(u.email, ''), coalesce(u.raw_user_meta_data->>'noticas_name', ''), b.created_at
  from public.noticas_invite_blocks b
  join auth.users u on u.id = b.blocked_id
  where b.blocker_id = (select auth.uid())
  order by b.created_at desc, b.blocked_id
$$;

-- Refuse new list invites when the recipient has blocked the sender.
create or replace function public.noticas_invite_to_list(p_list_id uuid, p_email text, p_role text)
returns table (user_id uuid, public_key text) language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  address text := lower(btrim(p_email));
  saved public.noticas_shared_lists;
  accepted uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if address is null or octet_length(address) > 320 or address !~ '^[^@[:space:]]+@[^@[:space:]]+$'
    or p_role is null or p_role not in ('editor', 'viewer') then
    raise exception 'Invalid invite' using errcode = '22023';
  end if;
  -- Holding the row keeps two invites from passing the limit on people together.
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.noticas_list_members m join auth.users u on u.id = m.user_id
    where m.list_id = p_list_id and u.email = address
  ) then
    raise exception 'Already on this list' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    join auth.users u on u.id = b.blocker_id
    where b.blocked_id = caller and u.email = address and u.email_confirmed_at is not null
  ) then
    raise exception 'Blocked by recipient' using errcode = 'NL009';
  end if;

  if not exists (
    select 1 from public.noticas_list_invites i
    where i.list_id = p_list_id and i.email = address and i.expires_at > now()
  ) then
    perform pg_advisory_xact_lock(hashtextextended('noticas_list_invites:' || caller::text, 0));
    if (
      select count(*) from public.noticas_list_invite_tally t
      where t.user_id = caller and t.created_at > now() - interval '24 hours'
    ) >= public.noticas_max_daily_list_invites() then
      raise exception 'Invite limit reached' using errcode = 'NL003';
    end if;
    if (select count(*) from public.noticas_list_members m where m.list_id = p_list_id)
      + (select count(*) from public.noticas_list_invites i where i.list_id = p_list_id and i.expires_at > now())
      >= public.noticas_max_list_people() then
      raise exception 'List is full' using errcode = 'NL002';
    end if;
    -- An expired invite to the same address gives way to the new one.
    insert into public.noticas_list_invites as i (list_id, email, role, invited_by, expires_at)
    values (p_list_id, address, p_role, caller, now() + interval '30 days')
    on conflict (list_id, email) do update
      set role = excluded.role, invited_by = excluded.invited_by, accepted_by = null,
        created_at = now(), expires_at = excluded.expires_at;
    insert into public.noticas_list_invite_tally (user_id) values (caller);
  else
    update public.noticas_list_invites i set role = p_role
    where i.list_id = p_list_id and i.email = address and i.role <> p_role;
  end if;

  -- Someone who already said yes to the invite is the account behind it, also once they have changed their address.
  select i.accepted_by into accepted from public.noticas_list_invites i
  where i.list_id = p_list_id and i.email = address and i.expires_at > now();

  if accepted is not null and exists (
    select 1 from public.noticas_invite_blocks b
    where b.blocker_id = accepted and b.blocked_id = caller
  ) then
    raise exception 'Blocked by recipient' using errcode = 'NL009';
  end if;

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from auth.users u
    where u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      and (u.id = accepted or (accepted is null and u.email = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

-- Refuse new category invites when the recipient has blocked the sender.
create or replace function public.noticas_invite_to_category(p_category_id uuid, p_email text)
returns table (user_id uuid, public_key text) language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  address text := lower(btrim(p_email));
  saved public.noticas_shared_categories;
  accepted uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if address is null or octet_length(address) > 320 or address !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'Invalid invite' using errcode = '22023';
  end if;
  select c.* into saved from public.noticas_shared_categories c where c.id = p_category_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.noticas_category_members m join auth.users u on u.id = m.user_id
    where m.category_id = p_category_id and u.email = address
  ) then
    raise exception 'Already in this category' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    join auth.users u on u.id = b.blocker_id
    where b.blocked_id = caller and u.email = address and u.email_confirmed_at is not null
  ) then
    raise exception 'Blocked by recipient' using errcode = 'NL009';
  end if;

  if not exists (
    select 1 from public.noticas_category_invites i
    where i.category_id = p_category_id and i.email = address and i.expires_at > now()
  ) then
    perform pg_advisory_xact_lock(hashtextextended('noticas_list_invites:' || caller::text, 0));
    if (
      select count(*) from public.noticas_list_invite_tally t
      where t.user_id = caller and t.created_at > now() - interval '24 hours'
    ) >= public.noticas_max_daily_list_invites() then
      raise exception 'Invite limit reached' using errcode = 'NL003';
    end if;
    if (select count(*) from public.noticas_category_members m where m.category_id = p_category_id)
      + (select count(*) from public.noticas_category_invites i where i.category_id = p_category_id and i.expires_at > now())
      >= public.noticas_max_category_people() then
      raise exception 'Category is full' using errcode = 'NL002';
    end if;
    insert into public.noticas_category_invites as i (category_id, email, invited_by, expires_at)
    values (p_category_id, address, caller, now() + interval '30 days')
    on conflict (category_id, email) do update
      set invited_by = excluded.invited_by, accepted_by = null, created_at = now(), expires_at = excluded.expires_at;
    insert into public.noticas_list_invite_tally (user_id) values (caller);
  end if;

  select i.accepted_by into accepted from public.noticas_category_invites i
  where i.category_id = p_category_id and i.email = address and i.expires_at > now();

  if accepted is not null and exists (
    select 1 from public.noticas_invite_blocks b
    where b.blocker_id = accepted and b.blocked_id = caller
  ) then
    raise exception 'Blocked by recipient' using errcode = 'NL009';
  end if;

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from auth.users u
    where u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      and (u.id = accepted or (accepted is null and u.email = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

revoke all on function public.noticas_block_invite_sender(uuid) from public, anon;
revoke all on function public.noticas_unblock_invite_sender(uuid) from public, anon;
revoke all on function public.noticas_blocked_invite_senders() from public, anon;
grant execute on function public.noticas_block_invite_sender(uuid) to authenticated;
grant execute on function public.noticas_unblock_invite_sender(uuid) to authenticated;
grant execute on function public.noticas_blocked_invite_senders() to authenticated;

commit;
