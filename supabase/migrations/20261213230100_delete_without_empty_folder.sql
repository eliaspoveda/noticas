-- Remove the NS002 storage-empty precondition from shared list and shared category delete/purge RPCs.
-- Clients must delete database rows atomically BEFORE performing best-effort storage cleanup so failed
-- deletions, concurrent handovers, or concurrent restores never leave a live list with wiped images.
-- Any files left behind in orphaned folders no longer count toward any account's quota and are reclaimed
-- by the clear-orphan-images job. Older clients that empty storage first remain fully compatible.
begin;

create or replace function public.noticas_delete_shared_list(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform public.noticas_refuse_category_list(p_id);
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = p_id for update;
  if not found then return; end if;
  if owner <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  delete from public.noticas_shared_lists l where l.id = p_id;
end $$;

create or replace function public.noticas_delete_shared_category(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select c.owner_id into owner from public.noticas_shared_categories c where c.id = p_id for update;
  if not found then return; end if;
  if owner <> caller then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  delete from public.noticas_shared_categories c where c.id = p_id;
end $$;

create or replace function public.noticas_purge_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found then return; end if;
  if saved.category_id is null or saved.owner_id <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.deleted_at is null then
    raise exception 'Delete the list first' using errcode = '22023';
  end if;
  delete from public.noticas_shared_lists l where l.id = p_list_id;
end $$;

commit;
