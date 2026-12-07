-- Shared lists: someone on a list reads only the handovers made since they were given it.
--
-- A handover is kept as its owner signed it, and it names everyone who was on the list then, with their
-- addresses, and the addresses still waiting for an account. Every device needs the handovers made while it had
-- the list, to follow them from the owner it pinned to the owner the server names. Someone given the list later
-- pins the owner it has by then, and has no use for an older handover, which names people who may have been
-- taken off the list before their time. So the rule that lets the people on a list read its handovers now
-- leaves out the ones from before the reader's grant was made.
begin;

-- When this account was given the list: its grant was made, by an invite or as the list's first owner. A change
-- of key keeps the row, and someone taken off and invited again starts anew. The rows there are today count as
-- there from the start, so no device loses a handover it has yet to follow.
alter table public.noticas_list_members add column joined_at timestamptz not null default '-infinity';
alter table public.noticas_list_members alter column joined_at set default now();

-- Whether the caller is on the list and was given it no later than `p_since`.
create function public.noticas_is_list_member_since(p_list_id uuid, p_since timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_list_id and m.user_id = (select auth.uid())
      and (m.accepted_at is not null or m.expires_at > now())
      and m.joined_at <= p_since
  )
$$;
revoke all on function public.noticas_is_list_member_since(uuid, timestamptz) from public, anon;
grant execute on function public.noticas_is_list_member_since(uuid, timestamptz) to authenticated;

drop policy "Read the handovers of lists shared with this account" on public.noticas_list_handovers;
create policy "Read the handovers made since this account was given the list" on public.noticas_list_handovers
  for select to authenticated using (public.noticas_is_list_member_since(list_id, created_at));

commit;
