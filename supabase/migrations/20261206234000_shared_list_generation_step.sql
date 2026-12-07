-- A shared list's generation may rise by at most 1,000 at a time.
--
-- Every save and change of key needs a generation above the stored one, and the envelope caps it at 15 digits.
-- Before this, any higher one was taken, so one save by someone who can edit, at 999999999999999, left no
-- generation above it: every later save and every change of key was refused, and a change of key is the only
-- way to remove that person.
--
-- A device always saves one above the highest generation it has seen, and what it has seen is the stored one,
-- except after the database is restored from a backup: then a device that saw later saves than the backup holds
-- saves above the stored one, so that the others take its copy as the newer. The step leaves room for that,
-- up to 1,000 saves of one list lost to a restore, and makes running the generation out take about a million
-- million saves. A trigger, so every function that writes the list is held to it, also any added later.
begin;

create function public.noticas_max_list_generation_step() returns integer
language sql immutable set search_path = '' as $$ select 1000 $$;
revoke all on function public.noticas_max_list_generation_step() from public, anon, authenticated;

create function public.noticas_shared_list_generation_step()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.generation > old.generation + public.noticas_max_list_generation_step() then
    raise exception 'Invalid shared list' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.noticas_shared_list_generation_step() from public, anon, authenticated;

create trigger noticas_shared_list_generation_step
  before update of generation on public.noticas_shared_lists
  for each row execute function public.noticas_shared_list_generation_step();

commit;
