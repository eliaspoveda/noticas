# Noticas

A task board for web and Android with an end-to-end encrypted workspace that syncs across devices and works offline after the first sign-in.

Use [Noticas on the web](https://noticas.grupico.com) or install the Android APK (Android 11+, up-to-date Android System WebView).

## Backups and recovery

- **Settings → Backups** exports or restores a JSON backup. Restoring replaces the workspace. Local copies and exported backups are plain text.
- Conflicting edits show **Review changes** on the board. Preserved versions are under **Settings → Backups → Recovery copies**.
- Save a **Recovery code** under **Settings → account**. An email password reset restores account access but not the encrypted workspace.
- **Settings → account → Change password** and **Change email** keep the workspace unlocked. Both need the current password and sign out other devices. An email change needs a code from the current and the new address; the hosted project needs the `email_change` template from `supabase/templates/email-change.html` so the emails contain a code.

## Checks

From the repository root, run `npm ci`, then `npm run check` to lint, type-check and run all tests. GitHub Actions runs the same checks on every push to `main` and every pull request.

- `npm run lint`: ESLint over the app, scripts and tests.
- `npm run typecheck`: TypeScript checks `packages/core` (workspace model, storage, sync, merge and encryption) and `packages/board/src/board-motion.js` with strict null checks. Add other files to `jsconfig.json` once they have JSDoc types.
- `npm test`: the web and Android test suites.

## Web development

Requires Node.js 22+ and Docker. From `apps/web`:

- `npm ci`, then `npm run dev` and open [127.0.0.1:4173](http://127.0.0.1:4173/) (`PORT` changes the port). Accounts: `owner-encrypted@noticas.test` and `second-encrypted@noticas.test`, password `noticas-local-test`. Override the owner with `NOTICAS_LOCAL_EMAIL` and `NOTICAS_LOCAL_PASSWORD` in `apps/web/.env.local`. Email codes appear in [Mailpit](http://127.0.0.1:56424/).
- `npm run dev:offline`: run without sign-in or Docker.
- `npm test`: run the tests.
- `npm run build`: build to `dist/`; `npm run preview` serves it.

The local Supabase stack persists between sessions:

```sh
npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth
npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth
```

## Android builds

Requires Node.js 22+, JDK 17, and Android SDK Platform 36. From `apps/android`, run `npm ci` and `npm test`, then:

- **Hosted** (sign-in and sync; Gradle flavor `personal`): run `npm run build:hosted` in `apps/web` first (see [Hosted release](#hosted-release)), then `./gradlew :app:assemblePersonalLocal`. `NOTICAS_CONFIG` points to another `auth-config.js`. The build asks that Supabase project to confirm its publishable key and stops if the key is refused; offline, set `NOTICAS_SKIP_KEY_CHECK=1` to build without the check.
- **Offline demo** (no sign-in; Gradle flavor `demo`): `./gradlew :app:assembleDemoLocal`.

APKs are written to `app/build/outputs/apk/`. Install over USB with `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk`. `Local` builds use the debug signing key and are only for development.

Release builds (`./gradlew :app:assemblePersonalRelease`, or `bundlePersonalRelease` for Google Play) are signed with the Noticas release key, the same key for Play and APK downloads so users can move between them. Android only installs an update signed with the key the app was installed with, so a lost key means no more updates: keep the keystore and its password backed up in two places. The key never goes in this repository; point Gradle to it in `~/.gradle/gradle.properties`:

```properties
noticasReleaseStoreFile=/path/to/noticas-release.jks
noticasReleaseStorePassword=…
```

The key alias defaults to `noticas`; set `noticasReleaseKeyAlias` and `noticasReleaseKeyPassword` if yours differ. Without these properties, release builds come out unsigned.

## Hosted release

Production is the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`.

Every push to `main` that changes `apps/web/` or `packages/` is deployed by the [Deploy workflow](.github/workflows/deploy.yml). It runs the checks, builds the hosted release, and keeps the live release so open tabs can still load it. It then uploads a Worker version, sends all traffic to it and waits until the site serves it. To redeploy by hand, run the workflow from the Actions tab. To roll back, use the Worker's Deployments tab.

The workflow uses the GitHub `production` environment with the secrets `CLOUDFLARE_API_TOKEN` (an account API token with Workers Scripts Edit) and `CLOUDFLARE_ACCOUNT_ID`, and the variable `SUPABASE_PUBLISHABLE_KEY`.

To deploy from your own machine instead, from `apps/web` in a clean checkout of the intended commit: run `npm ci`, `npm test` and `npm run build:hosted` with `SUPABASE_URL=https://yvvuhiqhqhaafekhdxvv.supabase.co` and `SUPABASE_PUBLISHABLE_KEY` set. Then run `node scripts/release.mjs stage <staging-directory>`. From the staging directory, run `cf workers versions create --prebuilt` with the `cf` from `apps/web/node_modules/.bin/`, and route all traffic to the printed version (or use the Worker's Deployments tab):

```sh
cf workers deployments create --worker noticas --strategy percentage --versions '[{"version_id":"<version-id>","percentage":100}]'
```

Database and edge function changes are not deployed automatically. Run these from the repository root, reviewing the dry run first:

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Test sign-in, sync, and offline reopening on the live site when those flows change.

### Web push reminders

Browsers get reminders with Noticas closed through web push. After each upload, the uploading device (web or Android) publishes every upcoming reminder's due time with its title and details encrypted by the workspace key, so the server knows when reminders are due but not what they say. It keeps them only for accounts with a browser subscribed to push. With push on, only the service worker shows reminders, even with a tab open. A failed push for a passing reason is retried each minute for up to an hour. Every minute that a reminder is due, `pg_cron` calls the `send-reminders` function, which sends the pushes. Repeat rules stay encrypted: a repeating task gets its next reminder when it is completed.

One-time setup for the hosted project, after `db push`:

1. Create a VAPID key pair with `node supabase/functions/send-reminders/generate-vapid-keys.ts`. Keep the private key secret; changing the pair makes every browser subscribe again.
2. Set the function secrets: `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=https://noticas.grupico.com NOTICAS_CRON_SECRET=<a long random value>`.
3. Deploy the function: `apps/web/node_modules/.bin/supabase functions deploy send-reminders --remote=yvvuhiqhqhaafekhdxvv --use-api`.
4. In the SQL editor, give the cron job the project URL and the same secret:

   ```sql
   select vault.create_secret('https://yvvuhiqhqhaafekhdxvv.supabase.co', 'noticas_project_url');
   select vault.create_secret('<the NOTICAS_CRON_SECRET value>', 'noticas_cron_secret');
   ```

Until then, reminders keep working in open tabs and the reminder picker says so. Check that a reminder arrives with every Noticas tab closed in Chrome, Firefox and Safari after the first setup.

Supabase Auth: Site URL `https://noticas.grupico.com`, email signup and confirmation on, anonymous sign-in off, six-digit codes expiring in ten minutes, templates from [`supabase/templates/`](supabase/templates/).

## Source and license

- [`apps/web/`](apps/web/): web build, local server and service worker.
- [`apps/android/`](apps/android/): Android app wrapping the shared UI in a WebView.
- [`packages/board/`](packages/board/): shared UI and all JavaScript tests.
- [`packages/core/`](packages/core/): workspace model, storage, backups, encryption, and sync.
- [`supabase/`](supabase/): local config, migrations, and the account deletion and reminder push functions.
- [`VERSION`](VERSION): app version.

Made by Grupico. Open source under the [GNU Affero General Public License v3.0](LICENSE.md). Dependencies keep their own licenses.
