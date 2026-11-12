# Noticas

Noticas is a browser app for organizing tasks into categories and lists. The hosted app can sync an encrypted workspace across devices.

## Run locally

With Node.js 22 or newer and Docker running, run `npm ci` and `npm run dev` from `apps/web`. Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/) and sign in as `owner-encrypted@noticas.test` or `second-encrypted@noticas.test`. Both local accounts use `noticas-local-test`.

The dev server serves the current source and starts a loopback-only Supabase project with its own database. The first run downloads the Docker images and applies the repository migrations locally. The stack stays running between dev sessions. To stop it, run `npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth` from `apps/web`.

For an already running local stack, apply new migrations with `npm exec -- supabase migration up --workdir ../.. --network-id noticas-dev-auth`.

`npm run dev:auth` is an alias for `npm run dev`. For the standalone app without sign-in, run `npm run dev:offline`. The standalone app needs only Node.js 20 or newer and can run without installing dependencies.

If the port is busy, use `PORT=4175 npm run dev`. Keep using the same browser address to access your saved workspace.

### Test account creation and password reset

If the local Supabase stack was running before the signup changes, stop it with the command above and run `npm run dev` again to load the Auth settings and start Mailpit.

1. From the signed-out screen, choose **Create account** and enter a fresh test address such as `signup@noticas.test`.
2. Open [Mailpit](http://127.0.0.1:56424/), find the verification email, and enter its six-digit code in Noticas. Sign in to open the starter workspace.
3. Sign out on the same browser, choose **Forgot password?**, and enter the same email address. Enter the reset code from Mailpit, save a new password, and sign in with it. To test recovery in a fresh browser, create a recovery code in Settings before signing out and enter it during the reset.

Mailpit captures local emails. The signup and reset controls are enabled by `npm run dev` for the local web app. Codes expire after ten minutes.

### Test account deletion

If the local stack was already running before account deletion was added, stop it and restart `npm run dev` to enable the Edge Runtime. Create a disposable account and save a task. After it syncs, open **Settings → Account → Delete account** and confirm. Check that Noticas returns to sign-in, the deleted account can no longer sign in, and another local test account can still open its workspace.

## Use Noticas

- **Accounts.** Open the avatar menu and choose **Add account** to sign in to a second account. Use **Switch account** to pick a saved account by email. Each tab keeps its own workspace. **Sign out** in the avatar menu ends the current account’s session in this browser.
- **Delete account.** In **Settings → Account → Delete account**, review the account and confirm while online. This permanently removes the account, its synced workspace, and its saved data on the device where you confirm. Downloaded backups and local copies on other devices may remain.
- **Categories.** On a narrow screen, tap the active category to switch categories or choose **New category** or **Edit categories**. On a wider screen, those actions are in the **Categories** dropdown beside the tabs. You can also drag a category tab to reorder it or right-click it to rename or delete it.
- **Lists.** Select **+** after the last list tab on a narrow screen, or **Add list** after the last column on a wider screen. Drag a list by its title to reorder it, or onto another category tab to move it there. On a narrow screen, use **Move to category** in the list menu. The list menu also lets you rename or delete a list.
- **Tasks.** Click a list’s **+** and type a title. Add text under **Details**, then click away to save. Drafts without a title are discarded. On a narrow screen, tap a saved task to open it full-screen, then tap **Back** to return to the board. On a wider screen, click a saved task’s title or details to edit them in place. Drag tasks within or between lists, and check them to move them to **Completed**.
- **Search.** Click the magnifying glass to find tasks by title or details across all categories, including completed tasks. Select a result to open its list and jump to the task. Search works offline.
- **Undo.** Use **Undo** in the deletion notification to restore what you just deleted.
- **Share into Noticas.** Install the hosted app from Chrome on Android. When another app shares text or a link, choose Noticas, review the task, and pick its list.

### Keyboard shortcuts

- Switch tabs with **Left**, **Right**, **Home**, or **End**. Open the focused tab’s menu with **Shift+F10** or the **Menu** key.
- To reorder, press **Shift+Space** on a top-bar tab or **Space** or **Enter** on a category handle, list title, or task card. Move with the arrow keys, then press **Enter** to drop or **Escape** to cancel.
- Press **Enter** to save and finish editing a task. Press **Escape** to cancel an inline edit.
- Open search with **Ctrl+K** or **⌘K**. Use **Up** and **Down** to move through results, **Enter** to open one, and **Escape** to close search.

## Storage

Noticas saves a plain-text copy of your workspace in this browser. Clearing site data removes the device’s copy, including unsynced edits and local recovery copies.

- **Export backup.** In Settings, choose **Export backup** under **Backups** to download a JSON copy of your workspace, including completed tasks, settings, and undo history. The file is plain text.
- **Restore backup.** In Settings, choose **Restore from backup** under **Backups**, select a Noticas backup file, then choose **Restore backup**. Restoring replaces the current workspace and its undo history. Export the current workspace first if you want to keep a copy.

## Encrypted sync

1. Create and verify a Noticas account, then sign in. Sync uses end-to-end encryption automatically.
2. On another device, sign in with the same email and password to open your notes. If the browser already has a workspace for this account, Noticas asks which one to sync.
3. After opening the hosted app online and syncing, you can reopen it offline in the same browser. Edits save locally and survive reload. Noticas retries when the app is open and reconnects.

Noticas automatically combines independent edits from a shared version. When edits overlap, select **Review changes** at the top of the board to see the affected tasks, lists, or categories. Both originals stay under **Recovery copies** in **Settings → Account → Sync status** on the device where you resolve the changes. If Noticas needs you to choose a whole workspace, it saves the other version there. Download a copy and use **Restore from backup** in Settings to restore it later. Restoring a backup counts as a workspace edit and follows the same sync rules.

To set up an optional recovery code, open **Settings → Account → Recovery code** and save the generated code in your password manager. If you forget your password, reset it from a device where you previously opened your notes, or enter the recovery code after verifying your email. Resetting sign-in with email alone leaves your notes locked.

Noticas encrypts the workspace with a random AES-256-GCM key before sending it to Supabase. PBKDF2-SHA-256 and HKDF derive a sign-in credential and a separate key that encrypts the workspace key on your device. Supabase receives the sign-in credential and encrypted workspace key. Recovery codes protect an independent encrypted copy of that key. The browser remembers a non-extractable key for sync and a locally encrypted copy for recovery. Local workspace copies and exported JSON backups are plain text. A browser can open its local copy offline after a successful sign-in.

## Hosted release

The production target is the existing `noticas` Cloudflare Worker at `noticas.grupico.com` and the Noticas Supabase project `yvvuhiqhqhaafekhdxvv`. Enable email sign-ups and email confirmation in Supabase Auth. Keep anonymous sign-in disabled.

The hosted sign-in page offers **Create account** and **Forgot password?**. Set Supabase Auth’s Site URL to `https://noticas.grupico.com` and set email codes to six digits with a ten-minute expiry. Use the [confirmation email template](../../supabase/templates/confirmation.html) for **Confirm signup** and the [recovery email template](../../supabase/templates/recovery.html) for **Reset password**.

- With Node.js 22 or newer, run `npm ci`. Set `SUPABASE_URL` to `https://yvvuhiqhqhaafekhdxvv.supabase.co`, `SUPABASE_PUBLISHABLE_KEY` to the project's publishable key, and `NOTICAS_OWNER_ID` to the original owner's Auth user ID to preserve their existing browser session. Run `npm run build:hosted`. The build contains only public Supabase configuration.
- From the repository root, deploy the account deletion endpoint with `apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api` before releasing the web or Android build. The function uses the server-only credentials injected by Supabase.
- After review, apply any pending migrations in the repository's [`supabase/migrations/`](../../supabase/migrations/) directory to the existing Noticas project before deploying `apps/web/dist-hosted/` as Workers Static Assets. Keep the production custom domain on the existing Worker. Run the laptop-to-phone smoke test with fictional notes before enabling sync for real notes.
- Release the updated web app and Android APK together. This release uses fresh accounts. Existing test accounts can be retired after exporting any notes you want to keep. Use the updated clients when creating or signing in with a new account. To bring notes from a test account, standalone app, or another origin, export a JSON backup and restore it in the new account.
- An online refresh checks for the latest release. Offline refreshes use the last complete cached release. If a release needs to be rolled back, build and deploy the previous app code with the current service worker.

## Development

- `npm test` runs the regression tests.
- `npm run build` writes the static app to `dist/`.
- `npm run preview` serves that build locally. Stop the dev server first or use a different port.
