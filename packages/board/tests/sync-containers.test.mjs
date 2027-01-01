import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createContainer, createSync } from '../src/core.js';
import { memoryRecordStore } from './memory-record-store.mjs';

const until = async done => { for (let i = 0; i < 400 && !done(); i++) await delay(5); };

// A cloud with one workspace row, as in the other sync tests.
function workspaceCloud() {
  let row = null;
  const select = () => ({ eq: () => ({ maybeSingle: async () => ({ data: row && { revision: row.revision } }), eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) });
  const insert = values => ({ select: () => ({ maybeSingle: async () => { row = { ...values }; return { data: { revision: row.revision } }; } }) });
  const update = values => ({ eq: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => { row = { ...values }; return { data: { revision: row.revision } }; } }) }) }) });
  return { from: () => ({ select, insert, update }) };
}

async function engine(t, options = {}) {
  const data = new Map();
  const storage = { getItem: name => data.get(name) ?? null, setItem: (name, value) => data.set(name, value) };
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sync = createSync({
    storage, owner: 'test-owner', client: workspaceCloud(), readKey: async () => key, canApply: () => true, applyWorkspace() {},
    changed() {}, online: () => true, ...options,
  });
  t.after(() => sync.stop());
  return { sync, key };
}

test('the engine checks every attached container after the workspace, with the workspace key', async t => {
  const { sync, key } = await engine(t);
  const rounds = [];
  const container = id => ({ id, check: async context => { rounds.push([id, sync.status.mode, context.key === key, context.round]); } });
  sync.attach(container('a'));
  sync.attach(container('b'));
  await sync.start();
  await until(() => sync.status.mode === 'synced');
  rounds.length = 0;
  await sync.refresh();
  assert.deepEqual(rounds.map(([id, mode, hasKey]) => [id, mode, hasKey]), [['a', 'synced', true], ['b', 'synced', true]]);
  // Both containers of a round are given the same round, so they can share what they fetch for it.
  assert.equal(rounds[0][3], rounds[1][3]);
  const first = rounds[0][3];
  await sync.refresh();
  assert.notEqual(rounds.at(-1)[3], first);
  // A detached container is stopped and left out.
  let stopped = false;
  sync.attach({ id: 'c', check: async () => { rounds.push(['c']); }, stop() { stopped = true; } });
  sync.detach('c');
  rounds.length = 0;
  await sync.refresh();
  assert.equal(stopped, true);
  assert.deepEqual(rounds.map(([id]) => id), ['a', 'b']);
  assert.equal(sync.container('a').id, 'a');
  assert.equal(sync.container('c'), undefined);
});

test('a container that fails stops neither the workspace nor the other containers', async t => {
  const { sync } = await engine(t);
  let checked = 0;
  sync.attach({ id: 'broken', check: async () => { throw new Error('This list can’t be read.'); } });
  sync.attach({ id: 'fine', check: async () => { checked++; } });
  await sync.start();
  await until(() => checked > 0);
  await sync.refresh();
  assert.equal(sync.status.mode, 'synced');
  assert.ok(checked >= 2);
});

test('what waits in a container counts as a pending change, and stopping sync stops its containers', async t => {
  const { sync } = await engine(t);
  const container = { id: 'a', hasPendingChanges: false, stopped: false, async check() {}, stop() { this.stopped = true; } };
  sync.attach(container);
  await sync.start();
  await until(() => sync.status.mode === 'synced');
  assert.equal(sync.hasPendingChanges, false);
  container.hasPendingChanges = true;
  assert.equal(sync.hasPendingChanges, true);
  sync.stop();
  assert.equal(container.stopped, true);
});

test('containers wait for a connection, the workspace key and a session', async t => {
  let online = false, key = null, session = false, checks = 0;
  const real = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const { sync } = await engine(t, { online: () => online, readKey: async () => key, verifySession: async () => session });
  sync.attach({ id: 'a', check: async () => { checks++; } });
  await sync.start();
  await sync.refresh();
  assert.equal(checks, 0);
  online = true;
  await sync.refresh();
  assert.equal(checks, 0);
  session = true;
  await sync.refresh();
  // Without the key nothing in a container can be opened.
  assert.equal(checks, 0);
  key = real;
  await sync.refresh();
  await sync.refresh();
  assert.ok(checks >= 1);
});

// A cloud row for a container whose contents are a list of words. `save` follows the rules of the shared list's
// database function: it refuses a stale revision and a generation that doesn't rise.
function cloudRow(initial) {
  const cloud = {
    row: initial ? { revision: crypto.randomUUID(), generation: 1, content: initial } : null,
    saves: 0, dropResponse: false, fail: null,
    write(content, generation = cloud.row.generation + 1) { cloud.row = { revision: crypto.randomUUID(), generation, content }; },
    remote: {
      async head() {
        if (cloud.fail) throw cloud.fail;
        return cloud.row && { revision: cloud.row.revision };
      },
      async open(head) {
        if (cloud.row?.revision !== head.revision) return null;
        return { content: structuredClone(cloud.row.content), generation: cloud.row.generation };
      },
      async save({ expected, revision, generation, content }) {
        if (cloud.row.revision !== expected) return false;
        assert.ok(generation > cloud.row.generation);
        cloud.row = { revision, generation, content: structuredClone(content) };
        cloud.saves++;
        if (cloud.dropResponse) { cloud.dropResponse = false; throw new Error('The response was lost.'); }
        return true;
      },
    },
  };
  return cloud;
}

// Words added on either side are kept and words removed on either side go. 'clash' on both sides can't be combined.
function mergeWords(base, device, cloud) {
  if (device.includes('clash') && cloud.includes('clash!')) return { content: null };
  const before = new Set(base ?? []);
  const removed = new Set([...before].filter(word => !device.includes(word) || !cloud.includes(word)));
  const content = [...new Set([...cloud, ...device])].filter(word => !removed.has(word));
  return { content, combined: true };
}

function open(t, cloud, store = memoryRecordStore(), options = {}) {
  const events = { applied: [], uploaded: [], wakes: 0 };
  const container = createContainer({
    id: 'list', store, remote: cloud.remote, merge: mergeWords, online: () => true, wake: () => { events.wakes++; },
    applied: change => events.applied.push(change), uploaded: change => events.uploaded.push(change), ...options,
  });
  t.after(() => container.stop());
  return { container, events, store };
}

test('a container takes the cloud copy, uploads a change and acknowledges it', async t => {
  const cloud = cloudRow(['milk']);
  const { container, events, store } = open(t, cloud);
  await container.check();
  assert.deepEqual(container.content, ['milk']);
  assert.equal(container.status.mode, 'synced');
  assert.equal(container.syncedRevision, cloud.row.revision);
  assert.deepEqual(events.applied, [{ content: ['milk'], previous: null }]);

  const before = cloud.row.revision;
  container.save(['milk', 'eggs']);
  assert.equal(container.hasPendingChanges, true);
  assert.equal(container.syncedRevision, null);
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs']);
  assert.equal(cloud.row.generation, 2);
  assert.equal(container.hasPendingChanges, false);
  assert.equal(container.status.mode, 'synced');
  assert.deepEqual(events.uploaded, [{ revision: cloud.row.revision, previous: before, content: ['milk', 'eggs'] }]);
  // The record is in the store with its revision and generation, and no base once nothing is pending.
  await container.flush();
  const { record } = await store.get('list');
  assert.deepEqual(record, { content: ['milk', 'eggs'], revision: cloud.row.revision, generation: 2, sent: null, pending: null });
});

test('a container opened again carries on from its saved record', async t => {
  const cloud = cloudRow(['milk']);
  const first = open(t, cloud);
  await first.container.check();
  first.container.save(['milk', 'eggs']);
  await first.container.flush();
  first.container.stop();
  const second = open(t, cloud, first.store);
  await second.container.load();
  assert.deepEqual(second.container.content, ['milk', 'eggs']);
  assert.equal(second.container.hasPendingChanges, true);
  await second.container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs']);
});

test('an upload whose response was lost is acknowledged at the next check, not sent again', async t => {
  const cloud = cloudRow(['milk']);
  const { container } = open(t, cloud);
  await container.check();
  container.save(['milk', 'eggs']);
  cloud.dropResponse = true;
  await container.check();
  assert.equal(container.hasPendingChanges, true);
  assert.equal(cloud.saves, 1);
  // An edit made before the acknowledgement stays pending on top of the acknowledged upload.
  container.save(['milk', 'eggs', 'tea']);
  await container.check();
  assert.equal(cloud.saves, 1);
  assert.equal(container.hasPendingChanges, true);
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs', 'tea']);
  assert.equal(container.hasPendingChanges, false);
});

test('a change made while someone else saved is merged with theirs and uploaded', async t => {
  const cloud = cloudRow(['milk', 'eggs']);
  const { container, events } = open(t, cloud);
  await container.check();
  container.save(['milk', 'eggs', 'tea']);
  cloud.write(['milk', 'bread']);
  events.applied.length = 0;
  await container.check();
  assert.deepEqual(container.content, ['milk', 'bread', 'tea']);
  assert.deepEqual(events.applied, [{ content: ['milk', 'bread', 'tea'], previous: ['milk', 'eggs', 'tea'], notes: { combined: true } }]);
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'bread', 'tea']);
  assert.equal(container.hasPendingChanges, false);
});

test('a save that finds the cloud changed in between is not written, and is merged at the next check', async t => {
  const cloud = cloudRow(['milk']);
  const { container } = open(t, cloud);
  await container.check();
  container.save(['milk', 'tea']);
  // The cloud changes after this device has asked for its revision.
  const head = cloud.remote.head;
  cloud.remote.head = async () => {
    const current = await head();
    cloud.remote.head = head;
    cloud.write(['milk', 'bread']);
    return current;
  };
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'bread']);
  assert.equal(container.hasPendingChanges, true);
  await container.check();
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'bread', 'tea']);
});

test('a cloud copy older than one this device has seen is not merged and is saved over', async t => {
  const cloud = cloudRow(['milk']);
  const { container, events } = open(t, cloud);
  await container.check();
  container.save(['milk', 'eggs']);
  await container.check();
  assert.equal(container.generation, 2);
  // The server hands back an older row.
  cloud.write(['milk'], 1);
  events.applied.length = 0;
  await container.check();
  assert.deepEqual(container.content, ['milk', 'eggs']);
  assert.deepEqual(events.applied, []);
  assert.equal(container.hasPendingChanges, true);
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs']);
  assert.equal(cloud.row.generation, 3);
});

test('when the merge can’t combine the two, the cloud’s copy stands and this device’s is handed over', async t => {
  const cloud = cloudRow(['milk']);
  const { container, events } = open(t, cloud);
  await container.check();
  container.save(['milk', 'clash']);
  cloud.write(['milk', 'clash!']);
  events.applied.length = 0;
  await container.check();
  assert.deepEqual(container.content, ['milk', 'clash!']);
  assert.equal(container.hasPendingChanges, false);
  assert.deepEqual(events.applied, [{ content: ['milk', 'clash!'], previous: ['milk', 'clash'], notes: {}, lost: ['milk', 'clash'] }]);
});

test('a row that is gone leaves the record on the device and stops counting as pending', async t => {
  const cloud = cloudRow(['milk']);
  const { container, store } = open(t, cloud);
  await container.check();
  container.save(['milk', 'eggs']);
  cloud.row = null;
  await container.check();
  assert.equal(container.status.mode, 'gone');
  assert.equal(container.hasPendingChanges, false);
  assert.deepEqual(container.content, ['milk', 'eggs']);
  await container.flush();
  assert.equal((await store.get('list')).record.gone, true);
});

test('a refusal from the server is an error, and a connection that fails is waited out', async t => {
  const cloud = cloudRow(['milk']);
  const { container } = open(t, cloud);
  cloud.fail = new TypeError('fetch failed');
  await container.check();
  assert.equal(container.status.mode, 'waiting');
  cloud.fail = Object.assign(new Error('Not allowed'), { code: '42501' });
  await container.check();
  assert.equal(container.status.mode, 'error');
  assert.equal(container.status.error.code, '42501');
  cloud.fail = null;
  await container.check();
  assert.equal(container.status.mode, 'synced');
});

test('an upload can be held back, and goes once it is let through', async t => {
  const cloud = cloudRow(['milk']);
  let hold = true;
  const { container } = open(t, cloud, memoryRecordStore(), { canUpload: () => !hold });
  await container.check();
  container.save(['milk', 'eggs']);
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk']);
  assert.equal(container.hasPendingChanges, true);
  hold = false;
  await container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs']);
});

test('two tabs hand a container’s record to each other', async t => {
  const cloud = cloudRow(['milk']);
  const store = memoryRecordStore();
  const a = open(t, cloud, store), b = open(t, cloud, store);
  await a.container.check();
  await a.container.flush();
  await b.container.load();
  assert.deepEqual(b.container.content, ['milk']);

  // Tab A saves; tab B hears of it and takes the record up, pending change and all.
  a.container.save(['milk', 'eggs']);
  await a.container.flush();
  b.events.applied.length = 0;
  store.announce('list');
  await b.container.flush();
  assert.deepEqual(b.container.content, ['milk', 'eggs']);
  assert.equal(b.container.hasPendingChanges, true);
  assert.deepEqual(b.events.applied, [{ content: ['milk', 'eggs'], previous: ['milk'] }]);

  // Either tab uploads it, and the other takes up the acknowledged record.
  await b.container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs']);
  await b.container.flush();
  store.announce('list');
  await a.container.flush();
  assert.equal(a.container.hasPendingChanges, false);
  assert.equal(a.container.syncedRevision, cloud.row.revision);
});

test('edits made in two tabs before either heard of the other are combined', async t => {
  const cloud = cloudRow(['milk']);
  const store = memoryRecordStore();
  const a = open(t, cloud, store), b = open(t, cloud, store);
  await a.container.check();
  await a.container.flush();
  await b.container.load();
  a.container.save(['milk', 'eggs']);
  b.container.save(['milk', 'tea']);
  await a.container.flush();
  await b.container.flush();
  // Tab B's save found tab A's in the store and combined the two.
  assert.deepEqual(b.container.content, ['milk', 'eggs', 'tea']);
  store.announce('list');
  await a.container.flush();
  assert.deepEqual(a.container.content, ['milk', 'eggs', 'tea']);
  await a.container.check();
  assert.deepEqual(cloud.row.content, ['milk', 'eggs', 'tea']);
});

test('the memory record store saves a record only over the stamp it was read with', async () => {
  const store = memoryRecordStore();
  assert.equal(await store.get('a'), null);
  const first = await store.put('a', { content: [1] }, null);
  assert.equal(typeof first, 'string');
  assert.deepEqual(await store.get('a'), { record: { content: [1] }, stamp: first });
  // A save that started from nothing, or from an older stamp, is refused and changes nothing.
  assert.equal(await store.put('a', { content: [2] }, null), false);
  const second = await store.put('a', { content: [2] }, first);
  assert.notEqual(second, first);
  assert.equal(await store.put('a', { content: [3] }, first), false);
  assert.deepEqual((await store.get('a')).record, { content: [2] });
  await store.put('b/c', { content: [] }, null);
  assert.deepEqual((await store.ids()).sort(), ['a', 'b/c']);
  await store.remove('a');
  assert.equal(await store.get('a'), null);
  assert.deepEqual(await store.ids(), ['b/c']);
});

test('a record read from the store is brought up to date before it is used', async t => {
  const store = memoryRecordStore();
  await store.put('list', { content: 'old', revision: null, pending: null, sent: null }, null);
  const container = createContainer({
    id: 'list', store, remote: { head: async () => null, open: async () => null, save: async () => null }, merge: (base, mine) => ({ content: mine }),
    online: () => false, upgrade: record => ({ ...record, content: `${record.content}, upgraded` }),
  });
  t.after(() => container.stop());
  await container.load();
  assert.equal(container.content, 'old, upgraded');
});

test('overlapping check() calls are serialized and coalesce into one follow-up round', async t => {
  const cloud = cloudRow(['milk']);
  let active = 0;
  let maxActive = 0;
  let headCalls = 0;
  let releaseFirst;
  const firstEntered = new Promise(resolve => { releaseFirst = resolve; });
  let finishFirst;
  const firstHold = new Promise(resolve => { finishFirst = resolve; });
  const originalHead = cloud.remote.head;
  cloud.remote.head = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    headCalls += 1;
    const call = headCalls;
    try {
      if (call === 1) {
        releaseFirst();
        await firstHold;
      }
      return await originalHead();
    } finally {
      active -= 1;
    }
  };
  const { container } = open(t, cloud);
  const c1 = container.check();
  await firstEntered;
  const c2 = container.check();
  const c3 = container.check();
  assert.equal(headCalls, 1, 'second and third callers wait while the first round is active');
  finishFirst();
  await Promise.all([c1, c2, c3]);
  assert.equal(maxActive, 1, 'remote.head never runs concurrently');
  assert.equal(headCalls, 2, 'concurrent callers coalesce into one follow-up round');
});

test('save() called before load() resolves preserves stored revision, generation, and stamp', async t => {
  const store = memoryRecordStore();
  await store.put('list', { content: ['milk'], revision: 'rev-1', generation: 4, pending: null, sent: null }, null);
  let releaseGet;
  const getHold = new Promise(resolve => { releaseGet = resolve; });
  const originalGet = store.get.bind(store);
  store.get = async id => {
    await getHold;
    return originalGet(id);
  };
  const container = createContainer({
    id: 'list', store,
    remote: { head: async () => null, open: async () => null, save: async () => false },
    merge: (base, mine, theirs) => ({ content: [...new Set([...theirs, ...mine])] }),
    online: () => false,
  });
  t.after(() => container.stop());
  const loading = container.load();
  container.save(['milk', 'eggs']);
  releaseGet();
  await loading;
  assert.equal(await container.flush(), true);
  const stored = await originalGet('list');
  assert.equal(stored.record.revision, 'rev-1');
  assert.equal(stored.record.generation, 4);
  assert.deepEqual(stored.record.content, ['milk', 'eggs']);
  assert.ok(stored.record.pending);
  assert.deepEqual(stored.record.base, { revision: 'rev-1', content: ['milk'] });
});

test('createContainer calls wake() when remote.open() returns null during sent-ack or missing-base recovery', async t => {
  for (const initialRecord of [
    { content: ['milk', 'eggs'], revision: 'rev-1', generation: 1, pending: 'rev-2', sent: 'rev-2', base: { revision: 'rev-1', content: ['milk'] } },
    { content: ['milk', 'eggs'], revision: 'rev-1', generation: 1, pending: 'rev-2', sent: null },
  ]) {
    const store = memoryRecordStore();
    await store.put('list', initialRecord, null);
    let wakes = 0;
    const targetRev = initialRecord.sent ?? initialRecord.revision;
    const container = createContainer({
      id: 'list',
      store,
      remote: {
        head: async () => ({ revision: targetRev }),
        open: async () => null,
        save: async () => false,
      },
      merge: (base, mine, theirs) => ({ content: [...new Set([...theirs, ...mine])] }),
      online: () => true,
      wake: () => { wakes += 1; },
    });
    t.after(() => container.stop());
    await container.check();
    assert.equal(wakes, 1, `expected wake() when open() returns null for sent=${initialRecord.sent}`);
  }
});
