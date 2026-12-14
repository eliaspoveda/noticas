-- Bound the initial generation in noticas_create_category_list to at most noticas_max_list_generation_step()
-- so an editor cannot insert a category list near the 15-digit envelope ceiling and freeze future saves or
-- key rotations, and acquire the category FOR UPDATE lock before checking noticas_is_category_editor in
-- noticas_delete_category_list and noticas_restore_category_list to avoid membership-change TOCTOU races.
begin;

create or replace function public.noticas_create_category_list(
  p_category_id uuid, p_list_id uuid, p_revision uuid, p_epoch integer, p_ciphertext text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  category public.noticas_shared_categories;
  existing public.noticas_shared_lists;
  initial_generation bigint;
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
  initial_generation := public.noticas_shared_list_generation(p_ciphertext);
  if initial_generation > public.noticas_max_list_generation_step() then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  if (select count(*) from public.noticas_shared_lists l where l.category_id = p_category_id and l.deleted_at is null)
    >= public.noticas_max_category_lists() then
    raise exception 'Category is full' using errcode = 'NL007';
  end if;
  insert into public.noticas_shared_lists (id, owner_id, epoch, revision, generation, ciphertext, category_id)
  values (p_list_id, category.owner_id, p_epoch, p_revision, initial_generation, p_ciphertext, p_category_id);
end $$;

create or replace function public.noticas_delete_category_list(p_list_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  in_category uuid;
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.category_id into in_category from public.noticas_shared_lists l where l.id = p_list_id;
  if not found then return; end if;
  if in_category is null then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = in_category for update;
  if not public.noticas_is_category_editor(in_category) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.deleted_at is not null then return; end if;
  if saved.category_id is distinct from in_category then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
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
  in_category uuid;
  saved public.noticas_shared_lists;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.category_id into in_category from public.noticas_shared_lists l where l.id = p_list_id;
  if not found or in_category is null then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  perform 1 from public.noticas_shared_categories c where c.id = in_category for update;
  if not public.noticas_is_category_editor(in_category) then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or saved.category_id is distinct from in_category then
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
