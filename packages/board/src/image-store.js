// This device's copies of images, in IndexedDB beside the workspace's copy in browser storage. An image added here
// waits in the store until it is uploaded; one seen here stays, so it shows again without a connection.

import { createIdbStore } from './core.js';

const IMAGES_STORE = 'images';
const META_STORE = 'image-meta';
const BOTH_STORES = [IMAGES_STORE, META_STORE];

const { transactionOn } = createIdbStore({
  database: 'noticas-images',
  storeName: IMAGES_STORE,
  busyMessage: 'Image storage is busy.',
  version: 2,
  onUpgrade(db, tx, oldVersion) {
    if (!db.objectStoreNames.contains(IMAGES_STORE)) db.createObjectStore(IMAGES_STORE);
    if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE);
    if (oldVersion > 0 && oldVersion < 2) {
      const images = tx.objectStore(IMAGES_STORE);
      const meta = tx.objectStore(META_STORE);
      const cursor = images.openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        const val = at.value;
        if (val && typeof val === 'object') {
          meta.put({ pending: Boolean(val.pending), added: val.added ?? 0 }, at.key);
        }
        at.continue();
      };
    }
  },
});

/** @param {ArrayBuffer | ArrayBufferView<ArrayBuffer> | { bytes: ArrayBuffer } | undefined} value */
function unwrapBytes(value) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer;
  return value?.bytes;
}

/** @param {ArrayBuffer | ArrayBufferView | undefined} bytes */
function byteLengthOf(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.byteLength;
  if (ArrayBuffer.isView(bytes)) return bytes.byteLength;
  return 0;
}

/**
 * The store for one account's images; `owner` is the account's ID, or 'local' for a workspace kept only here.
 * Metadata `{ pending, added }` lives in `image-meta` so `list()`, `hasMany()` and `setPending()` never read
 * or rewrite the JPEG bytes in `images`.
 * @param {string} owner
 */
export function createImageStore(owner) {
  /** @param {string} id */
  const key = id => `${owner}/${id}`;
  const range = () => IDBKeyRange.bound(`${owner}/`, `${owner}/\uffff`);
  return {
    /**
     * @param {string} id
     * @returns {Promise<{ bytes: ArrayBuffer, pending: boolean, added: number } | undefined>}
     */
    get: id => transactionOn(BOTH_STORES, 'readonly', tx => {
      const k = key(id);
      const readBytes = tx.objectStore(IMAGES_STORE).get(k);
      const readMeta = tx.objectStore(META_STORE).get(k);
      return {
        get result() {
          const raw = readBytes.result;
          if (raw === undefined) return undefined;
          const meta = readMeta.result;
          const bytes = unwrapBytes(raw);
          if (meta) return { bytes, pending: Boolean(meta.pending), added: meta.added };
          return { bytes, pending: Boolean(raw.pending), added: raw.added };
        },
      };
    }),
    /**
     * @param {string} id
     * @param {ArrayBuffer | ArrayBufferView} bytes
     * @param {boolean} pending
     */
    put: (id, bytes, pending) => transactionOn(BOTH_STORES, 'readwrite', tx => {
      const k = key(id);
      tx.objectStore(IMAGES_STORE).put(bytes, k);
      tx.objectStore(META_STORE).put({ pending: Boolean(pending), added: Date.now(), size: byteLengthOf(bytes) }, k);
    }),
    /**
     * Stores multiple images and their metadata in a single transaction.
     * @param {{ id: string, bytes: ArrayBuffer, pending: boolean, added?: number }[]} entries
     */
    putMany: entries => {
      if (!entries.length) return Promise.resolve();
      return transactionOn(BOTH_STORES, 'readwrite', tx => {
        const images = tx.objectStore(IMAGES_STORE);
        const meta = tx.objectStore(META_STORE);
        const now = Date.now();
        for (const entry of entries) {
          const k = key(entry.id);
          images.put(entry.bytes, k);
          meta.put({ pending: Boolean(entry.pending), added: entry.added ?? now, size: byteLengthOf(entry.bytes) }, k);
        }
      });
    },
    /**
     * Marks an image as uploaded, or as waiting to be uploaded again.
     * @param {string} id
     * @param {boolean} pending
     */
    setPending: (id, pending) => transactionOn(META_STORE, 'readwrite', meta => {
      const k = key(id);
      const read = meta.get(k);
      read.onsuccess = () => {
        if (read.result) meta.put({ ...read.result, pending: Boolean(pending) }, k);
      };
      return read;
    }),
    /**
     * Marks multiple images as uploaded or waiting to be uploaded in a single metadata-only transaction.
     * @param {string[]} ids
     * @param {boolean} pending
     */
    setPendingMany: (ids, pending) => {
      if (!ids.length) return Promise.resolve();
      const flag = Boolean(pending);
      return transactionOn(META_STORE, 'readwrite', meta => {
        for (const id of ids) {
          const k = key(id);
          const read = meta.get(k);
          read.onsuccess = () => {
            if (read.result) meta.put({ ...read.result, pending: flag }, k);
          };
        }
      });
    },
    /**
     * Checks which of the given image IDs exist in this store without reading JPEG bytes.
     * @param {string[]} ids
     * @returns {Promise<Set<string>>}
     */
    hasMany: ids => {
      if (!ids.length) return Promise.resolve(new Set());
      return transactionOn(META_STORE, 'readonly', meta => {
        const found = new Set();
        for (const id of ids) {
          const req = meta.getKey(key(id));
          req.onsuccess = () => { if (req.result !== undefined) found.add(id); };
        }
        return { get result() { return found; } };
      });
    },
    /** @param {string[]} ids */
    remove: ids => {
      if (!ids.length) return Promise.resolve();
      return transactionOn(BOTH_STORES, 'readwrite', tx => {
        const images = tx.objectStore(IMAGES_STORE);
        const meta = tx.objectStore(META_STORE);
        for (const id of ids) {
          const k = key(id);
          images.delete(k);
          meta.delete(k);
        }
      });
    },
    /** Every image kept here, without its bytes. @returns {Promise<{ id: string, pending: boolean, added: number }[]>} */
    list: () => transactionOn(META_STORE, 'readonly', meta => {
      /** @type {{ id: string, pending: boolean, added: number }[]} */
      const entries = [];
      const cursor = meta.openCursor(range());
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        entries.push({ id: String(at.key).slice(owner.length + 1), pending: Boolean(at.value.pending), added: at.value.added });
        at.continue();
      };
      return { get result() { return entries; } };
    }),
    /** Total bytes and file count kept here. Reads `size` from metadata when present, falling back to bytes. @returns {Promise<{ bytes: number, count: number }>} */
    usage: () => transactionOn(BOTH_STORES, 'readonly', tx => {
      const images = tx.objectStore(IMAGES_STORE);
      const meta = tx.objectStore(META_STORE);
      let bytes = 0, count = 0;
      const cursor = meta.openCursor(range());
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        count++;
        if (typeof at.value?.size === 'number') {
          bytes += at.value.size;
        } else {
          const req = images.get(at.key);
          req.onsuccess = () => { bytes += byteLengthOf(unwrapBytes(req.result)); };
        }
        at.continue();
      };
      return { get result() { return { bytes, count }; } };
    }),
    clear: () => transactionOn(BOTH_STORES, 'readwrite', tx => {
      const bounds = range();
      tx.objectStore(IMAGES_STORE).delete(bounds);
      tx.objectStore(META_STORE).delete(bounds);
    }),
  };
}
