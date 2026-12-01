-- Abuse limits for public sign-up, kept in the database so no third-party script is needed.
--
-- New accounts are capped per network address: a script can't create accounts in bulk or use
-- sign-up to send verification codes to strangers. Supabase Auth calls the hook before it creates
-- each user. IPv6 addresses count per /64, the block one connection usually gets.
--
-- Someone signing up with an email that already has an account gets an email saying so, from the
-- existing-account-email function. That email goes only to confirmed accounts, at most once an
-- hour per address, and each network address can ask only a few times an hour.
--
-- Network addresses and email hashes are kept for a day, only to count recent attempts.
begin;

create table public.noticas_sign_up_attempts (
  network cidr not null,
  created_at timestamptz not null default now()
);
create index noticas_sign_up_attempts_network on public.noticas_sign_up_attempts (network, created_at);
create index noticas_sign_up_attempts_created on public.noticas_sign_up_attempts (created_at);
alter table public.noticas_sign_up_attempts enable row level security;
revoke all on public.noticas_sign_up_attempts from public, anon, authenticated;

create table public.noticas_account_notices (
  -- 'network:<cidr>' for a request, or 'email:<sha256 hex>' for an email sent.
  key text not null check (key ~ '^(network:[0-9a-f.:/]+|email:[0-9a-f]{64})$'),
  created_at timestamptz not null default now()
);
create index noticas_account_notices_key on public.noticas_account_notices (key, created_at);
create index noticas_account_notices_created on public.noticas_account_notices (created_at);
alter table public.noticas_account_notices enable row level security;
revoke all on public.noticas_account_notices from public, anon, authenticated;

create function public.noticas_network(address inet) returns cidr
language sql immutable set search_path = '' as $$
  select network(set_masklen(address, case when family(address) = 6 then 64 else 32 end));
$$;
revoke all on function public.noticas_network(inet) from public, anon, authenticated;

-- Runs as the table owner, so the attempts table needs no grants or policies.
create function public.noticas_before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  client_network cidr;
  last_hour int;
  last_day int;
begin
  begin
    client_network := public.noticas_network((event->'metadata'->>'ip_address')::inet);
  exception when others then
    return '{}';
  end;
  if client_network is null then return '{}'; end if;

  -- Attempts from one network are counted one at a time.
  perform pg_advisory_xact_lock(hashtextextended('noticas-sign-up:' || client_network::text, 0));
  delete from public.noticas_sign_up_attempts where created_at < now() - interval '1 day';
  select count(*) filter (where created_at > now() - interval '1 hour'), count(*)
    into last_hour, last_day
    from public.noticas_sign_up_attempts where network = client_network;
  if last_hour >= 5 or last_day >= 20 then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 429, 'message', 'Too many new accounts from this network. Try again later.'));
  end if;
  insert into public.noticas_sign_up_attempts (network) values (client_network);
  return '{}';
end;
$$;
revoke all on function public.noticas_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.noticas_before_user_created(jsonb) to supabase_auth_admin;

-- Returns whether to send the existing-account email to this address now.
create function public.noticas_claim_account_notice(address text, client_ip inet) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  network_key text;
  email_key text := 'email:' || encode(sha256(convert_to(lower(trim(address)), 'UTF8')), 'hex');
begin
  delete from public.noticas_account_notices where created_at < now() - interval '1 day';
  if client_ip is not null then
    network_key := 'network:' || public.noticas_network(client_ip)::text;
    perform pg_advisory_xact_lock(hashtextextended('noticas-notice:' || network_key, 0));
    if (select count(*) from public.noticas_account_notices
        where key = network_key and created_at > now() - interval '1 hour') >= 10 then
      return false;
    end if;
    insert into public.noticas_account_notices (key) values (network_key);
  end if;

  if not exists (
    select 1 from auth.users
    where email = lower(trim(address)) and email_confirmed_at is not null
      and deleted_at is null and not is_anonymous
  ) then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('noticas-notice:' || email_key, 0));
  if exists (select 1 from public.noticas_account_notices
             where key = email_key and created_at > now() - interval '1 hour') then
    return false;
  end if;
  insert into public.noticas_account_notices (key) values (email_key);
  return true;
end;
$$;
revoke all on function public.noticas_claim_account_notice(text, inet) from public, anon, authenticated;
grant execute on function public.noticas_claim_account_notice(text, inet) to service_role;

commit;
