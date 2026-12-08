-- Every saved workspace now uses the v2 envelope, and the apps no longer read v1, so the format check that new
-- writes already met now holds for every row.
alter table public.noticas_workspaces validate constraint noticas_workspaces_ciphertext_format;
