# Noticas for Android

Noticas runs on Android 11 and later with a current Android System WebView. The app bundles the Noticas board and its data, backup, and sync code. After your first sign-in, your workspace stays available offline. Edits sync when you reopen Noticas and reconnect.

## Install and connect

1. Copy the personal APK to your phone and open it. Android may ask you to allow installation from the app opening the file. With USB debugging enabled you can also use `adb install -r app/build/outputs/apk/personal/local/app-personal-local.apk`.
2. Sign in with your existing Noticas account.
3. If your workspace is already synced, tap **Unlock sync**. Enter your recovery key or choose **Show pairing code**, then scan it on a device that already has access. To approve another device from Android, open **⋯ → Scan pairing code**. Review the request before approving it.
4. If your notes still live only in the web browser, enable encrypted sync there first, or export a JSON backup from the web app and restore it on Android.

Use Android’s share sheet to send text or a link to Noticas, then review the task and pick where it goes. Hold tasks, column titles, and category tabs to drag them. **⋯ → Preferences** enables haptics. **Export backup** and **Restore backup** use Android Files and accept the same JSON format as the web app.

The sync service receives encrypted workspaces. App-private copies and exported JSON are plain text. Save your recovery key somewhere you can reach if you lose this device. Clearing app storage or uninstalling removes local copies and unsynced edits.

## Build

Install Node.js 22+, JDK 17+, and Android SDK Platform 36. Set `ANDROID_HOME` and `JAVA_HOME` as needed. For the personal APK, first follow the [hosted web build instructions](../web/README.md#hosted-release) to generate the public config. Then run these commands from `apps/android`.

```sh
npm ci
npm test
./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal
```

The personal build reads `../web/dist-hosted/src/auth-config.js` by default. To choose a different copy, set `NOTICAS_CONFIG` to the path of the generated `auth-config.js`. It contains the Supabase URL, publishable key, and owner ID. The personal build uses the existing Noticas server schema and the pairing link domain `noticas.grupico.com`. The demo APK can build independently with `./gradlew :app:assembleDemoLocal`.

`app-personal-local.apk` uses the existing sign-in and sync service. `app-demo-local.apk` installs separately as **Noticas Demo** and starts with fictional tasks. It has a separate, offline workspace. Find them under `app/build/outputs/apk/`.

The `local` APKs use the machine’s Android debug signing key for sideloading and run with debugging disabled. Keep the same signing key for in-place upgrades. `assemblePersonalDebug` enables WebView inspection for development. Use a dedicated release signing key for distribution.

## Web source

`web/` is based on Noticas web commit `e4fa060b47934d5b5314abf21296bd5a8afc498c`. The Android app bundles this pinned copy of the board, storage, and encryption modules. When updating from `apps/web`, merge the changes into Android's `web/` directory and run the regression tests and Android smoke tests. The Android entry points are `MainActivity.java`, `android-platform.js`, and `qr-camera.js`.
