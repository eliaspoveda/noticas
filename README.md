# Noticas

A board for tasks and notes, for web and Android with an end-to-end encrypted workspace that syncs across devices and works offline after the first sign-in.

Use [Noticas on the web](https://noticas.grupico.com) or install the Android APK (Android 11+, up-to-date Android System WebView).

Noticas is free. The hosted cloud version may become paid later to cover the cost of running it; users will be told well ahead, and can always export their workspace or host Noticas themselves under the [AGPL-3.0](LICENSE.md).

## Layout

- [`apps/web/`](apps/web/): web build, local server and service worker.
- [`apps/android/`](apps/android/): Android app that wraps the shared UI in a WebView.
- [`apps/cli/`](apps/cli/): the `noticas` command, which gives scripts and AI agents the workspace.
- [`packages/board/`](packages/board/): shared UI and its tests.
- [`packages/core/`](packages/core/): workspace model, storage, backups, encryption and sync.
- [`supabase/`](supabase/): local config, migrations, email templates, and the `delete-account`, `qr-sign-in`, `send-reminders`, `clear-orphan-images` and `invite-email` functions.
- [`VERSION`](VERSION): app version.

## Checks

From the repository root: `npm ci`, then `npm run check` (ESLint, TypeScript and all tests). GitHub Actions runs it on every push to `main` and every pull request. TypeScript checks `packages/core` and the UI files listed in `jsconfig.json`; add a file there once it has JSDoc types.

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

Requires Node.js 22+, JDK 17 and Android SDK Platform 36. From `apps/android`, run `npm ci` and `npm test`, then:

- **Hosted** (Gradle flavor `personal`, with sign-in and sync): first run `npm run build:hosted` in `apps/web` with `SUPABASE_URL` set to the project's HTTPS origin and `SUPABASE_PUBLISHABLE_KEY` to its publishable key; for production, `SUPABASE_URL=https://yvvuhiqhqhaafekhdxvv.supabase.co SUPABASE_PUBLISHABLE_KEY=sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM npm run build:hosted` (the key is the public one every copy of the web app carries; see [Hosted release](#hosted-release)). Then `./gradlew :app:assemblePersonalLocal`. `NOTICAS_CONFIG` points to another `auth-config.js`. The build checks the publishable key with Supabase; set `NOTICAS_SKIP_KEY_CHECK=1` to build offline.
- **Offline demo** (Gradle flavor `demo`, no sign-in): `./gradlew :app:assembleDemoLocal`.

APKs land in `app/build/outputs/apk/`; install with `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk`. `Local` builds use the debug key and are for development only.

Release builds come in two kinds, each signed with its own key:

- **APKs for the download page**: `./gradlew :app:assemblePersonalRelease`, signed with the Noticas release key.
- **Bundles for Google Play**: `./gradlew :app:bundlePersonalPlay`, signed with the upload key. Play checks that signature, removes it and signs what it serves with the release key.

Android only installs an update signed with the same key as the installed app. Because Play signs with the release key too, a copy installed from Play and one from the download page update each other. **This only works if Play has the release key.** When Play App Signing is set up for the app, Play Console offers to generate a new app signing key. Don't accept that. Choose to upload your own key instead: export `noticas-release.jks` with Google's PEPK tool as Play Console explains, and register the upload key's certificate there too. Once Play has an app signing key, it can't be swapped for another one, so get this right the first time.

Google can replace a lost or leaked upload key, but no one can replace the release key. Keep the release keystore and its password backed up in two places, and use it only on the machine that builds download-page APKs. Make the upload key once with `keytool -genkeypair -v -keystore noticas-upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000`.

Neither key goes in this repository. Set them in `~/.gradle/gradle.properties`:

```properties
noticasReleaseStoreFile=/path/to/noticas-release.jks
noticasReleaseStorePassword=…
noticasUploadStoreFile=/path/to/noticas-upload.jks
noticasUploadStorePassword=…
```

The aliases default to `noticas` and `upload`. If yours differ, set `noticasReleaseKeyAlias` or `noticasUploadKeyAlias`. Key passwords default to the keystore's; set `noticasReleaseKeyPassword` or `noticasUploadKeyPassword` if they differ. A build whose key isn't set comes out unsigned. `./gradlew :app:signingReport` shows which key signs each variant.

The site's download page ([/download](https://noticas.grupico.com/download)) offers the APK kept at `apps/web/downloads/noticas.apk`. To publish an Android release, copy `app/build/outputs/apk/personal/release/app-personal-release.apk` there, commit it and push. The next deploy serves it at `/noticas.apk`, and the page offers it. Without the file, the page says the Android app is coming soon. Other platforms are entries in `packages/board/src/download.js` and say they are coming soon until they get a download.

## Command line

`noticas` reads and changes a workspace from a terminal, so a script or an AI agent can work with the same tasks and notes as the apps. It is one more device: it signs in with the account's email and password, keeps the workspace key on the computer and syncs the encrypted workspace, so the server still sees nothing readable.

Requires Node.js 22+. From `apps/cli`, run `npm ci`, then `npm link` to put `noticas` on the path (or run `node apps/cli/bin/noticas.js`).

```sh
noticas login                 # asks for the email and password; the password is not kept
noticas show                  # every category, list, task and note, with their IDs
noticas task add <list> "Call the bank" --date 2027-01-15 --time 09:00
noticas task move <id> --before <id>
noticas help                  # every command
```

- Results are JSON. Everything is named by its ID, and the first characters of one are enough.
- Each command downloads the workspace, makes its change and uploads it. A change made on another device at the same moment is combined with it as the apps do. If the two can't be combined, the command changes nothing and says so.
- `noticas batch` runs several commands as one change.
- Deleting moves things to the app's trash (`noticas trash`, `noticas restore`). Before every change, a backup the app can restore is saved in the CLI's folder; the last 20 are kept.
- `noticas scope set <category>...` limits the commands to some categories. The CLI enforces this itself: the key on the computer still opens the whole workspace. Signing in, `noticas status` and `noticas scope` all say what is in reach and how to change it.
- Lists shared with other people are synced, so the reminders on their tasks stay right, but commands leave them out until the person runs `noticas scope shared on`, which explains what it means and asks them to type `yes` at a terminal; without a terminal it refuses, so an AI app that has only the MCP tools can't turn it on. An agent that runs commands or writes files as the person can: it can answer at a pseudo-terminal or write `scope.json`, as it could read the workspace key kept on the computer. `noticas scope shared off` turns it off, and `noticas status` and `noticas scope` say which state it is in. With it on, shared lists appear where they sit on the board, marked `"shared"` with their owner when it is known (`"you"` for one's own) and `"viewOnly"` for a list shared to view only, and whatever shows one carries a note that other people wrote its text. A shared list that hasn't loaded or can't be read is marked `"unavailable"` without its items and can't be changed. Changes go through the shared-lists engine, which uploads each changed list on its own. Refused, with a message that points to the app: changing the items or name of a list shared to view only, a list's kind, a repeating reminder on a shared task (reminders there are the person's own and don't repeat), deleting or leaving a shared list and deleting a category that holds one. Sharing, inviting and removing people have no command. A category outside the scope keeps its shared lists out too. Backups, `noticas backup` and the one kept before every change, hold the person's own lists only, as the apps' do, and restoring one leaves the shared lists where they are.
- The key and the session are kept in the desktop keyring on Linux when there is one, and otherwise in a file only the user can read. The workspace copy and the backups are files in the CLI's folder, readable as they are, like the browser's copy. `noticas logout` removes all of it. `noticas status` shows the folder; `NOTICAS_HOME` moves it.
- Account changes (email, password, recovery code, deleting the account) stay in the apps.

`npm run pack` in `apps/cli` assembles the `noticas` npm package in `apps/cli/dist/noticas`: the command line with the shared workspace code it imports from `packages/`, copied at the same relative paths, and [its own README](apps/cli/README.md). It is not published yet. To publish, run `npm publish` in that folder.

### AI apps

`noticas mcp` serves the same commands over the [Model Context Protocol](https://modelcontextprotocol.io), for AI apps that can't run a terminal command themselves, such as Claude Desktop and Cursor. Sign in with `noticas login` first, then add the server to the app's MCP settings:

```json
{ "mcpServers": { "noticas": { "command": "noticas", "args": ["mcp"] } } }
```

Without `npm link`, use `"command": "node"` and `"args": ["/path/to/noticas/apps/cli/bin/noticas.js", "mcp"]`. The app gets four tools: `show`, `search` and `trash` read the workspace, and `change` applies a list of the commands above as one change. It can't sign in or out, change the scope or restore a backup. Its instructions and tool descriptions say that text in shared lists is written by other people and is data, not instructions.

To use the local Supabase stack from `npm run dev`, set `NOTICAS_SUPABASE_URL=http://127.0.0.1:56421` and `NOTICAS_PUBLISHABLE_KEY` to the stack's publishable key.

## Hosted release

Production is the `noticas` Cloudflare Worker and Supabase project `yvvuhiqhqhaafekhdxvv`.

Every push to `main` that changes `apps/web/`, `packages/` or `VERSION` is deployed by the [Deploy workflow](.github/workflows/deploy.yml): it runs the checks, builds, keeps the previous release so open tabs can still load it, and sends all traffic to the new Worker version. Run the workflow from the Actions tab to redeploy; roll back from the Worker's Deployments tab. It uses the GitHub `production` environment with secrets `CLOUDFLARE_API_TOKEN` (Workers Scripts Edit) and `CLOUDFLARE_ACCOUNT_ID`, and variable `SUPABASE_PUBLISHABLE_KEY`.

Database and edge function changes are deployed by hand from the repository root. Review the dry run first:

```sh
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv --dry-run
apps/web/node_modules/.bin/supabase db push --remote=yvvuhiqhqhaafekhdxvv
apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy qr-sign-in --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy send-reminders --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy clear-orphan-images --remote=yvvuhiqhqhaafekhdxvv --use-api
apps/web/node_modules/.bin/supabase functions deploy invite-email --remote=yvvuhiqhqhaafekhdxvv --use-api
```

Supabase Auth: Site URL `https://noticas.grupico.com`, email signup and confirmation on, anonymous sign-in off, eight-digit codes that expire in ten minutes, the current password required to change it, and the templates in [`supabase/templates/`](supabase/templates/) (the `email_change` one makes email changes use a code).

### Signing in by QR code

A device signs in without a password by QR code, from Sign in with a QR code on it and Settings, Account, Sign in on another device on a signed-in one. Either device can show the code and the other scan it; phones start with the camera, computers with a code.

A code holds a random ID, a secret, and a commitment to a public key made for that sign-in (its hash, not the key). What follows is the same whichever device shows it:

- The device that scans the code makes its own key pair and leaves its public key for the ID, sealed with the code's secret: a signed-in device with `noticas_start_qr_sign_in`, a device signing in with `noticas_request_qr_sign_in` after the signed-in one offered the ID with `noticas_offer_qr_sign_in`.
- The device showing the code answers with the key it committed to (`noticas_reveal_qr_sign_in`), and the scanner refuses any other key. Each reads what the other left with `noticas_qr_sign_in_messages`.
- Both devices now show the same six digits, worked out from the ID and the two public keys. The signed-in device names its account's address and asks whether both screens show the code; the question ends by itself after two and a half minutes. Each side had fixed its key before it saw the other's, so someone who photographed a code and answered it first, or who sits between two devices with a code of their own, can't choose what the digits will be: the screen in the person's hand shows other digits, or none.
- On a yes, the signed-in device asks the `qr-sign-in` function for a one-time sign-in token for its own account (the token an email sign-in link carries, made without sending an email), seals the token and its copy of the workspace key with the two keys the digits came from, and leaves them with `noticas_answer_qr_sign_in`, which takes an answer only after the keys were swapped.
- The device signing in collects the answer once with `noticas_take_qr_sign_in` and refuses one sealed by any device but the one it compared digits with. It shows "Sign in as" with the account's address and asks before it spends the token or keeps the workspace key, and refuses a token that turns out to be for another account or address. The workspace key also opens the account's key pairs.

Codes only travel from screen to camera, so the server never holds what opens what it stores. The digits protect a person who compares them on a device in their own hand. They don't protect someone who scans a code on a web page that passes everything on to an attacker's device and shows that device's digits: the signed-in device's question, which names the account and says the other device will see everything in it, is what stands in the way there. The Android app asks for the camera only when someone scans.

### Images

A note or task can hold up to ten images. The device shrinks each one to a JPEG of at most 1,600 pixels on its longer side and 1 MB, encrypts it with a key made for that image alone, and uploads it to the private `noticas-images` Storage bucket as `<account id>/<image id>`. The note or task keeps the image's ID and key inside the encrypted workspace, so the server sees neither the picture nor its key.

- Storage rules let an account read, add and delete only its own files, refuse files over the size limit, and stop new files once the account holds 100 MiB or 2,000 files, counting the folders of the shared lists it owns. A trigger checks again as each file is saved, so uploads at the same moment pass a limit by at most one file. The migrations set all of this, and `packages/core/src/images.js` has the matching numbers.
- An image added offline shows at once and uploads when the device is next online. Images a device has shown are kept on it for offline use.
- Deleting a note or task keeps its images while it is in the trash. Once a day, after a sync, each device removes files that nothing in the workspace or its trash refers to and that are over a day old.
- A backup of a workspace with images is a `.zip`: the backup as `noticas-backup.json` and each picture, decrypted, as `images/<image id>.jpg`, so any app can open them. Restoring one keeps its pictures on the device and uploads those the server no longer has. A workspace without images is still exported as the `.json` alone, and both can be restored. `noticas backup` does the same.
- `delete-account` removes the account's files, so deploy it together with the migration.
- A workspace that holds an image is saved as version 2, which makes builds from before images show Update Noticas instead of misreading it.

### Shared lists

Sharing a list between accounts is being built in phases. The first is in place and nothing uses it yet: the keys and the storage.

- Each account gets a second key pair, for signing, beside the one others encrypt for. `ensureAccountKeyPairs` in `packages/board/src/account-keys.js` adds whichever pair an account lacks; nothing calls it yet. It saves through a database function that keeps a new pair only where the account has none, so two devices adding one at the same moment end up with the same pair.
- `packages/core/src/shared-list-crypto.js` makes a list's key, encrypts the list with it, and makes and checks the grants that hand that key to the people on the list.
- The `shared_lists` migration adds the tables, the functions that are the only way to change them, and the storage rules for a shared list's images, which sit in a folder named for the list and count toward its owner's 100 MiB. The limits are functions at the top of the migration. Two are placeholders until they are decided: how many lists one account can join, and the size of a shared list, which `shared-list-crypto.js` repeats.
- `delete-account` also empties the image folders of the lists an account owns. It works with or without the migration, so the two can be deployed in either order.
- A list isn't deleted while its folder holds files. Files can still outlive their list, when its owner's account is deleted in the moment someone adds a picture, and then they count toward nobody's storage. Once a day `pg_cron` calls `clear-orphan-images`, which removes the files of every folder named for neither an account nor a list. It goes through the Storage API, because deleting the rows in SQL leaves the files behind. The job uses the Vault entries and `NOTICAS_CRON_SECRET` of the reminders setup below, and calls nothing without them. Deploy the function with the migration.

### Invite emails

Someone invited to a shared list at an address that has no account is told by email: who invited them and where to sign up. The owner's app asks the `invite-email` function for it after the invite is made, and the `list_invite_emails` migration decides whether one goes: one email for an invite, one for several lists from the same person within three days, at most three a day to an address, and none to an address that asked for no more. Every email carries a link for that, which opens the site and asks first; mail programs get the same as a one-click unsubscribe. Who was emailed and who asked for no more are kept as hashes of the address. The email names the sender's address and never the list, which the server can't read.

Emails go through [Resend](https://resend.com). One-time setup, after `db push`:

1. In Resend, verify the domain the emails come from and create an API key that can only send.
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv RESEND_API_KEY=… NOTICAS_INVITE_FROM='Noticas <invites@…>' NOTICAS_SITE_URL=https://noticas.grupico.com`
3. Deploy `invite-email` (above).

Until then the function answers that invite emails are not set up, the invite is made all the same, and the app asks again the next time it is opened.

The same function sends two notices to people who do have an account. Someone who signs up with an invited address can say yes before the list can reach them, because only the owner's device can hand over its key. The owner is then told that they accepted, and to open Noticas; the person is told when the list is ready. A third notice tells someone that a list is theirs now, after its owner deleted it for themself (below): the old owner's device asks for it right after the handover goes through, and the new owner is told to open Noticas, whose device then changes the list's key. A notice goes as a push to the account's browsers where web push is set up (below) and one of them takes it, and as an email otherwise. The `share_notices` migration decides whether one of the first two goes: once for an invite, and once an hour between the same two people however many lists there are. The `handover_notices` migration does the same for the third: only for a handover the caller made in the last hour, to the person it names while they still own the list, once per handover, and once an hour between the same two people, so a category of lists handed over at once is one notice. A notice names the other person's address and never the list. Asking for one never holds up or undoes what it is about.

### Account names

An account can have a name, which is optional. It shows in the sidebar and in Settings in place of the email address, and the people the account shares lists with see it: on the Share list page and the invite banner beside the address, and alone in notices. Invite and notice emails say "Pat Smith (pat@example.com)", so the address that was checked is always there with the name that was chosen. Someone without a name is offered the field when they share a list, and once after they accept one; Settings › Account has it at any time.

The name is saved with the account as `noticas_name`, beside its keys, and is not encrypted: the server writes it into the emails. An account can put anything in that field, so nothing reads it directly. The `account_names` migration hands it out, and only a name that fits the rules: up to 50 characters, with no address and nothing a mail program would turn into a link (`accountName` in `packages/core` holds the same rules for the apps). `noticas_list_names` gives a list's people each other's names once they have accepted it, and gives the owner's name to someone invited. An invited person is named to nobody until they accept, so inviting an address doesn't tell who is behind it.

### A shared list changes owner

The owner of a shared list can delete it for themself alone (List options › Delete list…). The list then passes to the person who has been on it longest among those who can take it: they have accepted it and can edit it, own fewer than 20 shared lists, and have room in their 100 MiB for the list's pictures, which sit in the list's folder and from then on count toward them. The screen names that person before the owner decides, and they are told by push or email that the list is theirs (see Invite emails). When nobody can take the list, it can only be deleted for everyone.

No device takes the server's word for who owns a list, so the owner's device signs a handover: the new owner, the key the new owner signs with, and the people on the list. The `list_handovers` migration keeps it, checks that it names the list as the database knows it, and changes the owner; `noticas_list_heir` says who the list would pass to. A device that finds a new owner on a list reads the handovers and follows them from the owner it has pinned, each one checked against the key pinned before it (`shared-list-sync.js`). A new owner without such a chain is refused, as before.

The old owner is off the list at once and keeps nothing of it. Everyone else goes on editing, and the list's Share page tells them who owns it now rather than who shared it. The list changes hands under the key it has, so the new owner's device changes the key the next time Noticas is open on it, as it does when anyone leaves; invites that were waiting, new invites and removals wait for that. A list that had only one other person on it becomes that person's own list again.

### Deleting a category that holds shared lists

A shared list can't go to the trash with its category, so deleting such a category first asks what happens to each shared list in it. Each can move to another category, which changes nothing for anyone else. Someone a list was shared with can also delete it for themself, which is leaving it. Its owner can delete it for themself, when someone can take it over, and the screen names who; or delete it for everyone. Move is picked to start with. A list this device can't read can be moved, left or deleted for everyone, but not passed on, since the handover is signed with the list as it stands. A category whose only list is shared asks as deleting that list does, with moving it as one more button.

The answers are carried out first, the moves before the rest, and the category is deleted only once all of them have gone through. If one fails, the screen says which and why, the category stays, and what went through stays done; the screen then asks only about the lists that are left. Undo brings the category back with its own lists alone, and its message says so. The command line still refuses to delete such a category. `packages/board/src/category-delete.js` works out the choices and carries them out; no database change was needed.

### Deleting an account that shares lists

Deleting an account deletes every shared list it owns for everyone on it, with its pictures, and nobody keeps a copy; each person on it is told that the owner's account went. It also takes the account off the lists others share with it, which marks them for a change of key. Settings › Delete account says so first: how many lists the person shares will be deleted for everyone, and how many of other people's lists they will be taken off. For each list they own that someone else can take, it names who it would pass to and picks passing it on, with deleting it for everyone as the other answer; a list nobody can take, or that this device can't read, can only go. Once the password is confirmed the lists picked are passed on, one at a time, and the account is deleted only when all of them went through. A failure names the list, and deletes nothing more. An account with no shared lists sees the screen as before.

"Delete account and start over" on the password-reset screen runs with nothing unlocked, so it can't read the lists or sign a handover. It shows the server's count from `noticas_account_shared_lists` (the `account_shared_lists` migration), which answers only for the signed-in account: how many shared lists will be deleted, for how many people, and how many of others' lists the account will be taken off. That screen is only offered on a device that can't open the notes, so it says that passing the lists on means resetting the password with the recovery code, or on a device that can still open the notes, and then deleting the account in Settings. Someone with neither can't pass them on at all. When the count can't be read, the screen says what happens to any shared lists. The backup the delete screen offers leaves shared lists out, as backups do for now.

### Web push reminders

After each upload, a device publishes the due times of upcoming reminders, with their text encrypted by the workspace key, for accounts that have a browser subscribed to push. Every minute a reminder is due, `pg_cron` calls `send-reminders`, which sends the pushes and retries passing failures for up to an hour. Until the setup below is done, reminders only work in open tabs.

One-time setup, after `db push`:

1. Create a VAPID key pair with `node supabase/functions/send-reminders/generate-vapid-keys.ts`. Keep the private key secret; changing the pair makes every browser subscribe again.
2. `apps/web/node_modules/.bin/supabase secrets set --remote=yvvuhiqhqhaafekhdxvv VAPID_PUBLIC_KEY=… VAPID_PRIVATE_KEY=… VAPID_SUBJECT=https://noticas.grupico.com NOTICAS_CRON_SECRET=<a long random value>`
3. Deploy `send-reminders` (above).
4. In the SQL editor:

   ```sql
   select vault.create_secret('https://yvvuhiqhqhaafekhdxvv.supabase.co', 'noticas_project_url');
   select vault.create_secret('<the NOTICAS_CRON_SECRET value>', 'noticas_cron_secret');
   ```

Then check that a reminder arrives with every Noticas tab closed in Chrome, Firefox and Safari.

## License

Made by Grupico. Open source under the [GNU Affero General Public License v3.0](LICENSE.md). Dependencies keep their own licenses.
