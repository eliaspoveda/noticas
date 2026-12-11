-- Shared categories, phase 1: the server.
--
-- A category can be shared like a list: everyone on it sees every list in it, and anyone who can edit adds,
-- renames, reorders, deletes and restores its lists. The category has a key of its own, with its own epoch,
-- handed out in grants signed by its owner, as a list's key is. Under that key the server keeps the category's
-- content: its name and icon, the order of its lists, each list's keys and the lists deleted in it. The lists
-- themselves are rows of noticas_shared_lists, each under a key of its own that only the category's content
-- holds, so a list in a shared category has no grants of its own and nobody is on it except through the
-- category. Its owner is the category's owner, whose storage its pictures count toward, and its epoch is the
-- category's epoch it was last saved under.
--
-- A list is shared on its own or in a shared category, never both: the list functions refuse a list that has a
-- category, and a list shared on its own can't come into one.
begin;

create function public.noticas_max_owned_shared_categories() returns integer
language sql immutable set search_path = '' as $$ select 5 $$;
create function public.noticas_max_joined_shared_categories() returns integer
language sql immutable set search_path = '' as $$ select 25 $$;
create function public.noticas_max_category_people() returns integer
language sql immutable set search_path = '' as $$ select 10 $$;
create function public.noticas_max_category_lists() returns integer
language sql immutable set search_path = '' as $$ select 30 $$;
create function public.noticas_max_category_deleted_lists() returns integer
language sql immutable set search_path = '' as $$ select 30 $$;
revoke all on function public.noticas_max_owned_shared_categories() from public, anon, authenticated;
revoke all on function public.noticas_max_joined_shared_categories() from public, anon, authenticated;
revoke all on function public.noticas_max_category_people() from public, anon, authenticated;
revoke all on function public.noticas_max_category_lists() from public, anon, authenticated;
revoke all on function public.noticas_max_category_deleted_lists() from public, anon, authenticated;

create table public.noticas_shared_categories (
  -- Chosen by the owner's device; unique across lists, categories and accounts.
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  epoch integer not null check (epoch >= 1),
  revision uuid not null,
  generation bigint not null,
  ciphertext text not null,
  -- Someone who held the key is gone without a change of key. The owner's device changes it when it next opens.
  rotation_due boolean not null default false,
  constraint noticas_shared_categories_ciphertext_format
    check (ciphertext ~ '^v2\.[1-9][0-9]{0,14}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'),
  constraint noticas_shared_categories_ciphertext_generation
    check (split_part(ciphertext, '.', 2) = generation::text),
  -- 64 KiB of content, encrypted and encoded.
  constraint noticas_shared_categories_ciphertext_size
    check (octet_length(ciphertext) <= 90000)
);
create index noticas_shared_categories_owner on public.noticas_shared_categories (owner_id);

create table public.noticas_category_members (
  category_id uuid not null references public.noticas_shared_categories(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  epoch integer not null check (epoch >= 1),
  -- In the first release everyone the owner invites can edit.
  role text not null check (role in ('owner', 'editor')),
  wrapped_key text not null check (wrapped_key ~ '^v1\.[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{64}$'),
  signature text not null check (signature ~ '^v1\.[A-Za-z0-9_-]{86}$'),
  joined_at timestamptz not null default now(),
  accepted_at timestamptz,
  expires_at timestamptz,
  primary key (category_id, user_id),
  constraint noticas_category_members_answer check ((accepted_at is null) = (expires_at is not null))
);
create index noticas_category_members_user on public.noticas_category_members (user_id);

create table public.noticas_category_invites (
  category_id uuid not null references public.noticas_shared_categories(id) on delete cascade,
  email text not null check (email = lower(email) and octet_length(email) <= 320 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  invited_by uuid not null references auth.users(id) on delete cascade,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (category_id, email)
);
create index noticas_category_invites_email on public.noticas_category_invites (email);
create index noticas_category_invites_accepted_by on public.noticas_category_invites (accepted_by) where accepted_by is not null;
create index noticas_category_invites_invited_by on public.noticas_category_invites (invited_by);

create table public.noticas_category_notices (
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Not a reference: the category may be gone.
  category_id uuid not null,
  reason text not null check (reason in ('removed', 'category_deleted', 'owner_deleted')),
  created_at timestamptz not null default now(),
  primary key (user_id, category_id)
);

-- A list in a shared category, and when it was deleted there. A deleted list stays 30 days, by the server's
-- clock, for anyone who can edit to restore.
alter table public.noticas_shared_lists
  add column category_id uuid references public.noticas_shared_categories(id) on delete cascade,
  add column deleted_at timestamptz,
  add constraint noticas_shared_lists_deleted_in_category check (deleted_at is null or category_id is not null);
create index noticas_shared_lists_category on public.noticas_shared_lists (category_id) where category_id is not null;

alter table public.noticas_shared_categories enable row level security;
alter table public.noticas_category_members enable row level security;
alter table public.noticas_category_invites enable row level security;
alter table public.noticas_category_notices enable row level security;
revoke all on public.noticas_shared_categories, public.noticas_category_members, public.noticas_category_invites,
  public.noticas_category_notices from public, anon, authenticated;
grant select on public.noticas_shared_categories, public.noticas_category_members, public.noticas_category_invites,
  public.noticas_category_notices to authenticated;
grant select on public.noticas_shared_categories to service_role;

create function public.noticas_is_category_member(p_category_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = (select auth.uid())
      and (m.accepted_at is not null or m.expires_at > now())
  )
$$;

create function public.noticas_is_category_editor(p_category_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = (select auth.uid())
      and m.role in ('owner', 'editor') and m.accepted_at is not null
  )
$$;

create function public.noticas_is_category_owner(p_category_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_shared_categories c where c.id = p_category_id and c.owner_id = (select auth.uid())
  )
$$;

revoke all on function public.noticas_is_category_member(uuid) from public, anon;
revoke all on function public.noticas_is_category_editor(uuid) from public, anon;
revoke all on function public.noticas_is_category_owner(uuid) from public, anon;
grant execute on function public.noticas_is_category_member(uuid) to authenticated;
grant execute on function public.noticas_is_category_editor(uuid) to authenticated;
grant execute on function public.noticas_is_category_owner(uuid) to authenticated;

-- Someone on a list's category is on the list. The read rules of lists and their pictures, and the quota rules,
-- all ask these, so they hold for lists in shared categories without changes of their own.
create or replace function public.noticas_is_list_member(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = (select auth.uid())
      and (m.accepted_at is not null or m.expires_at > now())
  ) or exists (
    select 1 from public.noticas_shared_lists l
    where l.id = p_list_id and l.category_id is not null and public.noticas_is_category_member(l.category_id)
  )
$$;

create or replace function public.noticas_is_list_editor(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = (select auth.uid())
      and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) or exists (
    select 1 from public.noticas_shared_lists l
    where l.id = p_list_id and l.category_id is not null and public.noticas_is_category_editor(l.category_id)
  )
$$;

create policy "Read categories shared with this account" on public.noticas_shared_categories
  for select to authenticated using (public.noticas_is_category_member(id));
create policy "Read own category grant, and every grant of an owned category" on public.noticas_category_members
  for select to authenticated using (user_id = (select auth.uid()) or public.noticas_is_category_owner(category_id));
create policy "Read invites of an owned category, and invites for this account" on public.noticas_category_invites
  for select to authenticated using (
    public.noticas_is_category_owner(category_id)
    or accepted_by = (select auth.uid())
    or email = (select public.noticas_own_email())
  );
create policy "Read own category notices" on public.noticas_category_notices
  for select to authenticated using (user_id = (select auth.uid()));

-- Generations of a category rise as a list's do, at most 1,000 at a time.
create trigger noticas_shared_category_generation_step
  before update of generation on public.noticas_shared_categories
  for each row execute function public.noticas_shared_list_generation_step();

-- An ID names one thing: a list, a category or an account, never two of them.
create function public.noticas_id_is_taken(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users u where u.id = p_id)
    or exists (select 1 from public.noticas_shared_lists l where l.id = p_id)
    or exists (select 1 from public.noticas_shared_categories c where c.id = p_id)
$$;
revoke all on function public.noticas_id_is_taken(uuid) from public, anon, authenticated;

create function public.noticas_shared_list_id_free() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.noticas_shared_categories c where c.id = new.id) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.noticas_shared_list_id_free() from public, anon, authenticated;
create trigger noticas_shared_list_id_free
  before insert on public.noticas_shared_lists
  for each row execute function public.noticas_shared_list_id_free();

create function public.noticas_shared_category_id_free() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.noticas_shared_lists l where l.id = new.id)
    or exists (select 1 from auth.users u where u.id = new.id) then
    raise exception 'Invalid shared category' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.noticas_shared_category_id_free() from public, anon, authenticated;
create trigger noticas_shared_category_id_free
  before insert on public.noticas_shared_categories
  for each row execute function public.noticas_shared_category_id_free();

-- A list in a shared category takes nobody of its own: no grant, invite or handover.
create function public.noticas_list_without_category() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.noticas_shared_lists l where l.id = new.list_id and l.category_id is not null) then
    raise exception 'This list is shared through its category' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.noticas_list_without_category() from public, anon, authenticated;
create trigger noticas_list_members_without_category
  before insert on public.noticas_list_members
  for each row execute function public.noticas_list_without_category();
create trigger noticas_list_invites_without_category
  before insert on public.noticas_list_invites
  for each row execute function public.noticas_list_without_category();
create trigger noticas_list_handover_requests_without_category
  before insert on public.noticas_list_handover_requests
  for each row execute function public.noticas_list_without_category();

-- Only lists shared on their own count toward the owner's limit of shared lists.
create or replace function public.noticas_create_shared_list(
  p_id uuid, p_revision uuid, p_ciphertext text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_owner uuid;
  existing_category uuid;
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
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext)
  values (p_id, caller, 1, p_revision, public.noticas_shared_list_generation(p_ciphertext), p_ciphertext);
  insert into public.noticas_list_members (list_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_id, caller, 1, 'owner', p_wrapped_key, p_signature, now());
end $$;

-- A list in a shared category is saved by anyone who can edit the category, under the category's epoch: the key
-- the category's content holds for that epoch. The row keeps the epoch it was saved under, for the devices that
-- open it to find the key.
create or replace function public.noticas_save_shared_list(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_epoch integer, p_ciphertext text
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  category public.noticas_shared_categories;
  new_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_id for update;
  if not found then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.category_id is not null then
    -- Shared, so a change of the category's key waits for the save and a save for the change.
    select c.* into category from public.noticas_shared_categories c where c.id = saved.category_id for share;
    if not exists (
      select 1 from public.noticas_category_members m
      where m.category_id = saved.category_id and m.user_id = caller and m.accepted_at is not null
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

-- The list functions that act on a list's own people, or delete it outright, leave lists in shared categories
-- alone. Their changes of key come with the category's.
create function public.noticas_refuse_category_list(p_list_id uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.category_id is not null) then
    raise exception 'This list is shared through its category' using errcode = '22023';
  end if;
end $$;
revoke all on function public.noticas_refuse_category_list(uuid) from public, anon, authenticated;

create or replace function public.noticas_delete_shared_list(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform public.noticas_refuse_category_list(p_id);
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = p_id for update;
  if not found then return; end if;
  if owner <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if public.noticas_image_folder_has_files(p_id::text) then
    raise exception 'This list still has images' using errcode = 'NS002';
  end if;
  delete from public.noticas_shared_lists l where l.id = p_id;
end $$;

-- A list never changes category: moving one into a shared category, or out of one, makes a copy with a new ID.
create function public.noticas_hold_list_category() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.category_id is distinct from old.category_id then
    raise exception 'A list keeps its category' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.noticas_hold_list_category() from public, anon, authenticated;
create trigger noticas_hold_list_category
  before update of category_id on public.noticas_shared_lists
  for each row execute function public.noticas_hold_list_category();

create or replace function public.noticas_answer_list_handover(p_list_id uuid, p_accept boolean, p_signature text, p_payload text)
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

  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_lists:' || caller::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('noticas-images:' || caller::text, 0));
  if (select count(*) from public.noticas_shared_lists o where o.owner_id = caller and o.category_id is null)
    >= public.noticas_max_owned_shared_lists() then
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
  delete from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = request.from_owner;
  delete from public.noticas_list_invites i where i.list_id = p_list_id and i.accepted_by is null;
  insert into public.noticas_list_notices as n (user_id, list_id, reason, other_user)
  values (request.from_owner, p_list_id, 'handed_over', caller)
  on conflict (user_id, list_id) do update set reason = excluded.reason, other_user = excluded.other_user, created_at = now();
  return 'taken';
end $$;

-- A member row that goes takes a holder of the key with it, so the category is marked for a change of key.
-- Someone who didn't take themself off is told the category is gone from them.
create function public.noticas_category_member_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.noticas_shared_categories c set rotation_due = true where c.id = old.category_id and not c.rotation_due;
  if old.accepted_at is not null and old.role <> 'owner' and auth.uid() is distinct from old.user_id
    and exists (select 1 from public.noticas_shared_categories c where c.id = old.category_id)
    and exists (select 1 from auth.users u where u.id = old.user_id) then
    insert into public.noticas_category_notices as n (user_id, category_id, reason)
    values (old.user_id, old.category_id, 'removed')
    on conflict (user_id, category_id) do update set reason = excluded.reason, created_at = now();
  end if;
  return null;
end $$;
revoke all on function public.noticas_category_member_gone() from public, anon, authenticated;
create trigger noticas_category_member_gone
  after delete on public.noticas_category_members
  for each row execute function public.noticas_category_member_gone();

create function public.noticas_shared_category_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.noticas_category_notices as n (user_id, category_id, reason)
  select m.user_id, old.id,
    case when exists (select 1 from auth.users o where o.id = old.owner_id) then 'category_deleted' else 'owner_deleted' end
  from public.noticas_category_members m
  join auth.users u on u.id = m.user_id
  where m.category_id = old.id and m.user_id <> old.owner_id and m.accepted_at is not null
  on conflict (user_id, category_id) do update set reason = excluded.reason, created_at = now();
  return old;
end $$;
revoke all on function public.noticas_shared_category_gone() from public, anon, authenticated;
create trigger noticas_shared_category_gone
  before delete on public.noticas_shared_categories
  for each row execute function public.noticas_shared_category_gone();

-- Creates an empty shared category with its owner's grant. A second call for one the caller owns changes nothing.
create function public.noticas_create_shared_category(
  p_id uuid, p_revision uuid, p_ciphertext text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_owner uuid;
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
  insert into public.noticas_shared_categories (id, owner_id, epoch, revision, generation, ciphertext)
  values (p_id, caller, 1, p_revision, public.noticas_shared_list_generation(p_ciphertext), p_ciphertext);
  insert into public.noticas_category_members (category_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_id, caller, 1, 'owner', p_wrapped_key, p_signature, now());
end $$;

-- Saves a category's content, as a list is saved: nothing comes back once saved, the row as it stands when
-- someone else saved in between.
create function public.noticas_save_shared_category(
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
    where m.category_id = p_id and m.user_id = caller and m.accepted_at is not null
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

-- Changes a category's key, as a list's key is changed: the content under the next epoch, with new keys for
-- every list in it, and a new grant for everyone who stays. Also how the owner removes someone. The lists are
-- saved again under the new epoch afterwards, one at a time, by whichever device gets to them.
create function public.noticas_rotate_category_key(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_new_epoch integer, p_ciphertext text,
  p_grants jsonb, p_removed uuid[]
) returns setof public.noticas_shared_categories language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_categories;
  new_generation bigint;
  removed uuid[] := coalesce(p_removed, '{}');
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.* into saved from public.noticas_shared_categories c where c.id = p_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_new_epoch is distinct from saved.epoch + 1 then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared category' using errcode = '22023';
  end if;
  if jsonb_typeof(p_grants) is distinct from 'array' then
    raise exception 'Invalid grants' using errcode = '22023';
  end if;
  if jsonb_array_length(p_grants) not between 1 and public.noticas_max_category_people()
    or (select count(distinct g.user_id) from jsonb_to_recordset(p_grants) as g(user_id uuid)) <> jsonb_array_length(p_grants)
    or not exists (select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid) where g.user_id = caller)
    or exists (
      select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid, role text, wrapped_key text, signature text)
      where g.role is null or g.role not in ('owner', 'editor')
        or (g.role = 'owner') <> (g.user_id = caller)
        or g.wrapped_key is null or g.signature is null
        or g.user_id = any(removed)
    )
    or caller = any(removed) or array_position(removed, null) is not null then
    raise exception 'Invalid grants' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_id and m.user_id <> all(removed)
      and m.user_id not in (select g.user_id from jsonb_to_recordset(p_grants) as g(user_id uuid))
  ) or exists (
    select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid)
    where not exists (select 1 from public.noticas_category_members m where m.category_id = p_id and m.user_id = g.user_id)
  ) then
    raise exception 'The people in this category have changed' using errcode = 'NS001';
  end if;

  delete from public.noticas_category_members m where m.category_id = p_id and m.user_id = any(removed);
  update public.noticas_category_members m
  set epoch = p_new_epoch, role = g.role, wrapped_key = g.wrapped_key, signature = g.signature
  from jsonb_to_recordset(p_grants) as g(user_id uuid, role text, wrapped_key text, signature text)
  where m.category_id = p_id and m.user_id = g.user_id;
  update public.noticas_shared_categories c
  set epoch = p_new_epoch, revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext,
    rotation_due = false
  where c.id = p_id;
  return;
end $$;

-- Invites an address to a category, as to a list, and returns the account and public key behind it. Everyone
-- invited can edit. Invites count toward the same daily limit as invites to lists.
create function public.noticas_invite_to_category(p_category_id uuid, p_email text)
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

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from auth.users u
    where u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      and (u.id = accepted or (accepted is null and u.email = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

create function public.noticas_add_category_member(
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
  if exists (select 1 from public.noticas_category_members m where m.category_id = p_category_id and m.user_id = p_user_id) then
    return;
  end if;
  select i.* into invite from public.noticas_category_invites i
  where i.category_id = p_category_id and i.expires_at > now()
    and (i.accepted_by = p_user_id or (i.accepted_by is null and i.email = (
      select u.email from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null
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

create function public.noticas_cancel_category_invite(p_category_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if not exists (select 1 from public.noticas_shared_categories c where c.id = p_category_id and c.owner_id = caller) then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  delete from public.noticas_category_invites i where i.category_id = p_category_id and i.email = lower(btrim(p_email));
end $$;

create function public.noticas_respond_to_category_invite(p_category_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  address text;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  perform 1 from public.noticas_shared_categories c where c.id = p_category_id for update;
  select u.email into address from auth.users u where u.id = caller and u.email_confirmed_at is not null;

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

-- Delete for me: takes the caller out of a category. The trigger marks it for a change of key.
create function public.noticas_leave_category(p_category_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.owner_id into owner from public.noticas_shared_categories c where c.id = p_category_id for update;
  if owner = caller then
    raise exception 'The owner deletes the category instead' using errcode = '22023';
  end if;
  delete from public.noticas_category_members m where m.category_id = p_category_id and m.user_id = caller;
  delete from public.noticas_category_invites i where i.category_id = p_category_id and i.accepted_by = caller;
end $$;

-- Delete for everyone, or taking a category back once nobody else is on it: the category and every list in it
-- go. The owner's device has copied what it keeps and emptied the lists' picture folders first; NS002 says a
-- folder still holds files.
create function public.noticas_delete_shared_category(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.owner_id into owner from public.noticas_shared_categories c where c.id = p_id for update;
  if not found then return; end if;
  if owner <> caller then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.noticas_shared_lists l
    where l.category_id = p_id and public.noticas_image_folder_has_files(l.id::text)
  ) then
    raise exception 'This category still has images' using errcode = 'NS002';
  end if;
  delete from public.noticas_shared_categories c where c.id = p_id;
end $$;

create function public.noticas_clear_category_notice(p_category_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.noticas_category_notices n where n.user_id = (select auth.uid()) and n.category_id = p_category_id;
$$;

create function public.noticas_category_invite_sender(p_category_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
  from public.noticas_category_invites i join auth.users u on u.id = i.invited_by
  where i.category_id = p_category_id and i.expires_at > now()
    and (i.accepted_by = (select auth.uid())
      or (i.accepted_by is null and i.email = (select public.noticas_own_email())))
$$;

create function public.noticas_category_owner_signing_key(p_category_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_categories c join auth.users u on u.id = c.owner_id
  where c.id = p_category_id and public.noticas_is_category_member(c.id)
$$;

create function public.noticas_category_owner_email(p_category_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
  from public.noticas_shared_categories c join auth.users u on u.id = c.owner_id
  where c.id = p_category_id and public.noticas_is_category_member(c.id)
$$;

-- The account names of everyone in a category, for the people in it, and of its owner for someone invited.
create function public.noticas_category_names(p_category_id uuid) returns table (user_id uuid, name text)
language sql stable security definer set search_path = '' as $$
  with caller as (select (select auth.uid()) as id),
  people as (
    select c.owner_id as id
    from public.noticas_shared_categories c, caller
    where c.id = p_category_id and (
      c.owner_id = caller.id or public.noticas_is_category_member(c.id)
      or exists (
        select 1 from public.noticas_category_invites i
        where i.category_id = c.id and i.expires_at > now()
          and (i.accepted_by = caller.id or (i.accepted_by is null and i.email = (select public.noticas_own_email())))
      )
    )
    union
    select m.user_id
    from public.noticas_category_members m, caller
    where m.category_id = p_category_id and m.accepted_at is not null and exists (
      select 1 from public.noticas_category_members own
      where own.category_id = p_category_id and own.user_id = caller.id and own.accepted_at is not null
    )
  )
  select p.id, n.name
  from people p cross join lateral (select public.noticas_account_name(p.id) as name) n
  where n.name is not null
$$;

create function public.noticas_category_people_keys(p_category_id uuid)
returns table (user_id uuid, email text, public_key text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, u.raw_user_meta_data->>'noticas_public_key'
  from public.noticas_shared_categories c
  join public.noticas_category_members m on m.category_id = c.id
  join auth.users u on u.id = m.user_id
  where c.id = p_category_id and c.owner_id = (select auth.uid()) and m.user_id <> c.owner_id
$$;

-- Adds a list to a shared category, after its key is in the category's content. Anyone who can edit adds one,
-- under the category's epoch; the list is the category owner's. A second call for the same list changes nothing.
create function public.noticas_create_category_list(
  p_category_id uuid, p_list_id uuid, p_revision uuid, p_epoch integer, p_ciphertext text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  category public.noticas_shared_categories;
  existing public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_list_id is null then raise exception 'Invalid shared list' using errcode = '22023'; end if;
  select c.* into category from public.noticas_shared_categories c where c.id = p_category_id for update;
  if not found or not exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = caller and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  select l.* into existing from public.noticas_shared_lists l where l.id = p_list_id;
  if found then
    if existing.category_id = p_category_id then return; end if;
    raise exception 'Shared list already exists' using errcode = '23505';
  end if;
  if p_epoch is distinct from category.epoch then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  if public.noticas_id_is_taken(p_list_id) or public.noticas_image_folder_has_files(p_list_id::text) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = p_category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext, category_id)
  values (p_list_id, category.owner_id, p_epoch, p_revision, public.noticas_shared_list_generation(p_ciphertext),
    p_ciphertext, p_category_id);
end $$;

-- Deletes a list in a shared category for everyone in it. It stays among the category's deleted lists, with its
-- content, for 30 days.
create function public.noticas_delete_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id;
  if not found then return; end if;
  if saved.category_id is null or not public.noticas_is_category_editor(saved.category_id) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = saved.category_id for update;
  if saved.deleted_at is not null then return; end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = saved.category_id and l.deleted_at is not null)
    >= public.noticas_max_category_deleted_lists() then
    raise exception 'Recently deleted is full' using errcode = 'NL008';
  end if;
  update public.noticas_shared_lists l set deleted_at = now() where l.id = p_list_id;
end $$;

create function public.noticas_restore_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id;
  if not found or saved.category_id is null or not public.noticas_is_category_editor(saved.category_id) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = saved.category_id for update;
  if saved.deleted_at is null then return; end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = saved.category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  update public.noticas_shared_lists l set deleted_at = null where l.id = p_list_id;
end $$;

-- The owner removes a deleted list for good, once its pictures are gone: NS002 says its folder still holds files.
-- Moving a list out of the category ends here too, once its copy is the mover's.
create function public.noticas_purge_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found then return; end if;
  if saved.category_id is null or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.deleted_at is null then
    raise exception 'Delete the list first' using errcode = '22023';
  end if;
  if public.noticas_image_folder_has_files(p_list_id::text) then
    raise exception 'This list still has images' using errcode = 'NS002';
  end if;
  delete from public.noticas_shared_lists l where l.id = p_list_id;
end $$;

-- What deleting an account takes: shared lists and people, and shared categories and people, owned and joined.
drop function public.noticas_account_shared_lists();
create function public.noticas_account_shared_lists()
returns table (owned_lists integer, owned_people integer, joined_lists integer,
  owned_categories integer, category_people integer, joined_categories integer)
language sql stable security definer set search_path = '' as $$
  select
    (select count(*) from public.noticas_shared_lists l where l.owner_id = a.me and l.category_id is null)::integer,
    (select count(distinct m.user_id) from public.noticas_shared_lists l
      join public.noticas_list_members m on m.list_id = l.id
      where l.owner_id = a.me and m.user_id <> a.me and m.accepted_at is not null)::integer,
    (select count(*) from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id
      where m.user_id = a.me and l.owner_id <> a.me and m.accepted_at is not null)::integer,
    (select count(*) from public.noticas_shared_categories c where c.owner_id = a.me)::integer,
    (select count(distinct m.user_id) from public.noticas_shared_categories c
      join public.noticas_category_members m on m.category_id = c.id
      where c.owner_id = a.me and m.user_id <> a.me and m.accepted_at is not null)::integer,
    (select count(*) from public.noticas_category_members m
      join public.noticas_shared_categories c on c.id = m.category_id
      where m.user_id = a.me and c.owner_id <> a.me and m.accepted_at is not null)::integer
  from (select (select auth.uid()) as me) a
  where a.me is not null
$$;
revoke all on function public.noticas_account_shared_lists() from public, anon;
grant execute on function public.noticas_account_shared_lists() to authenticated;

-- Daily: expired category invites and unanswered grants, and lists deleted in a category more than 30 days ago.
-- A deleted list's pictures are left in a folder that belongs to nobody, which the orphan-images job empties.
create function public.noticas_clear_expired_category_rows()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_category_invites i where i.expires_at < now();
  perform 1 from public.noticas_shared_categories c
  where exists (
    select 1 from public.noticas_category_members m
    where m.category_id = c.id and m.accepted_at is null and m.expires_at < now()
  )
  order by c.id for update;
  delete from public.noticas_category_members m where m.accepted_at is null and m.expires_at < now();
  delete from public.noticas_shared_lists l where l.deleted_at < now() - interval '30 days';
end $$;
revoke all on function public.noticas_clear_expired_category_rows() from public, anon, authenticated;

select cron.schedule('noticas-clear-category-rows', '27 3 * * *', $job$
  select public.noticas_clear_expired_category_rows();
$job$);

revoke all on function public.noticas_create_shared_category(uuid, uuid, text, text, text) from public, anon;
revoke all on function public.noticas_save_shared_category(uuid, uuid, uuid, integer, text) from public, anon;
revoke all on function public.noticas_rotate_category_key(uuid, uuid, uuid, integer, text, jsonb, uuid[]) from public, anon;
revoke all on function public.noticas_invite_to_category(uuid, text) from public, anon;
revoke all on function public.noticas_add_category_member(uuid, uuid, integer, text, text) from public, anon;
revoke all on function public.noticas_cancel_category_invite(uuid, text) from public, anon;
revoke all on function public.noticas_respond_to_category_invite(uuid, boolean) from public, anon;
revoke all on function public.noticas_leave_category(uuid) from public, anon;
revoke all on function public.noticas_delete_shared_category(uuid) from public, anon;
revoke all on function public.noticas_clear_category_notice(uuid) from public, anon;
revoke all on function public.noticas_category_invite_sender(uuid) from public, anon;
revoke all on function public.noticas_category_owner_signing_key(uuid) from public, anon;
revoke all on function public.noticas_category_owner_email(uuid) from public, anon;
revoke all on function public.noticas_category_names(uuid) from public, anon;
revoke all on function public.noticas_category_people_keys(uuid) from public, anon;
revoke all on function public.noticas_create_category_list(uuid, uuid, uuid, integer, text) from public, anon;
revoke all on function public.noticas_delete_category_list(uuid) from public, anon;
revoke all on function public.noticas_restore_category_list(uuid) from public, anon;
revoke all on function public.noticas_purge_category_list(uuid) from public, anon;
grant execute on function public.noticas_create_shared_category(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.noticas_save_shared_category(uuid, uuid, uuid, integer, text) to authenticated;
grant execute on function public.noticas_rotate_category_key(uuid, uuid, uuid, integer, text, jsonb, uuid[]) to authenticated;
grant execute on function public.noticas_invite_to_category(uuid, text) to authenticated;
grant execute on function public.noticas_add_category_member(uuid, uuid, integer, text, text) to authenticated;
grant execute on function public.noticas_cancel_category_invite(uuid, text) to authenticated;
grant execute on function public.noticas_respond_to_category_invite(uuid, boolean) to authenticated;
grant execute on function public.noticas_leave_category(uuid) to authenticated;
grant execute on function public.noticas_delete_shared_category(uuid) to authenticated;
grant execute on function public.noticas_clear_category_notice(uuid) to authenticated;
grant execute on function public.noticas_category_invite_sender(uuid) to authenticated;
grant execute on function public.noticas_category_owner_signing_key(uuid) to authenticated;
grant execute on function public.noticas_category_owner_email(uuid) to authenticated;
grant execute on function public.noticas_category_names(uuid) to authenticated;
grant execute on function public.noticas_category_people_keys(uuid) to authenticated;
grant execute on function public.noticas_create_category_list(uuid, uuid, uuid, integer, text) to authenticated;
grant execute on function public.noticas_delete_category_list(uuid) to authenticated;
grant execute on function public.noticas_restore_category_list(uuid) to authenticated;
grant execute on function public.noticas_purge_category_list(uuid) to authenticated;

commit;
