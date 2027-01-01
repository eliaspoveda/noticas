// The images of the open workspace on this device: adding one, showing one, uploading what was added here and
// clearing away what nothing refers to any more. The files themselves are described in core's images.js.
import {
  boardImages, decryptImage, encryptImage, IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, ImageQuotaError, isStarterImage,
  MAX_IMAGE_FILES, newImage, parseBackup, sortImageFiles, STARTER_IMAGE_FILE, UNREFERENCED_IMAGE_MS,
} from './core.js';
import { createImageStore } from './image-store.js';
import { shrinkImage } from './image-shrink.js';

// How long an image that could not be loaded is left before another try.
const RETRY_MS = 30_000;
// The server's files are compared with the workspace once a day on each device.
const COLLECT_EVERY_MS = 24 * 60 * 60 * 1000;

/** The starter workspace's picture, which ships with the app beside the core modules. @returns {Promise<ArrayBuffer>} */
async function bundledStarterImage() {
  const response = await fetch(new URL(`./${STARTER_IMAGE_FILE}`, import.meta.url));
  if (!response.ok) throw new Error('The starter picture could not be read.');
  return response.arrayBuffer();
}

/**
 * The pictures the recovery copies on a device refer to, each with the folder it was in: the account's own, or the
 * shared list's for a copy of one. A copy that can't be read has none.
 * @param {{ backup: string, sharedId?: string }[]} recoveries
 * @returns {Map<string, { image: import('./core.js').ImageRef, folders: string[] }>}
 */
export function recoveryImages(recoveries) {
  const found = new Map();
  for (const copy of recoveries) {
    try {
      const folder = typeof copy.sharedId === 'string' ? copy.sharedId : '';
      for (const [id, { image }] of boardImages(parseBackup(copy.backup))) {
        const known = found.get(id);
        if (!known) found.set(id, { image, folders: [folder] });
        else if (!known.folders.includes(folder)) known.folders.push(folder);
      }
    } catch { /* It can't be restored either. */ }
  }
  return found;
}

/**
 * @typedef {import('./core.js').ImageRef} ImageRef
 * @typedef {import('./core.js').ImageHolder} ImageHolder
 * @typedef {import('./core.js').Item} Item
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').SharedListContent} SharedListContent
 * @typedef {ReturnType<typeof import('./core.js').createImageFiles>} ImageFiles
 * @typedef {{ id: string, folder: string, from: string, refused?: boolean }} PendingCopy
 * @typedef {ReturnType<typeof createImageLibrary>} ImageLibrary
 */

/**
 * @param {{
 *   owner: string, files?: ImageFiles | null, workspace: () => Workspace,
 *   listFiles?: ((sharedId: string) => ImageFiles) | null,
 *   online?: () => boolean, full?: (shared: boolean) => void, nearlyFull?: (used: number) => void, storage?: Storage | null,
 *   waitingChanged?: () => void, kept?: () => Map<string, { image: ImageRef, folders: string[] }>,
 *   store?: ReturnType<typeof createImageStore>, starterBytes?: () => Promise<ArrayBuffer>,
 *   shrink?: typeof shrinkImage,
 * }} options
 * `files` is the account's storage on the server; without it images stay on this device. `listFiles` gives the
 * folder of a shared list, where the pictures of its items are kept; `workspace` is the board, shared lists
 * included. `full` runs when an upload is refused because image storage is full: the account's own, or, with
 * `shared`, that of a shared list's owner. `nearlyFull` runs once when uploads take the
 * account past IMAGE_NEARLY_FULL_BYTES, and again only after it has dropped below. `waitingChanged` runs when the
 * number of pictures waiting to be uploaded changes. `kept` gives the pictures that copies kept on this device
 * refer to though the board no longer does, as a recovery copy's, each with the folders it was in: see
 * recoveryImages. `store` is where this device keeps pictures, its own unless a test brings one. `starterBytes`
 * reads the starter workspace's picture, the app's own copy unless a test brings one.
 */
export function createImageLibrary({
  owner, files = null, listFiles = null, workspace, online = () => navigator.onLine, full = () => {}, nearlyFull = () => {}, storage = null,
  waitingChanged = () => {}, kept = () => new Map(), store = createImageStore(owner), starterBytes = bundledStarterImage, shrink = shrinkImage,
}) {
  /** The folders of shared lists, by list ID. @type {Map<string, ImageFiles>} */
  const folders = new Map();
  // The files of a folder: '' is the account's own, anything else a shared list's.
  /** @param {string} folder */
  const filesOf = folder => {
    if (!folder) return files;
    if (!listFiles) return null;
    let made = folders.get(folder);
    if (!made) folders.set(folder, made = listFiles(folder));
    return made;
  };
  /** Object URLs of the images shown so far, by image ID. @type {Map<string, string>} */
  const urls = new Map();
  /** @type {Map<string, Promise<string | null>>} */
  const loading = new Map();
  /** When each image last failed to load. @type {Map<string, number>} */
  const failed = new Map();
  // Images added in this session, some of which belong to a draft that the workspace doesn't hold yet.
  /** @type {Map<string, ImageRef>} */
  const added = new Map();
  /** @type {Workspace | null} */
  let indexed = null;
  /** @type {Map<string, { image: ImageRef, folders: string[] }>} */
  let index = new Map();
  /** The pictures the last change took off the board, with the folders they were in. @type {Map<string, string[]>} */
  let left = new Map();
  let uploading = false, again = false, toldFull = false, toldSharedFull = false, soon = false, stopped = false;
  /** @type {Promise<void> | null} */
  let collecting = null;
  let pendingKnown = false, hasPending = true;
  const rawStore = store;
  store = {
    ...rawStore,
    put: (...args) => stopped ? Promise.resolve() : rawStore.put(...args),
    ...(rawStore.putMany ? { putMany: (...args) => stopped ? Promise.resolve() : rawStore.putMany(...args) } : {}),
    setPending: (...args) => stopped ? Promise.resolve() : rawStore.setPending(...args),
    ...(rawStore.setPendingMany ? { setPendingMany: (...args) => stopped ? Promise.resolve() : rawStore.setPendingMany(...args) } : {}),
    remove: (...args) => stopped ? Promise.resolve() : rawStore.remove(...args),
  };
  // Pictures in the workspace that are kept here and not yet on the server.
  let waiting = 0;
  /** @param {number} count */
  const setWaiting = count => {
    if (count === waiting) return;
    waiting = count;
    waitingChanged();
  };
  const collectedKey = `noticas.account.${owner}.images-checked`;
  // The last usage this device learned, so Settings can show it at once, and whether it has said storage is nearly full.
  const usageKey = `noticas.account.${owner}.image-bytes`;
  const warnedKey = `noticas.account.${owner}.images-nearly-full`;
  // Pictures whose item moved between the account's own lists and a shared list, or between two shared lists: each
  // is `{ id, folder, from }`, a file still to be copied into `folder`. Kept until the copy is made, so a device
  // that stops in between finishes it.
  const copiesKey = `noticas.account.${owner}.image-copies`;
  /** @param {string} key */
  const read = key => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
  /** @param {string} key @param {string | null} value */
  const write = (key, value) => {
    if (stopped) return;
    try {
      if (value === null) storage?.removeItem(key);
      else storage?.setItem(key, value);
    } catch { /* Only a convenience. */ }
  };

  /** Total bytes and file count stored on this device for local mode. @returns {Promise<{ bytes: number, count: number } | null>} */
  async function localStats() {
    try {
      if (store.usage) return await store.usage();
      const entries = await store.list();
      let bytes = 0;
      for (const entry of entries) {
        const item = await store.get(entry.id);
        if (item?.bytes) bytes += item.bytes.byteLength;
      }
      return { bytes, count: entries.length };
    } catch { return null; }
  }

  async function measureLocalUsage() {
    const stats = await localStats();
    if (!stats) return null;
    write(usageKey, String(stats.bytes));
    if (stats.bytes < IMAGE_NEARLY_FULL_BYTES) write(warnedKey, null);
    return stats.bytes;
  }

  /** The bytes of images kept on the server (or on this device in local mode), or null when unknown. */
  async function usage() {
    if (!files) {
      if (collecting) await collecting.catch(() => {});
      return measureLocalUsage();
    }
    if (!online()) return null;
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

  // Every image on the board, with the folders its file belongs in.
  function onBoard() {
    const current = workspace();
    if (indexed !== current) {
      index = boardImages(current);
      indexed = current;
    }
    return index;
  }

  /** The reference for an image ID, from the workspace or from this session's additions. @param {string} id */
  const find = id => onBoard().get(id)?.image ?? added.get(id);

  /** @returns {PendingCopy[]} */
  function readCopies() {
    try {
      const copies = JSON.parse(read(copiesKey) ?? '[]');
      return Array.isArray(copies) ? copies.filter(copy => typeof copy?.id === 'string' && typeof copy.folder === 'string') : [];
    } catch { return []; }
  }
  /** @param {PendingCopy[]} copies */
  const writeCopies = copies => write(copiesKey, copies.length ? JSON.stringify(copies) : null);

  /** @type {Promise<ArrayBuffer> | null} */
  let starter = null;
  /** The app's own copy of the starter picture, read once and reused. Never uploaded to or downloaded from the server. */
  async function readStarter() {
    const reading = starter ??= starterBytes().catch(error => { starter = null; throw error; });
    return (await reading).slice(0);
  }

  // The encrypted file of an image, from this device's copy or from a folder that holds it.
  /** @param {ImageRef} image @param {string[]} sources */
  async function encrypted(image, sources) {
    const kept = await store.get(image.id).catch(() => undefined);
    if (kept) return encryptImage(image, kept.bytes);
    for (const folder of sources) {
      const file = await filesOf(folder)?.download(image.id);
      if (file) return file;
    }
    return null;
  }

  // Puts an image's file in a folder. Returns false when no copy of it could be found.
  /** @param {ImageRef} image @param {string} folder @param {string[]} sources */
  async function place(image, folder, sources) {
    if (isStarterImage(image)) return true;
    const to = filesOf(folder);
    if (!to) return true;
    const file = await encrypted(image, sources.filter(source => source !== folder));
    if (!file) return false;
    await to.upload(image.id, file);
    return true;
  }

  /** @param {ImageQuotaError} error */
  function reportFull(error) {
    if (error.shared ? toldSharedFull : toldFull) return;
    if (error.shared) toldSharedFull = true;
    else toldFull = true;
    full(Boolean(error.shared));
  }

  /** @param {string} id @param {ArrayBuffer | Uint8Array<ArrayBuffer>} bytes */
  const remember = (id, bytes) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    urls.set(id, url);
    return url;
  };

  // The file as the server keeps it, from whichever folder the board says holds it
  // (plus any source folder a pending copy hasn't finished moving from yet).
  /** @param {ImageRef} image */
  async function download(image) {
    if (!online()) return null;
    const sources = [...(onBoard().get(image.id)?.folders ?? [''])];
    for (const copy of readCopies()) {
      if (copy.id === image.id && !sources.includes(copy.from)) sources.push(copy.from);
    }
    for (const folder of sources) {
      const file = await filesOf(folder)?.download(image.id);
      if (file) return file;
    }
    return null;
  }

  /** @param {ImageRef} image */
  async function fetchImage(image) {
    if (isStarterImage(image)) return remember(image.id, await readStarter());
    const kept = await store.get(image.id).catch(() => undefined);
    if (kept) return remember(image.id, kept.bytes);
    const file = await download(image);
    if (!file) return null;
    const bytes = await decryptImage(image, file);
    await store.put(image.id, bytes.buffer, false).catch(() => { /* It still shows; it is fetched again next time. */ });
    return remember(image.id, bytes);
  }

  /**
   * An address for showing the image, or null when it can't be had now.
   * @param {ImageRef} image
   * @returns {Promise<string | null>}
   */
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
    const { bytes, width, height } = await shrink(file);
    if (!files) {
      const stats = await localStats();
      if (stats && (stats.count >= MAX_IMAGE_FILES || stats.bytes + bytes.byteLength > IMAGE_QUOTA_BYTES)) {
        throw new ImageQuotaError();
      }
    }
    const image = newImage(width, height);
    await store.put(image.id, bytes, true);
    hasPending = true;
    added.set(image.id, image);
    remember(image.id, bytes);
    if (!files) void checkNearlyFull();
    return image;
  }

  /** Uploads the images added here that the workspace refers to. Safe to call at any time. */
  async function upload() {
    if (stopped || !files) return;
    if (pendingKnown && !hasPending && !readCopies().length) return;
    if (uploading) { again = true; return; }
    uploading = true;
    let sentOwn = false;
    try {
      do {
        again = false;
        const allStored = await store.list();
        if (stopped) return;
        const current = workspace();
        const referenced = onBoard();
        const unavailableFolders = new Set(
          current.categories.flatMap(category => category.lists).filter(list => list.sharedId && list.unavailable).map(list => list.sharedId),
        );
        let remainingPending = 0;
        const due = [];
        for (const entry of allStored) {
          if (!entry.pending) continue;
          remainingPending++;
          const known = referenced.get(entry.id);
          if (known && !isStarterImage(known.image)) due.push(entry);
        }
        // A copy is only owed while the board still has the image in that folder, unless that shared list is still loading.
        const allCopies = readCopies();
        const readyCopies = [];
        const deferredCopies = [];
        for (const copy of allCopies) {
          const known = referenced.get(copy.id);
          if (known && !isStarterImage(known.image) && known.folders.includes(copy.folder)) readyCopies.push(copy);
          else if (unavailableFolders.has(copy.folder)) deferredCopies.push(copy);
        }
        const keptCopies = [...readyCopies, ...deferredCopies];
        setWaiting(due.length + keptCopies.length);
        // Offline, the pictures wait, and are counted so the app can say so.
        if (!online()) {
          writeCopies(keptCopies);
          pendingKnown = true;
          hasPending = remainingPending > 0 || keptCopies.length > 0;
          break;
        }
        if (keptCopies.length !== allCopies.length) writeCopies(keptCopies);
        for (const entry of due) {
          const known = referenced.get(entry.id);
          const kept = await store.get(entry.id);
          if (!kept || !known) continue;
          try {
            for (const folder of known.folders) await filesOf(folder)?.upload(known.image.id, await encryptImage(known.image, kept.bytes));
          } catch (error) {
            // A full storage stops this picture, not the ones that go to another folder.
            if (!(error instanceof ImageQuotaError)) throw error;
            reportFull(error);
            continue;
          }
          await store.setPending(known.image.id, false);
          remainingPending--;
          setWaiting(waiting - 1);
          if (known.folders.includes('')) {
            sentOwn = true;
            toldFull = false;
          }
          if (known.folders.some(folder => folder !== '')) toldSharedFull = false;
        }
        for (const copy of readyCopies) {
          const known = referenced.get(copy.id);
          if (!known) continue;
          try {
            // A picture nobody holds any more can't be copied, and is not waited for.
            await place(known.image, copy.folder, [copy.from, ...known.folders, '']);
          } catch (error) {
            if (!(error instanceof ImageQuotaError)) throw error;
            reportFull(error);
            // Tried again later, without holding the list back.
            writeCopies(readCopies().map(each => each.id === copy.id && each.folder === copy.folder ? { ...each, refused: true } : each));
            continue;
          }
          writeCopies(readCopies().filter(each => each.id !== copy.id || each.folder !== copy.folder));
          if (copy.folder === '') {
            sentOwn = true;
            toldFull = false;
          } else {
            toldSharedFull = false;
          }
          setWaiting(Math.max(0, waiting - 1));
        }
        if (!again) {
          pendingKnown = true;
          hasPending = remainingPending > 0 || deferredCopies.length > 0 || readCopies().length > 0;
        }
      } while (again);
    } catch (error) {
      // Anything else is tried again at the next sync.
      if (error instanceof ImageQuotaError) reportFull(error);
    } finally {
      uploading = false;
    }
    if (sentOwn) await checkNearlyFull();
  }

  /**
   * Compares the server's files with a workspace that was just confirmed to be the cloud's: removes files nothing
   * refers to, uploads again what the server lost and this device still has, and drops this device's copies of
   * images nothing refers to. Runs at most once a day unless `force`.
   * @param {ImageHolder} synced
   * @param {{ force?: boolean, now?: number }} [options]
   */
  async function collect(synced, { force = false, now = Date.now() } = {}) {
    if (!files) {
      const run = (async () => {
        try {
          const last = Number(storage?.getItem(collectedKey));
          if (!force && !soon && now - last < COLLECT_EVERY_MS) return;
        } catch { /* Check now. */ }
        const referenced = new Map([...boardImages(synced)]
          .filter(([, { image }]) => !isStarterImage(image))
          .map(([id, { image }]) => [id, image]));
        const kept = await store.list();
        const stale = kept.filter(entry => !referenced.has(entry.id)
          && (force || (!find(entry.id) && entry.added <= now - UNREFERENCED_IMAGE_MS)));
        if (stale.length) {
          await store.remove(stale.map(entry => entry.id));
          for (const entry of stale) {
            added.delete(entry.id);
            const url = urls.get(entry.id);
            if (url) {
              URL.revokeObjectURL?.(url);
              urls.delete(entry.id);
            }
          }
        }
        soon = false;
        try { storage?.setItem(collectedKey, String(now)); } catch { /* It runs again next time. */ }
        await measureLocalUsage();
      })();
      collecting = run;
      try { await run; } finally { if (collecting === run) collecting = null; }
      return;
    }
    if (!online()) return;
    try {
      const last = Number(storage?.getItem(collectedKey));
      if (!force && !soon && now - last < COLLECT_EVERY_MS) return;
    } catch { /* Check now. */ }
    // The account's own folder holds the pictures of its own lists; a shared list's are in the list's folder.
    // The starter picture is bundled with every app and never kept on the server.
    const referenced = new Map([...boardImages(synced)]
      .filter(([, { image, folders }]) => folders.includes('') && !isStarterImage(image))
      .map(([id, { image }]) => [id, image]));
    const spared = await keepCopied();
    const lost = await clearFolder(files, referenced, now, spared);
    const kept = await store.list();
    // A draft's images are not in the workspace yet, so only old copies go. While a shared list can't be shown,
    // nothing says which pictures it holds, so every copy stays.
    const hidden = workspace().categories.some(category => category.lists.some(list => list.unavailable));
    const stale = hidden ? [] : kept.filter(entry => !referenced.has(entry.id) && !spared.has(entry.id) && !find(entry.id) && entry.added <= now - UNREFERENCED_IMAGE_MS);
    if (stale.length) {
      await store.remove(stale.map(entry => entry.id));
      for (const entry of stale) {
        const url = urls.get(entry.id);
        if (url) {
          URL.revokeObjectURL?.(url);
          urls.delete(entry.id);
        }
      }
    }
    soon = false;
    try { storage?.setItem(collectedKey, String(now)); } catch { /* It runs again next time. */ }
    if (lost) await upload();
  }

  // A recovery copy is a workspace the board no longer holds, so nothing on the board refers to its pictures. They
  // stay on this device for as long as the copy does, fetched first where this device never showed them, and this
  // device leaves their files on the server. Another device knows nothing of the copy and may remove those files
  // after a day, which is why they are fetched here. Returns the IDs of the pictures to leave alone.
  async function keepCopied() {
    let copied;
    try { copied = kept(); } catch { copied = new Map(); }
    if (!copied.size) return copied;
    const here = store.hasMany
      ? await store.hasMany([...copied.keys()])
      : new Set((await store.list()).map(entry => entry.id));
    const toStore = [];
    for (const [id, { image, folders }] of copied) {
      if (isStarterImage(image) || here.has(id)) continue;
      try {
        for (const folder of folders) {
          const file = await filesOf(folder)?.download(id);
          if (!file) continue;
          toStore.push({ id, bytes: (await decryptImage(image, file)).buffer, pending: false });
          break;
        }
      } catch { /* Tried again at the next collection, while the server still has it. */ }
    }
    if (toStore.length) {
      if (store.putMany) await store.putMany(toStore);
      else for (const entry of toStore) await store.put(entry.id, entry.bytes, entry.pending);
    }
    return copied;
  }

  // Removes a folder's files that nothing refers to, and marks for upload the ones it lacks that are kept here.
  // `spared` are files to leave though nothing refers to them; they are not uploaded again if the server lacks them.
  /**
   * @param {ImageFiles} folder
   * @param {Map<string, ImageRef>} referenced
   * @param {number} now
   * @param {Map<string, { image: ImageRef, folders: string[] }>} [spared]
   */
  async function clearFolder(folder, referenced, now, spared = new Map()) {
    const sorted = sortImageFiles(await folder.list(), referenced, now);
    const remove = sorted.remove.filter(id => !spared.has(id)), missing = sorted.missing;
    if (remove.length) {
      await folder.remove(remove);
      void usage();
    }
    const here = store.hasMany
      ? await store.hasMany(missing)
      : new Set((await store.list()).map(entry => entry.id));
    const toMark = missing.filter(id => here.has(id));
    if (toMark.length) {
      if (store.setPendingMany) await store.setPendingMany(toMark, true);
      else for (const id of toMark) await store.setPending(id, true);
      hasPending = true;
    }
    return toMark.length > 0;
  }

  /**
   * The same for a shared list's folder, given the list's contents as this device and the server both hold them:
   * files that neither the list nor its trash refers to go once they are a day old. For someone who can edit the
   * list; at most once a day for each list unless `force`.
   * @param {string} sharedId
   * @param {SharedListContent} content
   * @param {{ force?: boolean, now?: number }} [options]
   */
  async function collectList(sharedId, content, { force = false, now = Date.now() } = {}) {
    const folder = filesOf(sharedId);
    if (!folder || !online()) return;
    const key = `${collectedKey}.${sharedId}`;
    if (!force && now - Number(read(key)) < COLLECT_EVERY_MS) return;
    const referenced = new Map();
    for (const item of [...content.tasks, ...content.trash.flatMap(entry => [entry.entity, ...entry.children ?? []])]) {
      for (const image of item.images ?? []) if (!isStarterImage(image)) referenced.set(image.id, image);
    }
    let spared;
    try { spared = kept(); } catch { spared = new Map(); }
    const lost = await clearFolder(folder, referenced, now, spared);
    write(key, String(now));
    if (lost) await upload();
  }

  /**
   * Copies the pictures of items into a shared list's folder, as when a list is shared. Resolves once the folder
   * holds every one that could be found, and rejects when the server could not be reached or refused one.
   * @param {Item[]} items
   * @param {string} sharedId
   */
  async function copy(items, sharedId) {
    for (const item of items) {
      for (const image of item.images ?? []) await place(image, sharedId, ['']);
    }
  }

  /**
   * Copies the pictures of a shared list's items from the list's folder into the account's own, as before the
   * list's owner deletes it for everyone and keeps it in Recently deleted. A full storage stops that picture, not
   * the others: what this device keeps of it is uploaded once the list's folder is gone and there is room again.
   * Rejects when the server could not be reached, and with `all`, when there is no room for a picture: a list
   * that is taken back without being asked for waits until every picture of it can come along.
   * @param {Item[]} items
   * @param {string} sharedId
   * @param {{ all?: boolean }} [options]
   */
  async function take(items, sharedId, { all = false } = {}) {
    const to = filesOf('');
    if (!to) return;
    for (const item of items) {
      for (const image of item.images ?? []) {
        if (isStarterImage(image)) continue;
        const kept = await store.get(image.id).catch(() => undefined);
        let file;
        /** @type {Uint8Array<ArrayBuffer> | null} */
        let downloaded = null;
        if (kept) {
          file = await encryptImage(image, kept.bytes);
        } else {
          file = await filesOf(sharedId)?.download(image.id);
          if (!file) continue;
          downloaded = await decryptImage(image, file);
          await store.put(image.id, downloaded.buffer, false).catch(() => {});
        }
        try {
          await to.upload(image.id, file);
        } catch (error) {
          if (all || !(error instanceof ImageQuotaError)) throw error;
          if (downloaded) await store.put(image.id, downloaded.buffer, true);
          else await store.setPending(image.id, true);
          hasPending = true;
          reportFull(error);
        }
      }
    }
  }

  /**
   * Removes every file of a shared list's folder, as before the list is deleted for everyone.
   * @param {string} sharedId
   */
  async function empty(sharedId) {
    const folder = filesOf(sharedId);
    if (!folder) return;
    const kept = await folder.list();
    if (kept.length) await folder.remove(kept.map(file => file.id));
  }

  /**
   * Queues copies of carried items' pictures into `sharedId`'s folder and schedules an upload once the board holds them.
   * @param {Item[]} items
   * @param {string} sharedId
   * @param {string} [from]
   */
  function queue(items, sharedId, from = '') {
    if (!files || !sharedId) return;
    const copies = readCopies();
    let found = false;
    for (const item of items) {
      for (const image of item.images ?? []) {
        if (isStarterImage(image) || copies.some(copy => copy.id === image.id && copy.folder === sharedId)) continue;
        copies.push({ id: image.id, folder: sharedId, from });
        found = true;
      }
    }
    if (!found) return;
    writeCopies(copies);
    hasPending = true;
    queueMicrotask(() => void upload());
  }

  /**
   * Notes the pictures that a change to the board moved into another folder, as when an item moves between the
   * person's own lists and a shared list, and copies them there.
   * @param {ImageHolder} previous
   * @param {ImageHolder} next
   */
  function moved(previous, next) {
    if (!files) return;
    const before = boardImages(previous);
    const after = boardImages(next);
    // A move the app makes in two changes, as when a picture is dragged from one card onto another, has the
    // picture on no card in between: where it was before the first change still counts at the second.
    const between = left;
    left = new Map([...before].filter(([id]) => !after.has(id)).map(([id, { folders }]) => [id, folders]));
    const copies = readCopies();
    let found = false;
    for (const [id, { image, folders: now }] of after) {
      if (isStarterImage(image)) continue;
      const was = before.get(id)?.folders ?? between.get(id);
      if (!was) continue;
      for (const folder of now) {
        if (was.includes(folder) || copies.some(copy => copy.id === id && copy.folder === folder)) continue;
        copies.push({ id, folder, from: was[0] });
        found = true;
      }
    }
    if (!found) return;
    writeCopies(copies);
    hasPending = true;
    void upload();
  }

  /**
   * The picture itself, from this device or the server; null when it can't be had now.
   * @param {ImageRef} image
   * @returns {Promise<Uint8Array | null>}
   */
  async function picture(image) {
    if (isStarterImage(image)) return new Uint8Array(await readStarter());
    const kept = await store.get(image.id).catch(() => undefined);
    if (kept) return new Uint8Array(kept.bytes);
    const file = await download(image);
    if (!file) return null;
    const bytes = await decryptImage(image, file);
    await store.put(image.id, bytes.buffer, false).catch(() => {});
    return bytes;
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
    /** @type {Map<string, boolean>} */
    const existing = new Map();
    if (store.list) {
      for (const entry of await store.list().catch(() => [])) existing.set(entry.id, entry.pending);
    }
    const toMark = [];
    const toStore = [];
    for (const [id, read] of pictures) {
      const known = find(id);
      if (known && isStarterImage(known)) continue;
      try {
        const lacking = !onServer?.has(id);
        if (existing.has(id)) {
          if (lacking && !existing.get(id)) {
            toMark.push(id);
            hasPending = true;
          }
          continue;
        }
        const bytes = await read();
        // Only a JPEG, as Noticas saves them.
        if (bytes[0] === 0xff && bytes[1] === 0xd8) {
          toStore.push({ id, bytes: bytes.buffer, pending: lacking });
          if (lacking) hasPending = true;
        }
      } catch { /* The other pictures are still restored. */ }
    }
    if (toMark.length) {
      if (store.setPendingMany) await store.setPendingMany(toMark, true);
      else for (const id of toMark) await store.setPending(id, true);
    }
    if (toStore.length) {
      if (store.putMany) await store.putMany(toStore);
      else for (const entry of toStore) await store.put(entry.id, entry.bytes, entry.pending);
    }
    failed.clear();
    await upload();
    if (!files) await checkNearlyFull();
  }

  return {
    add, url, find, upload, collect, collectList, copy, queue, take, empty, moved, picture, restore,
    /** Stops further localStorage and IndexedDB writes on sign-out or workspace close. */
    stop() { stopped = true; },
    /** Whether a folder has every picture this device still owes it: a list's contents wait for them. @param {string} folder */
    ready: folder => !readCopies().some(copy => copy.folder === folder && !copy.refused),
    /** Has the next collect run whatever the day's check, as when images were deleted for good. */
    collectSoon() {
      soon = true;
      if (!files && !stopped) void collect(workspace(), { force: true }).catch(() => {});
    },
    /** How many pictures in the workspace are kept here and not yet uploaded, as of the last upload attempt. */
    waiting: () => waiting,
    /** The address of an image already shown in this session. @param {string} id */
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
