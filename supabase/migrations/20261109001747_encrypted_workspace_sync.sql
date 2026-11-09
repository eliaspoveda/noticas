begin;

create table public.noticas_workspaces (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision uuid not null,
  ciphertext text not null check (ciphertext ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$')
);

alter table public.noticas_workspaces enable row level security;

revoke all on public.noticas_workspaces from public, anon, authenticated;
grant select, insert on public.noticas_workspaces to authenticated;
grant update (revision, ciphertext) on public.noticas_workspaces to authenticated;

create policy "Read own workspace" on public.noticas_workspaces
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Create own workspace" on public.noticas_workspaces
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Update own workspace" on public.noticas_workspaces
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

commit;
