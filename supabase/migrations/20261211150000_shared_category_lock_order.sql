-- A list in a shared category and its category are locked in one order everywhere: the category's row first, then
-- the list's. Deleting the category, the daily job and deleting or restoring a list already took them so. Saving a
-- list took the list's row first, so a save that met a delete or a restore of the same list, or the delete of its
-- category, could each wait for the other, and the database ended one of them with an error (S41).

begin;

-- A list never changes category, so the category is read from the list's row without a lock, locked, and checked
-- again once the list's row is locked.
create or replace function public.noticas_save_shared_list(
  p_id uuid, p_expected_revision uuid, p_new_revision uuid, p_epoch integer, p_ciphertext text
) returns setof public.noticas_shared_lists language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  category public.noticas_shared_categories;
  in_category uuid;
  new_generation bigint;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.category_id into in_category from public.noticas_shared_lists l where l.id = p_id;
  if not found then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if in_category is not null then
    -- Shared, so a change of the category's key waits for the save and a save for the change.
    select c.* into category from public.noticas_shared_categories c where c.id = in_category for share;
  end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_id for update;
  if not found or saved.category_id is distinct from in_category then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.category_id is not null then
    if not exists (
      select 1 from public.noticas_category_members m
      where m.category_id = saved.category_id and m.user_id = caller and m.accepted_at is not null
    ) then
      raise exception 'Not allowed to change this list' using errcode = '42501';
    end if;
  elsif not exists (
    select 1 from public.noticas_list_members m
    where m.list_id = p_id and m.user_id = caller and m.role in ('owner', 'editor') and m.accepted_at is not null
  ) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.revision = p_new_revision then return; end if;
  if saved.revision is distinct from p_expected_revision then
    return next saved;
    return;
  end if;
  if p_epoch is distinct from coalesce(category.epoch, saved.epoch) then
    raise exception 'Wrong list key epoch' using errcode = '22023';
  end if;
  new_generation := public.noticas_shared_list_generation(p_ciphertext);
  if new_generation <= saved.generation then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  update public.noticas_shared_lists l
  set revision = p_new_revision, generation = new_generation, ciphertext = p_ciphertext, epoch = p_epoch
  where l.id = p_id;
  return;
end $$;

-- Deleting and restoring a list read whether it is deleted once both rows are locked, so two of them at once
-- count the category's lists as they stand.
create or replace function public.noticas_delete_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id;
  if not found then return; end if;
  if saved.category_id is null or not public.noticas_is_category_editor(saved.category_id) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = saved.category_id for update;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.deleted_at is not null then return; end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = saved.category_id and l.deleted_at is not null)
    >= public.noticas_max_category_deleted_lists() then
    raise exception 'Recently deleted is full' using errcode = 'NL008';
  end if;
  update public.noticas_shared_lists l set deleted_at = now() where l.id = p_list_id;
end $$;

create or replace function public.noticas_restore_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id;
  if not found or saved.category_id is null or not public.noticas_is_category_editor(saved.category_id) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = saved.category_id for update;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if saved.deleted_at is null then return; end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = saved.category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  update public.noticas_shared_lists l set deleted_at = null where l.id = p_list_id;
end $$;

commit;
