# Noticas

A board for tasks and notes, for web and Android, with an end-to-end encrypted workspace that syncs across devices and works offline.

Use [Noticas on the web](https://noticas.org) or install the Android APK (Android 11+). Noticas is free and open source under the [AGPL-3.0](LICENSE.md), and you can always export your workspace or host it yourself.

## Layout

- [`apps/web/`](apps/web/): web build, local server and service worker.
- [`apps/android/`](apps/android/): native Android app (Java Views, Android Keystore wrapping, Rust JNI core).
- [`apps/cli/`](apps/cli/): packaging and tests for the `noticas` CLI and MCP server.
- [`crates/`](crates/): Rust core (`noticas-core`), Supabase sync (`noticas-remote`), CLI/MCP (`noticas-cli`), and Android JNI (`noticas-android`).
- [`packages/board/`](packages/board/): shared web UI and tests.
- [`packages/core/`](packages/core/): JS workspace model, storage, backups, encryption and sync.
- [`supabase/`](supabase/): config, migrations, email templates, edge functions and backup scripts.
- [`VERSION`](VERSION): app and CLI version; see [Android releases](#android-releases) and [Command line](#command-line).

## Checks

From the repository root:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build --release -p noticas-cli
cargo test --release
npm ci
npm run check
```

`cargo test --release` runs Rust core, CLI, and JS ↔ Rust differential fuzz tests. `npm run check` runs ESLint, TypeScript (`packages/core` and `packages/board`, through their JSDoc types), and JS/CLI/Android tests (which expect the compiled `noticas` binary). For Android, run `./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal test` in `apps/android`. CI runs all of these, `deno check` on `supabase/functions/*/index.ts`, and `noticas-cli` clippy/tests on macOS and Windows on every push to `main` and every pull request.

## Web development

Requires Node.js 22+ and Docker. From `apps/web`, run `npm ci`, then:

- `npm run dev`: serves on [127.0.0.1:4173](http://127.0.0.1:4173/) (`PORT` overrides) with a local Supabase stack. Accounts: `owner-encrypted@noticas.test` and `second-encrypted@noticas.test`, password `noticas-local-test` (override owner via `NOTICAS_LOCAL_EMAIL` and `NOTICAS_LOCAL_PASSWORD` in `apps/web/.env.local`). Email codes appear in [Mailpit](http://127.0.0.1:56424/).
- `npm run dev:offline`: no sign-in, no Docker.
- `npm run build` builds to `dist/`; `npm run preview` serves it.

The local Supabase stack keeps running between sessions:

```sh
npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth
npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth
```

## Android builds

Requires JDK 17, Android SDK Platform 36, Android NDK `28.2.13676358`, Rust (`aarch64-linux-android` and `x86_64-linux-android` targets), and `cargo-ndk`. From `apps/android`:

- **Hosted** (`personal` flavor): `./gradlew :app:assemblePersonalLocal`. Defaults to production Supabase (`https://yvvuhiqhqhaafekhdxvv.supabase.co`); override with `NOTICAS_SUPABASE_URL` and `NOTICAS_PUBLISHABLE_KEY`.
- **Offline demo** (`demo` flavor): `./gradlew :app:assembleDemoLocal`.
- **Unit and JNI tests**: `./gradlew test`.

Per-ABI (`arm64-v8a`, `x86_64`) and `universal` APKs land in `app/build/outputs/apk/`. `Local` builds use the debug key and are for development only.

To install a release-signed build over USB (updating a download-page install in place), run `npm run install:phone` from the repository root. It builds `:app:assemblePersonalRelease` for the connected phone's ABI (defaulting to `arm64-v8a`) and installs it with `adb`. Needs the release key (see [Signing](#signing)); set `ANDROID_SERIAL` if multiple devices are connected, and `NOTICAS_SUPABASE_URL` / `NOTICAS_PUBLISHABLE_KEY` (or `SUPABASE_*`) to target another backend.

### Signing

- **Download-page APKs**: `./gradlew :app:assemblePersonalRelease` (release key).
- **Google Play bundles**: `./gradlew :app:bundlePersonalPlay` (upload key; Play re-signs with the release key).

Because both channels end up signed with the release key, Play and download-page installs update each other. **When setting up Play App Signing, don't let Play generate a key**: upload `noticas-release.jks` with Google's PEPK tool and register the upload key's certificate. This can't be changed later.

Keep `noticas-release.jks` and its password backed up in two places—a lost release key can't be replaced. Configure keys outside the repo in `~/.gradle/gradle.properties`:

```properties
noticasReleaseStoreFile=/path/to/noticas-release.jks
noticasReleaseStorePassword=…
noticasUploadStoreFile=/path/to/noticas-upload.jks
noticasUploadStorePassword=…
```

Aliases default to `noticas` and `upload` (`noticasReleaseKeyAlias`, `noticasUploadKeyAlias`); key passwords default to the keystore's (`noticasReleaseKeyPassword`, `noticasUploadKeyPassword`). Without a key, builds are unsigned. Check active keys with `./gradlew :app:signingReport`.

### Android releases

`VERSION` is `X.Y.Z` (each part 0–999): `versionName` is `X.Y.Z` and `versionCode` is `major × 1,000,000 + minor × 1,000 + patch`. Patch for fixes, minor for features, major for breaking storage changes.

Releases are [GitHub Releases](https://github.com/eliaspoveda/noticas/releases) tagged `vX.Y.Z` with `noticas-X.Y.Z.apk`. `apps/web/downloads/android.json` drives [/download](https://noticas.org/download), `/android.json` (in-app update check), and `/noticas.apk`.

To cut a release (with the release key configured and `gh` signed in):

1. Bump `VERSION`, commit, merge to `main`, and push.
2. In `apps/android`, run `./gradlew :app:assemblePersonalRelease`.
3. In `apps/web`, run `npm run publish:apk` (checks the `arm64-v8a` APK, creates the GitHub Release, and updates `android.json`; `-- --check` only checks, `-- --major` bypasses the 7-day update cooldown for sideloaded apps).
4. Commit `apps/web/downloads/android.json` and push.

The Play bundle of the same version uses the same `versionCode`.

## Command line

`noticas` is a standalone native CLI and MCP server for your encrypted workspace. See [apps/cli/README.md](apps/cli/README.md) for usage, MCP setup, scopes, shared lists, and local storage.

- **Install locally**: `npm run install:cli` (installs to `~/.cargo/bin`). For a static Linux binary: `cargo build --release -p noticas-cli --target x86_64-unknown-linux-musl`.
- **Dev setup**: run `npm run setup` once to enable `.githooks` (`pre-push` runs ESLint, TypeScript typecheck, and `cargo clippy` for changed files; `post-commit` and `post-merge` reinstall the CLI in the background when Rust code or embedded assets change on `main`).
- **Local stack**: set `NOTICAS_SUPABASE_URL=http://127.0.0.1:56421` and `NOTICAS_PUBLISHABLE_KEY`.
- **Package & release**: `npm run pack` in `apps/cli` builds `apps/cli/dist/` (the `noticas` launcher package and the host's `@noticas/cli-*` binary package). Pushing a `cli-v*` tag (or running [`.github/workflows/release-cli.yml`](.github/workflows/release-cli.yml) manually) builds cross-platform binaries from `VERSION`, creates the GitHub Release, and publishes the npm packages via OIDC Trusted Publishing.

## Hosted release

Production is the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`.

The [CI workflow](.github/workflows/ci.yml) deploys the web app on pushes to `main` after `check` passes (skipping upload if the build output is unchanged) and on manual `workflow_dispatch`. Roll back from the Worker's Deployments tab. Required GitHub `production` environment: secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; variable `SUPABASE_PUBLISHABLE_KEY`.

Database migrations and edge functions are deployed manually from the repository root. Before `db push`, run `gh workflow run backup.yml` and wait for it (`gh run watch`), review the dry run, and deploy functions alongside any migration they depend on:

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy send-reminders --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy clear-orphan-images --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy invite-email --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Supabase Auth: Site URL `https://noticas.org`, email signup and confirmation on, anonymous sign-in off, minimum password length 12, 8-digit codes (10 min expiry), double-confirm email changes, current password required for password changes, and templates from [`supabase/templates/`](supabase/templates/).

### Web push reminders

`send-reminders` runs every minute via `pg_cron`. One-time setup (without it, reminders only fire in open tabs):

1. Generate VAPID keys with `node supabase/functions/send-reminders/generate-vapid-keys.ts` (rotating later forces browsers to resubscribe).
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=https://noticas.org NOTICAS_CRON_SECRET=<long random value>`
3. Deploy `send-reminders`.
4. Add Vault secrets in the SQL editor (also used by the daily `clear-orphan-images` job):

   ```sql
   select vault.create_secret('https://yvvuhiqhqhaafekhdxvv.supabase.co', 'noticas_project_url');
   select vault.create_secret('<the NOTICAS_CRON_SECRET value>', 'noticas_cron_secret');
   ```

### Invite and notice emails

`invite-email` sends list invites and sharing notices via [Resend](https://resend.com). One-time setup, after `db push` (invites still work without it, just without email):

1. Verify the sending domain in Resend and create a send-only API key.
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv RESEND_API_KEY=… NOTICAS_INVITE_FROM='Noticas <invites@…>' NOTICAS_SITE_URL=https://noticas.org`
3. Deploy `invite-email`.

### Backups

[`backup.yml`](.github/workflows/backup.yml) runs [`supabase/backup/backup.sh`](supabase/backup/backup.sh) nightly at 02:17 UTC, backing up the database (roles, schema, data), Storage policies, Noticas triggers on `auth`/`storage`, the Realtime publication, `pg_cron` jobs, and all images. It encrypts with [age](https://age-encryption.org) and uploads to Cloudflare R2 under `daily/`, plus the first backup of each month under `monthly/`. Vault entries and edge function secrets are not included.

One-time setup:

1. Generate a post-quantum key with `age-keygen -o ~/noticas-backup.key` (age 1.4+, matching the workflow and required for restore). Store it in your password manager, never in the repo.
2. Create R2 bucket `noticas-backups` with lifecycle rules deleting `daily/` after 30 days and `monthly/` after 365, and an API token with Object Read & Write on that bucket only.
3. Create GitHub environment `backup` with:
   - secrets: `SUPABASE_DB_URL` (Session pooler URL with password—direct host is IPv6-only), `SUPABASE_SECRET_KEY` (`sb_secret_…`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
   - variables: `BACKUP_AGE_RECIPIENT`, `R2_BUCKET` (`noticas-backups`), `R2_ENDPOINT` (`https://<account id>.r2.cloudflarestorage.com`)
4. Run `gh workflow run backup.yml` and verify a file appears under `daily/`.

To restore into a new, empty Supabase project (it refuses projects that already have Noticas tables):

```sh
SUPABASE_DB_URL=… SUPABASE_URL=https://<new ref>.supabase.co SUPABASE_SECRET_KEY=… \
  supabase/backup/restore.sh noticas-….tar.gz.age noticas-backup.key
```

Then repeat [Hosted release](#hosted-release) (functions, secrets, Vault entries, Auth settings) and update the project URL and publishable key in the workflows, Android build, and `noticas-remote`. Passwords and workspace keys survive unchanged, though everyone signs in again.

To test a restore (do this every ~3 months) or recover specific rows: copy `supabase/config.toml` and `supabase/templates/` into `supabase/` in an empty directory, change `project_id` and ports, run `supabase start` (starts empty with no migrations), and restore against `http://127.0.0.1:<api port>` using the secret key from `supabase status`.

## License

Made by Grupico. Open source under the [GNU Affero General Public License v3.0](LICENSE.md). Dependencies keep their own licenses.
