-- One account can't crowd out everyone else's push reminders. Each run of the sender sends at
-- most 25 reminders per account, and the rest of that account's due reminders wait for the next
-- run a minute later, well within the hour after which a reminder is dropped as late. Devices
-- publish only reminders still to come, so the schedule no longer stores one that was due more
-- than five minutes ago: such entries are skipped, which leaves a device whose clock is a little
-- behind with the rest of its reminders.
begin;

create or replace function public.noticas_replace_reminder_schedule(p_revision uuid, p_reminders jsonb)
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

  if not exists (select 1 from public.noticas_push_subscriptions where user_id = owner) then
    delete from public.noticas_reminder_schedule where user_id = owner;
    return true;
  end if;

  -- Entries due more than five minutes ago are left out, as if the device had not sent them.
  with entries as (
    select r->>'id' as id from jsonb_array_elements(p_reminders) r
    where to_timestamp((r->>'due')::bigint / 1000.0) >= now() - interval '5 minutes'
  )
  delete from public.noticas_reminder_schedule s
  where s.user_id = owner and s.id not in (select e.id from entries e);

  insert into public.noticas_reminder_schedule as s (user_id, id, due_at, payload)
  select owner, r->>'id', to_timestamp((r->>'due')::bigint / 1000.0), r->>'payload'
  from jsonb_array_elements(p_reminders) r
  where to_timestamp((r->>'due')::bigint / 1000.0) >= now() - interval '5 minutes'
  on conflict (user_id, id) do update set payload = excluded.payload, due_at = excluded.due_at,
    -- A reminder whose moment changed, for example in a new time zone, can be sent again.
    sent_at = case when s.due_at = excluded.due_at then s.sent_at end;
  return true;
end $$;

-- Marks due reminders as sent and returns them to the sender, which releases any it couldn't send.
-- An account that had 25 reminders sent in the last 50 seconds, that is in this run of the
-- sender, gets no more until the next run. Runs start a minute apart and stop after 40 seconds.
create or replace function public.noticas_claim_due_reminders(p_limit integer default 500)
returns table (user_id uuid, id text, due_ms bigint, payload text)
language sql security definer set search_path = '' as $$
  with recent as (
    select s.user_id, count(*) as sent from public.noticas_reminder_schedule s
    where s.sent_at > now() - interval '50 seconds'
    group by s.user_id
  ), ranked as (
    select s.user_id, s.id, s.due_at,
      coalesce(r.sent, 0) + row_number() over (partition by s.user_id order by s.due_at, s.id) as place
    from public.noticas_reminder_schedule s left join recent r on r.user_id = s.user_id
    where s.sent_at is null and s.due_at <= now()
  ), due as (
    select s.user_id, s.id from public.noticas_reminder_schedule s
    join ranked k on k.user_id = s.user_id and k.id = s.id
    where k.place <= 25 and s.sent_at is null
    order by k.due_at limit least(greatest(p_limit, 1), 1000)
    for update of s skip locked
  )
  update public.noticas_reminder_schedule s set sent_at = now()
  from due where s.user_id = due.user_id and s.id = due.id
  returning s.user_id, s.id, (extract(epoch from s.due_at) * 1000)::bigint, s.payload;
$$;

create index noticas_reminder_schedule_sent on public.noticas_reminder_schedule (sent_at) where sent_at is not null;

revoke all on function public.noticas_claim_due_reminders(integer) from public, anon, authenticated;
grant execute on function public.noticas_claim_due_reminders(integer) to service_role;

commit;
