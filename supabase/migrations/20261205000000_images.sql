-- Images in notes and tasks. Each image is a file the device has already encrypted with the image's own key, which
-- is kept in the note or task inside the encrypted workspace. The server sees neither the picture nor the key.
-- A file is named <account id>/<image id> and never changes once written.
begin;

-- The devices shrink an image to at most 1,000,000 bytes before encrypting it; the limit leaves room for the
-- 12-byte IV and 16-byte AES-GCM tag.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('noticas-images', 'noticas-images', false, 1000028, array['application/octet-stream'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The bytes of images the signed-in account keeps. It runs with the caller's rights, so the storage read policy
-- below limits it to the caller's own files.
create function public.noticas_image_bytes() returns bigint
language sql stable security invoker set search_path = ''
as $$
  select coalesce(sum((metadata->>'size')::bigint), 0)::bigint
  from storage.objects
  where bucket_id = 'noticas-images'
    and name collate "C" like (select auth.uid())::text || '/%'
$$;

revoke all on function public.noticas_image_bytes() from public, anon;
grant execute on function public.noticas_image_bytes() to authenticated;

create policy "Read own images" on storage.objects
  for select to authenticated
  using (bucket_id = 'noticas-images' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Each account keeps up to 100 MiB of images. The check runs before the new file counts, so an account can pass
-- the limit by at most one file.
create policy "Add own images within the quota" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'noticas-images'
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    and public.noticas_image_bytes() < 104857600
  );

create policy "Delete own images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'noticas-images' and (storage.foldername(name))[1] = (select auth.uid())::text);

commit;
