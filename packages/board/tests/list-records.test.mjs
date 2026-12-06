// The apps' store for the records of shared lists: deleting an account removes that account's records from the
// device, and only that account's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearRecords } from '../src/list-records.js';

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
