-- Shared lists, phase 2: who shared a list, for the people it is shared with.
--
-- An invite names its sender while it is open (noticas_list_invite_sender). Once the owner's device has stored
-- the grant, the invite is used up, and the invited person's app opens the list to name it and asks here whose
-- list it is: "pat@example.com shared Groceries with you". Only someone on the list is told, or someone who holds
-- a grant they can still answer. People on a shared list see each other's addresses, so this tells them nothing
-- the list isn't meant to show.
create function public.noticas_list_owner_email(p_list_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
  from public.noticas_shared_lists l join auth.users u on u.id = l.owner_id
  where l.id = p_list_id and public.noticas_is_list_member(l.id)
$$;

revoke all on function public.noticas_list_owner_email(uuid) from public, anon;
grant execute on function public.noticas_list_owner_email(uuid) to authenticated;
