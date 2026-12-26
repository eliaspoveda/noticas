-- Publish only lightweight sync metadata (omitting ciphertext and generation) on Supabase
-- Realtime so connected clients receive small wake-up signals instead of full encrypted blobs.
-- Primary key columns (user_id / id) and RLS policy columns are preserved so Realtime authorization
-- and row filtering continue to work unchanged.
begin;

alter publication supabase_realtime set table
  public.noticas_workspaces (user_id, revision),
  public.noticas_shared_categories (id, owner_id, epoch, revision, rotation_due),
  public.noticas_shared_lists (id, owner_id, epoch, revision, rotation_due, category_id, deleted_at);

commit;
