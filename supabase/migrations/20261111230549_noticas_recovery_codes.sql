begin;

create table public.noticas_recovery_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  wrapped_key text not null check (wrapped_key ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{64}$')
);

alter table public.noticas_recovery_codes enable row level security;

revoke all on public.noticas_recovery_codes from public, anon, authenticated;
grant select, insert on public.noticas_recovery_codes to authenticated;
grant update (wrapped_key) on public.noticas_recovery_codes to authenticated;

create policy "Read own recovery envelope" on public.noticas_recovery_codes
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Create own recovery envelope" on public.noticas_recovery_codes
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Replace own recovery envelope" on public.noticas_recovery_codes
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

commit;
