-- Account names: what someone chose to be called, shown to the people they share lists with.
--
-- A name is optional and lives with the account, as noticas_name beside its keys, where the account's own
-- devices write it. It is not encrypted: the server puts it in the emails it sends for that person. An account
-- can write anything there, so nothing reads the field directly. noticas_account_name hands the name out, and
-- only one that fits the rules; the apps hold the same rules (accountName in packages/core). A name appears in
-- emails to other people, so it is short and holds no address and nothing a mail program turns into a link.
begin;

-- The name of an account, or null when it has none or the one it has can't be used. For the functions here and
-- the invite-email function; nobody else may ask for the name behind an account.
create function public.noticas_account_name(p_user_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when char_length(v.name) between 1 and 50
      and v.name !~ '[[:cntrl:]@/\\:<>]' and v.name !~ '\.[[:alnum:]]{2,}' then v.name end
  from (
    select btrim(regexp_replace(u.raw_user_meta_data ->> 'noticas_name', '\s+', ' ', 'g')) as name
    from auth.users u where u.id = p_user_id
  ) v
$$;

-- The names of the people on a shared list, for the people it is shared with. Whoever may know whose list it
-- is gets the owner's name: the people on it, and someone with an open invite to it. Everyone who has accepted
-- the list gets the names of the others who have. Someone who was invited and has not accepted is not named to
-- anybody, so inviting an address doesn't tell who is behind it. People without a name are left out.
create function public.noticas_list_names(p_list_id uuid) returns table (user_id uuid, name text)
language sql stable security definer set search_path = '' as $$
  with caller as (select (select auth.uid()) as id),
  people as (
    select l.owner_id as id
    from public.noticas_shared_lists l, caller
    where l.id = p_list_id and (
      l.owner_id = caller.id or public.noticas_is_list_member(l.id)
      or exists (
        select 1 from public.noticas_list_invites i
        where i.list_id = l.id and i.expires_at > now()
          and (i.accepted_by = caller.id or (i.accepted_by is null and i.email = (select public.noticas_own_email())))
      )
    )
    union
    select m.user_id
    from public.noticas_list_members m, caller
    where m.list_id = p_list_id and m.accepted_at is not null and exists (
      select 1 from public.noticas_list_members own
      where own.list_id = p_list_id and own.user_id = caller.id and own.accepted_at is not null
    )
  )
  select p.id, n.name
  from people p cross join lateral (select public.noticas_account_name(p.id) as name) n
  where n.name is not null
$$;

revoke all on function public.noticas_account_name(uuid) from public, anon, authenticated;
grant execute on function public.noticas_account_name(uuid) to service_role;
revoke all on function public.noticas_list_names(uuid) from public, anon;
grant execute on function public.noticas_list_names(uuid) to authenticated;

commit;
