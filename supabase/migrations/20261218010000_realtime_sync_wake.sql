-- Expose workspace, shared category, and shared list change events to Supabase Realtime so open
-- clients can wake up immediately when another device saves, while keeping all existing RLS policies
-- enforced on Realtime subscriptions.
begin;

do $$
begin
  alter publication supabase_realtime add table public.noticas_workspaces;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.noticas_shared_categories;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.noticas_shared_lists;
exception
  when duplicate_object then null;
end $$;

commit;
