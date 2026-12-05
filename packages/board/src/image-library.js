// The images of the open workspace on this device: adding one, showing one, uploading what was added here and
// clearing away what nothing refers to any more. The files themselves are described in core's images.js.
import {
  decryptImage, encryptImage, IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, ImageQuotaError, newImage, sortImageFiles, UNREFERENCED_IMAGE_MS, workspaceImages,
} from './core.js';
import { createImageStore } from './image-store.js';
import { shrinkImage } from './image-shrink.js';

// How long an image that could not be loaded is left before another try.
const RETRY_MS = 30_000;
// The server's files are compared with the workspace once a day on each device.
const COLLECT_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{
 *   owner: string, files?: ReturnType<typeof import('./core.js').createImageFiles> | null, workspace: () => any,
 *   online?: () => boolean, full?: () => void, nearlyFull?: (used: number) => void, storage?: Storage | null,
 *   waitingChanged?: () => void,
 * }} options
 * `files` is the account's storage on the server; without it images stay on this device. `full` runs when an
 * upload is refused because the account's image storage is full. `nearlyFull` runs once when uploads take the
 * account past IMAGE_NEARLY_FULL_BYTES, and again only after it has dropped below. `waitingChanged` runs when the
 * number of pictures waiting to be uploaded changes.
 */
export function createImageLibrary({
  owner, files = null, workspace, online = () => navigator.onLine, full = () => {}, nearlyFull = () => {}, storage = null,
  waitingChanged = () => {},
}) {
  const store = createImageStore(owner);
  /** Object URLs of the images shown so far, by image ID. @type {Map<string, string>} */
  const urls = new Map();
  /** @type {Map<string, Promise<string | null>>} */
  const loading = new Map();
  /** When each image last failed to load. @type {Map<string, number>} */
  const failed = new Map();
  // Images added in this session, some of which belong to a draft that the workspace doesn't hold yet.
  /** @type {Map<string, import('./core.js').ImageRef>} */
  const added = new Map();
  let indexed = null, index = new Map();
  let uploading = false, again = false, toldFull = false, soon = false;
  // Pictures in the workspace that are kept here and not yet on the server.
  let waiting = 0;
  const setWaiting = count => {
    if (count === waiting) return;
    waiting = count;
    waitingChanged();
  };
  const collectedKey = `noticas.account.${owner}.images-checked`;
  // The last usage this device learned, so Settings can show it at once, and whether it has said storage is nearly full.
  const usageKey = `noticas.account.${owner}.image-bytes`;
  const warnedKey = `noticas.account.${owner}.images-nearly-full`;
  const read = key => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
  const write = (key, value) => {
    try {
      if (value === null) storage?.removeItem(key);
      else storage?.setItem(key, value);
    } catch { /* Only a convenience. */ }
  };

  /** The bytes of images the account keeps on the server, or null when unknown. Remembers what it learns. */
  async function usage() {
    if (!files || !online()) return null;
    let used;
    try { used = await files.usage(); } catch { return null; }
    write(usageKey, String(used));
    if (used < IMAGE_NEARLY_FULL_BYTES) write(warnedKey, null);
    return used;
  }

  /** Says once that storage is nearly full, after uploads that took the account past the mark. */
  async function checkNearlyFull() {
    const used = await usage();
    if (used === null || used < IMAGE_NEARLY_FULL_BYTES || read(warnedKey)) return;
    write(warnedKey, '1');
    // Once it is full, the message for a full storage says it instead.
    if (used < IMAGE_QUOTA_BYTES) nearlyFull(used);
  }

  /** The reference for an image ID, from the workspace or from this session's additions. */
  function find(id) {
    const current = workspace();
    if (indexed !== current) {
      index = workspaceImages(current);
      indexed = current;
    }
    return index.get(id) ?? added.get(id);
  }

  const remember = (id, bytes) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    urls.set(id, url);
    return url;
  };

  async function fetchImage(image) {
    const kept = await store.get(image.id).catch(() => undefined);
    if (kept) return remember(image.id, kept.bytes);
    if (!files || !online()) return null;
    const file = await files.download(image.id);
    if (!file) return null;
    const bytes = await decryptImage(image, file);
    await store.put(image.id, bytes.buffer, false).catch(() => { /* It still shows; it is fetched again next time. */ });
    return remember(image.id, bytes);
  }

  /** An address for showing the image, or null when it can't be had now. @returns {Promise<string | null>} */
  function url(image) {
    const known = urls.get(image.id);
    if (known) return Promise.resolve(known);
    if (Date.now() - (failed.get(image.id) ?? -Infinity) < RETRY_MS) return Promise.resolve(null);
    let request = loading.get(image.id);
    if (!request) {
      request = fetchImage(image).catch(() => null).then(result => {
        loading.delete(image.id);
        if (result) failed.delete(image.id);
        else failed.set(image.id, Date.now());
        return result;
      });
      loading.set(image.id, request);
    }
    return request;
  }

  /**
   * Shrinks a picture and keeps it on this device, ready to show. Returns its reference for a note or task; the
   * file is uploaded once the workspace refers to it.
   * @param {Blob} file
   */
  async function add(file) {
    const { bytes, width, height } = await shrinkImage(file);
    const image = newImage(width, height);
    await store.put(image.id, bytes, true);
    added.set(image.id, image);
    remember(image.id, bytes);
    return image;
  }

  /** Uploads the images added here that the workspace refers to. Safe to call at any time. */
  async function upload() {
    if (!files) return;
    if (uploading) { again = true; return; }
    uploading = true;
    let sent = false;
    try {
      do {
        again = false;
        const referenced = workspaceImages(workspace());
        const due = (await store.list()).filter(entry => entry.pending && referenced.has(entry.id));
        setWaiting(due.length);
        // Offline, the pictures wait, and are counted so the app can say so.
        if (!online()) break;
        for (const entry of due) {
          const image = referenced.get(entry.id);
          const kept = await store.get(entry.id);
          if (!kept || !image) continue;
          await files.upload(image.id, await encryptImage(image, kept.bytes));
          await store.setPending(image.id, false);
          sent = true;
          setWaiting(waiting - 1);
          toldFull = false;
        }
      } while (again);
    } catch (error) {
      // Anything else is tried again at the next sync.
      if (error instanceof ImageQuotaError && !toldFull) {
        toldFull = true;
        full();
      }
    } finally {
      uploading = false;
    }
    if (sent) await checkNearlyFull();
  }

  /**
   * Compares the server's files with a workspace that was just confirmed to be the cloud's: removes files nothing
   * refers to, uploads again what the server lost and this device still has, and drops this device's copies of
   * images nothing refers to. Runs at most once a day unless `force`.
   */
  async function collect(synced, { force = false, now = Date.now() } = {}) {
    if (!files || !online()) return;
    try {
      const last = Number(storage?.getItem(collectedKey));
      if (!force && !soon && now - last < COLLECT_EVERY_MS) return;
    } catch { /* Check now. */ }
    const referenced = workspaceImages(synced);
    const { remove, missing } = sortImageFiles(await files.list(), referenced, now);
    if (remove.length) {
      await files.remove(remove);
      void usage();
    }
    const kept = await store.list();
    const here = new Set(kept.map(entry => entry.id));
    let lost = false;
    for (const id of missing) {
      if (!here.has(id)) continue;
      await store.setPending(id, true);
      lost = true;
    }
    // A draft's images are not in the workspace yet, so only old copies go.
    const stale = kept.filter(entry => !referenced.has(entry.id) && !find(entry.id) && entry.added <= now - UNREFERENCED_IMAGE_MS);
    if (stale.length) await store.remove(stale.map(entry => entry.id));
    soon = false;
    try { storage?.setItem(collectedKey, String(now)); } catch { /* It runs again next time. */ }
    if (lost) await upload();
  }

  /** The picture itself, from this device or the server; null when it can't be had now. @returns {Promise<Uint8Array | null>} */
  async function picture(image) {
    const kept = await store.get(image.id).catch(() => undefined);
    if (kept) return new Uint8Array(kept.bytes);
    if (!files || !online()) return null;
    const file = await files.download(image.id);
    return file ? decryptImage(image, file) : null;
  }

  /**
   * Keeps the pictures of a backup that was just restored, and uploads the ones the server lacks, so every device
   * shows them again. `pictures` gives a reader for each image by ID.
   * @param {Map<string, () => Promise<Uint8Array<ArrayBuffer>>>} pictures
   */
  async function restore(pictures) {
    // The server's files, or null when they can't be listed: then every picture is offered to it.
    /** @type {Set<string> | null} */
    let onServer = null;
    if (files && online()) {
      try { onServer = new Set((await files.list()).map(file => file.id)); } catch { /* Offer them all. */ }
    }
    for (const [id, read] of pictures) {
      try {
        const lacking = !onServer?.has(id);
        const kept = await store.get(id).catch(() => undefined);
        if (kept) {
          if (lacking && !kept.pending) await store.setPending(id, true);
          continue;
        }
        const bytes = await read();
        // Only a JPEG, as Noticas saves them.
        if (bytes[0] === 0xff && bytes[1] === 0xd8) await store.put(id, bytes.buffer, lacking);
      } catch { /* The other pictures are still restored. */ }
    }
    failed.clear();
    await upload();
  }

  return {
    add, url, find, upload, collect, picture, restore,
    /** Has the next collect run whatever the day's check, as when images were deleted for good. */
    collectSoon() { soon = true; },
    /** How many pictures in the workspace are kept here and not yet uploaded, as of the last upload attempt. */
    waiting: () => waiting,
    /** The address of an image already shown in this session. */
    shown: id => urls.get(id),
    /** Lets images that could not be loaded be tried again, as when the connection returns. */
    retry() { failed.clear(); },
    usage,
    /** Whether images go to the account's storage on the server, where the quota applies. */
    synced: Boolean(files),
    /** The usage this device last learned, or null. */
    lastUsage() {
      const used = Number(read(usageKey));
      return read(usageKey) !== null && Number.isFinite(used) ? used : null;
    },
  };
}
