-- Follow-up hardening for shared category viewer-role readiness and invite-block ordering:
-- 1. Enforce m.role in ('owner', 'editor') in shared category write RPCs (noticas_save_shared_list,
--    noticas_save_shared_category, noticas_create_category_list) to prepare for future viewer roles.
-- 2. Check the daily invite quota (NL003) before checking noticas_invite_blocks (NL009) in
--    noticas_invite_to_list and noticas_invite_to_category so rate-limited callers cannot probe blocks.
begin;

-- 1. Enforce role in ('owner', 'editor') in shared-category write RPCs
create or replace function public.noticas_save_shared_list(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_epoch integer, p_ciphertext text
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  category public.noticas_shared_categories;
  in_category uuid;
  new_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.category_id into in_category from public.noticas_shared_lists l where l.id = p_id;
  if not found then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if in_category is not null then
    select c.* into category from public.noticas_shared_categories c where c.id = in_category for share;
  end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_id for update;
  if not found or saved.category_id is distinct from in_category then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.category_id is not null then
    if not exists (
      select 1 from public.noticas_category_members m
      where m.category_id = saved.category_id and m.user_id = caller
        and m.role in ('owner', 'editor') and m.accepted_at is not null
    ) then
      raise exception 'Not allowed to change this list' using errcode = '42501';
    end if;
  elsif not exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_id and m.user_id = caller and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_epoch is distinct from coalesce(category.epoch, saved.epoch) then
    raise exception 'Wrong list key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  update public.noticas_shared_lists l
  set revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext, epoch = p_epoch
  where l.id = p_id;
  return;
end $$;

create or replace function public.noticas_save_shared_category(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_epoch integer, p_ciphertext text
) returns setof public.noticas_shared_categories language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_categories;
  new_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.* into saved from public.noticas_shared_categories c where c.id = p_id for update;
  if not found or not exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_id and m.user_id = caller
      and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_epoch is distinct from saved.epoch then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared category' using errcode = '22023';
  end if;
  update public.noticas_shared_categories c
  set revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext
  where c.id = p_id;
  return;
end $$;

create or replace function public.noticas_create_category_list(
  p_category_id uuid, p_list_id uuid, p_revision uuid, p_epoch integer, p_ciphertext text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  category public.noticas_shared_categories;
  existing public.noticas_shared_lists;
  initial_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_list_id is null then raise exception 'Invalid shared list' using errcode = '22023'; end if;
  select c.* into category from public.noticas_shared_categories c where c.id = p_category_id for update;
  if not found or not exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = caller
      and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  select l.* into existing from public.noticas_shared_lists l where l.id = p_list_id;
  if found then
    if existing.category_id = p_category_id
      and existing.revision = p_revision
      and existing.deleted_at is null then
      return;
    end if;
    raise exception 'Shared list already exists' using errcode = '23505';
  end if;
  if p_epoch is distinct from category.epoch then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  if public.noticas_id_is_taken(p_list_id) or public.noticas_image_folder_has_files(p_list_id::text) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  initial_generation := public.noticas_shared_list_generation(p_ciphertext);
  if initial_generation > public.noticas_max_list_generation_step() then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = p_category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext, category_id)
  values (p_list_id, category.owner_id, p_epoch, p_revision, initial_generation, p_ciphertext, p_category_id);
end $$;

-- 2. Check daily invite limit (NL003) before checking noticas_invite_blocks (NL009)
create or replace function public.noticas_invite_to_list(p_list_id uuid, p_email text, p_role text)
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
  saved public.noticas_shared_lists;
  accepted uuid;
  has_open_invite boolean;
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

  has_open_invite := exists (
    select 1 from public.noticas_list_invites i
    where i.list_id = p_list_id and i.email = address and i.expires_at > now()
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
      >= public.noticas_max_list_people() then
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

commit;
