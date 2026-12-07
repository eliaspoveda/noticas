-- Shared lists: an owner's device can rebuild its record of the people on a list (review finding S10).
--
-- The owner's record of who is on a list, and the pointer that holds it, live in the owner's encrypted workspace.
-- A device that finds the record lost, or the pointer gone while the list is still on the server, rebuilds them
-- from the grants on the list, keeping only those its own signing key signed. A grant is signed over its
-- person's public key, which the row doesn't hold. This gives the list's owner, and nobody else, the account,
-- address and public key of each person on the list, so the device can check each grant against its own
-- signature. A key the server makes up fails that check, so the server still can't choose who holds the list's
-- key; the address only labels the person, as the address an invite was sent to does.
begin;

create function public.noticas_list_people_keys(p_list_id uuid)
returns table (user_id uuid, email text, public_key text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, u.raw_user_meta_data->>'noticas_public_key'
  from public.noticas_shared_lists l
  join public.noticas_list_members m on m.list_id = l.id
  join auth.users u on u.id = m.user_id
  where l.id = p_list_id and l.owner_id = (select auth.uid()) and m.user_id <> l.owner_id
$$;

revoke all on function public.noticas_list_people_keys(uuid) from public, anon;
grant execute on function public.noticas_list_people_keys(uuid) to authenticated;

commit;
