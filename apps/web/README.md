# Noticas

Noticas is a browser app for organizing tasks into categories and lists. The hosted app can sync an encrypted workspace across devices.

## Run locally

With Node.js 22 or newer and Docker running, run `npm ci` and `npm run dev` from `apps/web`. Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/) and sign in as `owner@noticas.test` or `second@noticas.test`. Both local accounts use `noticas-local-test`.

The dev server serves the current source and starts a loopback-only Supabase project with its own database. The first run downloads the Docker images and applies the repository migrations locally. The stack stays running between dev sessions. To stop it, run `npm exec -- supabase stop --workdir ../.. --network-id noticas-dev-auth` from `apps/web`.

`npm run dev:auth` is an alias for `npm run dev`. For the standalone app without sign-in, run `npm run dev:offline`. The standalone app needs only Node.js 20 or newer and can run without installing dependencies.

If the port is busy, use `PORT=4175 npm run dev`. Keep using the same browser address to access your saved workspace.

### Test account creation and password reset

If the local Supabase stack was running before the signup changes, stop it with the command above and run `npm run dev` again to load the Auth settings and start Mailpit.

1. From the signed-out screen, choose **Create account** and enter a fresh test address such as `signup@noticas.test`.
2. Open [Mailpit](http://127.0.0.1:56424/), find the verification email, and enter its six-digit code in Noticas. Sign in to open the starter workspace.
3. Sign out, choose **Forgot password?**, and enter the same email address. Enter the reset code from Mailpit, save a new password, and sign in with it.

Mailpit captures local emails. The signup and reset controls are enabled by `npm run dev` for the local web app. Codes expire after ten minutes.

### Test account deletion

If the local stack was already running before account deletion was added, stop it and restart `npm run dev` to enable the Edge Runtime. Create a disposable account, save a task and enable sync. Open **Settings → Delete account** and confirm. Check that Noticas returns to sign-in, the deleted account can no longer sign in, and another local test account can still open its workspace.

## Use Noticas

- **Accounts.** Open **Settings** from your avatar and choose **Switch account**. Use **Add account** to sign in once, then pick either account by email. Each tab keeps its own workspace. **Settings → Sign out** ends the current account’s session in this browser.
- **Delete account.** In **Settings → Delete account**, review the account and confirm while online. This permanently removes the account, its synced workspace, and its saved data on the device where you confirm. Downloaded backups and local copies on other devices may remain.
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

- **Export backup.** Choose **Settings → Export backup** to download a JSON copy of your workspace, including completed tasks, settings, and undo history. The file is plain text.
- **Restore backup.** Open **Settings → Restore backup**, select a Noticas backup file, then choose **Restore backup**. Restoring replaces the current workspace and its undo history. Export the current workspace first if you want to keep a copy.

## Encrypted sync

1. Sign in on the device with your notes. Open **Settings → Sync**, save the generated recovery key in your password manager, then select **Enable encrypted sync**.
2. On another device, sign in with the same account and choose **Settings → Sync → Show pairing code**. On a device that already has access, open **Settings → Sync → Scan pairing code**, scan the code, and approve. The code expires after five minutes. Browsers set up before QR pairing may ask for the recovery key once before approving. You can also enter the recovery key directly. If the browser already has a workspace, Noticas asks which one to sync.
3. After opening the hosted app online and syncing, you can reopen it offline in the same browser. Edits save locally and survive reload. Noticas retries when the app is open and reconnects.

Noticas automatically combines independent edits from a shared version. When edits overlap, select **Review sync** at the top of the board to see the affected tasks, lists, or categories. Both originals stay under **Recovery copies** on the device where you resolve the changes. If Noticas needs you to choose a whole workspace, it saves the other version there. Download a copy and use **Settings → Restore backup** to restore it later. Restoring a backup counts as a workspace edit and follows the same sync rules.

The recovery key is separate from your sign-in password. If you lose a device, sign in on another and enter the recovery key to get the latest synced workspace. If you lose the key but still have a device with your notes, export a JSON backup from it. If you lose both the key and every local copy or backup, the cloud workspace cannot be recovered. An account password reset leaves the encryption key unchanged.

Noticas encrypts the entire backup payload with AES-256-GCM before sending it to Supabase. The browser remembers a non-extractable key for sync and stores a locally encrypted copy for approving new browsers. The QR code contains a temporary secret used to encrypt the key for transfer. Supabase receives only the encrypted transfer. Local copies and downloaded JSON backups are plain text. The trusted browser can open its local copy offline after a successful sign-in.

## Hosted release

The production target is the existing `noticas` Cloudflare Worker at `noticas.grupico.com` and the Noticas Supabase project `yvvuhiqhqhaafekhdxvv`. Enable email sign-ups and email confirmation in Supabase Auth. Keep anonymous sign-in disabled.

The hosted sign-in page offers **Create account** and **Forgot password?**. Set Supabase Auth’s Site URL to `https://noticas.grupico.com` and set email codes to six digits with a ten-minute expiry. Use the [confirmation email template](../../supabase/templates/confirmation.html) for **Confirm signup** and the [recovery email template](../../supabase/templates/recovery.html) for **Reset password**.

- With Node.js 22 or newer, run `npm ci`. Set `SUPABASE_URL` to `https://yvvuhiqhqhaafekhdxvv.supabase.co`, `SUPABASE_PUBLISHABLE_KEY` to the project's publishable key, and `NOTICAS_OWNER_ID` to the original owner's Auth user ID to preserve their existing browser session. Run `npm run build:hosted`. The build contains only public Supabase configuration.
- From the repository root, deploy the account deletion endpoint with `apps/web/node_modules/.bin/supabase functions deploy delete-account --remote=yvvuhiqhqhaafekhdxvv --use-api` before releasing the web or Android build. The function uses the server-only credentials injected by Supabase.
- After review, apply any pending migrations in the repository's [`supabase/migrations/`](../../supabase/migrations/) directory to the existing Noticas project before deploying `apps/web/dist-hosted/` as Workers Static Assets. Keep the production custom domain on the existing Worker. Run the laptop-to-phone smoke test with fictional notes before enabling sync for real notes.
- Existing hosted browser workspaces are picked up from the original per-account storage key. For notes from the standalone app or another origin, export a JSON backup there and restore it in the hosted app. The previous browser copy stays in place.
- An online refresh checks for the latest release. Offline refreshes use the last complete cached release. If a release needs to be rolled back, build and deploy the previous app code with the current service worker.

## Development

- `npm test` runs the regression tests.
- `npm run build` writes the static app to `dist/`.
- `npm run preview` serves that build locally. Stop the dev server first or use a different port.
