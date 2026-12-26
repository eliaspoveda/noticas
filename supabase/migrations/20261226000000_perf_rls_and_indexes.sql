-- 10WH: RLS InitPlan set-returning helpers, index-friendly auth.users lookups,
-- loose index skip-scan for orphan image folders, indexed fair-share reminder
-- claiming, and missing cron/foreign-key indexes.

-- ---------------------------------------------------------------------------
-- 1. Set-returning RLS helpers (evaluated once per query via InitPlan)
-- ---------------------------------------------------------------------------

create or replace function public.noticas_owned_category_ids()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select c.id
  from public.noticas_shared_categories c
  where c.owner_id = (select auth.uid())
$$;

create or replace function public.noticas_member_category_ids()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select m.category_id
  from public.noticas_category_members m
  where m.user_id = (select auth.uid())
    and (m.accepted_at is not null or m.expires_at > now())
$$;

create or replace function public.noticas_owned_list_ids()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select l.id
  from public.noticas_shared_lists l
  where l.owner_id = (select auth.uid())
$$;

create or replace function public.noticas_member_list_ids()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select m.list_id
  from public.noticas_list_members m
  where m.user_id = (select auth.uid())
    and (m.accepted_at is not null or m.expires_at > now())
  union
  select l.id
  from public.noticas_shared_lists l
  where l.category_id = any (array(select public.noticas_member_category_ids()))
$$;

revoke all on function public.noticas_owned_category_ids() from public, anon;
grant execute on function public.noticas_owned_category_ids() to authenticated, service_role;

revoke all on function public.noticas_member_category_ids() from public, anon;
grant execute on function public.noticas_member_category_ids() to authenticated, service_role;

revoke all on function public.noticas_owned_list_ids() from public, anon;
grant execute on function public.noticas_owned_list_ids() to authenticated, service_role;

revoke all on function public.noticas_member_list_ids() from public, anon;
grant execute on function public.noticas_member_list_ids() to authenticated, service_role;

-- Rewrite the 6 SELECT RLS policies to use = any(array(select ...)) InitPlans
-- so Postgres evaluates membership/ownership once per query instead of per row.

drop policy if exists "Read lists shared with this account" on public.noticas_shared_lists;
create policy "Read lists shared with this account"
  on public.noticas_shared_lists
  for select
  to authenticated
  using (id = any (array(select public.noticas_member_list_ids())));

drop policy if exists "Read categories shared with this account" on public.noticas_shared_categories;
create policy "Read categories shared with this account"
  on public.noticas_shared_categories
  for select
  to authenticated
  using (id = any (array(select public.noticas_member_category_ids())));

drop policy if exists "Read own grant, and every grant of an owned list" on public.noticas_list_members;
create policy "Read own grant, and every grant of an owned list"
  on public.noticas_list_members
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or list_id = any (array(select public.noticas_owned_list_ids()))
  );

drop policy if exists "Read own category grant, and every grant of an owned category" on public.noticas_category_members;
create policy "Read own category grant, and every grant of an owned category"
  on public.noticas_category_members
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or category_id = any (array(select public.noticas_owned_category_ids()))
  );

drop policy if exists "Read invites of an owned list, and invites for this account" on public.noticas_list_invites;
create policy "Read invites of an owned list, and invites for this account"
  on public.noticas_list_invites
  for select
  to authenticated
  using (
    list_id = any (array(select public.noticas_owned_list_ids()))
    or accepted_by = (select auth.uid())
    or email = (select public.noticas_own_email())
  );

drop policy if exists "Read invites of an owned category, and invites for this account" on public.noticas_category_invites;
create policy "Read invites of an owned category, and invites for this account"
  on public.noticas_category_invites
  for select
  to authenticated
  using (
    category_id = any (array(select public.noticas_owned_category_ids()))
    or accepted_by = (select auth.uid())
    or email = (select public.noticas_own_email())
  );

-- ---------------------------------------------------------------------------
-- 2. Index-friendly auth.users email lookups in invite RPCs
--    Uses users_instance_id_email_idx (instance_id, lower(email::text)) and
--    users_email_partial_key (email WHERE is_sso_user = false), plus direct
--    PK lookup when accepted is already known.
-- ---------------------------------------------------------------------------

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

create or replace function public.noticas_claim_invite_email(p_sender uuid, p_list_id uuid, p_email text)
returns table(sender_email text, stop_token text)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  address text := lower(btrim(p_email));
  hashed bytea;
  typed bytea;
  sender text;
  sender_instance uuid;
begin
  if p_sender is null or p_list_id is null or address is null then return; end if;
  hashed := public.noticas_invite_mailbox_hash(address);
  typed := public.noticas_invite_address_hash(address);
  -- One at a time for a mailbox, so two invites can't both pass the limits.
  perform pg_advisory_xact_lock(hashtextextended('noticas_invite_email:' || encode(hashed, 'hex'), 0));

  -- The caller's own open invite, not emailed since it was made. An invite made again after it expired keeps
  -- its row, so an email from before it was made again doesn't count.
  perform 1 from public.noticas_list_invites i
  where i.list_id = p_list_id and i.email = address and i.invited_by = p_sender and i.expires_at > now()
    and i.accepted_by is null and (i.emailed_at is null or i.emailed_at < i.created_at)
  for update;
  if not found then return; end if;

  select u.email::text, u.instance_id into sender, sender_instance
  from auth.users u
  where u.id = p_sender and u.email_confirmed_at is not null;
  if sender is null then return; end if;

  sender_instance := coalesce(sender_instance, '00000000-0000-0000-0000-000000000000'::uuid);

  -- Someone with an account sees the invite in the app.
  if exists (
    select 1 from auth.users u
    where u.instance_id = sender_instance
      and lower(u.email::text) = address
      and u.email_confirmed_at is not null
  ) or exists (
    select 1 from auth.users u
    where u.is_sso_user = false
      and u.email = address
      and u.instance_id <> sender_instance
      and u.email_confirmed_at is not null
  ) then
    return;
  end if;

  -- Settled without an email: the mailbox asked for none, or this account's last email to it is recent enough
  -- to stand for this invite too.
  if exists (select 1 from public.noticas_invite_email_stops s where s.address_hash in (hashed, typed))
    or exists (
      select 1 from public.noticas_invite_emails e
      where e.address_hash = hashed and e.sender_id = p_sender and e.sent_at > now() - interval '3 days'
    ) then
    update public.noticas_list_invites i set emailed_at = now() where i.list_id = p_list_id and i.email = address;
    return;
  end if;
  -- Too many today from everyone together. The invite stays as it is, and a later try may send.
  if (
    select count(*) from public.noticas_invite_emails e
    where e.address_hash = hashed and e.sent_at > now() - interval '24 hours'
  ) >= 3 then
    return;
  end if;

  insert into public.noticas_invite_emails (address_hash, sender_id) values (hashed, p_sender);
  update public.noticas_list_invites i set emailed_at = now() where i.list_id = p_list_id and i.email = address;
  return query select sender, public.noticas_invite_stop_token(hashed);
end $function$;

-- ---------------------------------------------------------------------------
-- 3. Covering partial index + indexed fair-share reminder claiming
-- ---------------------------------------------------------------------------

create index if not exists noticas_reminder_schedule_due_cover
  on public.noticas_reminder_schedule (due_at, user_id, id)
  where sent_at is null;

create or replace function public.noticas_claim_due_reminders(p_limit integer default 500)
returns table(user_id uuid, id text, due_ms bigint, payload text)
language plpgsql
security definer
set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := now();
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_head_limit integer := greatest(v_limit * 4, 2000);
  v_claimed integer := 0;
  v_rem integer := 0;
begin
  -- Fast path: bounded scan over the covering partial index (due_at, user_id, id)
  -- WHERE sent_at IS NULL. Because head takes the strictly earliest rows by
  -- (due_at, user_id, id), every earlier due row for any user in head is present,
  -- so the 25/user/50s fair-share rank is exact with zero temp disk spill.
  return query
    with recent as (
      select s.user_id, count(*) as sent
      from public.noticas_reminder_schedule s
      where s.sent_at > v_now - interval '50 seconds'
      group by s.user_id
    ), head as (
      select s.user_id, s.id, s.due_at
      from public.noticas_reminder_schedule s
      where s.sent_at is null and s.due_at <= v_now
      order by s.due_at, s.user_id, s.id
      limit v_head_limit
    ), ranked as (
      select h.user_id, h.id, h.due_at,
        coalesce(r.sent, 0) + row_number() over (partition by h.user_id order by h.due_at, h.id) as place
      from head h
      left join recent r on r.user_id = h.user_id
    ), due as (
      select s.user_id, s.id
      from public.noticas_reminder_schedule s
      join ranked k on k.user_id = s.user_id and k.id = s.id
      where k.place <= 25 and s.sent_at is null
      order by k.due_at, k.user_id, k.id
      limit v_limit
      for update of s skip locked
    )
    update public.noticas_reminder_schedule s
    set sent_at = v_now
    from due
    where s.user_id = due.user_id and s.id = due.id
    returning s.user_id, s.id, (extract(epoch from s.due_at) * 1000)::bigint, s.payload;

  get diagnostics v_claimed = row_count;
  v_rem := v_limit - v_claimed;
  if v_rem <= 0 then
    return;
  end if;

  -- Fallback when the bounded head was dominated by capped users or locked rows:
  -- only runs if the queue actually has more due rows beyond the fast-path head.
  return query
    with recent as (
      select s.user_id, count(*) as sent
      from public.noticas_reminder_schedule s
      where s.sent_at > v_now - interval '50 seconds'
      group by s.user_id
    ), ranked as (
      select s.user_id, s.id, s.due_at,
        coalesce(r.sent, 0) + row_number() over (partition by s.user_id order by s.due_at, s.id) as place
      from public.noticas_reminder_schedule s
      left join recent r on r.user_id = s.user_id
      where s.sent_at is null and s.due_at <= v_now
    ), due as (
      select s.user_id, s.id
      from public.noticas_reminder_schedule s
      join ranked k on k.user_id = s.user_id and k.id = s.id
      where k.place <= 25 and s.sent_at is null
      order by k.due_at, k.user_id, k.id
      limit v_rem
      for update of s skip locked
    )
    update public.noticas_reminder_schedule s
    set sent_at = v_now
    from due
    where s.user_id = due.user_id and s.id = due.id
    returning s.user_id, s.id, (extract(epoch from s.due_at) * 1000)::bigint, s.payload;
end $function$;

-- ---------------------------------------------------------------------------
-- 4. Recursive CTE loose index skip-scan for orphan image folders
--    Walks idx_objects_bucket_id_name (bucket_id, name COLLATE "C") one folder
--    at a time using ASCII '/' (47) -> '0' (48) boundary skipping.
-- ---------------------------------------------------------------------------

create or replace function public.noticas_orphan_image_folders(p_limit integer default 100)
returns table(folder text)
language sql
stable
security definer
set search_path to ''
as $function$
  with recursive folders as (
    select split_part(o.name, '/', 1) as folder
    from (
      select o.name
      from storage.objects o
      where o.bucket_id = 'noticas-images'
        and o.name like '%/%'
      order by o.name collate "C"
      limit 1
    ) o
    union all
    select split_part(nxt.name, '/', 1) as folder
    from folders f
    cross join lateral (
      select o.name
      from storage.objects o
      where o.bucket_id = 'noticas-images'
        and o.name collate "C" >= (f.folder || '0')
        and o.name like '%/%'
      order by o.name collate "C"
      limit 1
    ) nxt
  )
  select f.folder
  from folders f
  where not exists (select 1 from auth.users u where u.id = public.noticas_image_folder_list(f.folder))
    and not exists (select 1 from public.noticas_shared_lists l where l.id = public.noticas_image_folder_list(f.folder))
  order by f.folder
  limit least(greatest(p_limit, 1), 1000)
$function$;

-- ---------------------------------------------------------------------------
-- 5. Missing cron and foreign-key indexes
-- ---------------------------------------------------------------------------

create index if not exists noticas_reminder_schedule_due_all
  on public.noticas_reminder_schedule (due_at);

create index if not exists noticas_shared_lists_deleted_at
  on public.noticas_shared_lists (deleted_at)
  where deleted_at is not null;

create index if not exists noticas_category_members_unanswered
  on public.noticas_category_members (expires_at)
  where accepted_at is null;

create index if not exists noticas_list_invites_expires_at
  on public.noticas_list_invites (expires_at);

create index if not exists noticas_category_invites_expires_at
  on public.noticas_category_invites (expires_at);

create index if not exists noticas_list_notices_other_user
  on public.noticas_list_notices (other_user)
  where other_user is not null;

create index if not exists noticas_list_handover_notice_times_to_user
  on public.noticas_list_handover_notice_times (to_user);

create index if not exists noticas_list_invite_tally_created_at
  on public.noticas_list_invite_tally (created_at);

create index if not exists noticas_invite_emails_sent_at
  on public.noticas_invite_emails (sent_at);
