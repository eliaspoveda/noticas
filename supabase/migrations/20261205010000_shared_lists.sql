-- Shared lists: the storage for lists that several accounts edit together. Nothing uses it yet.
--
-- A shared list is one encrypted row, like a workspace. Its key is random, and each person on the list holds a
-- grant: that key wrapped for their account's public key and signed by the list's owner. The server stores the
-- ciphertext and the grants and can read neither. It knows who is on which list, and that is all it decides: who
-- may read a row, who may save one, and how many lists, people and invites an account may have.
--
-- The app reads these tables through row-level security and changes them only through the functions below, so the
-- revision, epoch, size and limit checks can't be skipped. A limit that is reached raises its own error code:
-- NL001 for owned lists, NL002 for people on a list, NL003 for invites in a day, NL004 for joined lists.
-- Two more codes tell a device to look again and retry: NS001 when the people on a list are not the ones it
-- named, and NS002 when a list it is deleting still has image files.
begin;

-- The limits, each in one place.
create function public.noticas_max_owned_shared_lists() returns integer
language sql immutable set search_path = '' as $$ select 20 $$;
-- Everyone on the list, its owner included, and every open invite.
create function public.noticas_max_list_people() returns integer
language sql immutable set search_path = '' as $$ select 10 $$;
-- New invites one account can make in any 24 hours. Cancelled and declined ones count.
create function public.noticas_max_daily_list_invites() returns integer
language sql immutable set search_path = '' as $$ select 20 $$;
-- TODO: how many shared lists one account can join is still undecided. This number is a placeholder.
create function public.noticas_max_joined_shared_lists() returns integer
language sql immutable set search_path = '' as $$ select 100 $$;

create table public.noticas_shared_lists (
  -- Chosen by the owner's device, so creating the list twice is harmless. It also names the list's image folder.
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  -- Which key the ciphertext is under. It starts at 1 and rises by one with each change of key.
  epoch integer not null check (epoch >= 1),
  revision uuid not null,
  generation bigint not null,
  ciphertext text not null,
  -- Someone who held the key is gone without a change of key. The owner's device changes it when it next opens.
  rotation_due boolean not null default false,
  -- The workspace's envelope. The generation is also kept beside it, so a device can ask whether a list changed
  -- without fetching it.
  constraint noticas_shared_lists_ciphertext_format
    check (ciphertext ~ '^v2\.[1-9][0-9]{0,14}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'),
  constraint noticas_shared_lists_ciphertext_generation
    check (split_part(ciphertext, '.', 2) = generation::text),
  -- TODO: the size of a shared list is still undecided. 512 KiB of ciphertext is about 384 KiB of list data; the
  -- client holds the same number as MAX_SHARED_LIST_CIPHERTEXT_BYTES.
  constraint noticas_shared_lists_ciphertext_size
    check (octet_length(ciphertext) <= 524288)
);
create index noticas_shared_lists_owner on public.noticas_shared_lists (owner_id);

-- One row for each person on a list, holding their grant. The owner has one too, signed by itself, so each of
-- its devices gets the list key the way a member's does.
create table public.noticas_list_members (
  list_id uuid not null references public.noticas_shared_lists(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  epoch integer not null check (epoch >= 1),
  role text not null check (role in ('owner', 'editor', 'viewer')),
  -- The list key wrapped for this account: a one-time P-256 public key, an IV and the wrapped key.
  wrapped_key text not null check (wrapped_key ~ '^v1\.[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{64}$'),
  -- The owner's ECDSA P-256 signature over the grant.
  signature text not null check (signature ~ '^v1\.[A-Za-z0-9_-]{86}$'),
  -- Empty until the person has added the list to their board.
  accepted_at timestamptz,
  -- A grant nobody answers ends when its invite would have, and the daily job deletes it.
  expires_at timestamptz,
  primary key (list_id, user_id),
  constraint noticas_list_members_answer check ((accepted_at is null) = (expires_at is not null))
);
create index noticas_list_members_user on public.noticas_list_members (user_id);
create index noticas_list_members_unanswered on public.noticas_list_members (expires_at) where accepted_at is null;

-- An invite holds no key. It records that the owner asked for an address to be on a list, until the owner's
-- device grants that account the key, or the invite is cancelled, declined or expires. The address goes with it.
create table public.noticas_list_invites (
  list_id uuid not null references public.noticas_shared_lists(id) on delete cascade,
  email text not null check (email = lower(email) and octet_length(email) <= 320 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  role text not null check (role in ('editor', 'viewer')),
  invited_by uuid not null references auth.users(id) on delete cascade,
  -- The account that said yes and is waiting for the owner's device to grant it the key.
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (list_id, email)
);
create index noticas_list_invites_email on public.noticas_list_invites (email);
create index noticas_list_invites_accepted_by on public.noticas_list_invites (accepted_by) where accepted_by is not null;
create index noticas_list_invites_invited_by on public.noticas_list_invites (invited_by);

-- Why a list went away, for the person it went away from, until their app has shown it.
create table public.noticas_list_notices (
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Not a reference: the list may be gone.
  list_id uuid not null,
  reason text not null check (reason in ('removed', 'list_deleted', 'owner_deleted')),
  created_at timestamptz not null default now(),
  primary key (user_id, list_id)
);

-- When each account made a new invite, without the address. The daily limit is counted from here, so cancelling
-- or declining an invite, which deletes it, doesn't give the invite back.
create table public.noticas_list_invite_tally (
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index noticas_list_invite_tally_user on public.noticas_list_invite_tally (user_id, created_at);

alter table public.noticas_shared_lists enable row level security;
alter table public.noticas_list_members enable row level security;
alter table public.noticas_list_invites enable row level security;
alter table public.noticas_list_notices enable row level security;
alter table public.noticas_list_invite_tally enable row level security;
revoke all on public.noticas_shared_lists, public.noticas_list_members, public.noticas_list_invites,
  public.noticas_list_notices, public.noticas_list_invite_tally from public, anon, authenticated;
grant select on public.noticas_shared_lists, public.noticas_list_members, public.noticas_list_invites,
  public.noticas_list_notices to authenticated;
-- The delete-account function finds the lists an account owns, to empty their image folders.
grant select on public.noticas_shared_lists to service_role;

-- What the read policies ask. Each runs with the definer's rights, so a policy on one table doesn't run the
-- policies of another, which would send the lists and members policies round in a circle.
-- Someone on the list: they accepted it, or hold a grant they can still answer.
create function public.noticas_is_list_member(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = (select auth.uid())
      and (m.accepted_at is not null or m.expires_at > now())
  )
$$;

-- An editor is the owner or someone with the editor role, once they have accepted the list.
create function public.noticas_is_list_editor(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = (select auth.uid())
      and m.role in ('owner', 'editor') and m.accepted_at is not null
  )
$$;

create function public.noticas_is_list_owner(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = (select auth.uid())
  )
$$;

-- The caller's verified address, as auth holds it now. A token can carry an older one.
create function public.noticas_own_email() returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text from auth.users u where u.id = (select auth.uid()) and u.email_confirmed_at is not null
$$;

revoke all on function public.noticas_max_owned_shared_lists() from public, anon, authenticated;
revoke all on function public.noticas_max_list_people() from public, anon, authenticated;
revoke all on function public.noticas_max_daily_list_invites() from public, anon, authenticated;
revoke all on function public.noticas_max_joined_shared_lists() from public, anon, authenticated;
revoke all on function public.noticas_is_list_member(uuid) from public, anon;
revoke all on function public.noticas_is_list_editor(uuid) from public, anon;
revoke all on function public.noticas_is_list_owner(uuid) from public, anon;
revoke all on function public.noticas_own_email() from public, anon;
grant execute on function public.noticas_is_list_member(uuid) to authenticated;
grant execute on function public.noticas_is_list_editor(uuid) to authenticated;
grant execute on function public.noticas_is_list_owner(uuid) to authenticated;
grant execute on function public.noticas_own_email() to authenticated;

-- Someone with a grant they haven't accepted yet reads the list too: their device opens it to name it.
create policy "Read lists shared with this account" on public.noticas_shared_lists
  for select to authenticated using (public.noticas_is_list_member(id));
create policy "Read own grant, and every grant of an owned list" on public.noticas_list_members
  for select to authenticated using (user_id = (select auth.uid()) or public.noticas_is_list_owner(list_id));
create policy "Read invites of an owned list, and invites for this account" on public.noticas_list_invites
  for select to authenticated using (
    public.noticas_is_list_owner(list_id)
    or accepted_by = (select auth.uid())
    or email = (select public.noticas_own_email())
  );
create policy "Read own list notices" on public.noticas_list_notices
  for select to authenticated using (user_id = (select auth.uid()));

-- The generation an envelope carries.
create function public.noticas_shared_list_generation(p_ciphertext text) returns bigint
language plpgsql immutable set search_path = '' as $$
begin
  if p_ciphertext is null or p_ciphertext !~ '^v2\.[1-9][0-9]{0,14}\.' then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  return split_part(p_ciphertext, '.', 2)::bigint;
end $$;
revoke all on function public.noticas_shared_list_generation(text) from public, anon, authenticated;

-- A member row that goes takes a holder of the key with it, so the list is marked for a change of key. Leaving,
-- declining a grant, a grant that expires unanswered and deleting an account all end here, and so does a
-- removal, whose change of key clears the mark again in the same transaction.
-- Someone who had the list on their board and didn't remove it themself is told it is gone.
create function public.noticas_list_member_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.noticas_shared_lists l set rotation_due = true where l.id = old.list_id and not l.rotation_due;
  -- Nothing is left for an account that is being deleted, or when the whole list is: the trigger below tells
  -- its members.
  if old.accepted_at is not null and old.role <> 'owner' and auth.uid() is distinct from old.user_id
    and exists (select 1 from public.noticas_shared_lists l where l.id = old.list_id)
    and exists (select 1 from auth.users u where u.id = old.user_id) then
    insert into public.noticas_list_notices as n (user_id, list_id, reason)
    values (old.user_id, old.list_id, 'removed')
    on conflict (user_id, list_id) do update set reason = excluded.reason, created_at = now();
  end if;
  return null;
end $$;
revoke all on function public.noticas_list_member_gone() from public, anon, authenticated;

create trigger noticas_list_member_gone
  after delete on public.noticas_list_members
  for each row execute function public.noticas_list_member_gone();

-- A list that goes is gone for everyone on it. Each member who had it on their board is told why: its owner
-- deleted it, or deleted their account, in which case the account is already gone when its lists follow.
create function public.noticas_shared_list_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.noticas_list_notices as n (user_id, list_id, reason)
  select m.user_id, old.id,
    case when exists (select 1 from auth.users o where o.id = old.owner_id) then 'list_deleted' else 'owner_deleted' end
  from public.noticas_list_members m
  join auth.users u on u.id = m.user_id
  where m.list_id = old.id and m.user_id <> old.owner_id and m.accepted_at is not null
  on conflict (user_id, list_id) do update set reason = excluded.reason, created_at = now();
  return old;
end $$;
revoke all on function public.noticas_shared_list_gone() from public, anon, authenticated;

create trigger noticas_shared_list_gone
  before delete on public.noticas_shared_lists
  for each row execute function public.noticas_shared_list_gone();

-- Whether a folder of the images bucket holds any file.
create function public.noticas_image_folder_has_files(p_folder text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from storage.objects o
    where o.bucket_id = 'noticas-images'
      -- Every name that starts with the folder and a slash; '0' is the character after it.
      and o.name collate "C" >= p_folder || '/' and o.name collate "C" < p_folder || '0'
  )
$$;
revoke all on function public.noticas_image_folder_has_files(text) from public, anon, authenticated;

-- Creates a list with its owner's own grant. A second call for a list the caller already owns changes nothing.
create function public.noticas_create_shared_list(
  p_id uuid, p_revision uuid, p_ciphertext text, p_wrapped_key text, p_signature text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  existing_owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_id is null then raise exception 'Invalid shared list' using errcode = '22023'; end if;
  -- One at a time for each account, so two devices can't pass the limit together.
  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_lists:' || caller::text, 0));
  select l.owner_id into existing_owner from public.noticas_shared_lists l where l.id = p_id;
  if found then
    if existing_owner = caller then return; end if;
    raise exception 'Shared list already exists' using errcode = '23505';
  end if;
  -- A list's images live in a folder named for the list, beside the folders named for accounts. A list named
  -- for an account would open that account's folder to the list's members.
  -- Files left in a folder by a list that is gone would become this list's, readable by its members.
  if exists (select 1 from auth.users u where u.id = p_id) or public.noticas_image_folder_has_files(p_id::text) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.owner_id = caller) >= public.noticas_max_owned_shared_lists() then
    raise exception 'Shared list limit reached' using errcode = 'NL001';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext)
  values (p_id, caller, 1, p_revision, public.noticas_shared_list_generation(p_ciphertext), p_ciphertext);
  insert into public.noticas_list_members (list_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_id, caller, 1, 'owner', p_wrapped_key, p_signature, now());
end $$;

-- Saves a list's contents. The device picks the new revision, which is bound into the ciphertext, and names the
-- one it started from. Returns nothing once saved. When someone else saved in between, nothing is written and
-- the row as it stands is returned, for the device to merge and try again.
create function public.noticas_save_shared_list(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_epoch integer, p_ciphertext text
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  new_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  -- Holding the row keeps another save or a change of key from landing between the checks and the write.
  select l.* into saved from public.noticas_shared_lists l where l.id = p_id for update;
  if not found or not exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_id and m.user_id = caller and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  -- This device's own save, whose response it never received.
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_epoch is distinct from saved.epoch then
    raise exception 'Wrong list key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  update public.noticas_shared_lists l
  set revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext
  where l.id = p_id;
  return;
end $$;

-- Changes a list's key: the contents under the new key, the next epoch and a new grant for everyone who stays,
-- in one transaction. It answers a stale revision as a save does, so an edit that lands during the change is
-- merged, not overwritten. Each grant is {user_id, role, wrapped_key, signature}.
--
-- This is also how the owner removes someone: they are named in p_removed and get no grant. Everyone on the
-- list has to be named, in the grants or in p_removed, and a grant can only go to someone already on it. A
-- device whose record of the list is behind, because another of the owner's devices has just added someone or
-- someone has just left, therefore changes nothing: it gets NS001, reads the list's people again and retries.
create function public.noticas_rotate_list_key(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_new_epoch integer, p_ciphertext text,
  p_grants jsonb, p_removed uuid[]
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  new_generation bigint;
  removed uuid[] := coalesce(p_removed, '{}');
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_new_epoch is distinct from saved.epoch + 1 then
    raise exception 'Wrong list key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;

  -- One grant each, the owner's among them with the owner role and nobody else's. Nobody is both kept and
  -- removed, and the owner is not removed.
  if jsonb_typeof(p_grants) is distinct from 'array' then
    raise exception 'Invalid grants' using errcode = '22023';
  end if;
  if jsonb_array_length(p_grants) not between 1 and public.noticas_max_list_people()
    or (select count(distinct g.user_id) from jsonb_to_recordset(p_grants) as g(user_id uuid)) <> jsonb_array_length(p_grants)
    or not exists (select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid) where g.user_id = caller)
    or exists (
      select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid, role text, wrapped_key text, signature text)
      where g.role is null or g.role not in ('owner', 'editor', 'viewer')
        or (g.role = 'owner') <> (g.user_id = caller)
        or g.wrapped_key is null or g.signature is null
        or g.user_id = any(removed)
    )
    or caller = any(removed) or array_position(removed, null) is not null then
    raise exception 'Invalid grants' using errcode = '22023';
  end if;
  -- The people on the list are the ones this device named: nobody it doesn't know of, and nobody who has gone.
  -- Someone named as removed who has already gone is no difference.
  if exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_id and m.user_id <> all(removed)
      and m.user_id not in (select g.user_id from jsonb_to_recordset(p_grants) as g(user_id uuid))
  ) or exists (
    select 1 from jsonb_to_recordset(p_grants) as g(user_id uuid)
    where not exists (select 1 from public.noticas_list_members m where m.list_id = p_id and m.user_id = g.user_id)
  ) then
    raise exception 'The people on this list have changed' using errcode = 'NS001';
  end if;

  delete from public.noticas_list_members m where m.list_id = p_id and m.user_id = any(removed);
  update public.noticas_list_members m
  set epoch = p_new_epoch, role = g.role, wrapped_key = g.wrapped_key, signature = g.signature
  from jsonb_to_recordset(p_grants) as g(user_id uuid, role text, wrapped_key text, signature text)
  where m.list_id = p_id and m.user_id = g.user_id;
  update public.noticas_shared_lists l
  set epoch = p_new_epoch, revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext,
    rotation_due = false
  where l.id = p_id;
  return;
end $$;

-- Invites an address to a list, and returns the account and public key behind that exact address, or nothing
-- when it has no account yet or that account has no key pair. There is no other way to look up a key, so every
-- lookup leaves an invite the other person sees and counts toward the caller's daily limit. Asking again while
-- the invite is open returns the same answer without a new invite, and gives the invite the role asked for
-- now: the owner can change their mind until the grant is made, also after the person has said yes, since the
-- role is the owner's to choose and can change later as well.
create function public.noticas_invite_to_list(p_list_id uuid, p_email text, p_role text)
returns table (user_id uuid, public_key text) language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  caller uuid := auth.uid();
  address text := lower(btrim(p_email));
  saved public.noticas_shared_lists;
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

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from auth.users u
    where u.email = address and u.email_confirmed_at is not null
      and u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
    order by u.created_at limit 1;
end $$;

-- Completes an invite: stores the grant the owner's device made for the invited account. The account is on
-- the list from then on, and the invite is used up. Someone who already said yes to the invite has accepted;
-- anyone else answers the grant with noticas_respond_to_invite, by the time the invite would have expired.
create function public.noticas_add_list_member(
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
  -- A second call, after a response that never arrived, finds the member already there.
  if exists (select 1 from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = p_user_id) then
    return;
  end if;
  -- Without an invite nobody is added, so the limits on invites hold here too.
  select i.* into invite from public.noticas_list_invites i
  where i.list_id = p_list_id and i.expires_at > now()
    and (i.accepted_by = p_user_id or (i.accepted_by is null and i.email = (
      select u.email from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null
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

-- Cancels an invite that holds no grant yet. Someone who already has a grant is removed with a change of key.
create function public.noticas_cancel_list_invite(p_list_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if not exists (select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = caller) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  delete from public.noticas_list_invites i where i.list_id = p_list_id and i.email = lower(btrim(p_email));
end $$;

-- The invited account's answer. Yes to a grant puts the list on their board; yes to an invite without one
-- tells the owner's device to make the grant. No deletes the grant or the invite, and the address with it.
create function public.noticas_respond_to_invite(p_list_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  address text;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  -- The list's row is taken first wherever a member row may go, as a change of key takes it.
  perform 1 from public.noticas_shared_lists l where l.id = p_list_id for update;
  select u.email into address from auth.users u where u.id = caller and u.email_confirmed_at is not null;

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

-- Takes the caller off a list. The trigger marks the list for a change of key.
create function public.noticas_leave_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = p_list_id for update;
  if owner = caller then
    raise exception 'The owner deletes the list instead' using errcode = '22023';
  end if;
  delete from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = caller;
  delete from public.noticas_list_invites i where i.list_id = p_list_id and i.accepted_by = caller;
end $$;

-- Deletes a list for everyone on it. Its image files don't go with the rows, and files without a list count
-- toward nobody's storage, so the owner's device empties the list's folder first and the list stays while any
-- file is left: NS002 says to empty the folder again and retry. A file an editor adds in the moment between
-- the check and the delete is left for the daily job below, as are the files of an account deleted with its
-- lists.
create function public.noticas_delete_shared_list(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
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

-- Clears a notice once the person's app has shown it.
create function public.noticas_clear_list_notice(p_list_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.noticas_list_notices n where n.user_id = (select auth.uid()) and n.list_id = p_list_id;
$$;

-- Who sent an invite, for the invited account and nobody else: the sender's address, while the invite is open
-- and addressed to the caller, or accepted by the caller and waiting for its grant. Until the grant arrives the
-- person's app can't open the list to name it, and says who invited them.
create function public.noticas_list_invite_sender(p_list_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
  from public.noticas_list_invites i join auth.users u on u.id = i.invited_by
  where i.list_id = p_list_id and i.expires_at > now()
    and (i.accepted_by = (select auth.uid())
      or (i.accepted_by is null and i.email = (select public.noticas_own_email())))
$$;

-- The key a list's owner signs grants with, for the people on the list. Their devices pin it with the owner's
-- ID when they accept the list, and check every later grant against the pin, not against this.
create function public.noticas_list_owner_signing_key(p_list_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_lists l join auth.users u on u.id = l.owner_id
  where l.id = p_list_id and public.noticas_is_list_member(l.id)
$$;

-- Gives the signed-in account whichever of its two key pairs it lacks, from the ones passed, and returns the
-- pairs the account holds afterwards. A pair the account already has is never replaced: others have pinned its
-- public key. Devices can't do this through auth, where the later of two saves wins: two devices that both
-- found no pair would each save their own, and the first would go on using one the account no longer shows.
-- Here they take turns on the account's row, and both get the pair that was saved first.
create function public.noticas_save_account_key_pairs(
  p_public_key text, p_private_key text, p_signing_public_key text, p_signing_private_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  stored jsonb;
  added jsonb := '{}';
  public_format constant text := '^v1\.[A-Za-z0-9_-]{87}$';
  -- The private key's bytes, sealed with the workspace key: an IV and the ciphertext.
  private_format constant text := '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$';
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if (p_public_key ~ public_format and p_private_key ~ private_format and octet_length(p_private_key) <= 512
    and p_signing_public_key ~ public_format and p_signing_private_key ~ private_format
    and octet_length(p_signing_private_key) <= 512) is not true then
    raise exception 'Invalid key pair' using errcode = '22023';
  end if;
  select coalesce(u.raw_user_meta_data, '{}') into stored from auth.users u where u.id = caller for update;
  if not found then raise exception 'Sign in required' using errcode = '42501'; end if;
  -- Half a pair is no pair: a public key without its private key can't be used by anyone.
  if (stored->>'noticas_public_key' ~ public_format and stored->>'noticas_private_key' ~ private_format) is not true then
    added := added || jsonb_build_object('noticas_public_key', p_public_key, 'noticas_private_key', p_private_key);
  end if;
  if (stored->>'noticas_signing_public_key' ~ public_format and stored->>'noticas_signing_private_key' ~ private_format) is not true then
    added := added || jsonb_build_object(
      'noticas_signing_public_key', p_signing_public_key, 'noticas_signing_private_key', p_signing_private_key);
  end if;
  if added <> '{}' then
    stored := stored || added;
    update auth.users u set raw_user_meta_data = stored where u.id = caller;
  end if;
  return jsonb_build_object(
    'noticas_public_key', stored->'noticas_public_key', 'noticas_private_key', stored->'noticas_private_key',
    'noticas_signing_public_key', stored->'noticas_signing_public_key',
    'noticas_signing_private_key', stored->'noticas_signing_private_key');
end $$;

revoke all on function public.noticas_save_account_key_pairs(text, text, text, text) from public, anon;
grant execute on function public.noticas_save_account_key_pairs(text, text, text, text) to authenticated;

revoke all on function public.noticas_create_shared_list(uuid, uuid, text, text, text) from public, anon;
revoke all on function public.noticas_save_shared_list(uuid, uuid, uuid, integer, text) from public, anon;
revoke all on function public.noticas_rotate_list_key(uuid, uuid, uuid, integer, text, jsonb, uuid[]) from public, anon;
revoke all on function public.noticas_invite_to_list(uuid, text, text) from public, anon;
revoke all on function public.noticas_add_list_member(uuid, uuid, integer, text, text, text) from public, anon;
revoke all on function public.noticas_cancel_list_invite(uuid, text) from public, anon;
revoke all on function public.noticas_respond_to_invite(uuid, boolean) from public, anon;
revoke all on function public.noticas_leave_list(uuid) from public, anon;
revoke all on function public.noticas_delete_shared_list(uuid) from public, anon;
revoke all on function public.noticas_clear_list_notice(uuid) from public, anon;
revoke all on function public.noticas_list_owner_signing_key(uuid) from public, anon;
revoke all on function public.noticas_list_invite_sender(uuid) from public, anon;
grant execute on function public.noticas_create_shared_list(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.noticas_save_shared_list(uuid, uuid, uuid, integer, text) to authenticated;
grant execute on function public.noticas_rotate_list_key(uuid, uuid, uuid, integer, text, jsonb, uuid[]) to authenticated;
grant execute on function public.noticas_invite_to_list(uuid, text, text) to authenticated;
grant execute on function public.noticas_add_list_member(uuid, uuid, integer, text, text, text) to authenticated;
grant execute on function public.noticas_cancel_list_invite(uuid, text) to authenticated;
grant execute on function public.noticas_respond_to_invite(uuid, boolean) to authenticated;
grant execute on function public.noticas_leave_list(uuid) to authenticated;
grant execute on function public.noticas_delete_shared_list(uuid) to authenticated;
grant execute on function public.noticas_clear_list_notice(uuid) to authenticated;
grant execute on function public.noticas_list_owner_signing_key(uuid) to authenticated;
grant execute on function public.noticas_list_invite_sender(uuid) to authenticated;

-- Expired invites go daily, with the grants nobody answered in time and the tally entries too old to count.
-- An unanswered grant handed out the key, so the trigger marks its list for a change of key; nobody is told,
-- since the list was never on their board.
create function public.noticas_clear_expired_list_invites()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_list_invites i where i.expires_at < now();
  -- The lists' rows are taken first, as a change of key takes them.
  perform 1 from public.noticas_shared_lists l
  where exists (
    select 1 from public.noticas_list_members m
    where m.list_id = l.id and m.accepted_at is null and m.expires_at < now()
  )
  order by l.id for update;
  delete from public.noticas_list_members m where m.accepted_at is null and m.expires_at < now();
  delete from public.noticas_list_invite_tally t where t.created_at < now() - interval '2 days';
end $$;
revoke all on function public.noticas_clear_expired_list_invites() from public, anon, authenticated;

select cron.schedule('noticas-clear-list-invites', '23 3 * * *', $job$
  select public.noticas_clear_expired_list_invites();
$job$);

-- Images. A shared list's pictures are files in the images bucket like any others, each encrypted with a key
-- of its own that the note or task keeps inside the list. They sit in a folder named for the list,
-- <list id>/<image id>. Everyone on the list reads the folder, and editors add to it and remove from it.
-- The bytes count toward the 100 MiB of the list's owner.

-- The list a folder is named for, or nothing for a folder with any other name.
create function public.noticas_image_folder_list(p_folder text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_folder ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then p_folder::uuid end
$$;

create function public.noticas_can_read_list_images(p_folder text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.noticas_is_list_member(public.noticas_image_folder_list(p_folder))
$$;

create function public.noticas_can_change_list_images(p_folder text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.noticas_is_list_editor(public.noticas_image_folder_list(p_folder))
$$;

-- The bytes of images an account keeps: its own folder and the folders of the lists it owns.
create function public.noticas_image_bytes_of(p_owner uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint
  from (
    select p_owner::text as name
    union all
    select l.id::text from public.noticas_shared_lists l where l.owner_id = p_owner
  ) folder
  join storage.objects o on o.bucket_id = 'noticas-images'
    -- Every name that starts with the folder and a slash; '0' is the character after it.
    and o.name collate "C" >= folder.name || '/' and o.name collate "C" < folder.name || '0'
$$;

-- The signed-in account's total, for its settings and for the quota on its own folder. It ran with the
-- caller's rights and counted the caller's own folder; an account without shared lists gets the same number.
create or replace function public.noticas_image_bytes() returns bigint
language sql stable security definer set search_path = ''
as $$
  select public.noticas_image_bytes_of((select auth.uid()))
$$;

-- Whether the caller may add a file to a list's folder: an editor, while the list's owner is within the quota.
-- As with an account's own folder, the check runs before the new file counts.
create function public.noticas_can_add_list_image(p_folder text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.noticas_is_list_editor(l.id) and public.noticas_image_bytes_of(l.owner_id) < 104857600
  from public.noticas_shared_lists l where l.id = public.noticas_image_folder_list(p_folder)
$$;

revoke all on function public.noticas_image_folder_list(text) from public, anon, authenticated;
revoke all on function public.noticas_image_bytes_of(uuid) from public, anon, authenticated;
revoke all on function public.noticas_can_read_list_images(text) from public, anon;
revoke all on function public.noticas_can_change_list_images(text) from public, anon;
revoke all on function public.noticas_can_add_list_image(text) from public, anon;
grant execute on function public.noticas_can_read_list_images(text) to authenticated;
grant execute on function public.noticas_can_change_list_images(text) to authenticated;
grant execute on function public.noticas_can_add_list_image(text) to authenticated;

create policy "Read shared list images" on storage.objects
  for select to authenticated
  using (bucket_id = 'noticas-images' and public.noticas_can_read_list_images((storage.foldername(name))[1]));

create policy "Add shared list images within the owner's quota" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'noticas-images'
    and name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and public.noticas_can_add_list_image((storage.foldername(name))[1])
  );

create policy "Delete shared list images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'noticas-images' and public.noticas_can_change_list_images((storage.foldername(name))[1]));

-- Folders of the images bucket that belong to nobody: named for neither an account nor a shared list. A list
-- deleted with its owner's account, or in the moment an editor was adding a picture, leaves such files, and
-- they count toward no account's storage. The clear-orphan-images function asks for them and removes their
-- files through the Storage API; deleting the rows here would leave the files themselves behind.
create function public.noticas_orphan_image_folders(p_limit integer default 100)
returns table (folder text) language sql stable security definer set search_path = '' as $$
  select f.folder
  from (
    select distinct split_part(o.name, '/', 1) as folder
    from storage.objects o
    where o.bucket_id = 'noticas-images' and o.name like '%/%'
  ) f
  where not exists (select 1 from auth.users u where u.id = public.noticas_image_folder_list(f.folder))
    and not exists (select 1 from public.noticas_shared_lists l where l.id = public.noticas_image_folder_list(f.folder))
  order by f.folder
  limit least(greatest(p_limit, 1), 1000)
$$;
revoke all on function public.noticas_orphan_image_folders(integer) from public, anon, authenticated;
grant execute on function public.noticas_orphan_image_folders(integer) to service_role;

-- Daily, when there is such a folder, call the function that empties them. The project URL and the shared
-- secret are the ones the reminders job uses, from Vault; without them nothing is called.
select cron.schedule('noticas-clear-orphan-images', '41 3 * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'noticas_project_url') || '/functions/v1/clear-orphan-images',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'noticas_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (select 1 from public.noticas_orphan_image_folders(1))
    and exists (select 1 from vault.decrypted_secrets where name = 'noticas_cron_secret')
    and exists (select 1 from vault.decrypted_secrets where name = 'noticas_project_url');
$job$);

commit;
