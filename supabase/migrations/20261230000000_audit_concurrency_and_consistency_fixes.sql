-- Forward-only audit hardening migration (manual production deployment after backup per README):
--
-- 1. Restore public.noticas_max_category_people() in noticas_invite_to_category():
--    20261229010000_hardening_followup.sql accidentally checked noticas_max_list_people() instead of
--    noticas_max_category_people(). Both currently return 10, so no live limit changes today, but
--    diverging the two limits later would enforce the wrong cap on category invites.
--
-- 2. Close the concurrent block-vs-add TOCTOU race in noticas_add_list_member() and
--    noticas_add_category_member():
--    Under READ COMMITTED, if recipient B calls noticas_block_invite_sender(A) while owner A calls
--    noticas_add_list_member(L, B, ...) or noticas_add_category_member(C, B, ...):
--      a) B acquires exclusive advisory lock 'noticas_invite_blocks:<B>', inserts (B, A) (uncommitted),
--         and sweeps pending member rows (none exist yet for L/C).
--      b) A locks L/C FOR UPDATE, checks noticas_invite_blocks (uncommitted row not visible), inserts
--         the pending member row, deletes the invite row, and commits.
--      c) B deletes 0 rows from invites and commits, leaving an active pending grant from a blocked sender.
--    Fix: Acquire pg_advisory_xact_lock_shared('noticas_invite_blocks:' || p_user_id) BEFORE locking
--    noticas_shared_lists / noticas_shared_categories. This matches noticas_block_invite_sender()'s
--    lock order (advisory lock -> shared_lists -> shared_categories), avoiding deadlocks while allowing
--    concurrent adds for the same recipient and strictly serializing adds against blocks.
--
-- 3. Normalize auth.users.email with lower(btrim(u.email::text)) in noticas_own_email(),
--    noticas_respond_to_invite(), and noticas_respond_to_category_invite():
--    noticas_list_invites.email and noticas_category_invites.email are stored lowercased and trimmed,
--    and prior hardening migrations normalized u.email in invite/add/block RPCs. Applying the same
--    normalization here prevents invites from becoming invisible in RLS or un-answerable if an
--    auth.users row ever stores mixed-case or padded email text.
--
-- Verification steps (against a non-production / local Supabase instance):
--   1. Apply with `supabase migration up` (or `db push --dry-run` before production deploy).
--   2. Confirm `noticas_invite_to_category` references `noticas_max_category_people()` in pg_get_functiondef.
--   3. In two psql sessions, pause `noticas_block_invite_sender(A)` after inserting into
--      noticas_invite_blocks and invoke `noticas_add_list_member(L, B, ...)` in session 2; confirm
--      session 2 waits on the advisory lock and then raises NL009 once session 1 commits.
--   4. Confirm `noticas_own_email()` returns lowercased/trimmed email and RLS on invites matches.
begin;

-- 1. Restore noticas_max_category_people() in noticas_invite_to_category()
create or replace function public.noticas_invite_to_category(p_category_id uuid, p_email text)
returns table(user_id uuid, public_key text)
language plpgsql
security definer
set search_path to ''
as $function$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  caller_instance uuid;
  address text := lower(btrim(p_email));
  saved public.noticas_shared_categories;
  accepted uuid;
  has_open_invite boolean;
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
    where m.category_id = p_category_id and lower(btrim(u.email)) = address
  ) then
    raise exception 'Already in this category' using errcode = '23505';
  end if;

  has_open_invite := exists (
    select 1 from public.noticas_category_invites i
    where i.category_id = p_category_id and i.email = address and i.expires_at > now()
  );

  if not has_open_invite then
    perform pg_advisory_xact_lock(hashtextextended('noticas_list_invites:' || caller::text, 0));
    if (
      select count(*) from public.noticas_list_invite_tally t
      where t.user_id = caller and t.created_at > now() - interval '24 hours'
    ) >= public.noticas_max_daily_list_invites() then
      raise exception 'Invite limit reached' using errcode = 'NL003';
    end if;
  end if;

  if exists (
    select 1 from public.noticas_invite_blocks b
    join auth.users u on u.id = b.blocker_id
    where b.blocked_id = caller and lower(btrim(u.email)) = address and u.email_confirmed_at is not null
  ) then
    raise exception 'Blocked by recipient' using errcode = 'NL009';
  end if;

  if not has_open_invite then
    if (select count(*) from public.noticas_category_members m where m.category_id = p_category_id)
      + (select count(*) from public.noticas_category_invites i where i.category_id = p_category_id and i.expires_at > now())
      >= public.noticas_max_category_people() then
      raise exception 'Category is full' using errcode = 'NL002';
    end if;
    insert into public.noticas_category_invites as i (category_id, email, invited_by, expires_at)
    values (p_category_id, address, caller, now() + interval '30 days')
    on conflict (category_id, email) do update
      set invited_by = excluded.invited_by, accepted_by = null,
        created_at = now(), expires_at = excluded.expires_at;
    insert into public.noticas_list_invite_tally (user_id) values (caller);
  end if;

  select i.accepted_by into accepted from public.noticas_category_invites i
  where i.category_id = p_category_id and i.email = address and i.expires_at > now();

  if accepted is not null then
    if exists (
      select 1 from public.noticas_invite_blocks b
      where b.blocker_id = accepted and b.blocked_id = caller
    ) then
      raise exception 'Blocked by recipient' using errcode = 'NL009';
    end if;

    return query
      select u.id, u.raw_user_meta_data->>'noticas_public_key'
      from auth.users u
      where u.id = accepted
        and u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      limit 1;
    return;
  end if;

  select u.instance_id into caller_instance from auth.users u where u.id = caller;
  caller_instance := coalesce(caller_instance, '00000000-0000-0000-0000-000000000000'::uuid);

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from (
      select u.id, u.raw_user_meta_data, u.created_at
      from auth.users u
      where u.instance_id = caller_instance
        and lower(u.email::text) = address
        and u.email_confirmed_at is not null
        and u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      union all
      select u.id, u.raw_user_meta_data, u.created_at
      from auth.users u
      where u.is_sso_user = false
        and u.email = address
        and u.instance_id <> caller_instance
        and u.email_confirmed_at is not null
        and u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
    ) u
    order by u.created_at
    limit 1;
end $function$;

-- 2. Serialize member addition against concurrent invite-sender blocks using shared advisory lock
--    in the same lock order as noticas_block_invite_sender() (block lock -> parent row).
create or replace function public.noticas_add_list_member(
  p_list_id uuid, p_user_id uuid, p_epoch integer, p_role text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  invite public.noticas_list_invites;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_user_id is null then
    raise exception 'No open invite for that account' using errcode = '22023';
  end if;
  -- Acquired before locking the list row to match noticas_block_invite_sender()'s lock order.
  perform pg_advisory_xact_lock_shared(hashtextextended('noticas_invite_blocks:' || p_user_id::text, 0));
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
  if p_user_id is null then
    raise exception 'No open invite for that account' using errcode = '22023';
  end if;
  -- Acquired before locking the category row to match noticas_block_invite_sender()'s lock order.
  perform pg_advisory_xact_lock_shared(hashtextextended('noticas_invite_blocks:' || p_user_id::text, 0));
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

-- 3. Normalize auth.users.email consistently in noticas_own_email() and invite-response RPCs
create or replace function public.noticas_own_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(btrim(u.email::text))
  from auth.users u
  where u.id = (select auth.uid()) and u.email_confirmed_at is not null
$$;

create or replace function public.noticas_respond_to_invite(p_list_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  address text;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  -- The list's row is taken first wherever a member row may go, as a change of key takes it.
  perform 1 from public.noticas_shared_lists l where l.id = p_list_id for update;
  select lower(btrim(u.email::text)) into address
  from auth.users u where u.id = caller and u.email_confirmed_at is not null;

  if not p_accept then
    delete from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = caller and m.accepted_at is null;
    delete from public.noticas_list_invites i
    where i.list_id = p_list_id and (i.accepted_by = caller or (i.accepted_by is null and i.email = address));
    return;
  end if;

  -- Answered already.
  if exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = caller and m.accepted_at is not null
  ) or exists (
    select 1 from public.noticas_list_invites i where i.list_id = p_list_id and i.accepted_by = caller
  ) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('noticas_joined_lists:' || caller::text, 0));
  if (
    select count(*) from public.noticas_list_members m
    where m.user_id = caller and m.role <> 'owner' and m.accepted_at is not null
  ) + (
    select count(*) from public.noticas_list_invites i where i.accepted_by = caller and i.expires_at > now()
  ) >= public.noticas_max_joined_shared_lists() then
    raise exception 'Joined list limit reached' using errcode = 'NL004';
  end if;
  update public.noticas_list_members m set accepted_at = now(), expires_at = null
  where m.list_id = p_list_id and m.user_id = caller and m.accepted_at is null and m.expires_at > now();
  if found then return; end if;
  update public.noticas_list_invites i set accepted_by = caller
  where i.list_id = p_list_id and i.accepted_by is null and i.email = address and i.expires_at > now();
  if not found then
    raise exception 'That invite is no longer open' using errcode = '22023';
  end if;
end $$;

create or replace function public.noticas_respond_to_category_invite(p_category_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  address text;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  perform 1 from public.noticas_shared_categories c where c.id = p_category_id for update;
  select lower(btrim(u.email::text)) into address
  from auth.users u where u.id = caller and u.email_confirmed_at is not null;

  if not p_accept then
    delete from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = caller and m.accepted_at is null;
    delete from public.noticas_category_invites i
    where i.category_id = p_category_id and (i.accepted_by = caller or (i.accepted_by is null and i.email = address));
    return;
  end if;

  if exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = caller and m.accepted_at is not null
  ) or exists (
    select 1 from public.noticas_category_invites i where i.category_id = p_category_id and i.accepted_by = caller
  ) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('noticas_joined_categories:' || caller::text, 0));
  if (
    select count(*) from public.noticas_category_members m
    where m.user_id = caller and m.role <> 'owner' and m.accepted_at is not null
  ) + (
    select count(*) from public.noticas_category_invites i where i.accepted_by = caller and i.expires_at > now()
  ) >= public.noticas_max_joined_shared_categories() then
    raise exception 'Joined category limit reached' using errcode = 'NL004';
  end if;
  update public.noticas_category_members m set accepted_at = now(), expires_at = null
  where m.category_id = p_category_id and m.user_id = caller and m.accepted_at is null and m.expires_at > now();
  if found then return; end if;
  update public.noticas_category_invites i set accepted_by = caller
  where i.category_id = p_category_id and i.accepted_by is null and i.email = address and i.expires_at > now();
  if not found then
    raise exception 'That invite is no longer open' using errcode = '22023';
  end if;
end $$;

commit;
