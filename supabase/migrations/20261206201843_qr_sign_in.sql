begin;

-- Signing in by QR code, whichever device has the camera. Everything kept here is sealed with keys that only ever
-- travelled in a QR code, from screen to camera, so the server can't read any of it.
--
-- A device signing in shows a code; a signed-in device that scans it answers the code's ID with a sealed one-time
-- sign-in token and workspace key (noticas_answer_qr_sign_in).
--
-- Or a signed-in device shows a code and offers its ID (noticas_offer_qr_sign_in). The device signing in scans it and
-- leaves a sealed request for that ID (noticas_request_qr_sign_in); the signed-in device reads it
-- (noticas_qr_sign_in_request), asks the person, and answers as above.
--
-- Either way the device signing in, not signed in yet, collects the answer once by the ID (noticas_take_qr_sign_in).
-- An ID is 16 random bytes, so nobody can find one without seeing its code.

create table public.noticas_qr_sign_ins (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{22}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  request text check (length(request) <= 1024 and request ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'),
  envelope text check (
    length(envelope) <= 2048 and envelope ~ '^v1\.[A-Za-z0-9_-]{87}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'
  ),
  expires_at timestamptz not null
);
create index noticas_qr_sign_ins_user on public.noticas_qr_sign_ins (user_id);
create index noticas_qr_sign_ins_expires on public.noticas_qr_sign_ins (expires_at);
alter table public.noticas_qr_sign_ins enable row level security;
revoke all on public.noticas_qr_sign_ins from public, anon, authenticated;

-- An account keeps a few sign-ins going at once, as codes shown on two devices are; more is someone pushing.
create function public.noticas_qr_sign_in_room(p_owner uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_qr_sign_ins where expires_at <= statement_timestamp();
  if (select count(*) from public.noticas_qr_sign_ins where user_id = p_owner) >= 5 then
    raise exception 'Too many sign-ins at once' using errcode = '54000';
  end if;
end;
$$;

-- Answers a code. Returns false when another account already answered it. The same account answering again, as a
-- retry does, replaces its answer, and answering its own offer fills it in.
create function public.noticas_answer_qr_sign_in(p_id text, p_envelope text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := (select auth.uid());
  saved integer;
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_envelope is null then raise exception 'Answer required' using errcode = '22004'; end if;
  if not exists (select 1 from public.noticas_qr_sign_ins where id = p_id and user_id = owner) then
    perform public.noticas_qr_sign_in_room(owner);
  end if;
  insert into public.noticas_qr_sign_ins (id, user_id, envelope, expires_at)
  values (p_id, owner, p_envelope, statement_timestamp() + interval '2 minutes')
  on conflict (id) do update set envelope = excluded.envelope, expires_at = excluded.expires_at
    where noticas_qr_sign_ins.user_id = owner;
  get diagnostics saved = row_count;
  return saved = 1;
end;
$$;

-- A signed-in device showing a code. The code changes every two minutes; its offer lasts a minute longer, for someone
-- who scanned it just before it changed.
create function public.noticas_offer_qr_sign_in(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := (select auth.uid());
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  perform public.noticas_qr_sign_in_room(owner);
  insert into public.noticas_qr_sign_ins (id, user_id, expires_at)
  values (p_id, owner, statement_timestamp() + interval '3 minutes');
end;
$$;

-- The device signing in asks through an offer it scanned. Only the first request counts: false means the offer was
-- already used or has ended.
create function public.noticas_request_qr_sign_in(p_id text, p_request text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  saved integer;
begin
  if p_request is null then return false; end if;
  update public.noticas_qr_sign_ins set request = p_request
  where id = p_id and request is null and envelope is null and expires_at > statement_timestamp();
  get diagnostics saved = row_count;
  return saved = 1;
end;
$$;

-- The request that came through one of this account's offers, or null while none has.
create function public.noticas_qr_sign_in_request(p_id text) returns text
language sql stable security definer set search_path = '' as $$
  select request from public.noticas_qr_sign_ins
  where id = p_id and user_id = (select auth.uid()) and expires_at > statement_timestamp();
$$;

-- The device signing in takes its answer once; anyone asking for the ID afterwards gets nothing.
create function public.noticas_take_qr_sign_in(p_id text) returns text
language sql security definer set search_path = '' as $$
  delete from public.noticas_qr_sign_ins
  where id = p_id and envelope is not null and expires_at > statement_timestamp()
  returning envelope;
$$;

-- Whether this account's answer for the ID is still waiting to be collected.
create function public.noticas_qr_sign_in_waiting(p_id text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.noticas_qr_sign_ins
    where id = p_id and user_id = (select auth.uid()) and envelope is not null and expires_at > statement_timestamp()
  );
$$;

revoke execute on function public.noticas_qr_sign_in_room(uuid), public.noticas_answer_qr_sign_in(text, text),
  public.noticas_offer_qr_sign_in(text), public.noticas_request_qr_sign_in(text, text),
  public.noticas_qr_sign_in_request(text), public.noticas_take_qr_sign_in(text), public.noticas_qr_sign_in_waiting(text)
  from public, anon, authenticated;
grant execute on function public.noticas_answer_qr_sign_in(text, text), public.noticas_offer_qr_sign_in(text),
  public.noticas_qr_sign_in_request(text), public.noticas_qr_sign_in_waiting(text) to authenticated;
grant execute on function public.noticas_request_qr_sign_in(text, text), public.noticas_take_qr_sign_in(text)
  to anon, authenticated;

commit;
