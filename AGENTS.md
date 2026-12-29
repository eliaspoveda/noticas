# Agent instructions

## Local browser testing

All agents share one persistent local Supabase database—reuse its existing content instead of recreating test data.

- Run `PORT=4175 npm run dev` in `apps/web` (not `dev:offline`, unless testing offline mode) and open `http://127.0.0.1:4175` (not `localhost`). Reuse an already-running server only if it serves the current worktree.
- Sign in with the first local test account (`apps/web/.env.local` if set, otherwise `apps/web/scripts/dev-auth.mjs`). Use the second account for destructive or messy tests.
- Keep existing content intact: only add items needed for a missing test case (or seed realistic data once if empty), and leave them for next time.
- Never wipe local state (`supabase db reset`, `supabase stop --no-backup`, Docker volumes, or browser site data) unless asked. Apply migrations with `migration up` (see `README.md`), and ask first if a migration is unfinished or needs a reset.

## Git and pull requests

Solo developer repo—keep history linear.

- Small or routine changes: push directly to `main` after local checks pass.
- Large or high-risk changes (crypto/sync, multi-platform refactors, or big batches): open a PR for CI and diff review, then rebase-merge into `main` and delete the remote branch.
