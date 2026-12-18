-- Returns the workspace revision and metadata-only heads for every shared category and shared list
-- visible to the signed-in account in a single round-trip. Runs as SECURITY INVOKER so all existing
-- Row Level Security policies on noticas_workspaces, noticas_shared_categories, and noticas_shared_lists
-- are enforced identically to direct table queries.
begin;

create or replace function public.noticas_sync_heads()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'workspace_revision', (
      select w.revision
      from public.noticas_workspaces w
      where w.user_id = (select auth.uid())
      limit 1
    ),
    'shared_categories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'owner_id', c.owner_id,
        'epoch', c.epoch,
        'revision', c.revision,
        'rotation_due', c.rotation_due
      ))
      from public.noticas_shared_categories c
    ), '[]'::jsonb),
    'shared_lists', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'owner_id', l.owner_id,
        'epoch', l.epoch,
        'revision', l.revision,
        'rotation_due', l.rotation_due,
        'category_id', l.category_id,
        'deleted_at', l.deleted_at
      ))
      from public.noticas_shared_lists l
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.noticas_sync_heads() from public;
grant execute on function public.noticas_sync_heads() to authenticated;

commit;
