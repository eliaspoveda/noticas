begin;

-- Signing in by QR code now has both devices show the same six digits, which the person compares before the
-- signed-in device sends anything. For that the two devices first swap public keys through the row for the code's ID:
-- the device that scanned the code leaves its key (the hello, kept in request), and the device showing the code
-- answers with the key its code committed to (the reveal). Both are sealed with a secret that only travelled in the
-- QR code, so the server can't read or swap them. Only then can the row be answered.
--
-- When the device signing in shows the code, the signed-in device that scans it starts the row with its hello
-- (noticas_start_qr_sign_in). When the signed-in device shows the code it offers the ID as before
-- (noticas_offer_qr_sign_in) and the device signing in leaves its hello (noticas_request_qr_sign_in). Either way the
-- device showing the code reveals (noticas_reveal_qr_sign_in), each reads what the other left
-- (noticas_qr_sign_in_messages), and the answer and its collection are as before.

alter table public.noticas_qr_sign_ins
  add column reveal text check (length(reveal) <= 1024 and reveal ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$');

-- A signed-in device scanned the code of a device signing in. Only the first to scan a code counts: false means
-- the code was already used.
create function public.noticas_start_qr_sign_in(p_id text, p_hello text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := (select auth.uid());
  saved integer;
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_hello is null then raise exception 'Hello required' using errcode = '22004'; end if;
  perform public.noticas_qr_sign_in_room(owner);
  insert into public.noticas_qr_sign_ins (id, user_id, request, expires_at)
  values (p_id, owner, p_hello, statement_timestamp() + interval '3 minutes')
  on conflict (id) do nothing;
  get diagnostics saved = row_count;
  return saved = 1;
end;
$$;

-- The device showing the code answers the hello, once. Whoever knows the ID may leave it: the device signing in is
-- not signed in yet, and a reveal that isn't the key the code committed to is refused by the device that reads it.
-- The person then has three minutes to compare the digits and confirm.
create function public.noticas_reveal_qr_sign_in(p_id text, p_reveal text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  saved integer;
begin
  if p_reveal is null then return false; end if;
  update public.noticas_qr_sign_ins set reveal = p_reveal, expires_at = statement_timestamp() + interval '3 minutes'
  where id = p_id and request is not null and reveal is null and envelope is null and expires_at > statement_timestamp();
  get diagnostics saved = row_count;
  return saved = 1;
end;
$$;

-- The hello and the reveal left for an ID so far, for the two devices that know it. Null once the row is gone.
create function public.noticas_qr_sign_in_messages(p_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('request', request, 'reveal', reveal) from public.noticas_qr_sign_ins
  where id = p_id and expires_at > statement_timestamp();
$$;

-- Answers a sign-in this account started or offered, once the keys were swapped and while it lasts. Returns false
-- otherwise. Answering again, as a retry does, replaces the answer.
create or replace function public.noticas_answer_qr_sign_in(p_id text, p_envelope text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := (select auth.uid());
  saved integer;
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_envelope is null then raise exception 'Answer required' using errcode = '22004'; end if;
  update public.noticas_qr_sign_ins set envelope = p_envelope, expires_at = statement_timestamp() + interval '2 minutes'
  where id = p_id and user_id = owner and reveal is not null and expires_at > statement_timestamp();
  get diagnostics saved = row_count;
  return saved = 1;
end;
$$;

-- Replaced by noticas_qr_sign_in_messages.
drop function public.noticas_qr_sign_in_request(text);

revoke execute on function public.noticas_start_qr_sign_in(text, text), public.noticas_reveal_qr_sign_in(text, text),
  public.noticas_qr_sign_in_messages(text) from public, anon, authenticated;
grant execute on function public.noticas_start_qr_sign_in(text, text) to authenticated;
grant execute on function public.noticas_reveal_qr_sign_in(text, text), public.noticas_qr_sign_in_messages(text)
  to anon, authenticated;

commit;
