-- A 1 MiB JSON backup plus a 16-byte AES-GCM tag, encoded as unpadded
-- base64url with the 20-byte version and IV prefix used by the client.
alter table public.noticas_workspaces
  add constraint noticas_workspaces_ciphertext_size
  check (octet_length(ciphertext) <= 1398143);
