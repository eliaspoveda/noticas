-- Reminder times reach the server only for accounts with a browser subscribed to web push.
-- Devices still publish after each upload; without a subscription nothing is stored, and when
-- an account's last subscription goes, its schedule goes with it.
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

create function public.noticas_clear_schedule_without_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.noticas_reminder_schedule s
  where s.user_id = old.user_id
    and not exists (select 1 from public.noticas_push_subscriptions p where p.user_id = old.user_id);
  return null;
end $$;
revoke all on function public.noticas_clear_schedule_without_push() from public, anon, authenticated;

-- Covers signing out, expired subscriptions and a browser moving to another account.
create trigger noticas_clear_schedule_without_push
  after delete or update of user_id on public.noticas_push_subscriptions
  for each row execute function public.noticas_clear_schedule_without_push();

-- Accounts without a subscription today keep nothing.
delete from public.noticas_reminder_schedule s
where not exists (select 1 from public.noticas_push_subscriptions p where p.user_id = s.user_id);

commit;
