-- Shared lists, phase 4: what deleting an account does to the lists it shares.
--
-- Deleting an account deletes every shared list it owns for everyone on it, and takes it off the lists others
-- share with it (the shared_lists migration's cascades). Signed in and unlocked, the app sees the lists on the
-- board and warns from them. "Delete account and start over" on the password-reset screen runs with nothing
-- unlocked, so it asks here instead: how many shared lists the account owns, how many people are on them, and
-- how many lists of other people's it is on. The counts say nothing about what the lists hold.
begin;

-- For the signed-in account alone; no row for a caller who isn't signed in. People are counted once however
-- many of the account's lists they are on, and only those who accepted: an unanswered invite loses nobody a list.
create function public.noticas_account_shared_lists()
returns table (owned_lists integer, owned_people integer, joined_lists integer)
language sql stable security definer set search_path = '' as $$
  select
    (select count(*) from public.noticas_shared_lists l where l.owner_id = a.me)::integer,
    (select count(distinct m.user_id) from public.noticas_shared_lists l
      join public.noticas_list_members m on m.list_id = l.id
      where l.owner_id = a.me and m.user_id <> a.me and m.accepted_at is not null)::integer,
    (select count(*) from public.noticas_list_members m
      join public.noticas_shared_lists l on l.id = m.list_id
      where m.user_id = a.me and l.owner_id <> a.me and m.accepted_at is not null)::integer
  from (select (select auth.uid()) as me) a
  where a.me is not null
$$;

revoke all on function public.noticas_account_shared_lists() from public, anon;
grant execute on function public.noticas_account_shared_lists() to authenticated;

commit;
