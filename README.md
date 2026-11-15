# Noticas

Noticas is a task board for web and Android. Sign in with the same account on each device to sync your workspace with end-to-end encryption. After your first sign-in, you can work offline and sync when you reconnect.

Open [Noticas on the web](https://noticas.grupico.com) or install the personal APK on Android 11 or later with an up-to-date Android System WebView.

## Backups and recovery

- In **Settings → Backups**, export or restore a JSON backup. Restoring replaces the current workspace and syncs the replacement when online. Local workspace copies and exported backups are plain text.
- If edits from different devices conflict, choose **Review changes** in the board notice. After you resolve a conflict, download the preserved versions under **Settings → Backups → Recovery copies**.
- Save a **Recovery code** from the avatar menu to recover your workspace if you forget your password and have no device that can still open it. Email verification alone resets access to the account, leaving the encrypted workspace locked.

## Web development

Use Node.js 22 or later. From `apps/web`, run `npm ci`, then `npm run dev` with Docker running. Open [127.0.0.1:4173](http://127.0.0.1:4173/). The default accounts are `owner-encrypted@noticas.test` and `second-encrypted@noticas.test`, both with password `noticas-local-test`. To use a different owner email and password, set `NOTICAS_LOCAL_EMAIL` and `NOTICAS_LOCAL_PASSWORD` in the gitignored `apps/web/.env.local` before starting the server. For signup and reset codes, open [Mailpit](http://127.0.0.1:56424/).

- `npm run dev:offline` runs without sign-in or Docker. `PORT=4175 npm run dev` selects a different web port.
- `npm test` runs the shared regression tests.
- `npm run build` writes the standalone app to `dist/`. `npm run preview` serves that build.

The local Supabase stack stays running between sessions. From `apps/web`, apply new local migrations or stop the stack with these commands.

```sh
npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth
npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth
```

## Android builds

Use Node.js 22 or later, JDK 17, and Android SDK Platform 36. From `apps/android`, run `npm ci` and `npm test`, then build the APK you need.

- **Personal** uses the hosted sign-in and sync service. Run the hosted build below first to generate `../web/dist-hosted/src/auth-config.js`, then run `./gradlew :app:assemblePersonalLocal`. Set `NOTICAS_CONFIG` to use a different generated config file.
- **Demo** runs offline with a separate workspace. Run `./gradlew :app:assembleDemoLocal`.

The APKs are under `app/build/outputs/apk/`. Open the APK on your phone to install it. For USB installs, run `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk` from `apps/android`. Local builds use the Android debug signing key. Keep the same key for in-place updates.

## Hosted release

Production runs on the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`. Build from the commit you intend to deploy. From `apps/web`, run `npm ci` and `npm test`, then set the public build configuration and run `npm run build:hosted`.

- `SUPABASE_URL` is `https://yvvuhiqhqhaafekhdxvv.supabase.co`.
- `SUPABASE_PUBLISHABLE_KEY` is the project's publishable key.

If the release changes the database or account deletion function, run the applicable commands from the repository root before deploying the web app. Review the dry run before applying migrations.

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Deploy to the existing `noticas` Worker. In a fresh staging directory, put the contents of `apps/web/dist-hosted/` in `.cloudflare/output/v0/workers/default/assets/`. Include the previous `releases/<id>/` directory under `assets/` so open tabs can still load its files. Set `config.json` in `v0/` to `{"buildContext":{"isPreview":false}}` and `worker.config.json` in `workers/default/` to `{"name":"noticas","compatibilityDate":"2026-11-08"}`. From the staging directory, run `cf workers versions create --prebuilt`. In the Worker's Deployments tab, send 100% of traffic to the uploaded version.

Verify the live home page and service worker against the build. Test sign-in, sync, and offline reopening when those flows change. Ship a new personal APK when Android users need the change.

For Supabase Auth setup, use `https://noticas.grupico.com` as the Site URL. Enable email signup and confirmation, disable anonymous sign-in, and use six-digit codes with a ten-minute expiry. The email templates are in [`supabase/templates/`](supabase/templates/).

## Source and license

- [`packages/board/`](packages/board/) contains the shared UI and tests. [`packages/core/`](packages/core/) contains the workspace model, storage, backups, encryption, and sync.
- [`supabase/`](supabase/) contains the local configuration, migrations, and account deletion function.
- [`VERSION`](VERSION) sets the version shown in About and Android app info.

Noticas is made by Grupico and is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use requires separate permission. Third-party dependencies retain their own licenses.
