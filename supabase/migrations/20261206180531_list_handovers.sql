-- Shared lists, phase 3: a list's owner deletes it for themself alone, and the list passes to someone else.
--
-- The owner leaves and the others keep the list, so it needs a new owner: the person who has been on it
-- longest and can take it. The list's pictures count toward its owner's image storage, so taking a list needs
-- room for them, and an account owns only so many shared lists.
--
-- Nobody takes the server's word for who owns a list: each device has pinned the owner and the key the owner
-- signs with. The owner's device therefore signs a handover that names the new owner, the key the new owner
-- signs with and the people on the list, and it is kept here for every device to check against the owner it
-- has pinned before it pins the new one. The server can't check the signature. It changes the owner for the
-- owner alone, and a device that finds a new owner without a handover its pinned owner signed refuses the list.
--
-- The list changes hands at rest: under the key its owner last gave out, with nobody still to be taken off.
-- The new owner's device changes the key the next time it is open, which is why the list is marked for it, and
-- only then can the list pass on again. So each key epoch sees at most one handover, and every grant of an
-- epoch is signed by one owner.
--
-- NS003 tells a device that the person it named can't take the list, or nobody can.
begin;

create table public.noticas_list_handovers (
  list_id uuid not null references public.noticas_shared_lists(id) on delete cascade,
  -- The key epoch the list had when it changed hands.
  epoch integer not null check (epoch >= 1),
  -- Not references: the handover is read for as long as the list is there, whatever became of the accounts.
  from_owner uuid not null,
  to_owner uuid not null,
  -- What the old owner signed, as their device wrote it, and the signature. Ten people's addresses and keys fit
  -- many times over.
  payload text not null check (octet_length(payload) between 2 and 32768),
  signature text not null check (signature ~ '^v1\.[A-Za-z0-9_-]{86}$'),
  created_at timestamptz not null default now(),
  primary key (list_id, epoch)
);

alter table public.noticas_list_handovers enable row level security;
revoke all on public.noticas_list_handovers from public, anon, authenticated;
grant select on public.noticas_list_handovers to authenticated;
-- The people on a list read how it came to its owner, also long after: a device that was away follows every
-- handover since the owner it knows.
create policy "Read the handovers of lists shared with this account" on public.noticas_list_handovers
  for select to authenticated using (public.noticas_is_list_member(list_id));

-- The bytes of the images in one folder of the images bucket.
create function public.noticas_image_folder_bytes(p_folder text) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint
  from storage.objects o
  where o.bucket_id = 'noticas-images'
    and o.name collate "C" >= p_folder || '/' and o.name collate "C" < p_folder || '0'
$$;
revoke all on function public.noticas_image_folder_bytes(text) from public, anon, authenticated;

-- Who a list would pass to if its owner deleted it for themself alone, for the owner to be told before they
-- decide, with the key that person signs with for the handover to name. It is the person who has been on the
-- list longest among those who can take it: they have accepted it and can edit it, their account has a key
-- to sign with, they own fewer shared lists than an account may, and their image storage has room for the
-- list's pictures. No row when nobody can.
create function public.noticas_list_heir(p_list_id uuid)
returns table (user_id uuid, signing_key text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_lists l
  join public.noticas_list_members m on m.list_id = l.id
  join auth.users u on u.id = m.user_id
  where l.id = p_list_id and l.owner_id = (select auth.uid())
    and m.user_id <> l.owner_id and m.accepted_at is not null and m.role = 'editor'
    and u.raw_user_meta_data->>'noticas_signing_public_key' is not null
    and (select count(*) from public.noticas_shared_lists o where o.owner_id = m.user_id) < public.noticas_max_owned_shared_lists()
    and public.noticas_image_bytes_of(m.user_id) + public.noticas_image_folder_bytes(l.id::text) <= 104857600
  order by m.accepted_at, m.user_id
  limit 1
$$;

-- Passes a list the caller owns to the person noticas_list_heir names, with the handover the caller's device
-- signed. The caller is off the list from here on and the list is the new owner's at once: the rules that ask
-- who owns a list answer with them, and the list's pictures count toward their storage. The new owner keeps the
-- grant they have until their own device changes the key. Invites that were waiting go on waiting, as the new
-- owner's.
--
-- The signature is the devices' to check. What the handover says is checked here as far as the database knows
-- it, so a device that is behind hands nothing over: it names this list at its epoch, the caller, the new owner
-- and the key the new owner signs with, and the people on the list are exactly the ones it names, which is the
-- record the new owner's device gives the next key by. NS001 says that the list is not at rest or that its
-- people are not the ones named: the caller's device changes the key or reads the people again, and asks again.
create function public.noticas_hand_over_list(p_list_id uuid, p_to uuid, p_epoch integer, p_payload text, p_signature text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  heir uuid;
  heir_key text;
  handover jsonb;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.rotation_due or saved.epoch is distinct from p_epoch or not exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = caller and m.role = 'owner' and m.epoch = saved.epoch
  ) then
    raise exception 'The list is not at rest' using errcode = 'NS001';
  end if;
  select h.user_id, h.signing_key into heir, heir_key from public.noticas_list_heir(p_list_id) h;
  if heir is null or heir is distinct from p_to then
    raise exception 'That person can''t take this list' using errcode = 'NS003';
  end if;

  begin
    handover := p_payload::jsonb;
  exception when others then
    raise exception 'Invalid handover' using errcode = '22023';
  end;
  if jsonb_typeof(handover) is distinct from 'object'
    or handover->>'list' is distinct from p_list_id::text or handover->>'epoch' is distinct from saved.epoch::text
    or handover->>'from' is distinct from caller::text or handover->>'to' is distinct from heir::text
    or handover->>'signingKey' is distinct from heir_key
    or jsonb_typeof(handover->'members') is distinct from 'array' then
    raise exception 'Invalid handover' using errcode = '22023';
  end if;
  -- Everyone on the list is named, and nobody is named as on it who isn't. An address still waiting for its
  -- account is named with `pending` and has no row here.
  if exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id <> caller and not exists (
      select 1 from jsonb_array_elements(handover->'members') e where e->>'id' = m.user_id::text and e->'pending' is null
    )
  ) or exists (
    select 1 from jsonb_array_elements(handover->'members') e
    where e->'pending' is null and not exists (
      select 1 from public.noticas_list_members m
      where m.list_id = p_list_id and m.user_id <> caller and m.user_id::text = e->>'id'
    )
  ) then
    raise exception 'The people on this list have changed' using errcode = 'NS001';
  end if;

  insert into public.noticas_list_handovers (list_id, epoch, from_owner, to_owner, payload, signature)
  values (p_list_id, saved.epoch, caller, heir, p_payload, p_signature);
  update public.noticas_shared_lists l set owner_id = heir, rotation_due = true where l.id = p_list_id;
  -- The trigger on this marks the list for a change of key, as it does when anyone leaves.
  delete from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = caller;
  update public.noticas_list_invites i set invited_by = heir where i.list_id = p_list_id;
end $$;

revoke all on function public.noticas_list_heir(uuid) from public, anon;
revoke all on function public.noticas_hand_over_list(uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.noticas_list_heir(uuid) to authenticated;
grant execute on function public.noticas_hand_over_list(uuid, uuid, integer, text, text) to authenticated;

commit;
