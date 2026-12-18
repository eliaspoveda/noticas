begin;

-- Handover v2: bind each handover request to an ECDH-wrapped challenge for the heir's pinned public key
-- and require the heir's ECDSA co-signature + decrypted challenge when completing the handover.
alter table public.noticas_list_handover_requests
  add column if not exists wrapped_challenge text;

alter table public.noticas_list_handovers
  add column if not exists to_signature text,
  add column if not exists challenge text;

drop function if exists public.noticas_ask_to_take_list(uuid, uuid, integer, text, text, boolean);

create or replace function public.noticas_ask_to_take_list(
  p_list_id uuid,
  p_to uuid,
  p_epoch integer,
  p_payload text,
  p_signature text,
  p_renew boolean default false,
  p_wrapped_challenge text default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  owner uuid;
  problem text;
  request public.noticas_list_handover_requests;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  select l.owner_id into owner from public.noticas_shared_lists l where l.id = p_list_id for update;
  if not found or owner <> caller then
    raise exception 'Not allowed to change this list' using errcode = '42501';
  end if;
  if p_signature is null or p_signature !~ '^v1\.[A-Za-z0-9_-]{86}$' or p_payload is null or octet_length(p_payload) > 32768 then
    raise exception 'Invalid handover' using errcode = '22023';
  end if;
  if p_wrapped_challenge is not null and octet_length(p_wrapped_challenge) > 512 then
    raise exception 'Invalid handover' using errcode = '22023';
  end if;
  problem := public.noticas_list_handover_problem(p_list_id, caller, p_to, p_epoch, p_payload);
  if problem = 'heir' then raise exception 'That person can''t take this list' using errcode = 'NS003'; end if;
  if problem = 'invalid' then raise exception 'Invalid handover' using errcode = '22023'; end if;
  if problem is not null then raise exception 'The list is not at rest' using errcode = 'NS001'; end if;

  select r.* into request from public.noticas_list_handover_requests r where r.list_id = p_list_id for update;
  if found and request.from_owner = caller and request.to_user = p_to and request.declined_at is null and request.expires_at > now() then
    update public.noticas_list_handover_requests r
    set epoch = p_epoch, payload = p_payload, signature = p_signature, wrapped_challenge = p_wrapped_challenge
    where r.list_id = p_list_id;
    return;
  end if;
  if coalesce(p_renew, false) then
    raise exception 'That request is no longer open' using errcode = 'NS005';
  end if;
  delete from public.noticas_list_handover_requests r where r.list_id = p_list_id;
  insert into public.noticas_list_handover_requests (list_id, from_owner, to_user, epoch, payload, signature, wrapped_challenge, expires_at)
  values (p_list_id, caller, p_to, p_epoch, p_payload, p_signature, p_wrapped_challenge, now() + make_interval(days => public.noticas_list_handover_days()));
end $$;

revoke all on function public.noticas_ask_to_take_list(uuid, uuid, integer, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.noticas_ask_to_take_list(uuid, uuid, integer, text, text, boolean, text) to authenticated;

drop function if exists public.noticas_answer_list_handover(uuid, boolean, text, text);

create or replace function public.noticas_answer_list_handover(
  p_list_id uuid,
  p_accept boolean,
  p_signature text,
  p_payload text,
  p_to_signature text default null,
  p_challenge text default null
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  saved public.noticas_shared_lists;
  request public.noticas_list_handover_requests;
begin
  if caller is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if p_accept is null then raise exception 'Invalid answer' using errcode = '22023'; end if;
  select l.* into saved from public.noticas_shared_lists l where l.id = p_list_id for update;
  select r.* into request from public.noticas_list_handover_requests r where r.list_id = p_list_id for update;
  if saved.id is null or request.list_id is null or request.to_user <> caller or request.from_owner <> saved.owner_id
    or request.declined_at is not null or request.expires_at <= now() then
    raise exception 'That request is no longer open' using errcode = 'NS005';
  end if;
  if not p_accept then
    update public.noticas_list_handover_requests r set declined_at = now() where r.list_id = p_list_id;
    return 'declined';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('noticas_shared_lists:' || caller::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('noticas-images:' || caller::text, 0));
  if (select count(*) from public.noticas_shared_lists o where o.owner_id = caller and o.category_id is null)
    >= public.noticas_max_owned_shared_lists() then
    raise exception 'Shared list limit reached' using errcode = 'NL001';
  end if;
  if public.noticas_image_bytes_of(caller) + public.noticas_image_folder_bytes(p_list_id::text) > 104857600
    or public.noticas_image_files_of(caller) + public.noticas_image_folder_files(p_list_id::text) > 2000 then
    raise exception 'Image storage is full' using errcode = 'NL005';
  end if;
  update public.noticas_list_handover_requests r set accepted_at = coalesce(r.accepted_at, now()) where r.list_id = p_list_id;
  if p_signature is distinct from request.signature or p_payload is distinct from request.payload
    or public.noticas_list_handover_problem(p_list_id, request.from_owner, caller, request.epoch, request.payload) is not null then
    return 'waiting';
  end if;
  if request.wrapped_challenge is not null then
    if p_to_signature is null or p_to_signature !~ '^v1\.[A-Za-z0-9_-]{86}$'
      or p_challenge is null or p_challenge !~ '^[A-Za-z0-9_-]{43}$' then
      raise exception 'Invalid handover acceptance' using errcode = '22023';
    end if;
  end if;

  insert into public.noticas_list_handovers (list_id, epoch, from_owner, to_owner, payload, signature, to_signature, challenge)
  values (p_list_id, request.epoch, request.from_owner, caller, request.payload, request.signature, p_to_signature, p_challenge);
  update public.noticas_shared_lists l set owner_id = caller, rotation_due = true where l.id = p_list_id;
  delete from public.noticas_list_handover_requests r where r.list_id = p_list_id;
  delete from public.noticas_list_members m where m.list_id = p_list_id and m.user_id = request.from_owner;
  delete from public.noticas_list_invites i where i.list_id = p_list_id and i.accepted_by is null;
  insert into public.noticas_list_notices as n (user_id, list_id, reason, other_user)
  values (request.from_owner, p_list_id, 'handed_over', caller)
  on conflict (user_id, list_id) do update set reason = excluded.reason, other_user = excluded.other_user, created_at = now();
  return 'taken';
end $$;

revoke all on function public.noticas_answer_list_handover(uuid, boolean, text, text, text, text) from public, anon, authenticated;
grant execute on function public.noticas_answer_list_handover(uuid, boolean, text, text, text, text) to authenticated;

commit;
