-- Shared lists: a waiting invite finishes for the person who said yes to it, also after they change their address
-- (review finding S13).
--
-- An invite to an address with no account waits until someone signs up with it and says yes, which records them
-- as the account that accepted it. The owner's device then asks noticas_invite_to_list for that account's key, and
-- the function looked the account up by the invited address alone. Someone who changed their address after saying
-- yes was no longer found, so the invite waited its 30 days and nobody could be given the list. Now the account
-- that accepted the invite is the one named, whatever its address is; an invite nobody has answered is still looked
-- up by its address. The rest of the function is as it was.
begin;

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

  -- Someone who already said yes to the invite is the account behind it, also once they have changed their address.
  select i.accepted_by into accepted from public.noticas_list_invites i
  where i.list_id = p_list_id and i.email = address and i.expires_at > now();

  return query
    select u.id, u.raw_user_meta_data->>'noticas_public_key'
    from auth.users u
    where u.raw_user_meta_data->>'noticas_public_key' ~ '^v1\.[A-Za-z0-9_-]{87}$'
      and (u.id = accepted or (accepted is null and u.email = address and u.email_confirmed_at is not null))
    order by u.created_at limit 1;
end $$;

commit;
