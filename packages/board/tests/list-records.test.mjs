// The apps' store for the records of shared lists: deleting an account removes that account's records from the
// device, and only that account's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearRecords, createRecordStore } from '../src/list-records.js';
import { createIdbStore } from '../src/core.js';

// Just enough of IndexedDB for one transaction on one object store.
function fakeIndexedDB(t, { fails = false } = {}) {
  const records = new Map();
  const globals = new Map(['indexedDB', 'IDBKeyRange'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => { for (const [name, descriptor] of globals) descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]; });
  Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: { bound: (lower, upper) => ({ lower, upper }) } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      const request = { result: null, error: null };
      queueMicrotask(() => {
        const tx = { error: new Error('QuotaExceededError'), objectStore: () => ({
          delete(range) {
            if (fails) return {};
            for (const key of [...records.keys()]) if (key >= range.lower && key <= range.upper) records.delete(key);
            return {};
          },
        }) };
        request.result = { transaction: () => tx, close() {} };
        request.onsuccess();
        queueMicrotask(() => (fails ? tx.onabort() : tx.oncomplete()));
      });
      return request;
    },
  } });
  return records;
}

test('clearing an account’s records removes the shared lists the device held for it, and no other account’s', async t => {
  const records = fakeIndexedDB(t);
  const mine = '11111111-1111-4111-8111-111111111111', theirs = '11111111-1111-4111-8111-111111111112';
  records.set(`${mine}/list-a`, {});
  records.set(`${mine}/recovery.copy`, {});
  records.set(`${theirs}/list-b`, {});
  await clearRecords(mine);
  assert.deepEqual([...records.keys()], [`${theirs}/list-b`]);
});

test('a store that can’t be cleared says so', async t => {
  fakeIndexedDB(t, { fails: true });
  await assert.rejects(clearRecords('11111111-1111-4111-8111-111111111111'));
});

test('concurrent operations share one open(), synchronous errors reject, and close() closes BroadcastChannel', async t => {
  const globals = new Map(['indexedDB', 'BroadcastChannel'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => { for (const [name, descriptor] of globals) descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]; });

  let opens = 0;
  let releaseOpen;
  const openHold = new Promise(resolve => { releaseOpen = resolve; });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      opens += 1;
      const request = { result: null, error: null };
      openHold.then(() => {
        request.result = {
          close() {},
          transaction: () => {
            const tx = {
              objectStore: () => ({ get: () => ({ result: 'ok' }) }),
            };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  } });

  const idb = createIdbStore({ database: 'test-db', storeName: 'items', busyMessage: 'busy' });
  const p1 = idb.transaction('readonly', store => store.get('a'));
  const p2 = idb.transaction('readonly', store => store.get('b'));
  releaseOpen();
  assert.deepEqual(await Promise.all([p1, p2]), ['ok', 'ok']);
  assert.equal(opens, 1, 'concurrent calls share one open()');

  await assert.rejects(idb.transaction('readonly', () => { throw new Error('boom'); }), /boom/);

  let closed = false;
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: class {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    close() { closed = true; }
  } });
  const rs = createRecordStore('11111111-1111-4111-8111-111111111111');
  rs.close();
  assert.equal(closed, true);
});

test('createIdbStore recovers from synchronous open() throw and suppresses late onsuccess after onblocked', async t => {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  t.after(() => { prev ? Object.defineProperty(globalThis, 'indexedDB', prev) : delete globalThis.indexedDB; });

  // 1. Synchronous throw from factory.open() must not leave keepOpen: true wedged in opening state.
  let throwOnce = true;
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      if (throwOnce) {
        throwOnce = false;
        throw new Error('SecurityError');
      }
      const request = { result: null, error: null };
      queueMicrotask(() => {
        request.result = {
          close() {},
          transaction: () => {
            const tx = { objectStore: () => ({ get: () => ({ result: 'recovered' }) }) };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  } });
  const keepOpenStore = createIdbStore({ database: 'test-sync-throw', storeName: 'items', busyMessage: 'busy' });
  await assert.rejects(keepOpenStore.transaction('readonly', s => s.get('a')), /SecurityError/);
  assert.equal(await keepOpenStore.transaction('readonly', s => s.get('b')), 'recovered');

  // 2. After onblocked rejects, a subsequent onsuccess must close the DB and NOT execute the rejected transaction.
  let ranAfterBlock = false;
  let closedLateDb = false;
  let blockedReq;
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      blockedReq = { result: null, error: null };
      queueMicrotask(() => blockedReq.onblocked?.());
      return blockedReq;
    },
  } });
  const transientStore = createIdbStore({ database: 'test-blocked', storeName: 'keys', busyMessage: 'Key storage is busy.', keepOpen: false });
  await assert.rejects(
    transientStore.transaction('readwrite', () => { ranAfterBlock = true; }),
    /Key storage is busy\./,
  );
  // Simulate IndexedDB unblocking and firing onsuccess on the already-rejected request.
  blockedReq.result = {
    close() { closedLateDb = true; },
    transaction() { ranAfterBlock = true; throw new Error('should not run'); },
  };
  blockedReq.onsuccess();
  assert.equal(ranAfterBlock, false, 'rejected transaction must not run when onsuccess fires after onblocked');
  assert.equal(closedLateDb, true, 'late IDBDatabase handle must be closed');
});
