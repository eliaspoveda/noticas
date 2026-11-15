begin;

drop function public.noticas_start_pairing(uuid);
drop function public.noticas_get_pairing(uuid);
drop function public.noticas_approve_pairing(uuid, text);
drop function public.noticas_finish_pairing(uuid);
drop table noticas_private.device_pairings;
drop schema noticas_private;

commit;
