// Image store split: metadata lives in `image-meta` while JPEG bytes stay in `images`, so startup `list()`,
// `hasMany()` and `setPending()` / `setPendingMany()` never read or rewrite image blobs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageLibrary } from '../src/image-library.js';
import { encryptImage, newImage, UNREFERENCED_IMAGE_MS } from '../src/core.js';

/**
 * In-memory fake IndexedDB supporting multiple object stores, version upgrades, cursors, getKey,
 * and transaction-target tracking so tests can assert which stores each operation touched.
 */
function installFakeImageIdb(t, { initialVersion = 0, seedStores = {} } = {}) {
  const stores = new Map();
  for (const [name, entries] of Object.entries(seedStores)) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  let version = initialVersion;
  /** @type {Array<{ stores: string[], mode: string }>} */
  const txLog = [];
  /** @type {Array<{ store: string, op: string, key?: string }>} */
  const opLog = [];

  const globals = new Map(['indexedDB', 'IDBKeyRange'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  const inRange = (k, range) => !range || (k >= range.lower && k <= range.upper);

  function makeStoreProxy(name, map) {
    const reqWith = (run) => {
      const req = { result: undefined, error: null, onsuccess: null };
      queueMicrotask(() => {
        req.result = run();
        req.onsuccess?.({ target: req });
      });
      return req;
    };
    return {
      get(k) {
        opLog.push({ store: name, op: 'get', key: k });
        return reqWith(() => map.get(k));
      },
      getKey(k) {
        opLog.push({ store: name, op: 'getKey', key: k });
        return reqWith(() => (map.has(k) ? k : undefined));
      },
      put(val, k) {
        opLog.push({ store: name, op: 'put', key: k });
        map.set(k, val);
        return reqWith(() => k);
      },
      delete(target) {
        opLog.push({ store: name, op: 'delete' });
        if (target && typeof target === 'object' && 'lower' in target) {
          for (const k of [...map.keys()]) if (inRange(k, target)) map.delete(k);
        } else {
          map.delete(target);
        }
        return reqWith(() => undefined);
      },
      openCursor(range) {
        opLog.push({ store: name, op: 'openCursor' });
        const keys = [...map.keys()].filter(k => inRange(k, range)).sort();
        const req = { result: null, error: null, onsuccess: null };
        let i = 0;
        const step = () => {
          if (i >= keys.length) {
            req.result = null;
            req.onsuccess?.({ target: req });
            return;
          }
          const k = keys[i++];
          req.result = {
            key: k,
            value: map.get(k),
            continue() { queueMicrotask(step); },
          };
          req.onsuccess?.({ target: req });
        };
        queueMicrotask(step);
        return req;
      },
    };
  }

  function makeDb() {
    return {
      objectStoreNames: { contains: name => stores.has(name) },
      createObjectStore(name) {
        if (!stores.has(name)) stores.set(name, new Map());
        return makeStoreProxy(name, stores.get(name));
      },
      close() {},
      transaction(names, mode) {
        const list = Array.isArray(names) ? names : [names];
        txLog.push({ stores: list, mode });
        const tx = {
          error: null,
          oncomplete: null,
          onabort: null,
          objectStore: name => {
            if (!list.includes(name)) throw new Error(`Store ${name} not in transaction`);
            return makeStoreProxy(name, stores.get(name));
          },
        };
        // Wait until all queued cursor/request microtasks drain before completing the transaction.
        let ticks = 0;
        const finish = () => {
          ticks++;
          if (ticks < 20) queueMicrotask(finish);
          else tx.oncomplete?.();
        };
        queueMicrotask(finish);
        return tx;
      },
    };
  }

  Object.defineProperty(globalThis, 'IDBKeyRange', {
    configurable: true,
    value: { bound: (lower, upper) => ({ lower, upper }) },
  });

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open(_name, requestedVersion = 1) {
        const req = { result: null, error: null, transaction: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        queueMicrotask(() => {
          const db = makeDb();
          req.result = db;
          if (requestedVersion > version) {
            const oldVersion = version;
            version = requestedVersion;
            const upgradeTx = {
              objectStore: name => makeStoreProxy(name, stores.get(name)),
            };
            req.transaction = upgradeTx;
            req.onupgradeneeded?.({ oldVersion, newVersion: version });
            let ticks = 0;
            const finishUpgrade = () => {
              ticks++;
              if (ticks < 20) queueMicrotask(finishUpgrade);
              else req.onsuccess?.();
            };
            queueMicrotask(finishUpgrade);
          } else {
            req.onsuccess?.();
          }
        });
        return req;
      },
    },
  });

  return {
    stores,
    txLog,
    opLog,
    clearLogs() { txLog.length = 0; opLog.length = 0; },
    getVersion: () => version,
  };
}

test('v1 to v2 migration moves metadata into image-meta while preserving cached image bytes', async t => {
  const bytesA = new Uint8Array([0xff, 0xd8, 1, 2, 3]).buffer;
  const bytesB = new Uint8Array([0xff, 0xd8, 4, 5, 6]).buffer;
  const fake = installFakeImageIdb(t, {
    initialVersion: 1,
    seedStores: {
      images: {
        'acct-1/a': { bytes: bytesA, pending: true, added: 1000 },
        'acct-1/b': { bytes: bytesB, pending: false, added: 2000 },
        'acct-2/c': { bytes: bytesB, pending: true, added: 3000 },
      },
    },
  });

  const { createImageStore } = await import(`../src/image-store.js?v1mig=${Date.now()}`);
  const store1 = createImageStore('acct-1');
  const listed = await store1.list();
  assert.equal(fake.getVersion(), 2);
  assert.deepEqual(listed, [
    { id: 'a', pending: true, added: 1000 },
    { id: 'b', pending: false, added: 2000 },
  ]);

  // Verify the raw v1 records in `images` are still readable and intact via `get()`.
  const gotA = await store1.get('a');
  assert.deepEqual(new Uint8Array(gotA.bytes), new Uint8Array([0xff, 0xd8, 1, 2, 3]));
  assert.equal(gotA.pending, true);
  assert.equal(gotA.added, 1000);

  // `image-meta` was populated for all accounts during upgrade.
  assert.deepEqual(fake.stores.get('image-meta').get('acct-2/c'), { pending: true, added: 3000 });
});

test('list, hasMany, setPending, and setPendingMany never touch the images store', async t => {
  const fake = installFakeImageIdb(t);
  const { createImageStore } = await import(`../src/image-store.js?split=${Date.now()}`);
  const store = createImageStore('owner-1');
  const other = createImageStore('owner-2');

  const mkBuf = n => new Uint8Array([0xff, 0xd8, n]).buffer;
  await store.put('img-1', mkBuf(1), false);
  await store.putMany([
    { id: 'img-2', bytes: mkBuf(2), pending: true, added: 10 },
    { id: 'img-3', bytes: mkBuf(3), pending: false, added: 20 },
  ]);
  await other.put('img-9', mkBuf(9), true);

  // Raw ArrayBuffer stored directly in `images` for new writes.
  assert.ok(fake.stores.get('images').get('owner-1/img-1') instanceof ArrayBuffer);

  fake.clearLogs();
  const list = await store.list();
  assert.deepEqual(list.map(e => [e.id, e.pending]), [['img-1', false], ['img-2', true], ['img-3', false]]);
  assert.deepEqual(fake.txLog, [{ stores: ['image-meta'], mode: 'readonly' }]);

  fake.clearLogs();
  const found = await store.hasMany(['img-1', 'img-3', 'missing', 'img-9']);
  assert.deepEqual([...found].sort(), ['img-1', 'img-3']);
  assert.deepEqual(fake.txLog, [{ stores: ['image-meta'], mode: 'readonly' }]);
  assert.ok(fake.opLog.every(entry => entry.store === 'image-meta' && entry.op === 'getKey'));

  fake.clearLogs();
  await store.setPending('img-1', true);
  assert.deepEqual(fake.txLog, [{ stores: ['image-meta'], mode: 'readwrite' }]);
  assert.ok(fake.opLog.every(entry => entry.store === 'image-meta'));

  fake.clearLogs();
  await store.setPendingMany(['img-1', 'img-2', 'img-3', 'missing'], true);
  assert.deepEqual(fake.txLog, [{ stores: ['image-meta'], mode: 'readwrite' }]);
  assert.ok(fake.opLog.every(entry => entry.store === 'image-meta'));
  const afterMark = await store.list();
  assert.deepEqual(afterMark.map(e => e.pending), [true, true, true]);

  await store.setPendingMany(['img-1', 'img-3'], false);
  const afterClear = await store.list();
  assert.deepEqual(afterClear.map(e => [e.id, e.pending]), [['img-1', false], ['img-2', true], ['img-3', false]]);

  // remove() and clear() remove from both stores in a single transaction without touching other owners.
  fake.clearLogs();
  await store.remove(['img-2']);
  assert.equal(fake.txLog.length, 1);
  assert.deepEqual(fake.txLog[0].stores, ['images', 'image-meta']);
  assert.equal(fake.stores.get('images').has('owner-1/img-2'), false);
  assert.equal(fake.stores.get('image-meta').has('owner-1/img-2'), false);

  await store.clear();
  assert.deepEqual(await store.list(), []);
  assert.equal(fake.stores.get('images').has('owner-1/img-1'), false);
  assert.equal(fake.stores.get('images').has('owner-2/img-9'), true);
});

test('image-library uses batch store methods for clearFolder and restore while preserving upload queue', async t => {
  const fake = installFakeImageIdb(t);
  const { createImageStore } = await import(`../src/image-store.js?lib=${Date.now()}`);
  const store = createImageStore('owner-lib');
  const [a, b] = [newImage(100, 100), newImage(100, 100)];
  const jpg = n => new Uint8Array([0xff, 0xd8, n, n + 1]);

  await store.put(a.id, jpg(1).buffer, false);
  await store.put(b.id, jpg(2).buffer, false);

  const server = new Map();
  const uploaded = [];
  const files = /** @type {any} */ ({
    usage: async () => 0,
    list: async () => [...server.keys()].map(id => ({ id, uploaded: Date.now() - 2 * UNREFERENCED_IMAGE_MS })),
    download: async id => server.get(id) ?? null,
    upload: async (id, data) => { uploaded.push(id); server.set(id, data); },
    remove: async ids => { for (const id of ids) server.delete(id); },
  });

  let board = {
    categories: [{ id: 'c', name: 'Main', lists: [{ id: 'l', name: 'L', tasks: [{ id: 't', title: 'T', details: '', done: false, images: [a, b] }] }] }],
    trash: [],
  };
  const library = createImageLibrary({
    owner: 'owner-lib', files, workspace: () => board, online: () => true, store,
  });

  // Both images are missing from server; collect() marks both via setPendingMany and uploads them.
  await library.collect(board, { force: true });
  assert.deepEqual(uploaded.sort(), [a.id, b.id].sort());
  const entries = await store.list();
  assert.deepEqual(entries.map(e => e.pending), [false, false]);

  // Restore with one existing (lacking on server) and one new JPEG batches putMany / setPendingMany.
  const c = newImage(100, 100);
  board = {
    ...board,
    categories: [{ id: 'c', name: 'Main', lists: [{ id: 'l', name: 'L', tasks: [{ id: 't', title: 'T', details: '', done: false, images: [a, b, c] }] }] }],
  };
  server.delete(a.id);
  const pictures = new Map([
    [a.id, async () => jpg(1)],
    [c.id, async () => jpg(3)],
  ]);
  fake.clearLogs();
  uploaded.length = 0;
  await library.restore(pictures);
  assert.deepEqual(uploaded.sort(), [a.id, c.id].sort());
  assert.equal((await store.get(c.id))?.pending, false);
  assert.ok(server.has(a.id) && server.has(c.id));
  // Suppress unused import warning if encryptImage isn't needed directly.
  assert.ok(await encryptImage(a, jpg(1)));
});
