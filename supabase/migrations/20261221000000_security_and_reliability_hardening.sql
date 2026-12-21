-- Security & reliability hardening:
-- 1. Restrict noticas_invite_blocks grants and prevent arbitrary-UUID existence oracle / PII lookup.
-- 2. Revoke anon EXECUTE on noticas_sync_heads().
-- 3. Add CHECK constraints for handover v2 fields.
-- 4. Bound initial generation on shared list / category creation (matching category list create).
-- 5. Normalize u.email consistently in noticas_invite_to_list / noticas_invite_to_category.
begin;

-- 1. Invite blocks privileges & relationship check
revoke all on public.noticas_invite_blocks from public, anon, authenticated;
grant select, delete on public.noticas_invite_blocks to authenticated;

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

  -- Require an existing block or a prior/pending invite or sharing relationship so callers
  -- cannot probe arbitrary UUIDs in auth.users or read unrelated users' emails/names.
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

-- 2. Revoke anon EXECUTE on noticas_sync_heads()
revoke all on function public.noticas_sync_heads() from public, anon;
grant execute on function public.noticas_sync_heads() to authenticated;

-- 3. Handover v2 constraints
alter table public.noticas_list_handover_requests
  drop constraint if exists noticas_handover_requests_wrapped_challenge_check,
  add constraint noticas_handover_requests_wrapped_challenge_check
    check (wrapped_challenge is null or (octet_length(wrapped_challenge) <= 512 and wrapped_challenge ~ '^v1\.'));

alter table public.noticas_list_handovers
  drop constraint if exists noticas_handovers_to_signature_check,
  add constraint noticas_handovers_to_signature_check
    check (to_signature is null or to_signature ~ '^v1\.[A-Za-z0-9_-]{86}$'),
  drop constraint if exists noticas_handovers_challenge_check,
  add constraint noticas_handovers_challenge_check
    check (challenge is null or challenge ~ '^[A-Za-z0-9_-]{43}$');

-- 4. Bound initial generation on create
create or replace function public.noticas_create_shared_list(
  p_id uuid, p_revision uuid, p_ciphertext text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_owner uuid;
  existing_category uuid;
  initial_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_id is null then raise exception 'Invalid shared list' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_lists:' || caller::text, 0));
  select l.owner_id, l.category_id into existing_owner, existing_category from public.noticas_shared_lists l where l.id = p_id;
  if found then
    if existing_owner = caller and existing_category is null then return; end if;
    raise exception 'Shared list already exists' using errcode = '23505';
  end if;
  if public.noticas_id_is_taken(p_id) or public.noticas_image_folder_has_files(p_id::text) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.owner_id = caller and l.category_id is null)
    >= public.noticas_max_owned_shared_lists() then
    raise exception 'Shared list limit reached' using errcode = 'NL001';
  end if;
  initial_generation := public.noticas_shared_list_generation(p_ciphertext);
  if initial_generation > public.noticas_max_list_generation_step() then
    raise exception 'Invalid shared list generation' using errcode = '22023';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext)
  values (p_id, caller, 1, p_revision, initial_generation, p_ciphertext);
  insert into public.noticas_list_members (list_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_id, caller, 1, 'owner', p_wrapped_key, p_signature, now());
end $$;

create or replace function public.noticas_create_shared_category(
  p_id uuid, p_revision uuid, p_ciphertext text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_owner uuid;
  initial_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_id is null then raise exception 'Invalid shared category' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_categories:' || caller::text, 0));
  select c.owner_id into existing_owner from public.noticas_shared_categories c where c.id = p_id;
  if found then
    if existing_owner = caller then return; end if;
    raise exception 'Shared category already exists' using errcode = '23505';
  end if;
  if public.noticas_id_is_taken(p_id) then
    raise exception 'Invalid shared category' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_categories c where c.owner_id = caller)
    >= public.noticas_max_owned_shared_categories() then
    raise exception 'Shared category limit reached' using errcode = 'NL006';
  end if;
  initial_generation := public.noticas_shared_list_generation(p_ciphertext);
  if initial_generation > public.noticas_max_list_generation_step() then
    raise exception 'Invalid shared category generation' using errcode = '22023';
  end if;
  insert into public.noticas_shared_categories (id, owner_id, epoch, revision, generation, ciphertext)
  values (p_id, caller, 1, p_revision, initial_generation, p_ciphertext);
  insert into public.noticas_category_members (category_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_id, caller, 1, 'owner', p_wrapped_key, p_signature, now());
end $$;

-- 5. Normalize u.email consistently in invite RPCs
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
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.noticas_list_members m join auth.users u on u.id = m.user_id
    where m.list_id = p_list_id and lower(btrim(u.email)) = address
  ) then
    raise exception 'Already on this list' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    join auth.users u on u.id = b.blocker_id
    where b.blocked_id = caller and lower(btrim(u.email)) = address and u.email_confirmed_at is not null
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
      and (u.id = accepted or (accepted is null and lower(btrim(u.email)) = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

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
    where m.category_id = p_category_id and lower(btrim(u.email)) = address
  ) then
    raise exception 'Already in this category' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.noticas_invite_blocks b
    join auth.users u on u.id = b.blocker_id
    where b.blocked_id = caller and lower(btrim(u.email)) = address and u.email_confirmed_at is not null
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
      and (u.id = accepted or (accepted is null and lower(btrim(u.email)) = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

commit;
