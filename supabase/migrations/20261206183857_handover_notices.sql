-- Shared lists, phase 3: telling someone that a list is theirs now.
--
-- When a list's owner deletes it for themself alone, it passes to someone else on it (the list_handovers
-- migration). The new owner finds out when Noticas is next open on one of their devices, and until then the
-- list's key is not changed, so invites and removals wait. A third notice beside the two of the share_notices
-- migration tells them: the old owner's device asks the invite-email function right after the handover, and the
-- function asks here whether one goes. It goes for a handover the caller made in the last hour, to the person it
-- names, while that person still owns the list, and once per handover. Several lists the same person passes to
-- the same person within an hour are one notice, as with the other two, so a category of lists handed over at
-- once tells them once. Like the others it names the other person and never the list, which the server can't
-- read.
begin;

-- When the new owner was told that the list is theirs.
alter table public.noticas_list_handovers add column told_at timestamptz;

-- As in the share_notices migration, with `owned`: from the old owner, right after a handover, for the person
-- the handover names.
create or replace function public.noticas_claim_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
returns table (recipient_id uuid, recipient_email text, other_email text)
language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  other text;
  first_this_hour boolean;
begin
  if p_caller is null or p_list_id is null then return; end if;
  select u.email::text into other from auth.users u where u.id = p_caller and u.email_confirmed_at is not null;
  if other is null then return; end if;

  if p_kind = 'accepted' then
    select i.invited_by into recipient
    from public.noticas_list_invites i
    join public.noticas_shared_lists l on l.id = i.list_id and l.owner_id = i.invited_by
    where i.list_id = p_list_id and i.accepted_by = p_caller and i.expires_at > now() and i.owner_told_at is null
    for update of i;
    if not found then return; end if;
    first_this_hour := not exists (
      select 1 from public.noticas_list_invites i
      where i.invited_by = recipient and i.accepted_by = p_caller and i.owner_told_at > now() - interval '1 hour'
    );
    update public.noticas_list_invites i set owner_told_at = now()
    where i.list_id = p_list_id and i.accepted_by = p_caller;
  elsif p_kind = 'ready' then
    if p_user_id is null or not exists (
      select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = p_caller
    ) then
      return;
    end if;
    -- Only someone whose yes came before the grant: their row is accepted from the moment it is made.
    perform 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = p_user_id and m.role <> 'owner' and m.ready_told_at is null
      and m.accepted_at > now() - interval '1 hour'
    for update;
    if not found then return; end if;
    recipient := p_user_id;
    first_this_hour := not exists (
      select 1 from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id and l.owner_id = p_caller
      where m.user_id = p_user_id and m.ready_told_at > now() - interval '1 hour'
    );
    update public.noticas_list_members m set ready_told_at = now()
    where m.list_id = p_list_id and m.user_id = p_user_id;
  elsif p_kind = 'owned' then
    -- Only for a handover the caller made in the last hour, to the person it names, while they own the list.
    if p_user_id is null then return; end if;
    perform 1 from public.noticas_list_handovers h
    join public.noticas_shared_lists l on l.id = h.list_id and l.owner_id = h.to_owner
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at is null
      and h.created_at > now() - interval '1 hour'
    for update of h;
    if not found then return; end if;
    recipient := p_user_id;
    first_this_hour := not exists (
      select 1 from public.noticas_list_handovers h
      where h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at > now() - interval '1 hour'
    );
    update public.noticas_list_handovers h set told_at = now()
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id and h.told_at is null;
  else
    return;
  end if;

  if not first_this_hour then return; end if;
  return query
    select u.id, u.email::text, other from auth.users u
    where u.id = recipient and u.email_confirmed_at is not null;
end $$;

-- Gives back a notice that was claimed and could not be sent, so that a later try sends it.
create or replace function public.noticas_release_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'accepted' then
    update public.noticas_list_invites i set owner_told_at = null
    where i.list_id = p_list_id and i.accepted_by = p_caller;
  elsif p_kind = 'ready' then
    update public.noticas_list_members m set ready_told_at = null
    where m.list_id = p_list_id and m.user_id = p_user_id
      and exists (select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = p_caller);
  elsif p_kind = 'owned' then
    update public.noticas_list_handovers h set told_at = null
    where h.list_id = p_list_id and h.from_owner = p_caller and h.to_owner = p_user_id
      and h.created_at > now() - interval '1 hour';
  end if;
end $$;

commit;
