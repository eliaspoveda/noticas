-- Web push reminders. Browsers subscribe to push, and devices publish when each open task's
-- reminder is due. The server sees due times only: each entry's title and details are encrypted
-- with the workspace key, and the due time is part of that encryption's authenticated data, so
-- a moved reminder fails to open on the device. Repeat rules stay in the encrypted workspace,
-- because a repeating task gets its next reminder when it is completed.
begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.noticas_push_subscriptions (
  endpoint text primary key check (
    octet_length(endpoint) <= 1024
    and endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/'
  ),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- An uncompressed P-256 point and a 16-byte secret, as unpadded base64url.
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  updated_at timestamptz not null default now()
);
create index noticas_push_subscriptions_user on public.noticas_push_subscriptions (user_id);

create table public.noticas_reminder_schedule (
  user_id uuid not null references auth.users(id) on delete cascade,
  -- A SHA-256 of the task ID and reminder time, so the server can't link entries to tasks.
  id text not null check (id ~ '^[A-Za-z0-9_-]{43}$'),
  due_at timestamptz not null,
  payload text not null check (octet_length(payload) <= 2048 and payload ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'),
  sent_at timestamptz,
  primary key (user_id, id)
);
create index noticas_reminder_schedule_due on public.noticas_reminder_schedule (due_at) where sent_at is null;

-- Both tables are reached only through the functions below.
alter table public.noticas_push_subscriptions enable row level security;
alter table public.noticas_reminder_schedule enable row level security;
revoke all on public.noticas_push_subscriptions, public.noticas_reminder_schedule from public, anon, authenticated;

-- A browser has one subscription. Signing in to another account on it moves the subscription there.
create function public.noticas_save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := auth.uid();
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  insert into public.noticas_push_subscriptions (endpoint, user_id, p256dh, auth)
  values (p_endpoint, owner, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = owner, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now();
  -- Keep the 20 most recently seen browsers.
  delete from public.noticas_push_subscriptions s
  where s.user_id = owner and s.endpoint in (
    select endpoint from public.noticas_push_subscriptions where user_id = owner order by updated_at desc offset 20
  );
end $$;

create function public.noticas_delete_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = '' as $$
  delete from public.noticas_push_subscriptions where endpoint = p_endpoint and user_id = (select auth.uid());
$$;

-- Replaces the account's schedule. Only a device whose workspace matches the cloud revision may
-- publish, so a device with older lists can't bring back reminders that were changed elsewhere.
-- Returns false when the revision is no longer current.
create function public.noticas_replace_reminder_schedule(p_revision uuid, p_reminders jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := auth.uid();
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if jsonb_typeof(p_reminders) is distinct from 'array' or jsonb_array_length(p_reminders) > 2000 then
    raise exception 'Invalid reminder schedule' using errcode = '22023';
  end if;
  -- Holding the workspace row keeps an upload from landing between the check and the write.
  perform 1 from public.noticas_workspaces where user_id = owner and revision = p_revision for share;
  if not found then return false; end if;

  delete from public.noticas_reminder_schedule s
  where s.user_id = owner and s.id not in (select r->>'id' from jsonb_array_elements(p_reminders) r);

  insert into public.noticas_reminder_schedule as s (user_id, id, due_at, payload)
  select owner, r->>'id', to_timestamp((r->>'due')::bigint / 1000.0), r->>'payload'
  from jsonb_array_elements(p_reminders) r
  on conflict (user_id, id) do update set payload = excluded.payload, due_at = excluded.due_at,
    -- A reminder whose moment changed, for example in a new time zone, can be sent again.
    sent_at = case when s.due_at = excluded.due_at then s.sent_at end;
  return true;
end $$;

-- Marks due reminders as sent and returns them to the sender, which releases any it couldn't send.
create function public.noticas_claim_due_reminders(p_limit integer default 500)
returns table (user_id uuid, id text, due_ms bigint, payload text)
language sql security definer set search_path = '' as $$
  with due as (
    select s.user_id, s.id from public.noticas_reminder_schedule s
    where s.sent_at is null and s.due_at <= now()
    order by s.due_at limit least(greatest(p_limit, 1), 1000)
    for update skip locked
  )
  update public.noticas_reminder_schedule s set sent_at = now()
  from due where s.user_id = due.user_id and s.id = due.id
  returning s.user_id, s.id, (extract(epoch from s.due_at) * 1000)::bigint, s.payload;
$$;

-- Returns reminders whose sending failed for a passing reason, so the next run tries again.
create function public.noticas_release_reminders(p_reminders jsonb)
returns void language sql security definer set search_path = '' as $$
  update public.noticas_reminder_schedule s set sent_at = null
  from jsonb_to_recordset(p_reminders) as r(user_id uuid, id text)
  where s.user_id = r.user_id and s.id = r.id;
$$;

revoke all on function public.noticas_save_push_subscription(text, text, text) from public, anon;
revoke all on function public.noticas_delete_push_subscription(text) from public, anon;
revoke all on function public.noticas_replace_reminder_schedule(uuid, jsonb) from public, anon;
revoke all on function public.noticas_claim_due_reminders(integer) from public, anon, authenticated;
revoke all on function public.noticas_release_reminders(jsonb) from public, anon, authenticated;
grant execute on function public.noticas_save_push_subscription(text, text, text) to authenticated;
grant execute on function public.noticas_delete_push_subscription(text) to authenticated;
grant execute on function public.noticas_replace_reminder_schedule(uuid, jsonb) to authenticated;
grant execute on function public.noticas_claim_due_reminders(integer) to service_role;
grant execute on function public.noticas_release_reminders(jsonb) to service_role;
grant select, delete on public.noticas_push_subscriptions to service_role;

-- Every minute, when a reminder is due, call the sender. The project URL and the shared secret
-- live in Vault as noticas_project_url and noticas_cron_secret; without them nothing is sent.
select cron.schedule('noticas-send-reminders', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'noticas_project_url') || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'noticas_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (select 1 from public.noticas_reminder_schedule where sent_at is null and due_at <= now())
    and exists (select 1 from vault.decrypted_secrets where name = 'noticas_cron_secret')
    and exists (select 1 from vault.decrypted_secrets where name = 'noticas_project_url');
$job$);

-- Devices drop past reminders when they next publish. This clears those of devices that don't return.
select cron.schedule('noticas-clear-old-reminders', '17 3 * * *', $job$
  delete from public.noticas_reminder_schedule where due_at < now() - interval '7 days';
$job$);

commit;
