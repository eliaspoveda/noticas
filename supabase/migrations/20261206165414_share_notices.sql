-- Shared lists, phase 3: telling people when an invite moves on while they are not looking.
--
-- Someone who signs up with an invited address can say yes before the list can reach them, because only the
-- owner's device can hand over its key. Two notices keep that wait short: the owner is told that the person
-- accepted, and to open Noticas; the person is told when the list is ready. Each goes as a push to the
-- account's browsers, or by email when none takes it. Neither names the list, which the server can't read.
-- The invite-email function sends them and asks here first, so each is sent once, and several lists between
-- the same two people within an hour are one notice.
begin;

-- When the owner was told that this invite was accepted.
alter table public.noticas_list_invites add column owner_told_at timestamptz;
-- When this person was told that the list they had accepted is ready.
alter table public.noticas_list_members add column ready_told_at timestamptz;

-- Asked by the invite-email function for the signed-in account that calls it. `accepted` comes from the person
-- who said yes to an invite that still waits for its grant, and is for the list's owner. `ready` comes from the
-- owner, right after their device stored the grant of someone who had said yes already, and is for that person.
-- Returns one row when a notice is to be sent now: whom it is for and who the other person is. It counts as
-- sent from here on; the function gives it back with noticas_release_share_notice if nothing could be sent.
create function public.noticas_claim_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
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
  else
    return;
  end if;

  if not first_this_hour then return; end if;
  return query
    select u.id, u.email::text, other from auth.users u
    where u.id = recipient and u.email_confirmed_at is not null;
end $$;

-- Gives back a notice that was claimed and could not be sent, so that a later try sends it.
create function public.noticas_release_share_notice(p_caller uuid, p_list_id uuid, p_kind text, p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind = 'accepted' then
    update public.noticas_list_invites i set owner_told_at = null
    where i.list_id = p_list_id and i.accepted_by = p_caller;
  elsif p_kind = 'ready' then
    update public.noticas_list_members m set ready_told_at = null
    where m.list_id = p_list_id and m.user_id = p_user_id
      and exists (select 1 from public.noticas_shared_lists l where l.id = p_list_id and l.owner_id = p_caller);
  end if;
end $$;

revoke all on function public.noticas_claim_share_notice(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.noticas_release_share_notice(uuid, uuid, text, uuid) from public, anon, authenticated;
-- The invite-email function is the only caller.
grant execute on function public.noticas_claim_share_notice(uuid, uuid, text, uuid) to service_role;
grant execute on function public.noticas_release_share_notice(uuid, uuid, text, uuid) to service_role;

commit;
