begin;

-- An account belongs to whoever proves its address, not to whoever typed the address first. Auth keeps the
-- password and the details of the first sign-up for an address and ignores later ones, so someone could sign up with
-- another person's address, never confirm it, and be left with a working password and their own keys on the account
-- once the address's owner confirmed it.
--
-- So nothing chosen before the proof survives it. At the moment the address is confirmed the password is removed,
-- and while a confirmed account has no password it holds none of the Noticas details either: the keys, the password
-- envelope, the name. The device that entered the code is the only one signed in, and it sets the password and the
-- keys with that session. Auth writes the details back from its own copy right after it confirms the address, which
-- is why the second rule goes by the account's state and not by the moment.
--
-- Before the proof there is no session for the account, so it has no sessions and no rows to clear.
--
-- An account made confirmed by the service role, as the local test accounts are, was never sent a code and keeps
-- what it was made with.
create function public.noticas_confirmed_address_owns_account() returns trigger
language plpgsql set search_path = '' as $$
declare
  kept jsonb;
begin
  if tg_op = 'UPDATE' and old.email_confirmed_at is null and new.email_confirmed_at is not null
    and old.confirmation_sent_at is not null then
    new.encrypted_password := null;
  end if;
  if new.email_confirmed_at is not null and coalesce(new.encrypted_password, '') = ''
    and new.raw_user_meta_data is not null and jsonb_typeof(new.raw_user_meta_data) = 'object' then
    select coalesce(jsonb_object_agg(d.key, d.value), '{}') into kept
    from jsonb_each(new.raw_user_meta_data) d where d.key not like 'noticas\_%';
    new.raw_user_meta_data := kept;
  end if;
  return new;
end $$;

revoke all on function public.noticas_confirmed_address_owns_account() from public, anon, authenticated;

create trigger noticas_confirmed_address_owns_account before insert or update on auth.users
  for each row execute function public.noticas_confirmed_address_owns_account();

commit;
