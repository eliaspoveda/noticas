# Noticas for Android

Noticas runs on Android 11 and later with a current Android System WebView. The app bundles the Noticas board and its data, backup, and sync code. After your first sign-in, your workspace stays available offline. Edits sync when you reopen Noticas and reconnect.

## Install and connect

1. Copy the personal APK to your phone and open it. Android may ask you to allow installation from the app opening the file. With USB debugging enabled you can also use `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk`.
2. Create and verify a Noticas account, or sign in with the same email and password you use on the updated web app. Notes sync automatically with end-to-end encryption.
3. If your notes live only in another app or an old test account, export a JSON backup there and restore it in Settings.

Tap the active category to switch categories or choose **New category** or **Edit categories**. Tap **+** after the last list tab to add a list. Use **Move to category** in a list’s menu to move the list. Hold tasks and list titles to drag them.

Use Android’s share sheet to send text or a link to Noticas, then review the task and pick where it goes. On narrow screens, swipe between lists and tap a task to edit it full-screen. On wider screens, lists sit side by side and you can edit a task in place. Open **Settings → Device** to enable haptics. **Export backup** and **Restore from backup** under **Sync & backups** in Settings use Android Files and the same JSON format as the web app. Use **Undo** in the deletion notification to restore what you just deleted.

Tap the magnifying glass to search task titles and details across all categories, including completed tasks. Search works offline. Tap a result to jump to the task.

To use another Noticas account, open **Settings** from your avatar and choose **Switch account → Add account**. After signing in once, choose either account by email.

You can create an optional recovery code in **Settings → Recovery code**. If you forget your password, reset it from a device that can already open your notes, or enter your recovery code after verifying your email. App-private workspace copies and exported JSON are plain text. Clearing app storage or uninstalling removes local copies and unsynced edits.

## Build

Install Node.js 22+, JDK 17, and Android SDK Platform 36. Set `ANDROID_HOME` and `JAVA_HOME` as needed. For the personal APK, first follow the [hosted web build instructions](../web/README.md#hosted-release) to generate the public config. Then run these commands from `apps/android`.

```sh
npm ci
npm test
./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal
```

The personal build reads `../web/dist-hosted/src/auth-config.js` by default. To choose a different copy, set `NOTICAS_CONFIG` to the path of the generated `auth-config.js`. It contains the Supabase URL, publishable key, and owner ID. The personal build uses the existing Noticas server schema and the pairing link domain `noticas.grupico.com`. The demo APK can build independently with `./gradlew :app:assembleDemoLocal`.

`app-personal-local.apk` uses the existing sign-in and sync service. `app-demo-local.apk` installs separately as **Noticas Demo** with its own offline workspace. It starts with the **Notes** category, the **To-Do** list, and **My first task**. Find them under `app/build/outputs/apk/`.

The `local` APKs use the machine’s Android debug signing key for sideloading and run with debugging disabled. Keep the same signing key for in-place upgrades. `assemblePersonalDebug` enables WebView inspection for development. Use a dedicated release signing key for distribution.

## Web source

`web/` contains the Android styles and the bridge for native sharing, backups, and haptics. The build bundles the entry page and UI from [`packages/board/`](../../packages/board/) and the workspace model, storage, backups, encryption, and sync from [`packages/core/`](../../packages/core/).
