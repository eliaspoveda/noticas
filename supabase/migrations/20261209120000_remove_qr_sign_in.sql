begin;

-- Signing in by QR code is gone. What a sign-in in progress left here was sealed and lived for minutes, so dropping
-- it loses nothing; a page still showing a code gets an error and its person signs in with the password.
--
-- The record of sign-in tokens in noticas_account_proofs stays for now: a token given out just before the qr-sign-in
-- function was deleted could still open a session, and deleting an account has to keep leaving such a sign-in out.

drop function public.noticas_answer_qr_sign_in(text, text);
drop function public.noticas_offer_qr_sign_in(text);
drop function public.noticas_request_qr_sign_in(text, text);
drop function public.noticas_start_qr_sign_in(text, text);
drop function public.noticas_reveal_qr_sign_in(text, text);
drop function public.noticas_qr_sign_in_messages(text);
drop function public.noticas_take_qr_sign_in(text);
drop function public.noticas_qr_sign_in_waiting(text);
drop function public.noticas_qr_sign_in_room(uuid);
drop table public.noticas_qr_sign_ins;

commit;
