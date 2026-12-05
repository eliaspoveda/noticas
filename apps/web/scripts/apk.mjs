import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

// The Android release the download page offers. Copy a signed release build here to publish it with the site; without
// one, the page says the Android app is coming soon.
export const androidApk = fileURLToPath(new URL('../downloads/noticas.apk', import.meta.url));

/**
 * The APK kept for the download page: its size, and the version it says it is, read from the APK itself so the page
 * can't name another. Null when there is none.
 * @param {string | URL} [file] @returns {Promise<{ size: number, version: string | null } | null>}
 */
export async function readApk(file = androidApk) {
  const bytes = await readFile(file).catch(() => null);
  if (!bytes?.length) return null;
  let version = null;
  try { version = apkVersion(bytes); } catch { /* The page then shows no version. */ }
  return { size: bytes.length, version };
}

// The page reads the APK's size from this tag, which is also how it knows there is one, and its version from the next.
/** @param {string} html @param {{ size: number, version: string | null } | null} apk */
export const withApk = (html, apk) => apk
  ? html.replace('  <meta name="noticas-version"', `  <meta name="noticas-apk" content="${apk.size}">\n${
    apk.version ? `  <meta name="noticas-apk-version" content="${apk.version}">\n` : ''}  <meta name="noticas-version"`)
  : html;

const VERSION_NAME = 0x0101021c; // android:versionName

/**
 * The versionName in an APK's manifest, which Android keeps compiled to binary XML inside the zip.
 * @param {Buffer} apk @returns {string | null}
 */
export function apkVersion(apk) {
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
      for (let i = 0; i < manifest.readUInt16LE(at + 28); i++) {
        const attribute = start + i * attributeSize;
        const name = manifest.readUInt32LE(attribute + 4);
        if (resourceIds[name] !== VERSION_NAME && strings[name] !== 'versionName') continue;
        const raw = manifest.readUInt32LE(attribute + 8);
        const value = raw !== 0xffffffff ? strings[raw]
          : manifest[attribute + 15] === 0x03 ? strings[manifest.readUInt32LE(attribute + 16)] : undefined;
        return value && /^[\w.+-]{1,40}$/.test(value) ? value : null;
      }
      return null;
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
