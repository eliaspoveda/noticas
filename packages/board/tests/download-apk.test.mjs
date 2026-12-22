import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  apkManifest, checkPublishable, isNewer, readRelease, releaseUrl, versionCode, withApk,
} from '../../../apps/web/scripts/apk.mjs';

// A manifest compiled to Android's binary XML, holding only <manifest android:versionCode="…" android:versionName="…">.
function binaryManifest(version, { utf8 = true, code = null } = {}) {
  const strings = ['versionName', 'versionCode', 'manifest', version];
  const encoded = strings.map(text => utf8
    ? Buffer.concat([Buffer.from([text.length, Buffer.byteLength(text)]), Buffer.from(text), Buffer.from([0])])
    : Buffer.concat([Buffer.from([text.length, 0]), Buffer.from(text, 'utf16le'), Buffer.from([0, 0])]));
  const offsets = Buffer.alloc(strings.length * 4);
  encoded.reduce((at, piece, i) => { offsets.writeUInt32LE(at, i * 4); return at + piece.length; }, 0);
  const body = Buffer.concat(encoded);
  const pool = Buffer.alloc(28);
  pool.writeUInt16LE(0x0001, 0); pool.writeUInt16LE(28, 2);
  pool.writeUInt32LE(strings.length, 8); pool.writeUInt32LE(utf8 ? 0x100 : 0, 16); pool.writeUInt32LE(28 + offsets.length, 20);
  const poolChunk = Buffer.concat([pool, offsets, body, Buffer.alloc((4 - body.length % 4) % 4)]);
  poolChunk.writeUInt32LE(poolChunk.length, 4);
  const resources = Buffer.alloc(16);
  resources.writeUInt16LE(0x0180, 0); resources.writeUInt16LE(8, 2); resources.writeUInt32LE(16, 4);
  resources.writeUInt32LE(0x0101021c, 8); resources.writeUInt32LE(0x0101021b, 12);
  const attributes = code === null ? 1 : 2;
  const element = Buffer.alloc(36 + 20 * attributes);
  element.writeUInt16LE(0x0102, 0); element.writeUInt16LE(16, 2); element.writeUInt32LE(element.length, 4);
  element.writeUInt32LE(0xffffffff, 16); element.writeUInt32LE(2, 20);
  element.writeUInt16LE(20, 24); element.writeUInt16LE(20, 26); element.writeUInt16LE(attributes, 28);
  // android:versionName, a string.
  element.writeUInt32LE(0xffffffff, 36); element.writeUInt32LE(0, 40); element.writeUInt32LE(3, 44);
  element.writeUInt16LE(8, 48); element[51] = 0x03; element.writeUInt32LE(3, 52);
  if (code !== null) {
    // android:versionCode, a decimal integer.
    element.writeUInt32LE(0xffffffff, 56); element.writeUInt32LE(1, 60); element.writeUInt32LE(0xffffffff, 64);
    element.writeUInt16LE(8, 68); element[71] = 0x10; element.writeUInt32LE(code, 72);
  }
  const header = Buffer.alloc(8);
  header.writeUInt16LE(0x0003, 0); header.writeUInt16LE(8, 2);
  const xml = Buffer.concat([header, poolChunk, resources, element]);
  xml.writeUInt32LE(xml.length, 4);
  return xml;
}

function zip(name, contents, { deflate = true } = {}) {
  const data = deflate ? deflateRawSync(contents) : contents;
  const fileName = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(contents.length, 22); local.writeUInt16LE(fileName.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(contents.length, 24); central.writeUInt16LE(fileName.length, 28);
  const directoryAt = local.length + fileName.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fileName.length, 12); end.writeUInt32LE(directoryAt, 16);
  return Buffer.concat([local, fileName, data, central, fileName, end]);
}

// A real APK keeps its signature block before the zip's central directory; anywhere in the file is enough here.
const apk = (version, code, { signed = true } = {}) => Buffer.concat([
  zip('AndroidManifest.xml', binaryManifest(version, { code })), ...(signed ? [Buffer.from('APK Sig Block 42')] : []),
]);

test('an APK’s version and versionCode are read from its compiled manifest', () => {
  assert.deepEqual(apkManifest(zip('AndroidManifest.xml', binaryManifest('0.4.2', { code: 4002 }))), { name: '0.4.2', code: 4002 });
  assert.deepEqual(apkManifest(zip('AndroidManifest.xml', binaryManifest('1.0.0'), { deflate: false })), { name: '1.0.0', code: null });
  assert.deepEqual(apkManifest(zip('AndroidManifest.xml', binaryManifest('2.1', { utf8: false, code: 7 }))), { name: '2.1', code: 7 });
  assert.equal(apkManifest(zip('classes.dex', Buffer.from('dex'))), null);
  // Something no page should show isn't taken as a version.
  assert.equal(apkManifest(zip('AndroidManifest.xml', binaryManifest('<b>')))?.name, null);
});

test('every higher version gets a higher versionCode', () => {
  assert.equal(versionCode('0.1.0'), 1000);
  assert.equal(versionCode('1.0.0'), 1_000_000);
  assert.equal(versionCode('1.2.3'), 1_002_003);
  assert.equal(versionCode('999.999.999'), 999_999_999);
  const ordered = ['0.1.0', '0.1.1', '0.2.0', '0.10.0', '1.0.0', '1.0.9', '1.0.10', '1.1.0', '2.0.0', '10.0.0'];
  for (let i = 1; i < ordered.length; i++) assert.ok(isNewer(ordered[i], ordered[i - 1]), `${ordered[i]} after ${ordered[i - 1]}`);
  for (const bad of ['1.0', '1.0.0.0', '1.1000.0', '1.0.1000', '1000.0.0', 'v1.0.0', '1.0.0-beta']) {
    assert.throws(() => versionCode(bad), /not a version Android can number/, bad);
  }
});

test('Gradle numbers Android builds the same way as the publish check', async () => {
  const gradle = await readFile(new URL('../../../apps/android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(gradle, /versionCode major \* 1000000 \+ minor \* 1000 \+ patch\n/);
  assert.match(gradle, /versionName appVersion\n/);
  assert.match(gradle, /def appVersion = providers\.fileContents\(rootProject\.layout\.projectDirectory\.file\('\.\.\/\.\.\/VERSION'\)\)/);
});

test('publish-apk defaults to the arm64-v8a release APK ahead of the universal APK', async () => {
  const publish = await readFile(new URL('../../../apps/web/scripts/publish-apk.mjs', import.meta.url), 'utf8');
  const arm64 = publish.indexOf('app-personal-arm64-v8a-release.apk');
  const universal = publish.indexOf('app-personal-universal-release.apk');
  assert.ok(arm64 !== -1, 'expected arm64-v8a release APK in publish-apk.mjs');
  assert.ok(universal !== -1, 'expected universal release APK fallback in publish-apk.mjs');
  assert.ok(arm64 < universal, 'expected arm64-v8a APK to take precedence over universal APK');
});

test('an APK is only published as a new, signed build of the version in VERSION', () => {
  const previous = { version: '1.0.0', code: 1_000_000 };
  assert.deepEqual(checkPublishable(apk('1.1.0', 1_001_000), { version: '1.1.0', previous }), { version: '1.1.0', code: 1_001_000 });
  assert.deepEqual(checkPublishable(apk('1.0.0', 1_000_000), { version: '1.0.0', previous: null }), { version: '1.0.0', code: 1_000_000 });
  // The same version again, even rebuilt, would share the published code.
  assert.throws(() => checkPublishable(apk('1.0.0', 1_000_000), { version: '1.0.0', previous }), /1\.0\.0 is already published/);
  assert.throws(() => checkPublishable(apk('0.9.0', 9000), { version: '0.9.0', previous }), /already published/);
  // A build from before versionCode followed VERSION.
  assert.throws(() => checkPublishable(apk('1.1.0', 1), { version: '1.1.0', previous }), /versionCode is 1, but version 1\.1\.0 gets 1001000/);
  assert.throws(() => checkPublishable(apk('1.1.0', 1_001_000), { version: '1.2.0', previous }), /version 1\.1\.0, but VERSION says 1\.2\.0/);
  assert.throws(() => checkPublishable(apk('1.1.0', 1_001_000, { signed: false }), { version: '1.1.0', previous }), /not signed/);
  assert.throws(() => checkPublishable(zip('classes.dex', Buffer.from('dex')), { version: '1.1.0', previous }), /not an APK/);
});

test('the download page learns where the release is and its version, and nothing when there is none', async () => {
  const html = '<head>\n  <meta name="noticas-version" content="0.1.0">\n</head>';
  const url = releaseUrl('1.2.0');
  assert.equal(url, 'https://github.com/eliaspoveda/noticas/releases/download/v1.2.0/noticas-1.2.0.apk');
  assert.equal(withApk(html, null), html);
  assert.match(withApk(html, { version: '1.2.0', url }),
    /<meta name="noticas-apk" content="https:\/\/github\.com\/[^"]+\/v1\.2\.0\/noticas-1\.2\.0\.apk">\n {2}<meta name="noticas-apk-version" content="1\.2\.0">\n {2}<meta name="noticas-version"/);
  assert.equal(await readRelease(new URL('./missing.json', import.meta.url)), null);

  const folder = await mkdtemp(join(tmpdir(), 'noticas-release-'));
  try {
    const file = join(folder, 'android.json');
    const release = { version: '1.2.0', code: 1_002_000, size: 900_000, url };
    await writeFile(file, JSON.stringify(release));
    assert.deepEqual(await readRelease(file), release);
    await writeFile(file, JSON.stringify({ ...release, majorCode: 1_002_000 }));
    assert.deepEqual(await readRelease(file), { ...release, majorCode: 1_002_000 });
    await writeFile(file, JSON.stringify({ ...release, majorCode: 1_001_000 }));
    assert.deepEqual(await readRelease(file), { ...release, majorCode: 1_001_000 });
    for (const wrong of [{ code: 1 }, { url: releaseUrl('1.1.0') }, { size: 0 }, { version: '1.2' }, { majorCode: 0 }, { majorCode: 1_002_001 }, { majorCode: 'yes' }]) {
      await writeFile(file, JSON.stringify({ ...release, ...wrong }));
      await assert.rejects(readRelease(file), JSON.stringify(wrong));
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('Google Play builds disable direct APK update checks', async () => {
  const gradle = await readFile(new URL('../../../apps/android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(gradle, /release\s*\{[\s\S]*?buildConfigField 'boolean', 'ALLOW_APK_UPDATES', 'true'/);
  assert.match(gradle, /play\s*\{[\s\S]*?buildConfigField 'boolean', 'ALLOW_APK_UPDATES', 'false'/);
});
