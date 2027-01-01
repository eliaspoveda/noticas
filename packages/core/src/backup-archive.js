// A backup with its pictures: a .zip that holds the backup as `noticas-backup.json` and each image, decrypted, as
// `images/<image id>.jpg`. Any app that opens a zip can read the pictures. A workspace without images is still
// exported as the .json alone, and both kinds can be restored. This module knows nothing about the DOM or about
// where the pictures come from.
import { MAX_BACKUP_JSON_BYTES, parseBackupWithShared } from './storage.js';
import { serializeBackup } from './workspace-backup.js';
import { MAX_IMAGE_BYTES, workspaceImages } from './images.js';

const BACKUP_JSON_NAME = 'noticas-backup.json';
// The backup itself, an account's whole image quota, and room for the zip's own records.
export const MAX_BACKUP_FILE_BYTES = 128 * 1024 * 1024;

class ZipError extends Error {}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const fatalDecoder = new TextDecoder('utf-8', { fatal: true });

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A .zip of the files, stored as they are: pictures are already compressed.
 * @param {{ name: string, bytes: Uint8Array }[]} files
 */
export function zipFiles(files, now = new Date()) {
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const entries = files.map(file => {
    const name = encoder.encode(file.name);
    if (name.length > 0xffff || file.bytes.length > 0xffffffff) throw new ZipError('The backup is too large for a .zip file.');
    return { name, bytes: file.bytes, crc: crc32(file.bytes), offset: 0 };
  });
  const size = entries.reduce((total, entry) => total + 30 + 46 + 2 * entry.name.length + entry.bytes.length, 22);
  if (size > 0xffffffff || entries.length > 0xffff) throw new ZipError('The backup is too large for a .zip file.');
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  // The fields a file's own record and its entry in the directory share.
  /** @param {{ name: Uint8Array, bytes: Uint8Array, crc: number }} entry */
  const common = entry => {
    view.setUint16(at, 20, true);
    view.setUint16(at + 2, 0x0800, true); // Names are UTF-8.
    view.setUint16(at + 4, 0, true); // Stored, not compressed.
    view.setUint16(at + 6, time, true);
    view.setUint16(at + 8, date, true);
    view.setUint32(at + 10, entry.crc, true);
    view.setUint32(at + 14, entry.bytes.length, true);
    view.setUint32(at + 18, entry.bytes.length, true);
    view.setUint16(at + 22, entry.name.length, true);
    at += 26;
  };
  for (const entry of entries) {
    entry.offset = at;
    view.setUint32(at, 0x04034b50, true);
    at += 4;
    common(entry);
    out.set(entry.name, at);
    out.set(entry.bytes, at + entry.name.length);
    at += entry.name.length + entry.bytes.length;
  }
  const directory = at;
  for (const entry of entries) {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    at += 6;
    common(entry);
    at += 10; // No comment, first disk, no attributes.
    view.setUint32(at, entry.offset, true);
    out.set(entry.name, at + 4);
    at += 4 + entry.name.length;
  }
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, entries.length, true);
  view.setUint16(at + 10, entries.length, true);
  view.setUint32(at + 12, at - directory, true);
  view.setUint32(at + 16, directory, true);
  return out;
}

/** @param {Uint8Array} bytes */
export const isZip = bytes => bytes[0] === 0x50 && bytes[1] === 0x4b;

/**
 * The files in a .zip, from its directory. `read` gives a file's bytes, inflating them when they are compressed,
 * and refuses a file larger than `limit`.
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @returns {{ name: string, size: number, read: (limit?: number) => Promise<Uint8Array<ArrayBuffer>> }[]}
 */
export function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new ZipError('This .zip file could not be read.');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      throw new ZipError('This .zip file could not be read.');
    }
    const method = view.getUint16(at + 10, true);
    const expectedCrc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > bytes.length) throw new ZipError('This .zip file could not be read.');
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at = next;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) continue;
    files.push({
      name, size,
      async read(limit = Infinity) {
        if (size > limit) throw new ZipError('A file in this .zip is too large.');
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        if (start + packed > bytes.length) throw new ZipError('This .zip file could not be read.');
        const data = bytes.subarray(start, start + packed);
        let out;
        if (method === 0) {
          if (packed > limit) throw new ZipError('A file in this .zip is too large.');
          out = data.slice();
        } else if (method === 8) {
          // The size a zip states is not to be trusted, so the inflated bytes are counted as they come.
          const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
          const chunks = [];
          let total = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              total += value.length;
              if (total > limit) {
                await reader.cancel();
                throw new ZipError('A file in this .zip is too large.');
              }
              chunks.push(value);
            }
          } catch (error) {
            throw error instanceof ZipError ? error : new ZipError('This .zip file could not be read.');
          }
          out = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.length;
          }
        } else {
          throw new ZipError('This .zip file could not be read.');
        }
        if (crc32(out) !== expectedCrc) throw new ZipError('This .zip file could not be read.');
        return out;
      },
    });
  }
  return files;
}

/**
 * The backup file for a workspace: the .json alone when it holds no images, otherwise a .zip with the pictures
 * beside it. `picture` gives an image's decrypted bytes, or null when they can't be had now; `missing` counts those.
 * @param {import('./model.js').Workspace} workspace
 * @param {(image: import('./images.js').ImageRef) => Promise<Uint8Array | null>} picture
 * @param {(done: number, total: number) => void} [progress]
 * @param {import('./backup-shared.js').SharedBackupList[]} [shared]
 */
export async function createBackupFile(workspace, picture, progress, shared = []) {
  const json = serializeBackup(workspace, shared);
  const images = [...backupImages(workspace, shared).values()];
  if (!images.length) return { zip: false, bytes: encoder.encode(json), images: 0, missing: 0 };
  /** @type {{ name: string, bytes: Uint8Array }[]} */
  const files = [{ name: BACKUP_JSON_NAME, bytes: encoder.encode(json) }];
  let missing = 0;
  for (const [index, image] of images.entries()) {
    progress?.(index, images.length);
    const bytes = await picture(image).catch(() => null);
    if (bytes) files.push({ name: `images/${image.id}.jpg`, bytes });
    else missing += 1;
  }
  progress?.(images.length, images.length);
  return { zip: true, bytes: zipFiles(files), images: images.length - missing, missing };
}

/**
 * The images a backup refers to, by ID: the workspace's and those of the shared lists it holds.
 * @param {import('./model.js').Workspace} workspace
 * @param {import('./backup-shared.js').SharedBackupList[]} [shared]
 */
export function backupImages(workspace, shared = []) {
  const images = workspaceImages(workspace);
  for (const list of shared) for (const item of list.tasks) for (const image of item.images ?? []) images.set(image.id, image);
  return images;
}

const jsonName = /(?:^|\/)noticas-backup\.json$/;
const imageName = /^images\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jpg$/;
const MAX_BACKUP_IMAGES_TOTAL_BYTES = 100 * 1024 * 1024;

/**
 * Reads a backup file, the .json or the .zip. `pictures` has a reader for each image the backup refers to
 * that the file holds, and `shared` the shared lists it holds beside the workspace (backup-shared.js).
 * @param {Uint8Array<ArrayBuffer>} bytes
 * @returns {Promise<{ workspace: import('./model.js').Workspace, shared: import('./backup-shared.js').SharedBackupList[], pictures: Map<string, () => Promise<Uint8Array<ArrayBuffer>>> }>}
 */
export async function readBackupFile(bytes) {
  if (!isZip(bytes)) {
    let text;
    try { text = fatalDecoder.decode(bytes); }
    catch { throw new Error('The backup file could not be read.'); }
    return { ...parseBackupWithShared(text), pictures: new Map() };
  }
  let files;
  try { files = readZip(bytes); }
  catch { throw new Error('Choose a backup exported from Noticas.'); }
  // A folder zipped again keeps its files under the folder's name; the shortest path is the backup's own.
  const json = files.filter(file => jsonName.test(file.name)).sort((a, b) => a.name.length - b.name.length)[0];
  if (!json) throw new Error('Choose a backup exported from Noticas.');
  let text;
  try { text = fatalDecoder.decode(await json.read(MAX_BACKUP_JSON_BYTES)); }
  catch { throw new Error('The backup file could not be read.'); }
  const { workspace, shared } = parseBackupWithShared(text);
  const referenced = backupImages(workspace, shared);
  const folder = json.name.slice(0, -BACKUP_JSON_NAME.length);
  const pictures = new Map();
  let declaredImageBytes = 0;
  let actualImageBytes = 0;
  for (const file of files) {
    const id = file.name.startsWith(folder) ? imageName.exec(file.name.slice(folder.length))?.[1] : null;
    if (!id || !referenced.has(id) || pictures.has(id) || file.size <= 0 || file.size > MAX_IMAGE_BYTES) continue;
    const remaining = MAX_BACKUP_IMAGES_TOTAL_BYTES - declaredImageBytes;
    if (remaining <= 0) break;
    const cap = Math.min(MAX_IMAGE_BYTES, remaining);
    if (file.size > cap) continue;
    declaredImageBytes += file.size;
    pictures.set(id, async () => {
      const actualRemaining = MAX_BACKUP_IMAGES_TOTAL_BYTES - actualImageBytes;
      if (actualRemaining <= 0) throw new ZipError('A file in this .zip is too large.');
      const out = await file.read(Math.min(MAX_IMAGE_BYTES, actualRemaining));
      actualImageBytes += out.byteLength;
      return out;
    });
  }
  return { workspace, shared, pictures };
}
