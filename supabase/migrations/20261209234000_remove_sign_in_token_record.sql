begin;

-- The qr-sign-in function is gone, so nothing hands a signed-in device a sign-in token any more, and deleting an
-- account no longer looks for one.
--
-- Apply this after deploying the delete-account function that stopped reading the column: the one before it
-- refuses every deletion once the column is gone.

drop function public.noticas_note_sign_in_token(uuid);
alter table public.noticas_account_proofs drop column sign_in_token_at;

commit;
