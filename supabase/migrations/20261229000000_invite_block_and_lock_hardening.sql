-- Security & reliability hardening for invite blocks and member addition:
-- 1. Return sanitized noticas_account_name() from noticas_blocked_invite_senders().
-- 2. Enforce noticas_invite_blocks inside noticas_add_list_member() and noticas_add_category_member()
--    (closing handover bypass and block/add race windows) and normalize u.email consistently.
-- 3. Lock parent shared_lists / shared_categories rows in ID order before deleting member rows
--    in noticas_block_invite_sender() to avoid lock-order deadlocks with key rotation.
begin;

-- 1. Sanitize blocked sender display names using noticas_account_name()
create or replace function public.noticas_blocked_invite_senders()
returns table (user_id uuid, email text, name text, blocked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select b.blocked_id, coalesce(u.email, ''), coalesce(public.noticas_account_name(b.blocked_id), ''), b.created_at
  from public.noticas_invite_blocks b
  join auth.users u on u.id = b.blocked_id
  where b.blocker_id = (select auth.uid())
  order by b.created_at desc, b.blocked_id
$$;

-- 2. Enforce invite blocks and normalized email matching when adding a list or category member
create or replace function public.noticas_add_list_member(
  p_list_id uuid, p_user_id uuid, p_epoch integer, p_role text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  invite public.noticas_list_invites;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  -- Holding the row keeps a change of key from landing between the epoch check and the new grant.
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if p_epoch is distinct from saved.epoch then
    raise exception 'Wrong list key epoch' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    where b.blocker_id = p_user_id and b.blocked_id = caller
  ) then
    raise exception 'Invite blocked by recipient' using errcode = 'NL009';
  end if;
  -- A second call, after a response that never arrived, finds the member already there.
  if exists (select 1 from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = p_user_id) then
    return;
  end if;
  -- Without an invite nobody is added, so the limits on invites hold here too.
  select i.* into invite from public.noticas_list_invites i
  where i.list_id = p_list_id and i.expires_at > now()
    and (i.accepted_by = p_user_id or (i.accepted_by is null and i.email = (
      select lower(btrim(u.email)) from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null
    )))
  order by (i.accepted_by is not null) desc limit 1
  for update;
  if not found or invite.role is distinct from p_role then
    raise exception 'No open invite for that account' using errcode = '22023';
  end if;
  insert into public.noticas_list_members (list_id, user_id, epoch, role, wrapped_key, signature, accepted_at, expires_at)
  values (p_list_id, p_user_id, saved.epoch, invite.role, p_wrapped_key, p_signature,
    case when invite.accepted_by = p_user_id then now() end,
    case when invite.accepted_by is distinct from p_user_id then invite.expires_at end);
  delete from public.noticas_list_invites i where i.list_id = invite.list_id and i.email = invite.email;
end $$;

create or replace function public.noticas_add_category_member(
  p_category_id uuid, p_user_id uuid, p_epoch integer, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_categories;
  invite public.noticas_category_invites;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.* into saved from public.noticas_shared_categories c where c.id = p_category_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  if p_epoch is distinct from saved.epoch then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    where b.blocker_id = p_user_id and b.blocked_id = caller
  ) then
    raise exception 'Invite blocked by recipient' using errcode = 'NL009';
  end if;
  if exists (select 1 from public.noticas_category_members m where m.category_id = p_category_id and m.user_id = p_user_id) then
    return;
  end if;
  select i.* into invite from public.noticas_category_invites i
  where i.category_id = p_category_id and i.expires_at > now()
    and (i.accepted_by = p_user_id or (i.accepted_by is null and i.email = (
      select lower(btrim(u.email)) from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null
    )))
  order by (i.accepted_by is not null) desc limit 1
  for update;
  if not found then
    raise exception 'No open invite for that account' using errcode = '22023';
  end if;
  insert into public.noticas_category_members (category_id, user_id, epoch, role, wrapped_key, signature, accepted_at, expires_at)
  values (p_category_id, p_user_id, saved.epoch, 'editor', p_wrapped_key, p_signature,
    case when invite.accepted_by = p_user_id then now() end,
    case when invite.accepted_by is distinct from p_user_id then invite.expires_at end);
  delete from public.noticas_category_invites i where i.category_id = invite.category_id and i.email = invite.email;
end $$;

-- 3. Lock parent shared_lists / shared_categories in ID order before deleting pending member rows
create or replace function public.noticas_block_invite_sender(p_sender_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  caller_email text;
  has_relationship boolean;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_sender_id is null or p_sender_id = caller then
    raise exception 'Invalid sender' using errcode = '22023';
  end if;

  select lower(btrim(u.email)) into caller_email
  from auth.users u where u.id = caller and u.email_confirmed_at is not null;

  select (
    exists (
      select 1 from public.noticas_invite_blocks b
      where b.blocker_id = caller and b.blocked_id = p_sender_id
    )
    or exists (
      select 1 from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id
      where m.user_id = caller and l.owner_id = p_sender_id
    )
    or exists (
      select 1 from public.noticas_list_invites i
      where i.invited_by = p_sender_id
        and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email))
    )
    or exists (
      select 1 from public.noticas_category_members m
      join public.noticas_shared_categories c on c.id = m.category_id
      where m.user_id = caller and c.owner_id = p_sender_id
    )
    or exists (
      select 1 from public.noticas_category_invites i
      where i.invited_by = p_sender_id
        and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email))
    )
    or exists (
      select 1 from public.noticas_list_notices n
      where n.user_id = caller and n.other_user = p_sender_id
    )
  ) into has_relationship;

  if not coalesce(has_relationship, false) then
    raise exception 'Invalid sender' using errcode = '22023';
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

  -- Lock parent lists and categories in deterministic ID order before deleting member rows,
  -- matching key-rotation and expiry-cleanup RPCs so AFTER DELETE triggers cannot deadlock.
  perform 1 from public.noticas_shared_lists l
  where l.owner_id = p_sender_id
    and exists (
      select 1 from public.noticas_list_members m
      where m.list_id = l.id and m.user_id = caller and m.accepted_at is null
    )
  order by l.id
  for update;

  delete from public.noticas_list_members m
  using public.noticas_shared_lists l
  where m.list_id = l.id and l.owner_id = p_sender_id
    and m.user_id = caller and m.accepted_at is null;

  delete from public.noticas_list_invites i
  where i.invited_by = p_sender_id
    and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email));

  perform 1 from public.noticas_shared_categories c
  where c.owner_id = p_sender_id
    and exists (
      select 1 from public.noticas_category_members m
      where m.category_id = c.id and m.user_id = caller and m.accepted_at is null
    )
  order by c.id
  for update;

  delete from public.noticas_category_members m
  using public.noticas_shared_categories c
  where m.category_id = c.id and c.owner_id = p_sender_id
    and m.user_id = caller and m.accepted_at is null;

  delete from public.noticas_category_invites i
  where i.invited_by = p_sender_id
    and (i.accepted_by = caller or (caller_email is not null and i.email = caller_email));
end $$;

commit;
