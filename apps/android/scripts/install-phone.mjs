// Builds the native Android app signed with the release key and installs it over USB, so a phone that has the
// download-page APK updates in place. A debug-signed Local build can't update that app.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const apkDir = join(android, 'app/build/outputs/apk/personal/release');

// The production project; the publishable key is public. Set NOTICAS_SUPABASE_URL / NOTICAS_PUBLISHABLE_KEY (or
// SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY) to build against another project.
const supabaseUrl = process.env.NOTICAS_SUPABASE_URL || process.env.SUPABASE_URL || 'https://yvvuhiqhqhaafekhdxvv.supabase.co';
const supabaseKey = process.env.NOTICAS_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM';
const env = {
  ...process.env,
  NOTICAS_SUPABASE_URL: supabaseUrl,
  NOTICAS_PUBLISHABLE_KEY: supabaseKey,
};

const run = (command, args, cwd) => {
  console.log(`\n> ${[command, ...args].join(' ')}`);
  // Windows runs npm and gradlew.bat through its shell.
  execFileSync(command, args, { cwd, env, stdio: 'inherit', shell: windows });
};

// adb is often not on PATH: look in the SDK first.
function findAdb() {
  const name = windows ? 'adb.exe' : 'adb';
  const sdks = [
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), 'Android/Sdk'), join(homedir(), 'Library/Android/sdk'), join(homedir(), 'AppData/Local/Android/Sdk'),
  ];
  for (const sdk of sdks) {
    const adb = sdk && join(sdk, 'platform-tools', name);
    if (adb && existsSync(adb)) return adb;
  }
  return name;
}

const supportedAbis = new Set(['arm64-v8a', 'x86_64']);
const adb = findAdb();
let deviceAbi = '';
try {
  deviceAbi = execFileSync(adb, ['shell', 'getprop', 'ro.product.cpu.abi'], {
    cwd: android, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: windows,
  }).trim();
} catch { /* fall back to universal APK */ }
const abi = supportedAbis.has(deviceAbi) ? deviceAbi : '';
run(windows ? 'gradlew.bat' : './gradlew', [':app:assemblePersonalRelease', ...(abi ? [`-Pabi=${abi}`] : [])], android);

const apkCandidates = [
  deviceAbi ? join(apkDir, `app-personal-${deviceAbi}-release.apk`) : null,
  join(apkDir, 'app-personal-arm64-v8a-release.apk'),
  join(apkDir, 'app-personal-universal-release.apk'),
  join(apkDir, 'app-personal-release.apk'),
].filter(Boolean);
const apk = apkCandidates.find(path => existsSync(path)) ?? join(apkDir, 'app-personal-arm64-v8a-release.apk');
// More than one device connected: set ANDROID_SERIAL to the one to install on (`adb devices` lists them).
try {
  run(adb, ['install', '-r', apk], android);
} catch {
  console.error('\nInstall failed. Check that the phone shows in `adb devices` with USB debugging allowed, and that '
    + '~/.gradle/gradle.properties has the release key: without it the APK is unsigned and no phone accepts it.');
  process.exit(1);
}
