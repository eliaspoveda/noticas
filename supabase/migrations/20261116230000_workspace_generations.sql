-- Encrypted workspaces now carry a generation that increases with every upload, so devices can
-- recognise an older snapshot, for example after a database restore.
-- Every new write must use the v2 format. Existing rows keep v1 until their next save.
begin;

alter table public.noticas_workspaces drop constraint noticas_workspaces_ciphertext_check;
alter table public.noticas_workspaces add constraint noticas_workspaces_ciphertext_format
  check (ciphertext ~ '^v2\.[1-9][0-9]{0,14}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$') not valid;

-- A 1 MiB JSON backup plus a 16-byte AES-GCM tag, encoded as unpadded base64url with the
-- version, the longest generation and the IV prefix used by the client.
alter table public.noticas_workspaces drop constraint noticas_workspaces_ciphertext_size;
alter table public.noticas_workspaces add constraint noticas_workspaces_ciphertext_size
  check (octet_length(ciphertext) <= 1398159);

commit;
