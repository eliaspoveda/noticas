// The apps' record store (see core's record-store.js): the records of the containers beside the workspace, such
// as shared lists, in IndexedDB. Browser storage, where the workspace's record stays, is too small for them.
// A tab that saves a record tells the account's other tabs, which take it up as they take up the workspace's.

const DATABASE = 'noticas-records';
const STORE = 'records';

/** @type {IDBFactory | null} */
let cachedFactory = null;
/** @type {IDBDatabase | null} */
let cachedDb = null;

/** @returns {Promise<any>} */
function transaction(mode, run) {
  const runOn = (db, resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = run(tx.objectStore(STORE));
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = () => resolve(result?.result);
  };
  if (cachedDb && cachedFactory === indexedDB) {
    try {
      return new Promise((resolve, reject) => runOn(cachedDb, resolve, reject));
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'InvalidStateError') return Promise.reject(error);
      cachedDb = null;
    }
  }
  const factory = indexedDB;
  return new Promise((resolve, reject) => {
    const open = factory.open(DATABASE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Record storage is busy.'));
    open.onsuccess = () => {
      const db = open.result;
      cachedFactory = factory;
      cachedDb = db;
      db.onversionchange = () => { db.close(); if (cachedDb === db) cachedDb = null; };
      db.onclose = () => { if (cachedDb === db) cachedDb = null; };
      runOn(db, resolve, reject);
    };
  });
}

/** Removes every record this device holds for an account, as when the account is deleted. */
export function clearRecords(owner) {
  return transaction('readwrite', store => store.delete(IDBKeyRange.bound(`${owner}/`, `${owner}/\uffff`)));
}

/**
 * One account's records. `owner` is the account's ID.
 * @returns {import('./core.js').RecordStore}
 */
export function createRecordStore(owner) {
  const key = id => `${owner}/${id}`;
  const range = () => IDBKeyRange.bound(`${owner}/`, `${owner}/￿`);
  /** @type {BroadcastChannel | null} */
  let channel = null;
  try { channel = new BroadcastChannel(`noticas-records.${owner}`); } catch { /* Other tabs find out at their next check. */ }
  return {
    get: id => transaction('readonly', store => store.get(key(id))).then(saved => saved ? { record: saved.record, stamp: saved.stamp } : null),
    async put(id, record, expected) {
      const stamp = crypto.randomUUID();
      // The stamp is read and the record written in one transaction, so two tabs can't both pass the check.
      const written = await transaction('readwrite', store => {
        const outcome = { result: false };
        const read = store.get(key(id));
        read.onsuccess = () => {
          if ((read.result?.stamp ?? null) !== expected) return;
          store.put({ record, stamp }, key(id));
          outcome.result = true;
        };
        return outcome;
      });
      if (!written) return false;
      channel?.postMessage(id);
      return stamp;
    },
    async remove(id) {
      await transaction('readwrite', store => store.delete(key(id)));
      channel?.postMessage(id);
    },
    ids: () => transaction('readonly', store => store.getAllKeys(range())).then(keys => keys.map(saved => String(saved).slice(owner.length + 1))),
    subscribe(listener) {
      if (!channel) return () => {};
      const heard = event => listener(String(event.data));
      channel.addEventListener('message', heard);
      return () => channel.removeEventListener('message', heard);
    },
  };
}
