-- Only treat an existing category list row as an idempotent retry of noticas_create_category_list when it is
-- still live in the same category and matches the caller's revision. A soft-deleted row or a different revision
-- is a collision and must raise 23505 instead of silently returning 200 without updating the ciphertext or key.
begin;

create or replace function public.noticas_create_category_list(
  p_category_id uuid, p_list_id uuid, p_revision uuid, p_epoch integer, p_ciphertext text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  category public.noticas_shared_categories;
  existing public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_list_id is null then raise exception 'Invalid shared list' using errcode = '22023'; end if;
  select c.* into category from public.noticas_shared_categories c where c.id = p_category_id for update;
  if not found or not exists (
    select 1 from public.noticas_category_members m
    where m.category_id = p_category_id and m.user_id = caller and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this category' using errcode = '42501';
  end if;
  select l.* into existing from public.noticas_shared_lists l where l.id = p_list_id;
  if found then
    if existing.category_id = p_category_id
      and existing.revision = p_revision
      and existing.deleted_at is null then
      return;
    end if;
    raise exception 'Shared list already exists' using errcode = '23505';
  end if;
  if p_epoch is distinct from category.epoch then
    raise exception 'Wrong category key epoch' using errcode = '22023';
  end if;
  if public.noticas_id_is_taken(p_list_id) or public.noticas_image_folder_has_files(p_list_id::text) then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = p_category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext, category_id)
  values (p_list_id, category.owner_id, p_epoch, p_revision, public.noticas_shared_list_generation(p_ciphertext),
    p_ciphertext, p_category_id);
end $$;

commit;
