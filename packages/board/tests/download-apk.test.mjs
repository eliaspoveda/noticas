import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { apkVersion, readApk, withApk } from '../../../apps/web/scripts/apk.mjs';

// A manifest compiled to Android's binary XML, holding only <manifest android:versionName="…">.
function binaryManifest(version, { utf8 = true } = {}) {
  const strings = ['versionName', 'manifest', version];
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
  const resources = Buffer.alloc(12);
  resources.writeUInt16LE(0x0180, 0); resources.writeUInt16LE(8, 2); resources.writeUInt32LE(12, 4); resources.writeUInt32LE(0x0101021c, 8);
  const element = Buffer.alloc(36 + 20);
  element.writeUInt16LE(0x0102, 0); element.writeUInt16LE(16, 2); element.writeUInt32LE(element.length, 4);
  element.writeUInt32LE(0xffffffff, 16); element.writeUInt32LE(1, 20);
  element.writeUInt16LE(20, 24); element.writeUInt16LE(20, 26); element.writeUInt16LE(1, 28);
  element.writeUInt32LE(0xffffffff, 36); element.writeUInt32LE(0, 40); element.writeUInt32LE(2, 44);
  element.writeUInt16LE(8, 48); element[51] = 0x03; element.writeUInt32LE(2, 52);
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

test('the download page reads the version an APK says it is from its compiled manifest', () => {
  assert.equal(apkVersion(zip('AndroidManifest.xml', binaryManifest('0.4.2'))), '0.4.2');
  assert.equal(apkVersion(zip('AndroidManifest.xml', binaryManifest('1.0.0'), { deflate: false })), '1.0.0');
  assert.equal(apkVersion(zip('AndroidManifest.xml', binaryManifest('2.1', { utf8: false }))), '2.1');
  assert.equal(apkVersion(zip('classes.dex', Buffer.from('dex'))), null);
  // Something no page should show isn't taken as a version.
  assert.equal(apkVersion(zip('AndroidManifest.xml', binaryManifest('<b>'))), null);
});

test('the page learns the APK’s size and version, and nothing about an APK it doesn’t have', async () => {
  const html = '<head>\n  <meta name="noticas-version" content="0.1.0">\n</head>';
  assert.equal(withApk(html, null), html);
  assert.match(withApk(html, { size: 1234, version: '0.4.2' }),
    /<meta name="noticas-apk" content="1234">\n {2}<meta name="noticas-apk-version" content="0\.4\.2">\n {2}<meta name="noticas-version"/);
  assert.doesNotMatch(withApk(html, { size: 1234, version: null }), /noticas-apk-version/);
  assert.equal(await readApk(new URL('./missing.apk', import.meta.url)), null);
});
