-- Account names: a name with more digits than a name has is not handed out.
--
-- A name appears in the emails the server sends to other people, among them the invite to someone who doesn't
-- use Noticas yet. The rules already kept addresses and links out of it; a phone number got through. A name may
-- hold up to four digits, as "Pat 2" does. The apps hold the same rule (accountName in packages/core), for
-- every script's digits; here the digits are the Latin ones, whatever else the database's locale calls a digit,
-- and the Arabic, Persian, Devanagari and full-width ones, named by code point.
begin;

create or replace function public.noticas_account_name(p_user_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when char_length(v.name) between 1 and 50
      and v.name !~ '[[:cntrl:]@/\\:<>]' and v.name !~ '\.[[:alnum:]]{2,}'
      and char_length(regexp_replace(v.name, '[^[:digit:]0-9\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\uFF10-\uFF19]', '', 'g')) <= 4 then v.name end
  from (
    select btrim(regexp_replace(u.raw_user_meta_data ->> 'noticas_name', '\s+', ' ', 'g')) as name
    from auth.users u where u.id = p_user_id
  ) v
$$;

commit;
