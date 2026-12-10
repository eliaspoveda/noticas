import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

// Android releases are published as GitHub Releases: `npm run publish:apk` uploads one and records it here. The
// download page offers the release this file names; without it, the page says the Android app is coming soon.
export const androidRelease = fileURLToPath(new URL('../downloads/android.json', import.meta.url));
export const repository = 'eliaspoveda/noticas';

const semver = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * The versionCode Android gets for a version: major × 1,000,000 + minor × 1,000 + patch, so a higher version always
 * has a higher code. apps/android/app/build.gradle works it out the same way.
 * @param {string} version @returns {number}
 */
export function versionCode(version) {
  const parts = semver.exec(version);
  if (!parts) throw new Error(`${JSON.stringify(version)} is not a version Android can number: use X.Y.Z, each part up to 999.`);
  const [major, minor, patch] = parts.slice(1).map(Number);
  return major * 1_000_000 + minor * 1_000 + patch;
}

/** Whether version a is higher than version b. @param {string} a @param {string} b */
export const isNewer = (a, b) => versionCode(a) > versionCode(b);

/** Where GitHub serves a release's APK. @param {string} version */
export const releaseUrl = version => `https://github.com/${repository}/releases/download/v${version}/noticas-${version}.apk`;

/**
 * The published Android release, as `npm run publish:apk` recorded it, or null when there is none.
 * @param {string | URL} [file] @returns {Promise<{ version: string, code: number, size: number, url: string } | null>}
 */
export async function readRelease(file = androidRelease) {
  const text = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (text === null) return null;
  const release = JSON.parse(text);
  if (!release || versionCode(release.version) !== release.code || !Number.isSafeInteger(release.size) || release.size <= 0
    || release.url !== releaseUrl(release.version)) {
    throw new Error(`${file} doesn't describe an Android release.`);
  }
  return { version: release.version, code: release.code, size: release.size, url: release.url };
}

// The download page learns where the APK is and its version from these tags; without them, it has none to offer.
/** @param {string} html @param {{ version: string, url: string } | null} release */
export const withApk = (html, release) => release
  ? html.replace('  <meta name="noticas-version"', `  <meta name="noticas-apk" content="${release.url}">\n`
    + `  <meta name="noticas-apk-version" content="${release.version}">\n  <meta name="noticas-version"`)
  : html;

/**
 * Checks that an APK can be published as the next Android release, and returns its version and code. It must be
 * signed, say it is the version in VERSION with the code that version gets, and be newer than the last release, so
 * that no two published APKs ever share a code and every one installs over the one before.
 * @param {Buffer} apk @param {{ version: string, previous: { version: string, code: number } | null }} options
 */
export function checkPublishable(apk, { version, previous }) {
  const manifest = apkManifest(apk);
  if (!manifest?.name || manifest.code === null) throw new Error('This file is not an APK whose version can be read.');
  // APK Signature Scheme v2 and later keep the signature in a block just before the zip's central directory.
  if (!apk.includes('APK Sig Block 42')) throw new Error('This APK is not signed. Build it with the release key.');
  if (manifest.name !== version) throw new Error(`This APK is version ${manifest.name}, but VERSION says ${version}.`);
  if (manifest.code !== versionCode(version)) {
    throw new Error(`This APK's versionCode is ${manifest.code}, but version ${version} gets ${versionCode(version)}. Rebuild it.`);
  }
  if (previous && manifest.code <= previous.code) {
    throw new Error(`Version ${previous.version} is already published. Raise VERSION above it and rebuild.`);
  }
  return { version, code: manifest.code };
}

const VERSION_CODE = 0x0101021b; // android:versionCode
const VERSION_NAME = 0x0101021c; // android:versionName

/**
 * The versionName and versionCode in an APK's manifest, which Android keeps compiled to binary XML inside the zip.
 * Either is null when it can't be read; the whole is null when the manifest can't be.
 * @param {Buffer} apk @returns {{ name: string | null, code: number | null } | null}
 */
export function apkManifest(apk) {
  const manifest = zipEntry(apk, 'AndroidManifest.xml');
  if (!manifest) return null;
  /** @type {string[]} */
  let strings = [];
  /** @type {number[]} */
  let resourceIds = [];
  for (let at = manifest.readUInt16LE(2); at + 8 <= manifest.length;) {
    const type = manifest.readUInt16LE(at), headerSize = manifest.readUInt16LE(at + 2), size = manifest.readUInt32LE(at + 4);
    if (size < 8) return null;
    if (type === 0x0001) strings = stringPool(manifest.subarray(at, at + size));
    else if (type === 0x0180) {
      resourceIds = [];
      for (let id = at + headerSize; id + 4 <= at + size; id += 4) resourceIds.push(manifest.readUInt32LE(id));
    } else if (type === 0x0102 && strings[manifest.readUInt32LE(at + 20)] === 'manifest') {
      const start = at + headerSize + manifest.readUInt16LE(at + 24);
      const attributeSize = manifest.readUInt16LE(at + 26);
      /** @type {{ name: string | null, code: number | null }} */
      const found = { name: null, code: null };
      for (let i = 0; i < manifest.readUInt16LE(at + 28); i++) {
        const attribute = start + i * attributeSize;
        const name = manifest.readUInt32LE(attribute + 4);
        const raw = manifest.readUInt32LE(attribute + 8), dataType = manifest[attribute + 15];
        const data = manifest.readUInt32LE(attribute + 16);
        if (resourceIds[name] === VERSION_NAME || strings[name] === 'versionName') {
          const value = raw !== 0xffffffff ? strings[raw] : dataType === 0x03 ? strings[data] : undefined;
          found.name = value && /^[\w.+-]{1,40}$/.test(value) ? value : null;
        } else if (resourceIds[name] === VERSION_CODE || strings[name] === 'versionCode') {
          // An integer, written in decimal or hex.
          found.code = dataType === 0x10 || dataType === 0x11 ? data : null;
        }
      }
      return found;
    }
    at += size;
  }
  return null;
}

/** @param {Buffer} chunk @returns {string[]} */
function stringPool(chunk) {
  const count = chunk.readUInt32LE(8), utf8 = (chunk.readUInt32LE(16) & 0x100) !== 0, start = chunk.readUInt32LE(20);
  const strings = [];
  for (let i = 0; i < count; i++) {
    let at = start + chunk.readUInt32LE(chunk.readUInt16LE(2) + i * 4);
    if (utf8) {
      at += chunk[at] & 0x80 ? 2 : 1; // Its length in characters, then in bytes.
      let length = chunk[at++];
      if (length & 0x80) length = ((length & 0x7f) << 8) | chunk[at++];
      strings.push(chunk.toString('utf8', at, at + length));
    } else {
      let length = chunk.readUInt16LE(at);
      at += 2;
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | chunk.readUInt16LE(at);
        at += 2;
      }
      strings.push(chunk.toString('utf16le', at, at + length * 2));
    }
  }
  return strings;
}

/** One file from a zip, found through its central directory. @param {Buffer} zip @param {string} name */
function zipEntry(zip, name) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  for (let at = zip.readUInt32LE(end + 16), i = zip.readUInt16LE(end + 10); i > 0; i--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLength = zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const method = zip.readUInt16LE(at + 10), compressed = zip.readUInt32LE(at + 20), local = zip.readUInt32LE(at + 42);
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const stored = zip.subarray(data, data + compressed);
      return method === 0 ? stored : method === 8 ? inflateRawSync(stored) : null;
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return null;
}
