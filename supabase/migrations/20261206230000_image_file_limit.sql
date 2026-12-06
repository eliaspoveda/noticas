-- An account keeps at most 2,000 image files next to its 100 MiB, counted like the bytes: its own folder and
-- the folders of the lists it owns. Before, one-byte files had no limit, and each upload added up all of them.
--
-- The storage rules check before the new file counts, and parallel uploads don't see each other's files, so
-- near a limit they could all pass. A trigger now checks again in the transaction that saves the file, after
-- taking a lock for the account that owns the folder, so uploads to one account's storage pass the check one
-- at a time and each sees the files saved before it. An account still passes a limit by at most one file.
begin;

-- The number of image files an account keeps: its own folder and the folders of the lists it owns.
create function public.noticas_image_files_of(p_owner uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*)
  from (
    select p_owner::text as name
    union all
    select l.id::text from public.noticas_shared_lists l where l.owner_id = p_owner
  ) folder
  join storage.objects o on o.bucket_id = 'noticas-images'
    -- Every name that starts with the folder and a slash; '0' is the character after it.
    and o.name collate "C" >= folder.name || '/' and o.name collate "C" < folder.name || '0'
$$;

-- The signed-in account's number of files, for a device to tell why an upload was refused.
create function public.noticas_image_files() returns bigint
language sql stable security definer set search_path = '' as $$
  select public.noticas_image_files_of((select auth.uid()))
$$;

-- Whether an account's image storage takes another file.
create function public.noticas_image_room(p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.noticas_image_files_of(p_owner) < 2000 and public.noticas_image_bytes_of(p_owner) < 104857600
$$;

drop policy "Add own images within the quota" on storage.objects;
create policy "Add own images within the quota" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'noticas-images'
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    -- The policy runs with the caller's rights, so it asks through the functions that count the caller's own.
    and public.noticas_image_files() < 2000 and public.noticas_image_bytes() < 104857600
  );

-- The number of files in one folder of the images bucket.
create function public.noticas_image_folder_files(p_folder text) returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*)
  from storage.objects o
  where o.bucket_id = 'noticas-images'
    and o.name collate "C" >= p_folder || '/' and o.name collate "C" < p_folder || '0'
$$;

-- Taking a list needs room for its files as well as its bytes, so a handover leaves nobody past either limit.
-- As before list_handovers, apart from the line that counts the files.
create or replace function public.noticas_list_heir(p_list_id uuid)
returns table (user_id uuid, signing_key text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.raw_user_meta_data->>'noticas_signing_public_key'
  from public.noticas_shared_lists l
  join public.noticas_list_members m on m.list_id = l.id
  join auth.users u on u.id = m.user_id
  where l.id = p_list_id and l.owner_id = (select auth.uid())
    and m.user_id <> l.owner_id and m.accepted_at is not null and m.role = 'editor'
    and u.raw_user_meta_data->>'noticas_signing_public_key' is not null
    and (select count(*) from public.noticas_shared_lists o where o.owner_id = m.user_id) < public.noticas_max_owned_shared_lists()
    and public.noticas_image_bytes_of(m.user_id) + public.noticas_image_folder_bytes(l.id::text) <= 104857600
    and public.noticas_image_files_of(m.user_id) + public.noticas_image_folder_files(l.id::text) <= 2000
  order by m.accepted_at, m.user_id
  limit 1
$$;

create or replace function public.noticas_can_add_list_image(p_folder text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.noticas_is_list_editor(l.id) and public.noticas_image_room(l.owner_id)
  from public.noticas_shared_lists l where l.id = public.noticas_image_folder_list(p_folder)
$$;

-- Runs for every new file of the images bucket, also when Storage writes it with its own rights after the rules
-- passed. Refuses as the rules do, which Storage answers with 403.
create function public.noticas_hold_image_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  folder uuid := public.noticas_image_folder_list(split_part(new.name, '/', 1));
  owner uuid;
begin
  -- A folder named for neither a list nor an account belongs to nobody; the rules let no device write there.
  if folder is null then return new; end if;
  -- Found by the list's key: a folder compared as text would read every shared list for each upload.
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = folder;
  owner := coalesce(owner, folder);
  -- Held until the transaction ends, so the next upload for this account counts the file saved here.
  perform pg_advisory_xact_lock(hashtextextended('noticas-images:' || owner::text, 0));
  if not public.noticas_image_room(owner) then
    raise exception 'Image storage is full' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger noticas_hold_image_quota
  before insert on storage.objects
  for each row when (new.bucket_id = 'noticas-images')
  execute function public.noticas_hold_image_quota();

revoke all on function public.noticas_image_files_of(uuid) from public, anon, authenticated;
revoke all on function public.noticas_image_room(uuid) from public, anon, authenticated;
revoke all on function public.noticas_image_folder_files(text) from public, anon, authenticated;
revoke all on function public.noticas_hold_image_quota() from public, anon, authenticated;
revoke all on function public.noticas_image_files() from public, anon;
grant execute on function public.noticas_image_files() to authenticated;

commit;
