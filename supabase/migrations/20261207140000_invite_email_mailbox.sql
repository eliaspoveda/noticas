-- Invite emails: the limits and the stop list count the mailbox an address reaches, not the address as typed.
--
-- name+1@, name+2@ and, at Gmail, n.a.m.e@ all reach one mailbox. Each used to have its own allowance of invite
-- emails, and stopping emails stopped only the way of writing the address that the link was made for. Now the
-- hash that the limits and the stop list are kept by is made from the mailbox: the address without a +tag, and
-- at Gmail without dots. The invite itself keeps the address as it was typed, and the email goes there.
--
-- A stop link from an email sent before this carries the hash of the address as typed, and still works for that
-- address: both hashes are looked up.
--
-- The count of emails to a mailbox also outlives the account that sent them: its rows used to go with it, so
-- deleting the sender's account started the mailbox's daily count again.
begin;

-- The mailbox an address reaches. Many providers deliver name+tag@ to name@, and Gmail ignores dots. Elsewhere a
-- dot can tell two mailboxes apart, so it stays.
create function public.noticas_invite_mailbox(p_email text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  address text := lower(btrim(p_email));
  at_sign integer := length(address) - position('@' in reverse(address)) + 1;
  local_part text;
  domain text;
begin
  if address is null or at_sign < 2 or at_sign > length(address) then return address; end if;
  local_part := split_part(substring(address from 1 for at_sign - 1), '+', 1);
  domain := substring(address from at_sign + 1);
  if domain in ('gmail.com', 'googlemail.com') then
    local_part := replace(local_part, '.', '');
    domain := 'gmail.com';
  end if;
  if local_part = '' then return address; end if;
  return local_part || '@' || domain;
end $$;

create function public.noticas_invite_mailbox_hash(p_email text) returns bytea
language sql immutable set search_path = '' as $$
  select sha256(convert_to(public.noticas_invite_mailbox(p_email), 'UTF8'))
$$;

-- An email stays counted against its mailbox when the account that sent it is deleted.
alter table public.noticas_invite_emails alter column sender_id drop not null;
alter table public.noticas_invite_emails drop constraint noticas_invite_emails_sender_id_fkey;
alter table public.noticas_invite_emails add constraint noticas_invite_emails_sender_id_fkey
  foreign key (sender_id) references auth.users(id) on delete set null;

-- As in the list_invite_emails migration, with the mailbox's hash for the limits, the stop list and the token.
create or replace function public.noticas_claim_invite_email(p_sender uuid, p_list_id uuid, p_email text)
returns table (sender_email text, stop_token text) language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(p_email));
  hashed bytea;
  typed bytea;
  sender text;
begin
  if p_sender is null or p_list_id is null or address is null then return; end if;
  hashed := public.noticas_invite_mailbox_hash(address);
  typed := public.noticas_invite_address_hash(address);
  -- One at a time for a mailbox, so two invites can't both pass the limits.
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

  -- Settled without an email: the mailbox asked for none, or this account's last email to it is recent enough
  -- to stand for this invite too.
  if exists (select 1 from public.noticas_invite_email_stops s where s.address_hash in (hashed, typed))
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

create or replace function public.noticas_release_invite_email(p_sender uuid, p_list_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  address text := lower(btrim(p_email));
  hashed bytea := public.noticas_invite_mailbox_hash(address);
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

revoke all on function public.noticas_invite_mailbox(text) from public, anon, authenticated;
revoke all on function public.noticas_invite_mailbox_hash(text) from public, anon, authenticated;

commit;
