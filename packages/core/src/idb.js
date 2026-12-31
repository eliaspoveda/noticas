// Shared IndexedDB transaction helper for the key, record, and image stores.
// Deduplicates concurrent opens when `keepOpen` is true, catches synchronous errors inside
// transaction callbacks so promises never hang, and resets caches if `globalThis.indexedDB` changes.

/**
 * @import { Untrusted } from './model.js'
 *
 * @typedef {any} Target What a transaction is run on: its object store, or the transaction itself when it names
 *   several stores. The caller knows which it asked for; `IDBObjectStore | IDBTransaction` would have each check.
 */

/**
 * @param {{
 *   database: string,
 *   storeName: string,
 *   busyMessage: string,
 *   keepOpen?: boolean,
 *   version?: number,
 *   onUpgrade?: (db: IDBDatabase, tx: IDBTransaction, oldVersion: number) => void,
 * }} options
 */
export function createIdbStore({ database, storeName, busyMessage, keepOpen = true, version = 1, onUpgrade }) {
  /** @type {IDBFactory | null} */
  let cachedFactory = null;
  /** @type {IDBDatabase | null} */
  let cachedDb = null;
  /** @type {Array<{ resolve: (db: IDBDatabase) => void, reject: (err: unknown) => void }>} */
  let waiters = [];
  let opening = false;

  /** @param {IDBFactory} factory */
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
   * @param {string | string[]} stores
   * @param {IDBTransactionMode} mode
   * @param {(target: Target) => { readonly result: Untrusted } | void} run
   * @param {(value: Untrusted) => void} resolve
   * @param {(err: unknown) => void} reject
   */
  function runOn(db, stores, mode, run, resolve, reject) {
    let tx;
    let request;
    try {
      tx = db.transaction(stores, mode);
      request = run(Array.isArray(stores) ? tx : tx.objectStore(stores));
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
   * @param {string | string[]} stores
   * @param {IDBTransactionMode} mode
   * @param {(target: Target) => { readonly result: Untrusted } | void} run
   * @returns {Promise<Untrusted>}
   */
  function openAndRun(factory, stores, mode, run) {
    return new Promise((resolve, reject) => {
      /** @param {IDBDatabase} db */
      const start = db => runOn(db, stores, mode, run, resolve, reject);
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
      let open;
      try {
        open = factory.open(database, version);
      } catch (error) {
        if (keepOpen) {
          opening = false;
          const pending = waiters;
          waiters = [];
          for (const w of pending) w.reject(error);
        } else {
          reject(error);
        }
        return;
      }
      let settled = false;
      open.onupgradeneeded = event => {
        const db = open.result;
        if (onUpgrade) onUpgrade(db, /** @type {IDBTransaction} */ (open.transaction), event.oldVersion);
        else if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
      };
      open.onerror = () => {
        if (settled) return;
        settled = true;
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
        if (settled) return;
        settled = true;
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
        if (settled) {
          db.close();
          return;
        }
        settled = true;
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
   * @param {string | string[]} stores
   * @param {IDBTransactionMode} mode
   * @param {(target: Target) => { readonly result: Untrusted } | void} run
   * @returns {Promise<Untrusted>}
   */
  function transactionOn(stores, mode, run) {
    const factory = indexedDB;
    syncFactory(factory);
    return openAndRun(factory, stores, mode, run).catch(error => {
      if (keepOpen && error instanceof Error && error.name === 'InvalidStateError') {
        cachedDb = null;
        return openAndRun(factory, stores, mode, run);
      }
      throw error;
    });
  }

  /**
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore) => any} run
   * @returns {Promise<Untrusted>}
   */
  function transaction(mode, run) {
    return transactionOn(storeName, mode, run);
  }

  return { transaction, transactionOn };
}
