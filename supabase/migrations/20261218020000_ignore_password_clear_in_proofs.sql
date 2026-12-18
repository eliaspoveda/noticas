begin;

-- Confirming an email clears the pre-confirmation password (noticas_confirmed_address_owns_account), so
-- encrypted_password transitions from non-empty to null. That is not a password change; only replacing one
-- non-empty password with another records password_changed_at.
drop trigger if exists noticas_note_password_change on auth.users;

create trigger noticas_note_password_change after update of encrypted_password on auth.users
  for each row when (
    coalesce(old.encrypted_password, '') <> ''
    and coalesce(new.encrypted_password, '') <> ''
    and new.encrypted_password is distinct from old.encrypted_password
  )
  execute function public.noticas_note_password_change();

commit;
