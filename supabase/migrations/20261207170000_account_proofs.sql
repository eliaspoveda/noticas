begin;

-- What deleting an account needs to know about how recently, and how, someone proved they own it. A sign-in from
-- the last few minutes is that proof, but a session alone can produce one in two ways, and both are recorded here so
-- the delete-account function can leave them out:
--
-- * a signed-in device can ask for a one-time sign-in token, which is how signing in by QR code works, and a session
--   opened with that token looks like a sign-in by an emailed code;
-- * such a session may set a new password without giving the current one, and signing in with the new password
--   looks like any other.
--
-- Only the service role reads or writes this. The rows go with the account.
create table public.noticas_account_proofs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- When the account's password last changed. Its first password is not a change.
  password_changed_at timestamptz,
  -- When a signed-in device was last given a one-time sign-in token for the account.
  sign_in_token_at timestamptz
);

alter table public.noticas_account_proofs enable row level security;
revoke all on public.noticas_account_proofs from public, anon, authenticated;
grant select on public.noticas_account_proofs to service_role;

create function public.noticas_note_password_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.noticas_account_proofs (user_id, password_changed_at) values (new.id, statement_timestamp())
  on conflict (user_id) do update set password_changed_at = excluded.password_changed_at;
  return null;
end $$;

revoke all on function public.noticas_note_password_change() from public, anon, authenticated;

create trigger noticas_note_password_change after update of encrypted_password on auth.users
  for each row when (coalesce(old.encrypted_password, '') <> '' and new.encrypted_password is distinct from old.encrypted_password)
  execute function public.noticas_note_password_change();

-- Called by the qr-sign-in function before it makes a token, so there is no token without its record.
create function public.noticas_note_sign_in_token(p_user_id uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.noticas_account_proofs (user_id, sign_in_token_at) values (p_user_id, statement_timestamp())
  on conflict (user_id) do update set sign_in_token_at = excluded.sign_in_token_at;
$$;

revoke all on function public.noticas_note_sign_in_token(uuid) from public, anon, authenticated;
grant execute on function public.noticas_note_sign_in_token(uuid) to service_role;

commit;
