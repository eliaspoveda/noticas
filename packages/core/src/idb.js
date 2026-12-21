// Shared IndexedDB transaction helper for the key, record, and image stores.
// Deduplicates concurrent opens when `keepOpen` is true, catches synchronous errors inside
// transaction callbacks so promises never hang, and resets caches if `globalThis.indexedDB` changes.

/**
 * @param {{ database: string, storeName: string, busyMessage: string, keepOpen?: boolean }} options
 */
export function createIdbStore({ database, storeName, busyMessage, keepOpen = true }) {
  /** @type {IDBFactory | null} */
  let cachedFactory = null;
  /** @type {IDBDatabase | null} */
  let cachedDb = null;
  /** @type {Array<{ resolve: (db: IDBDatabase) => void, reject: (err: any) => void }>} */
  let waiters = [];
  let opening = false;

  function syncFactory(factory) {
    if (cachedFactory !== factory) {
      cachedFactory = null;
      cachedDb = null;
      opening = false;
      waiters = [];
    }
  }

  /**
   * @param {IDBDatabase} db
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => any} run
   * @param {(value: any) => void} resolve
   * @param {(err: any) => void} reject
   */
  function runOn(db, mode, run, resolve, reject) {
    let tx;
    let request;
    try {
      tx = db.transaction(storeName, mode);
      request = run(tx.objectStore(storeName));
    } catch (error) {
      if (!keepOpen) db.close();
      reject(error);
      return;
    }
    tx.onabort = () => {
      if (!keepOpen) db.close();
      reject(tx.error);
    };
    tx.oncomplete = () => {
      if (!keepOpen) db.close();
      resolve(request?.result);
    };
  }

  /**
   * @param {IDBFactory} factory
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => any} run
   * @returns {Promise<any>}
   */
  function openAndRun(factory, mode, run) {
    return new Promise((resolve, reject) => {
      const start = db => runOn(db, mode, run, resolve, reject);
      if (keepOpen && cachedDb) {
        start(cachedDb);
        return;
      }
      if (keepOpen && opening) {
        waiters.push({ resolve: start, reject });
        return;
      }
      const currentWaiters = keepOpen ? [{ resolve: start, reject }] : [];
      if (keepOpen) {
        cachedFactory = factory;
        opening = true;
        waiters = currentWaiters;
      }
      const open = factory.open(database, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(storeName);
      open.onerror = () => {
        if (keepOpen) {
          opening = false;
          const pending = waiters;
          waiters = [];
          for (const w of pending) w.reject(open.error);
        } else {
          reject(open.error);
        }
      };
      open.onblocked = () => {
        const err = new Error(busyMessage);
        if (keepOpen) {
          opening = false;
          const pending = waiters;
          waiters = [];
          for (const w of pending) w.reject(err);
        } else {
          reject(err);
        }
      };
      open.onsuccess = () => {
        const db = open.result;
        if (keepOpen) {
          cachedFactory = factory;
          cachedDb = db;
          opening = false;
          db.onversionchange = () => { db.close(); if (cachedDb === db) cachedDb = null; };
          db.onclose = () => { if (cachedDb === db) cachedDb = null; };
          const pending = waiters;
          waiters = [];
          for (const w of pending) w.resolve(db);
        } else {
          start(db);
        }
      };
    });
  }

  /**
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => any} run
   * @returns {Promise<any>}
   */
  function transaction(mode, run) {
    const factory = indexedDB;
    syncFactory(factory);
    return openAndRun(factory, mode, run).catch(error => {
      if (keepOpen && error instanceof Error && error.name === 'InvalidStateError') {
        cachedDb = null;
        return openAndRun(factory, mode, run);
      }
      throw error;
    });
  }

  return { transaction };
}
