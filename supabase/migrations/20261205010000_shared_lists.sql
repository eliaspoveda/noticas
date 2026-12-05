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
  primary key (list_id, user_id)
);
create index noticas_list_members_user on public.noticas_list_members (user_id);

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
create function public.noticas_is_list_member(p_list_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = (select auth.uid())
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
-- declining a grant and deleting an account all end here, and so does a removal, whose change of key clears the
-- mark again in the same transaction.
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
  if exists (select 1 from auth.users u where u.id = p_id) then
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
-- in one transaction. The grants passed are the whole list of people from then on: anyone left out loses their
-- row, which is how the owner removes someone. It answers a stale revision as a save does, so an edit that
-- lands during the change is merged, not overwritten. Each grant is {user_id, role, wrapped_key, signature}.
create function public.noticas_rotate_list_key(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_new_epoch integer, p_ciphertext text, p_grants jsonb
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  new_generation bigint;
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

  -- One grant each, the owner's among them with the owner role and nobody else's, and only for people already
  -- on the list: someone new joins through an invite.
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
        or not exists (select 1 from public.noticas_list_members m where m.list_id = p_id and m.user_id = g.user_id)
    ) then
    raise exception 'Invalid grants' using errcode = '22023';
  end if;

  delete from public.noticas_list_members m
  where m.list_id = p_id and m.user_id not in (select g.user_id from jsonb_to_recordset(p_grants) as g(user_id uuid));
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
-- the invite is open returns the same answer without a new invite.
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
-- anyone else answers the grant with noticas_respond_to_invite.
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
  insert into public.noticas_list_members (list_id, user_id, epoch, role, wrapped_key, signature, accepted_at)
  values (p_list_id, p_user_id, saved.epoch, invite.role, p_wrapped_key, p_signature,
    case when invite.accepted_by = p_user_id then now() end);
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
  update public.noticas_list_members m set accepted_at = now()
  where m.list_id = p_list_id and m.user_id = caller and m.accepted_at is null;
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

-- Deletes a list for everyone on it. Its image files don't go with the rows: the owner's device empties the
-- list's folder first.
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
  delete from public.noticas_shared_lists l where l.id = p_id;
end $$;

-- Clears a notice once the person's app has shown it.
create function public.noticas_clear_list_notice(p_list_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.noticas_list_notices n where n.user_id = (select auth.uid()) and n.list_id = p_list_id;
$$;

-- The key a list's owner signs grants with, for the people on the list. Their devices pin it with the owner's
-- ID when they accept the list, and check every later grant against the pin, not against this.
create function public.noticas_list_owner_signing_key(p_list_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_lists l join auth.users u on u.id = l.owner_id
  where l.id = p_list_id and public.noticas_is_list_member(l.id)
$$;

revoke all on function public.noticas_create_shared_list(uuid, uuid, text, text, text) from public, anon;
revoke all on function public.noticas_save_shared_list(uuid, uuid, uuid, integer, text) from public, anon;
revoke all on function public.noticas_rotate_list_key(uuid, uuid, uuid, integer, text, jsonb) from public, anon;
revoke all on function public.noticas_invite_to_list(uuid, text, text) from public, anon;
revoke all on function public.noticas_add_list_member(uuid, uuid, integer, text, text, text) from public, anon;
revoke all on function public.noticas_cancel_list_invite(uuid, text) from public, anon;
revoke all on function public.noticas_respond_to_invite(uuid, boolean) from public, anon;
revoke all on function public.noticas_leave_list(uuid) from public, anon;
revoke all on function public.noticas_delete_shared_list(uuid) from public, anon;
revoke all on function public.noticas_clear_list_notice(uuid) from public, anon;
revoke all on function public.noticas_list_owner_signing_key(uuid) from public, anon;
grant execute on function public.noticas_create_shared_list(uuid, uuid, text, text, text) to authenticated;
grant execute on function public.noticas_save_shared_list(uuid, uuid, uuid, integer, text) to authenticated;
grant execute on function public.noticas_rotate_list_key(uuid, uuid, uuid, integer, text, jsonb) to authenticated;
grant execute on function public.noticas_invite_to_list(uuid, text, text) to authenticated;
grant execute on function public.noticas_add_list_member(uuid, uuid, integer, text, text, text) to authenticated;
grant execute on function public.noticas_cancel_list_invite(uuid, text) to authenticated;
grant execute on function public.noticas_respond_to_invite(uuid, boolean) to authenticated;
grant execute on function public.noticas_leave_list(uuid) to authenticated;
grant execute on function public.noticas_delete_shared_list(uuid) to authenticated;
grant execute on function public.noticas_clear_list_notice(uuid) to authenticated;
grant execute on function public.noticas_list_owner_signing_key(uuid) to authenticated;

-- Expired invites go daily, and with them the tally entries too old to count.
select cron.schedule('noticas-clear-list-invites', '23 3 * * *', $job$
  delete from public.noticas_list_invites where expires_at < now();
  delete from public.noticas_list_invite_tally where created_at < now() - interval '2 days';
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

commit;
