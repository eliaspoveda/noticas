-- Share notices: `owned` goes. It told someone a list had passed to them, and only apps from before the
-- handover_consent migration, which handed lists over without asking, sent it; none does now. The functions are as
-- in the share_notice_lock and handover_consent migrations without it, and the handovers lose the column that
-- recorded it.
begin;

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
    -- One at a time between the two, so notices for several lists can't each be the first of the hour.
    perform pg_advisory_xact_lock(hashtextextended('noticas-share-notice:accepted:' || p_caller::text || ':' || recipient::text, 0));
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
    -- One at a time between the two, so notices for several lists can't each be the first of the hour.
    perform pg_advisory_xact_lock(hashtextextended('noticas-share-notice:ready:' || p_caller::text || ':' || p_user_id::text, 0));
    first_this_hour := not exists (
      select 1 from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id and l.owner_id = p_caller
      where m.user_id = p_user_id and m.ready_told_at > now() - interval '1 hour'
    );
    update public.noticas_list_members m set ready_told_at = now()
    where m.list_id = p_list_id and m.user_id = p_user_id;
  elsif p_kind = 'asked' then
    -- Only for an open request the caller made in the last hour, to the person it names, while they own the list.
    if p_user_id is null then return; end if;
    perform 1 from public.noticas_list_handover_requests r
    join public.noticas_shared_lists l on l.id = r.list_id and l.owner_id = r.from_owner
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id and r.told_at is null
      and r.declined_at is null and r.created_at > now() - interval '1 hour'
    for update of r;
    if not found then return; end if;
    recipient := p_user_id;
    perform pg_advisory_xact_lock(hashtextextended('noticas-handover-notice:' || p_caller::text || ':' || p_user_id::text, 0));
    first_this_hour := not exists (
      select 1 from public.noticas_list_handover_notice_times t
      where t.from_owner = p_caller and t.to_user = p_user_id and t.told_at > now() - interval '1 hour'
    );
    update public.noticas_list_handover_requests r set told_at = now()
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id and r.told_at is null;
    if first_this_hour then
      insert into public.noticas_list_handover_notice_times as t (from_owner, to_user, told_at)
      values (p_caller, p_user_id, now())
      on conflict (from_owner, to_user) do update set told_at = excluded.told_at;
    end if;
  else
    return;
  end if;

  if not first_this_hour then return; end if;
  return query
    select u.id, u.email::text, other from auth.users u
    where u.id = recipient and u.email_confirmed_at is not null;
end $$;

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
  elsif p_kind = 'asked' then
    update public.noticas_list_handover_requests r set told_at = null
    where r.list_id = p_list_id and r.from_owner = p_caller and r.to_user = p_user_id
      and r.created_at > now() - interval '1 hour';
    delete from public.noticas_list_handover_notice_times t
    where t.from_owner = p_caller and t.to_user = p_user_id and t.told_at > now() - interval '1 hour';
  end if;
end $$;

alter table public.noticas_list_handovers drop column told_at;

commit;
