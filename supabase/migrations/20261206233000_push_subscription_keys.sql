-- A push subscription moves to another account only when it comes with the same keys. A browser that signs in
-- to another account sends the subscription it already has, keys included, so it still moves. Someone who has
-- learned only the endpoint URL lacks the auth secret, which only that browser and the server know, and the
-- save is refused instead of taking the other account's reminders away.
begin;

create or replace function public.noticas_save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  owner uuid := auth.uid();
begin
  if owner is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  insert into public.noticas_push_subscriptions as s (endpoint, user_id, p256dh, auth)
  values (p_endpoint, owner, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = owner, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now()
  where s.user_id = owner or (s.p256dh = excluded.p256dh and s.auth = excluded.auth);
  if not found then
    raise exception 'This push subscription belongs to another account' using errcode = '42501';
  end if;
  -- Keep the 20 most recently seen browsers.
  delete from public.noticas_push_subscriptions s
  where s.user_id = owner and s.endpoint in (
    select endpoint from public.noticas_push_subscriptions where user_id = owner order by updated_at desc offset 20
  );
end $$;

commit;
