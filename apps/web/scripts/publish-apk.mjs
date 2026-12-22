// Publishes an Android release: checks the APK, uploads it to a GitHub Release tagged vX.Y.Z at the commit it was
// built from, and records it in downloads/android.json for the download page. Run from apps/web:
//   npm run publish:apk [-- --major] [-- <apk>]   publish (--major notifies sideloaded apps right away)
//   npm run publish:apk -- --check                only check the APK
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { androidRelease, checkPublishable, readRelease, releaseUrl, repository } from './apk.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const major = args.includes('--major');
const defaultApk = [
  '../android/app/build/outputs/apk/personal/release/app-personal-arm64-v8a-release.apk',
  '../android/app/build/outputs/apk/personal/release/app-personal-universal-release.apk',
  '../android/app/build/outputs/apk/personal/release/app-personal-release.apk',
].find(path => existsSync(path)) ?? '../android/app/build/outputs/apk/personal/release/app-personal-arm64-v8a-release.apk';
const file = args.find(arg => !arg.startsWith('--')) ?? defaultApk;
const git = (...command) => execFileSync('git', command, { encoding: 'utf8' }).trim();

const version = (await readFile(new URL('../../../VERSION', import.meta.url), 'utf8')).trim();
const apk = await readFile(file);
const previous = await readRelease();
const { code } = checkPublishable(apk, { version, previous });
const sha256 = createHash('sha256').update(apk).digest('hex');
console.log(`${file} is Noticas ${version} for Android (versionCode ${code}, SHA-256 ${sha256}).`);
if (checkOnly) process.exit(0);

// The tag names the commit the APK was built from, which has to be on GitHub already.
if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Commit your changes first: the release is tagged at HEAD.');
const commit = git('rev-parse', 'HEAD');
git('fetch', 'origin', 'main');
if (git('branch', '-r', '--contains', commit).split('\n').every(branch => branch.trim() !== 'origin/main')) {
  throw new Error('Push HEAD to main first: the release is tagged at it.');
}

const folder = await mkdtemp(join(tmpdir(), 'noticas-apk-'));
try {
  const named = join(folder, `noticas-${version}.apk`);
  await copyFile(file, named);
  execFileSync('gh', ['release', 'create', `v${version}`, named, '--repo', repository, '--target', commit,
    '--title', `Noticas ${version} for Android`,
    '--notes', `For Android 11 or later (arm64-v8a).\n\nSHA-256: \`${sha256}\``,
  ], { stdio: 'inherit' });
} finally {
  await rm(folder, { recursive: true, force: true });
}

const majorCode = major ? code : previous?.majorCode;
const release = { version, code, size: apk.length, url: releaseUrl(version), ...(majorCode ? { majorCode } : {}) };
await mkdir(dirname(androidRelease), { recursive: true });
await writeFile(androidRelease, `${JSON.stringify(release, null, 2)}\n`);
console.log(`Published ${release.url}. Commit apps/web/downloads/android.json and push to put it on the download page.`);
