// This device's copies of images, in IndexedDB beside the workspace's copy in browser storage. An image added here
// waits in the store until it is uploaded; one seen here stays, so it shows again without a connection.

const DATABASE = 'noticas-images';
const STORE = 'images';

/** @returns {Promise<any>} */
function transaction(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Image storage is busy.'));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => { db.close(); resolve(request?.result); };
    };
  });
}

/**
 * The store for one account's images; `owner` is the account's ID, or 'local' for a workspace kept only here.
 * A record is `{ bytes, pending, added }`: the JPEG, whether it still has to be uploaded, and when it was stored.
 */
export function createImageStore(owner) {
  const key = id => `${owner}/${id}`;
  const range = () => IDBKeyRange.bound(`${owner}/`, `${owner}/￿`);
  return {
    /** @returns {Promise<{ bytes: ArrayBuffer, pending: boolean, added: number } | undefined>} */
    get: id => transaction('readonly', store => store.get(key(id))),
    put: (id, bytes, pending) => transaction('readwrite', store => store.put({ bytes, pending, added: Date.now() }, key(id))),
    /** Marks an image as uploaded, or as waiting to be uploaded again. */
    setPending: (id, pending) => transaction('readwrite', store => {
      const read = store.get(key(id));
      read.onsuccess = () => { if (read.result) store.put({ ...read.result, pending }, key(id)); };
      return read;
    }),
    remove: ids => transaction('readwrite', store => { for (const id of ids) store.delete(key(id)); }),
    /** Every image kept here, without its bytes. @returns {Promise<{ id: string, pending: boolean, added: number }[]>} */
    list: () => transaction('readonly', store => {
      const entries = [];
      const cursor = store.openCursor(range());
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        entries.push({ id: String(at.key).slice(owner.length + 1), pending: Boolean(at.value.pending), added: at.value.added });
        at.continue();
      };
      return { get result() { return entries; } };
    }),
    clear: () => transaction('readwrite', store => store.delete(range())),
  };
}
