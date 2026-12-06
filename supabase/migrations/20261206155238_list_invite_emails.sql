-- Shared lists, phase 3: the email to someone invited at an address that has no account.
--
-- An invite to such an address waits for its person to sign up, and the invite-email function tells them so by
-- email: who invited them, and where to sign up. The server can't name the list. The function asks here whether
-- an email may go, and this is where the limits are kept:
--
--   - an invite gets one email, and only while its address has no account;
--   - one account's invites to one address share an email: a second list within three days sends none;
--   - an address gets at most three invite emails a day, whoever invites it;
--   - an address that asked for no more gets none. Every email carries a link that asks.
--
-- Nothing here keeps an address longer than its invite does. Who was emailed, and who asked for no more, are
-- kept as SHA-256 hashes of the address.
begin;

-- When the invite's email went out, or when it was settled that it gets none.
alter table public.noticas_list_invites add column emailed_at timestamptz;

-- Each invite email sent: to which address, as a hash, and for whose invite. The limits are counted from here.
create table public.noticas_invite_emails (
  address_hash bytea not null check (octet_length(address_hash) = 32),
  sender_id uuid not null references auth.users(id) on delete cascade,
  sent_at timestamptz not null default now()
);
create index noticas_invite_emails_address on public.noticas_invite_emails (address_hash, sent_at);
create index noticas_invite_emails_sender on public.noticas_invite_emails (sender_id);

-- Addresses that asked for no more invite emails, as hashes. An address that later signs up is not emailed
-- about invites anyway: its invites show in the app.
create table public.noticas_invite_email_stops (
  address_hash bytea primary key check (octet_length(address_hash) = 32),
  created_at timestamptz not null default now()
);

-- The key the stop links are signed with: made here, once, and never leaves the database.
create table public.noticas_invite_email_key (
  only_one boolean primary key default true check (only_one),
  key bytea not null check (octet_length(key) = 32)
);
insert into public.noticas_invite_email_key (key)
values (uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));

alter table public.noticas_invite_emails enable row level security;
alter table public.noticas_invite_email_stops enable row level security;
alter table public.noticas_invite_email_key enable row level security;
revoke all on public.noticas_invite_emails, public.noticas_invite_email_stops, public.noticas_invite_email_key
  from public, anon, authenticated, service_role;

create function public.noticas_invite_address_hash(p_email text) returns bytea
language sql immutable set search_path = '' as $$
  select sha256(convert_to(lower(btrim(p_email)), 'UTF8'))
$$;

-- The token a stop link carries: the hash of the address, and proof that this database made the link.
create function public.noticas_invite_stop_token(p_hash bytea) returns text
language sql stable security definer set search_path = '' as $$
  select encode(p_hash || substring(sha256(k.key || p_hash) from 1 for 16), 'hex')
  from public.noticas_invite_email_key k
$$;

-- Asked by the invite-email function for the account that made an invite. Returns one row when an email is to
-- be sent now, with what it needs: the sender's address and the token for the stop link. The email counts as
-- sent from here on; the function gives it back with noticas_release_invite_email if sending fails.
create function public.noticas_claim_invite_email(p_sender uuid, p_list_id uuid, p_email text)
returns table (sender_email text, stop_token text) language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(p_email));
  hashed bytea;
  sender text;
begin
  if p_sender is null or p_list_id is null or address is null then return; end if;
  hashed := public.noticas_invite_address_hash(address);
  -- One at a time for an address, so two invites can't both pass the limits.
  perform pg_advisory_xact_lock(hashtextextended('noticas_invite_email:' || encode(hashed, 'hex'), 0));

  -- The caller's own open invite, not emailed since it was made. An invite made again after it expired keeps
  -- its row, so an email from before it was made again doesn't count.
  perform 1 from public.noticas_list_invites i
  where i.list_id = p_list_id and i.email = address and i.invited_by = p_sender and i.expires_at > now()
    and i.accepted_by is null and (i.emailed_at is null or i.emailed_at < i.created_at)
  for update;
  if not found then return; end if;
  -- Someone with an account sees the invite in the app.
  if exists (select 1 from auth.users u where u.email = address and u.email_confirmed_at is not null) then
    return;
  end if;
  select u.email::text into sender from auth.users u where u.id = p_sender and u.email_confirmed_at is not null;
  if sender is null then return; end if;

  -- Settled without an email: the address asked for none, or this account's last email to it is recent enough
  -- to stand for this invite too.
  if exists (select 1 from public.noticas_invite_email_stops s where s.address_hash = hashed)
    or exists (
      select 1 from public.noticas_invite_emails e
      where e.address_hash = hashed and e.sender_id = p_sender and e.sent_at > now() - interval '3 days'
    ) then
    update public.noticas_list_invites i set emailed_at = now() where i.list_id = p_list_id and i.email = address;
    return;
  end if;
  -- Too many today from everyone together. The invite stays as it is, and a later try may send.
  if (
    select count(*) from public.noticas_invite_emails e
    where e.address_hash = hashed and e.sent_at > now() - interval '24 hours'
  ) >= 3 then
    return;
  end if;

  insert into public.noticas_invite_emails (address_hash, sender_id) values (hashed, p_sender);
  update public.noticas_list_invites i set emailed_at = now() where i.list_id = p_list_id and i.email = address;
  return query select sender, public.noticas_invite_stop_token(hashed);
end $$;

-- Gives back an email that was claimed and could not be sent, so that a later try sends it.
create function public.noticas_release_invite_email(p_sender uuid, p_list_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(p_email));
  hashed bytea := public.noticas_invite_address_hash(address);
begin
  update public.noticas_list_invites i set emailed_at = null
  where i.list_id = p_list_id and i.email = address and i.invited_by = p_sender;
  -- The newest entry is the one the claim made.
  delete from public.noticas_invite_emails e
  where e.ctid = (
    select e2.ctid from public.noticas_invite_emails e2
    where e2.address_hash = hashed and e2.sender_id = p_sender
    order by e2.sent_at desc limit 1
  );
end $$;

-- What a stop link does: no more invite emails to the address its token was made for. Returns whether the
-- token is one this database made. Nobody is told, and invites already made stay open.
create function public.noticas_stop_invite_emails(p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  hashed bytea;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{96}$' then return false; end if;
  hashed := decode(substring(p_token from 1 for 64), 'hex');
  if public.noticas_invite_stop_token(hashed) is distinct from p_token then return false; end if;
  insert into public.noticas_invite_email_stops (address_hash) values (hashed) on conflict do nothing;
  return true;
end $$;

revoke all on function public.noticas_invite_address_hash(text) from public, anon, authenticated;
revoke all on function public.noticas_invite_stop_token(bytea) from public, anon, authenticated;
revoke all on function public.noticas_claim_invite_email(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.noticas_release_invite_email(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.noticas_stop_invite_emails(text) from public, anon, authenticated;
-- The invite-email function is the only caller.
grant execute on function public.noticas_claim_invite_email(uuid, uuid, text) to service_role;
grant execute on function public.noticas_release_invite_email(uuid, uuid, text) to service_role;
grant execute on function public.noticas_stop_invite_emails(text) to service_role;

-- The daily job also forgets who was emailed, once it is too old to count.
create or replace function public.noticas_clear_expired_list_invites()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_list_invites i where i.expires_at < now();
  -- The lists' rows are taken first, as a change of key takes them.
  perform 1 from public.noticas_shared_lists l
  where exists (
    select 1 from public.noticas_list_members m
    where m.list_id = l.id and m.accepted_at is null and m.expires_at < now()
  )
  order by l.id for update;
  delete from public.noticas_list_members m where m.accepted_at is null and m.expires_at < now();
  delete from public.noticas_list_invite_tally t where t.created_at < now() - interval '2 days';
  delete from public.noticas_invite_emails e where e.sent_at < now() - interval '4 days';
end $$;

commit;
