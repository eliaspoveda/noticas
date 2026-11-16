# Noticas

Noticas is a task board for web and Android. Sign in on each device to sync an end-to-end encrypted workspace. After the first sign-in, you can work offline and sync when you reconnect.

Open [Noticas on the web](https://noticas.grupico.com) or install the personal APK on Android 11 or later with an up-to-date Android System WebView.

## Backups and recovery

- **Settings → Backups** exports or restores a JSON backup. Restoring replaces the workspace and syncs it when online. Local workspace copies and exported backups are plain text.
- For conflicting edits, select **Review changes** in the board notice. After resolving the conflict, download preserved versions under **Settings → Backups → Recovery copies**.
- Save a **Recovery code** from the avatar menu in case you forget your password and no device can open the workspace. An email password reset restores account access but leaves the encrypted workspace locked.

## Web development

Use Node.js 22 or later. From `apps/web`, run `npm ci`, then `npm run dev` with Docker running. Open [127.0.0.1:4173](http://127.0.0.1:4173/). The default accounts are `owner-encrypted@noticas.test` and `second-encrypted@noticas.test`, both with password `noticas-local-test`. To change the owner credentials, set both `NOTICAS_LOCAL_EMAIL` and `NOTICAS_LOCAL_PASSWORD` in the gitignored `apps/web/.env.local` before starting. Signup and reset codes appear in [Mailpit](http://127.0.0.1:56424/).

- `npm run dev:offline`: run without sign-in or Docker. Set `PORT=4175` before `npm run dev` to change the web port.
- `npm test`: run shared regression tests.
- `npm run build`: write the standalone app to `dist/`. `npm run preview` serves it.

The local Supabase stack persists between sessions. From `apps/web`:

```sh
npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth
npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth
```

## Android builds

Build an APK only when explicitly requested. Use Node.js 22 or later, JDK 17, and Android SDK Platform 36. From `apps/android`, run `npm ci` and `npm test`, then build the requested APK:

- **Personal**, with hosted sign-in and sync: first run the hosted build below to generate `../web/dist-hosted/src/auth-config.js`, then run `./gradlew :app:assemblePersonalLocal`. Set `NOTICAS_CONFIG` to use another generated config file.
- **Demo**, with a separate offline workspace: run `./gradlew :app:assembleDemoLocal`.

APKs are under `app/build/outputs/apk/`. Open one on the phone to install it, or install the personal APK over USB from `apps/android` with `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk`. Local builds use the Android debug signing key; keep the same key for in-place updates.

## Hosted release

Production uses the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`. Build from the intended commit; if the working tree has uncommitted changes, build in a clean checkout from `git worktree add --detach <path> <commit>`. From `apps/web`, run `npm ci` and `npm test`, then run `npm run build:hosted` with:

- `SUPABASE_URL=https://yvvuhiqhqhaafekhdxvv.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY` set to the project's publishable key

For database or account deletion function changes, run the applicable commands from the repository root before deploying. Review the migration dry run before applying it.

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Deploy to the existing `noticas` Worker. In a fresh staging directory, copy the contents of `apps/web/dist-hosted/` to `.cloudflare/output/v0/workers/default/assets/`. Include the previous `releases/<id>/` directory under `assets/` so open tabs can still load its files. Set `config.json` in `v0/` to `{"buildContext":{"isPreview":false}}` and `worker.config.json` in `workers/default/` to `{"name":"noticas","compatibilityDate":"2026-11-08"}`. From the staging directory, run `cf workers versions create --prebuilt`, then send 100% of traffic to the version ID it prints:

```sh
cf workers deployments create --worker noticas --strategy percentage --versions '[{"version_id":"<version-id>","percentage":100}]'
```

You can also do this, or roll back, in the Worker's Deployments tab.

Verify the live home page and service worker against the build. Test sign-in, sync, and offline reopening when those flows change.

For Supabase Auth, set the Site URL to `https://noticas.grupico.com`, enable email signup and confirmation, disable anonymous sign-in, and use six-digit codes with a ten-minute expiry. Email templates are in [`supabase/templates/`](supabase/templates/).

## Source and license

- [`packages/board/`](packages/board/): shared UI and tests.
- [`packages/core/`](packages/core/): workspace model, storage, backups, encryption, and sync.
- [`supabase/`](supabase/): local configuration, migrations, and account deletion function.
- [`VERSION`](VERSION): version shown in About and Android app info.

Noticas is made by Grupico and is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use requires separate permission. Third-party dependencies retain their own licenses.
