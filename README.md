# Noticas

A board for tasks and notes, for web and Android, with an end-to-end encrypted workspace that syncs across devices and works offline.

Use [Noticas on the web](https://noticas.org) or install the Android APK (Android 11+). Noticas is free; the hosted version may become paid later, with plenty of notice. You can always export your workspace or host it yourself under the [AGPL-3.0](LICENSE.md).

## Layout

- [`apps/web/`](apps/web/): web build, local server and service worker.
- [`apps/android/`](apps/android/): native Android app (Java Views, Android Keystore key wrapping, and Rust JNI core).
- [`apps/cli/`](apps/cli/): packaging and integration tests for the standalone `noticas` command and MCP server.
- [`crates/`](crates/): shared Rust core (`noticas-core`: workspace model, merge, encryption, backups, Markdown export, and Google Tasks/Keep import), its Supabase client and shared sync (`noticas-remote`), standalone CLI and MCP server (`noticas-cli`), and Android JNI bridge (`noticas-android`).
- [`packages/board/`](packages/board/): shared web UI and its tests.
- [`packages/core/`](packages/core/): JS workspace model, storage, backups, encryption and sync.
- [`supabase/`](supabase/): config, migrations, email templates, edge functions and backup scripts.
- [`VERSION`](VERSION): the version of Noticas; see [Android releases](#android-releases).

## Checks

From the repository root:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build --release -p noticas-cli
cargo test --release
npm ci
npm run check
```

`cargo test --release` runs Rust core, CLI, and JS ↔ Rust differential fuzz tests. `npm run check` runs ESLint, TypeScript (`packages/core` and the UI files listed in `jsconfig.json`; add a file there once it has JSDoc types), and all JS/CLI/Android tests (which expect the compiled `noticas` binary). For Android, run `./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal test` in `apps/android`. CI runs all of these on every push to `main` and every pull request.

## Web development

Requires Node.js 22+ and Docker. From `apps/web`, run `npm ci`, then:

- `npm run dev`: opens on [127.0.0.1:4173](http://127.0.0.1:4173/) (`PORT` changes it) with a local Supabase stack. Accounts `owner-encrypted@noticas.test` and `second-encrypted@noticas.test`, password `noticas-local-test`; override the owner with `NOTICAS_LOCAL_EMAIL` and `NOTICAS_LOCAL_PASSWORD` in `apps/web/.env.local`. Email codes appear in [Mailpit](http://127.0.0.1:56424/).
- `npm run dev:offline`: no sign-in, no Docker.
- `npm run build` builds to `dist/`, and `npm run preview` serves it.

The Supabase stack keeps running between sessions. To apply new migrations or stop it:

```sh
npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth
npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth
```

## Android builds

Requires JDK 17, Android SDK Platform 36, Android NDK `28.2.13676358`, Rust (with `aarch64-linux-android` and `x86_64-linux-android` targets), and `cargo-ndk`. From `apps/android`:

- **Hosted** (flavor `personal`, with sign-in and sync): `./gradlew :app:assemblePersonalLocal`. Defaults to production Supabase (`https://yvvuhiqhqhaafekhdxvv.supabase.co` and its public publishable key); override with `NOTICAS_SUPABASE_URL` and `NOTICAS_PUBLISHABLE_KEY`.
- **Offline demo** (flavor `demo`, no sign-in): `./gradlew :app:assembleDemoLocal`.
- **Unit and JNI tests**: `./gradlew test`.

Per-ABI (`arm64-v8a`, `x86_64`) and `universal` APKs land in `app/build/outputs/apk/`. `Local` builds use the debug key and are for development only.

To put the latest app on a phone over USB, run `npm run install:phone` from the repository root (or `node apps/android/scripts/install-phone.mjs`). It builds `:app:assemblePersonalRelease` (override the backend with `NOTICAS_SUPABASE_URL` and `NOTICAS_PUBLISHABLE_KEY`, or `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`), picks the connected phone's ABI APK (defaulting to `arm64-v8a`), and installs it with the SDK's `adb`. Because that build is signed with the release key, it updates an app installed from the download page. It needs the release key (see [Signing](#signing)); with more than one device connected, set `ANDROID_SERIAL` to choose one.

### Signing

- **Download-page APKs**: `./gradlew :app:assemblePersonalRelease`, signed with the release key.
- **Google Play bundles**: `./gradlew :app:bundlePersonalPlay`, signed with the upload key; Play re-signs with the release key.

Because both channels end up signed with the release key, Play and download-page installs update each other. **When setting up Play App Signing, don't let Play generate a key**: upload `noticas-release.jks` with Google's PEPK tool and register the upload key's certificate. This can't be changed later.

The release key can't be replaced if lost: keep it and its password backed up in two places. Neither key goes in this repository; set them in `~/.gradle/gradle.properties`:

```properties
noticasReleaseStoreFile=/path/to/noticas-release.jks
noticasReleaseStorePassword=…
noticasUploadStoreFile=/path/to/noticas-upload.jks
noticasUploadStorePassword=…
```

Aliases default to `noticas` and `upload` (`noticasReleaseKeyAlias`, `noticasUploadKeyAlias`); key passwords default to the keystore's (`noticasReleaseKeyPassword`, `noticasUploadKeyPassword`). Without a key the build is unsigned. `./gradlew :app:signingReport` shows which key signs each variant.

### Android releases

`VERSION` is `X.Y.Z` (each part up to 999). It shows in About and is the Android `versionName`; `versionCode` is major × 1,000,000 + minor × 1,000 + patch. The web app deploys on every push regardless; raise `VERSION` to release an Android app. Patch for fixes, minor for features, major when older apps can no longer read what the new one saves.

Releases are [GitHub Releases](https://github.com/eliaspoveda/noticas/releases) tagged `vX.Y.Z` with the APK as `noticas-X.Y.Z.apk`. `apps/web/downloads/android.json` records the latest one; it drives [/download](https://noticas.org/download), `/android.json` (which installed apps check for updates) and the `/noticas.apk` redirect.

To cut a release, on the machine with the release key and the [GitHub CLI](https://cli.github.com) signed in:

1. Raise `VERSION`, commit, merge into `main` and push.
2. Run `./gradlew :app:assemblePersonalRelease` from `apps/android`.
3. From `apps/web`, run `npm run publish:apk`. It checks the `arm64-v8a` APK's signature, version and code (or a path passed on the command line), creates the GitHub Release (`noticas-X.Y.Z.apk`) and writes `android.json`. `-- --check` only checks; `-- --major` marks the release to notify sideloaded Android apps immediately instead of waiting for the 7-day cooldown.
4. Commit `apps/web/downloads/android.json` and push.

The Play bundle of the same version uses the same `versionCode`.

## Command line

`noticas` reads and changes a workspace from a terminal, as one more encrypted device. It compiles to a standalone native binary with no Node.js runtime dependency. Install it from the repository root with `npm run install:cli`, which puts it in `~/.cargo/bin` (or build a static Linux binary with `cargo build --release -p noticas-cli --target x86_64-unknown-linux-musl`). In a clone you work in, run `npm run setup` once: it also turns on the git hooks in `.githooks`, which run ESLint and TypeScript typecheck before pushing and reinstall the CLI in the background whenever a commit or pull on `main` changes Rust code, so the installed CLI and the MCP connector never fall behind the workspace format.

```sh
noticas login
noticas show
noticas task add <list> "Call the bank" --date 2027-01-15 --time 09:00
noticas help
```

`noticas mcp` serves the same commands over MCP for AI apps:

```json
{ "mcpServers": { "noticas": { "command": "noticas", "args": ["mcp"] } } }
```

See [its README](apps/cli/README.md) for scopes, shared lists and categories, and what is kept on the computer. To use the local stack, set `NOTICAS_SUPABASE_URL=http://127.0.0.1:56421` and `NOTICAS_PUBLISHABLE_KEY`. `npm run pack` in `apps/cli` builds the npm package in `apps/cli/dist/noticas` (not published yet).

## Hosted release

Production is the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`.

Pushes to `main` that touch `apps/web/`, `packages/`, `VERSION` or `.github/workflows/ci.yml` are deployed by the [CI workflow](.github/workflows/ci.yml). Run it from the Actions tab to redeploy; roll back from the Worker's Deployments tab. It uses the GitHub `production` environment: secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, variable `SUPABASE_PUBLISHABLE_KEY`.

Database and edge functions are deployed by hand from the repository root. Before a `db push`, run `gh workflow run backup.yml` and wait for it to succeed (`gh run watch`), so there is a [backup](#backups) from just before the migration. Review the dry run first, and deploy a function together with any migration it depends on:

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy send-reminders --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy clear-orphan-images --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy invite-email --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Supabase Auth: Site URL `https://noticas.org`, email signup and confirmation on, anonymous sign-in off, eight-digit codes that expire in ten minutes, current password required to change it, and the templates in [`supabase/templates/`](supabase/templates/).

### Web push reminders

`send-reminders` runs every minute from `pg_cron`. Until this one-time setup is done, reminders only work in open tabs:

1. Create a VAPID key pair with `node supabase/functions/send-reminders/generate-vapid-keys.ts`. Changing it later makes every browser subscribe again.
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=https://noticas.org NOTICAS_CRON_SECRET=<a long random value>`
3. Deploy `send-reminders`.
4. In the SQL editor:

   ```sql
   select vault.create_secret('https://yvvuhiqhqhaafekhdxvv.supabase.co', 'noticas_project_url');
   select vault.create_secret('<the NOTICAS_CRON_SECRET value>', 'noticas_cron_secret');
   ```

The daily `clear-orphan-images` job uses the same Vault entries.

### Invite and notice emails

`invite-email` sends list invites and sharing notices through [Resend](https://resend.com). One-time setup, after `db push`:

1. In Resend, verify the sending domain and create a send-only API key.
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv RESEND_API_KEY=… NOTICAS_INVITE_FROM='Noticas <invites@…>' NOTICAS_SITE_URL=https://noticas.org`
3. Deploy `invite-email`.

Until then invites still work, without the email.

### Backups

The Free plan has no Supabase backups, so [`backup.yml`](.github/workflows/backup.yml) makes one every night at 02:17 UTC with [`supabase/backup/backup.sh`](supabase/backup/backup.sh). It covers the database (roles, schema, data), the Storage policies and Noticas triggers on `auth` and `storage` tables, the Realtime publication, the `pg_cron` jobs and every picture. The file is encrypted with [age](https://age-encryption.org) and uploaded to Cloudflare R2: under `daily/`, and on the first of the month under `monthly/` too. Vault entries and edge function secrets are not in it.

One-time setup:

1. `age-keygen -o ~/noticas-backup.key` (age 1.4 or later, which makes a post-quantum `age1pq1…` key; the workflow installs the same version). Keep this key in your password manager and nowhere near the repository: without it no backup can be read, and restoring needs age 1.4 or later too.
2. In Cloudflare, create the R2 bucket `noticas-backups` and add two lifecycle rules: delete objects under `daily/` after 30 days and under `monthly/` after 365. Create an R2 API token with Object Read & Write on that bucket only.
3. In GitHub, create the environment `backup` with:
   - secrets `SUPABASE_DB_URL` (Supabase → Connect → Session pooler, with the database password; the direct host is IPv6 only and runners are not), `SUPABASE_SECRET_KEY` (a secret key, `sb_secret_…`), `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`
   - variables `BACKUP_AGE_RECIPIENT` (the public key from step 1), `R2_BUCKET` (`noticas-backups`) and `R2_ENDPOINT` (`https://<account id>.r2.cloudflarestorage.com`)
4. `gh workflow run backup.yml`, and check that a file appears under `daily/`.

To restore, create a new Supabase project and, with its session pooler URL and a secret key:

```sh
SUPABASE_DB_URL=… SUPABASE_URL=https://<new ref>.supabase.co SUPABASE_SECRET_KEY=… \
  supabase/backup/restore.sh noticas-….tar.gz.age noticas-backup.key
```

It refuses a project that already has the Noticas tables. Then repeat [Hosted release](#hosted-release) for the new project: functions, secrets, Vault entries, Auth settings, and the URL and publishable key in [`ci.yml`](.github/workflows/ci.yml). Passwords and workspace keys come back unchanged, but everyone signs in again. To bring back only some rows (a list emptied by a bug, say), restore into a local stack and copy the rows across by hand. For the local stack, copy `supabase/config.toml` and `supabase/templates/` to `supabase/` in an empty folder, give it another `project_id` and ports, and run `supabase start` there: with no migrations it starts as empty as a new project. It runs at `http://127.0.0.1:<api port>` with the secret key `supabase status` prints.

About every three months, test a restore into a local stack that way and sign in to it. A backup that has never been restored doesn't count.

## License

Made by Grupico. Open source under the [GNU Affero General Public License v3.0](LICENSE.md). Dependencies keep their own licenses.
