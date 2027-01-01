// A backup with its pictures: the .zip a workspace with images is exported as, and reading it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { exampleWorkspace } from './fixtures.mjs';
import {
  transition, newImage, createBackupFile, readBackupFile, readZip, zipFiles, isZip, parseBackup, readGoogleTasksFile,
  serializeBackup, MAX_IMAGE_BYTES,
} from '../src/core.js';

const jpeg = (size, fill) => { const bytes = new Uint8Array(size).fill(fill); bytes.set([0xff, 0xd8]); return bytes; };
const text = bytes => new TextDecoder().decode(bytes);

function workspaceWithImages() {
  const [a, b, c] = [newImage(800, 600), newImage(600, 800), newImage(100, 100)];
  let state = transition(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [a, b] });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 'bill', title: 'Bill', images: [c] });
  // A deleted task's image is kept with it, so the backup holds it too.
  state = transition(state, { type: 'task.delete', categoryId: 'personal', listId: 'home', taskId: 'bill' });
  return { state, a, b, c };
}

test('a workspace without images is exported as the .json alone', async () => {
  const backup = await createBackupFile(exampleWorkspace(), async () => { throw new Error('no picture is asked for'); });
  assert.equal(backup.zip, false);
  assert.deepEqual(parseBackup(text(backup.bytes)).categories.map(category => category.id), exampleWorkspace().categories.map(category => category.id));
  const read = await readBackupFile(backup.bytes);
  assert.equal(read.pictures.size, 0);
});

test('a workspace with images is exported as a .zip with every picture, and read back whole', async () => {
  const { state, a, b, c } = workspaceWithImages();
  const pictures = new Map([[a.id, jpeg(5000, 1)], [b.id, jpeg(7000, 2)], [c.id, jpeg(300, 3)]]);
  const progress = [];
  const backup = await createBackupFile(state, async image => pictures.get(image.id), (done, total) => progress.push(`${done}/${total}`));
  assert.equal(backup.zip, true);
  assert.equal(isZip(backup.bytes), true);
  assert.deepEqual([backup.images, backup.missing], [3, 0]);
  assert.deepEqual(progress, ['0/3', '1/3', '2/3', '3/3']);
  assert.deepEqual(readZip(backup.bytes).map(file => file.name).sort(),
    ['noticas-backup.json', ...[a, b, c].map(image => `images/${image.id}.jpg`)].sort());

  const read = await readBackupFile(backup.bytes);
  assert.deepEqual(read.workspace, parseBackup(text(await readZip(backup.bytes)[0].read())));
  assert.deepEqual([...read.pictures.keys()].sort(), [a.id, b.id, c.id].sort());
  for (const [id, bytes] of pictures) assert.deepEqual(await read.pictures.get(id)(), bytes);
});

test('a picture that could not be had is counted, and the backup is made without it', async () => {
  const { state, a, b } = workspaceWithImages();
  const backup = await createBackupFile(state, async image => {
    if (image.id === a.id) return jpeg(100, 1);
    if (image.id === b.id) throw new Error('offline');
    return null;
  });
  assert.deepEqual([backup.images, backup.missing], [1, 2]);
  const read = await readBackupFile(backup.bytes);
  assert.deepEqual([...read.pictures.keys()], [a.id]);
});

test('a backup unzipped and zipped again, compressed and inside a folder, is still read', async () => {
  const { state, a } = workspaceWithImages();
  const made = await createBackupFile(state, async image => image.id === a.id ? jpeg(4000, 9) : null);
  const files = await Promise.all(readZip(made.bytes).map(async file => ({ name: `my backup/${file.name}`, bytes: await file.read() })));
  // Compress each file the way other zip tools do: rewrite the stored zip's records as deflated ones.
  const stored = zipFiles(files);
  const deflated = [];
  for (const file of readZip(stored)) deflated.push({ name: file.name, raw: await file.read(), packed: new Uint8Array(deflateRawSync(await file.read())) });
  const parts = [], directory = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const file of deflated) {
    const name = enc.encode(file.name);
    const sum = crc32(file.raw);
    const local = new Uint8Array(30 + name.length + file.packed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 8, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, file.packed.length, true); lv.setUint32(22, file.raw.length, true); lv.setUint16(26, name.length, true);
    local.set(name, 30); local.set(file.packed, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, file.packed.length, true); cv.setUint32(24, file.raw.length, true); cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true); central.set(name, 46);
    parts.push(local); directory.push(central);
    offset += local.length;
  }
  const size = directory.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, deflated.length, true); ev.setUint16(10, deflated.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
  const rezipped = new Uint8Array(await new Blob([...parts, ...directory, end]).arrayBuffer());

  const read = await readBackupFile(rezipped);
  assert.deepEqual([...read.pictures.keys()], [a.id]);
  assert.deepEqual(await read.pictures.get(a.id)(), jpeg(4000, 9));
});

test('only pictures the backup refers to are taken from a .zip, and none over the size of an image', async () => {
  const { state, a, b } = workspaceWithImages();
  const made = await createBackupFile(state, async image => image.id === a.id ? jpeg(100, 1) : null);
  const files = await Promise.all(readZip(made.bytes).map(async file => ({ name: file.name, bytes: await file.read() })));
  files.push({ name: `images/${newImage(1, 1).id}.jpg`, bytes: jpeg(100, 2) });
  files.push({ name: `images/${b.id}.jpg`, bytes: jpeg(MAX_IMAGE_BYTES + 1, 3) });
  files.push({ name: 'images/notes.txt', bytes: new Uint8Array([1]) });
  const read = await readBackupFile(zipFiles(files));
  assert.deepEqual([...read.pictures.keys()], [a.id]);
});

test('a .zip that is not a Noticas backup is refused, and so is one whose backup is not valid', async () => {
  await assert.rejects(readBackupFile(zipFiles([{ name: 'Tasks.json', bytes: new TextEncoder().encode('{}') }])), /Choose a backup exported from Noticas/);
  await assert.rejects(readBackupFile(zipFiles([{ name: 'noticas-backup.json', bytes: new TextEncoder().encode('{"format":"other"}') }])), /Choose a backup exported from Noticas/);
  await assert.rejects(readBackupFile(new Uint8Array([0x50, 0x4b, 1, 2, 3])), /Choose a backup exported from Noticas/);
});

test('the Google Tasks import still reads its .zip through the shared reader', async () => {
  const tasks = JSON.stringify({ items: [{ title: 'List', items: [{ title: 'Task', status: 'needsAction' }] }] });
  const zip = zipFiles([{ name: 'Takeout/Tasks/Tasks.json', bytes: new TextEncoder().encode(tasks) }]);
  assert.equal(await readGoogleTasksFile(new Blob([zip])), tasks);
});

test('backups with invalid UTF-8 bytes are rejected instead of silently replaced', async () => {
  const badJson = new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
  await assert.rejects(readBackupFile(badJson), /The backup file could not be read/);
  const badZip = zipFiles([{ name: 'noticas-backup.json', bytes: badJson }]);
  await assert.rejects(readBackupFile(badZip), /The backup file could not be read/);
});

test('nested images folders do not overwrite top-level backup images', async () => {
  const { state, a } = workspaceWithImages();
  const made = await createBackupFile(state, async image => image.id === a.id ? jpeg(120, 7) : null);
  const files = await Promise.all(readZip(made.bytes).map(async file => ({ name: file.name, bytes: await file.read() })));
  files.push({ name: `other/images/${a.id}.jpg`, bytes: jpeg(120, 99) });
  const read = await readBackupFile(zipFiles(files));
  assert.deepEqual(await read.pictures.get(a.id)(), jpeg(120, 7));
});

test('readZip rejects a non-empty entry whose header CRC-32 is zero', async () => {
  const bytes = zipFiles([{ name: 'hello.txt', bytes: new TextEncoder().encode('hello') }]);
  // Zero out CRC-32 in both local file header (offset 14) and central directory header.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(14, 0, true);
  for (let i = 0; i <= bytes.length - 46; i++) {
    if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 16, 0, true);
  }
  const [entry] = readZip(bytes);
  await assert.rejects(entry.read(), /could not be read/);
});

test('readZip rejects truncated central directory entries and zipFiles rejects overlong names', () => {
  const archive = zipFiles([{ name: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }]);
  // Corrupt central directory entry count in EOCD to claim 2 entries when only 1 exists.
  const truncated = archive.slice();
  const view = new DataView(truncated.buffer);
  const eocd = truncated.length - 22;
  view.setUint16(eocd + 10, 2, true);
  assert.throws(() => readZip(truncated), /could not be read/);

  // Corrupt nameLength in central directory header to run past end of buffer.
  const badNameLen = archive.slice();
  const bView = new DataView(badNameLen.buffer);
  const cdOffset = bView.getUint32(badNameLen.length - 6, true);
  bView.setUint16(cdOffset + 28, 0xffff, true);
  assert.throws(() => readZip(badNameLen), /could not be read/);

  assert.throws(() => zipFiles([{ name: 'a'.repeat(0x10000), bytes: new Uint8Array([1]) }]), /too large/);
});

test('readBackupFile enforces total image byte limit against forged deflated size headers', async () => {
  // Build a deflated ZIP where 105 images each claim uncompressed size=1 in the central directory
  // but actually inflate to 1_000_000 bytes (105 MB total > 100 MiB cap).
  const oneMbZeros = new Uint8Array(1_000_000);
  const deflated = deflateRawSync(oneMbZeros);
  const crc = crc32(oneMbZeros);

  const ids = Array.from({ length: 106 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`);
  const tasks = [];
  for (let i = 0; i < ids.length; i += 4) {
    tasks.push({
      id: `task-${i}`, title: `Task ${i}`, details: '', done: false,
      images: ids.slice(i, i + 4).map(id => ({ id, key: 'k'.repeat(43), width: 10, height: 10 })),
    });
  }
  const workspace = {
    version: 8, selectedId: 'c1', haptics: true,
    categories: [{ id: 'c1', name: 'Work', lists: [{ id: 'l1', name: 'List', tasks }] }],
    trash: [],
  };
  const jsonBytes = new TextEncoder().encode(serializeBackup(workspace));
  const jsonZip = zipFiles([{ name: 'noticas-backup.json', bytes: jsonBytes }]);
  const jsonView = new DataView(jsonZip.buffer);
  const jsonCrc = jsonView.getUint32(14, true);

  // Assemble a custom ZIP containing stored noticas-backup.json + 106 deflated images with forged size=1.
  const entries = [
    { name: new TextEncoder().encode('noticas-backup.json'), method: 0, crc: jsonCrc, data: jsonBytes, size: jsonBytes.length },
    ...ids.map(id => ({ name: new TextEncoder().encode(`images/${id}.jpg`), method: 8, crc, data: deflated, size: 1 })),
  ];
  const totalSize = entries.reduce((sum, e) => sum + 30 + 46 + 2 * e.name.length + e.data.length, 22);
  const out = new Uint8Array(totalSize);
  const v = new DataView(out.buffer);
  let at = 0;
  const offsets = [];
  for (const e of entries) {
    offsets.push(at);
    v.setUint32(at, 0x04034b50, true);
    v.setUint16(at + 4, 20, true);
    v.setUint16(at + 6, 0x0800, true);
    v.setUint16(at + 8, e.method, true);
    v.setUint32(at + 14, e.crc, true);
    v.setUint32(at + 18, e.data.length, true);
    v.setUint32(at + 22, e.size, true);
    v.setUint16(at + 26, e.name.length, true);
    out.set(e.name, at + 30);
    out.set(e.data, at + 30 + e.name.length);
    at += 30 + e.name.length + e.data.length;
  }
  const cdStart = at;
  entries.forEach((e, idx) => {
    v.setUint32(at, 0x02014b50, true);
    v.setUint16(at + 4, 20, true);
    v.setUint16(at + 6, 20, true);
    v.setUint16(at + 8, 0x0800, true);
    v.setUint16(at + 10, e.method, true);
    v.setUint32(at + 16, e.crc, true);
    v.setUint32(at + 20, e.data.length, true);
    v.setUint32(at + 24, e.size, true);
    v.setUint16(at + 28, e.name.length, true);
    v.setUint32(at + 42, offsets[idx], true);
    out.set(e.name, at + 46);
    at += 46 + e.name.length;
  });
  v.setUint32(at, 0x06054b50, true);
  v.setUint16(at + 8, entries.length, true);
  v.setUint16(at + 10, entries.length, true);
  v.setUint32(at + 12, at - cdStart, true);
  v.setUint32(at + 16, cdStart, true);

  const restored = await readBackupFile(out);
  let totalRead = 0;
  let rejected = 0;
  for (const read of restored.pictures.values()) {
    try {
      const buf = await read();
      totalRead += buf.byteLength;
    } catch {
      rejected += 1;
    }
  }
  assert.ok(totalRead <= 100 * 1024 * 1024, `expected total read <= 100 MiB, got ${totalRead}`);
  assert.ok(rejected > 0, 'expected excess forged-size images to be rejected');
});
