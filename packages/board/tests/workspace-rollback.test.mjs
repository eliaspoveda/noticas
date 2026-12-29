import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { exampleWorkspace } from './fixtures.mjs';
import { transition } from '../../core/src/model.js';
import { createSync } from '../../core/src/sync.js';
import { parseBackup } from '../../core/src/storage.js';
import {
  decryptWorkspaceSnapshot, encryptWorkspace, MAX_WORKSPACE_GENERATION, newWorkspaceKey,
} from '../../core/src/workspace-crypto.js';

const decryptWorkspace = async (key, owner, row) => (await decryptWorkspaceSnapshot(key, owner, row)).workspace;

const owner = 'rollback-test-owner';
const add = (workspace, id) => transition(workspace, { type: 'task.add', listId: 'today', id, title: id });
const taskIds = workspace => new Set(workspace.categories[0].lists[0].tasks.map(({ id }) => id));
const generationOf = ({ ciphertext }) => Number(ciphertext.split('.')[1]);

test('the generation is authenticated, and other envelopes are refused', async () => {
  const key = await newWorkspaceKey();
  const revision = crypto.randomUUID();
  const workspace = exampleWorkspace();
  const ciphertext = await encryptWorkspace(key, owner, revision, workspace, 7);
  assert.match(ciphertext, /^v2\.7\./);
  assert.deepEqual(await decryptWorkspaceSnapshot(key, owner, { revision, ciphertext }), { workspace, generation: 7 });
  for (const generation of ['8', '6', '07', '0']) {
    await assert.rejects(decryptWorkspace(key, owner, { revision, ciphertext: ciphertext.replace('v2.7.', `v2.${generation}.`) }));
  }
  await assert.rejects(decryptWorkspace(key, owner, { revision, ciphertext: ciphertext.replace('v2.7.', 'v1.') }));
  for (const generation of [0, -1, 1.5, MAX_WORKSPACE_GENERATION + 1]) {
    await assert.rejects(encryptWorkspace(key, owner, revision, workspace, generation));
  }
});

async function setup(t, { intercept } = {}) {
  const key = await newWorkspaceKey();
  const cloud = { row: null };
  cloud.write = async (workspace, generation = (cloud.row ? generationOf(cloud.row) : 0) + 1) => {
    const revision = crypto.randomUUID();
    cloud.row = { revision, ciphertext: await encryptWorkspace(key, owner, revision, workspace, generation) };
    return cloud.row;
  };
  const client = { from: () => {
    const query = (type, values) => {
      const filters = new Map();
      return {
        eq(field, value) { filters.set(field, value); return this; },
        select() { return this; },
        async maybeSingle() {
          const miss = filters.has('revision') && filters.get('revision') !== cloud.row?.revision;
          const result = !miss && type === 'write'
            ? (cloud.row = values)
            : miss ? null : cloud.row;
          if (intercept) await intercept(type, values, filters);
          return { data: result };
        },
      };
    };
    return { select: () => query('read'), update: values => query('write', values) };
  } };

  const globals = new Map(['navigator', 'indexedDB'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
    const result = {
      close() {},
      transaction() {
        const transaction = { objectStore: () => ({ get: () => ({ result: key }) }) };
        queueMicrotask(() => transaction.oncomplete());
        return transaction;
      },
    };
    const request = { result };
    queueMicrotask(() => request.onsuccess());
    return request;
  } } });
  t.after(() => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  const storage = Object.create({
    getItem(name) { return this[name] ?? null; },
    setItem(name, value) { this[name] = value; },
  });
  const storageKey = `noticas.account.${owner}.sync.v1`;
  const record = () => JSON.parse(storage.getItem(storageKey));
  async function open(saved, options = {}) {
    if (saved) storage.setItem(storageKey, JSON.stringify(saved));
    const sync = createSync({ owner, storage, client, applyWorkspace() {}, canApply: () => true, changed() {}, ...options });
    t.after(() => sync.stop());
    await sync.start();
    return sync;
  }
  async function waitFor(sync, mode) {
    sync.wake();
    for (let i = 0; i < 200 && sync.status.mode !== mode; i++) await delay(5);
    assert.equal(sync.status.mode, mode, sync.status.detail);
  }
  // Waits until the device has synced the current cloud snapshot, not just any earlier one.
  async function waitForCloud(sync) {
    sync.wake();
    for (let i = 0; i < 200 && (sync.status.mode !== 'synced' || record()?.revision !== cloud.row.revision || record()?.pending); i++) await delay(5);
    assert.equal(sync.status.mode, 'synced', sync.status.detail);
    assert.equal(record().revision, cloud.row.revision);
  }
  return { key, cloud, open, waitFor, waitForCloud, record, storage, storageKey };
}

test('a device keeps its newer copy when the cloud is restored to an older snapshot', async t => {
  const { key, cloud, open, waitFor, waitForCloud, record } = await setup(t);
  const start = await cloud.write(exampleWorkspace());
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');

  assert.ok(device.saveWorkspace(add(device.workspace, 'monday')));
  await waitForCloud(device);
  const backup = cloud.row;
  assert.equal(generationOf(backup), 2);
  assert.ok(device.saveWorkspace(add(device.workspace, 'tuesday')));
  await waitForCloud(device);
  assert.equal(record().generation, 3);
  const newest = device.workspace;

  // The server is restored to Monday's backup.
  cloud.row = backup;
  await waitFor(device, 'conflict');
  assert.equal(device.conflict.older, true);
  assert.equal(device.conflict.issues, undefined);
  assert.deepEqual(device.workspace, newest);
  assert.equal(record().revision !== backup.revision, true);

  // Editing during the review neither merges with nor applies the old copy.
  assert.ok(device.saveWorkspace(add(newest, 'wednesday')));
  assert.equal(device.status.mode, 'conflict');
  assert.equal(device.conflict.older, true);
  assert.ok(taskIds(device.workspace).has('tuesday'));

  assert.ok(device.resolve('device', device.conflict));
  await waitForCloud(device);
  assert.equal(generationOf(cloud.row), 4);
  assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
  assert.deepEqual(taskIds(device.workspace), new Set(['draft', 'review', 'monday', 'tuesday', 'wednesday']));
  const [copy] = device.recoveries();
  assert.equal(copy.side, 'cloud');
});

test('choosing the older cloud copy replaces the device copy and lowers its generation', async t => {
  const { cloud, open, waitFor, waitForCloud, record } = await setup(t);
  const start = await cloud.write(exampleWorkspace(), 4);
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 4, pending: null, sent: null });
  await waitFor(device, 'synced');
  const older = await cloud.write(add(exampleWorkspace(), 'restored'), 2);
  await waitFor(device, 'conflict');
  assert.ok(device.resolve('cloud', device.conflict));
  await waitForCloud(device);
  assert.deepEqual(record().revision, older.revision);
  assert.equal(record().generation, 2);
  assert.ok(taskIds(device.workspace).has('restored'));
  assert.equal(device.recoveries()[0].side, 'device');
});

test('newer snapshots from other devices still sync and merge as before', async t => {
  const { key, cloud, open, waitFor, waitForCloud, record } = await setup(t);
  const start = await cloud.write(exampleWorkspace());
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');
  await cloud.write(add(exampleWorkspace(), 'laptop'));
  await waitForCloud(device);
  assert.ok(taskIds(device.workspace).has('laptop'));
  assert.equal(record().generation, 2);

  assert.ok(device.saveWorkspace(add(device.workspace, 'phone')));
  await cloud.write(add(add(exampleWorkspace(), 'laptop'), 'tablet'));
  await waitForCloud(device);
  assert.deepEqual(taskIds(device.workspace), new Set(['draft', 'review', 'laptop', 'tablet', 'phone']));
  assert.equal(generationOf(cloud.row), 4);
  assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
});

test('sync reports each upload this device made, and the revision it matches', async t => {
  const { cloud, open, waitFor, waitForCloud } = await setup(t);
  const first = await cloud.write(exampleWorkspace());
  const uploads = [];
  const device = await open({ workspace: exampleWorkspace(), revision: first.revision, pending: null, sent: null },
    { uploaded: change => uploads.push(change) });
  await waitFor(device, 'synced');
  assert.equal(device.syncedRevision, first.revision);
  assert.deepEqual(uploads, [], 'pulling the cloud copy is not an upload');

  assert.ok(device.saveWorkspace(add(device.workspace, 'monday')));
  assert.equal(device.syncedRevision, null, 'a device with changes to upload matches no cloud revision');
  await waitForCloud(device);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].revision, cloud.row.revision);
  assert.equal(uploads[0].previous, first.revision);
  assert.ok(taskIds(uploads[0].workspace).has('monday'));
  assert.equal(device.syncedRevision, cloud.row.revision);

  // Another device's upload is pulled, not reported.
  await cloud.write(add(device.workspace, 'elsewhere'));
  await waitForCloud(device);
  assert.equal(uploads.length, 1);
  assert.equal(device.syncedRevision, cloud.row.revision);
});

// The record a device is left with when it sent an upload and never heard back.
const interrupted = (start, workspace, edited = workspace) => {
  const sent = crypto.randomUUID();
  return {
    workspace: edited, revision: start.revision, generation: 1, sent, pending: edited === workspace ? sent : crypto.randomUUID(),
    base: { revision: start.revision, workspace: exampleWorkspace() },
  };
};

test('an upload that was interrupted merges with what another device saved since, without asking', async t => {
  await t.test('when the upload arrived and the other device saved on top of it', async t => {
    const { key, cloud, open, waitForCloud } = await setup(t);
    const start = await cloud.write(exampleWorkspace());
    const sent = add(exampleWorkspace(), 'phone');
    await cloud.write(sent);
    await cloud.write(add(sent, 'laptop'));
    const device = await open(interrupted(start, sent));
    await waitForCloud(device);
    assert.equal(device.conflict, null);
    assert.deepEqual(taskIds(device.workspace), new Set(['draft', 'review', 'phone', 'laptop']));
    assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
  });

  await t.test('when the upload never arrived', async t => {
    const { key, cloud, open, waitForCloud } = await setup(t);
    const start = await cloud.write(exampleWorkspace());
    await cloud.write(add(exampleWorkspace(), 'laptop'));
    const device = await open(interrupted(start, add(exampleWorkspace(), 'phone')));
    await waitForCloud(device);
    assert.equal(device.conflict, null);
    assert.deepEqual(taskIds(device.workspace), new Set(['draft', 'review', 'phone', 'laptop']));
    assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
  });

  await t.test('when the device was edited again after the upload was sent', async t => {
    const { key, cloud, open, waitForCloud } = await setup(t);
    const start = await cloud.write(exampleWorkspace());
    const sent = add(exampleWorkspace(), 'phone');
    await cloud.write(sent);
    await cloud.write(add(sent, 'laptop'));
    const device = await open(interrupted(start, sent, add(sent, 'evening')));
    await waitForCloud(device);
    assert.equal(device.conflict, null);
    assert.deepEqual(taskIds(device.workspace), new Set(['draft', 'review', 'phone', 'laptop', 'evening']));
    assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
  });

  await t.test('and still asks about a field both devices changed', async t => {
    const { cloud, open, waitFor } = await setup(t);
    const start = await cloud.write(exampleWorkspace());
    const rename = (workspace, title) => transition(workspace, { type: 'task.edit', listId: 'today', taskId: 'draft', title, details: '' });
    await cloud.write(rename(exampleWorkspace(), 'Laptop title'));
    const device = await open(interrupted(start, rename(exampleWorkspace(), 'Phone title')));
    await waitFor(device, 'conflict');
    assert.deepEqual(device.conflict.issues.map(issue => issue.field), ['Title']);
  });
});

test('keeping this device’s copy uploads it as newer than the cloud copy it replaces', async t => {
  const { key, cloud, open, waitFor, waitForCloud, record } = await setup(t);
  const start = await cloud.write(exampleWorkspace());
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');
  const rename = (workspace, title) => transition(workspace, { type: 'task.edit', listId: 'today', taskId: 'draft', title, details: '' });
  // Other devices save twice while this one holds a change to the same title.
  assert.ok(device.saveWorkspace(rename(device.workspace, 'Phone title')));
  await cloud.write(rename(exampleWorkspace(), 'Laptop title'));
  await cloud.write(rename(exampleWorkspace(), 'Tablet title'));
  await waitFor(device, 'conflict');
  assert.equal(device.conflict.older, false);
  assert.ok(device.resolve('device', device.conflict));
  await waitForCloud(device);
  // Anything lower would look, to the devices that saw generation 3, like a server restored from a backup.
  assert.equal(generationOf(cloud.row), 4);
  assert.equal(record().generation, 4);
  assert.deepEqual(await decryptWorkspace(key, owner, cloud.row), device.workspace);
});

test('each time the cloud copy is chosen, the device copy it replaces is kept as a recovery copy', async t => {
  const { cloud, open, waitFor, waitForCloud } = await setup(t);
  const start = await cloud.write(exampleWorkspace(), 4);
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 4, pending: null, sent: null });
  await waitFor(device, 'synced');
  // Twice the cloud goes back to an older copy while this device has nothing waiting to upload.
  await cloud.write(add(exampleWorkspace(), 'first'), 3);
  await waitFor(device, 'conflict');
  assert.ok(device.resolve('cloud', device.conflict));
  await waitForCloud(device);
  await cloud.write(add(exampleWorkspace(), 'second'), 2);
  await waitFor(device, 'conflict');
  assert.ok(device.resolve('cloud', device.conflict));
  await waitForCloud(device);
  const copies = device.recoveries().map(copy => taskIds(parseBackup(copy.backup)));
  assert.equal(copies.length, 2);
  assert.ok(copies.some(ids => ids.has('first')), 'the copy replaced the second time is kept too');
  assert.ok(copies.some(ids => !ids.has('first') && !ids.has('second')));
});

test('recovery copies are capped at 10 (evicting oldest), spare shared-list copies, and fail closed on quota errors', async t => {
  const { cloud, open, waitFor, waitForCloud, storage } = await setup(t);
  storage.removeItem = function (name) { delete this[name]; };
  const start = await cloud.write(exampleWorkspace(), 20);
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 20, pending: null, sent: null });
  await waitFor(device, 'synced');
  assert.ok(device.keepListRecovery('shared-1', 'Shared list', exampleWorkspace(), 'shared-1'));
  for (let i = 1; i <= 12; i++) {
    const gen = 20 - i;
    await cloud.write(add(exampleWorkspace(), `rev-${i}`), gen);
    await waitFor(device, 'conflict');
    assert.ok(device.resolve('cloud', device.conflict));
    await waitForCloud(device);
  }
  const saved = device.recoveries();
  assert.equal(saved.filter(copy => copy.side !== 'list').length, 10);
  assert.ok(saved.some(copy => copy.side === 'list' && copy.sharedId === 'shared-1'));

  const beforeQuotaCount = device.recoveries().length;
  const existingKeys = new Set(Object.keys(storage));
  const originalSetItem = storage.setItem.bind(storage);
  storage.setItem = (name, value) => {
    if (name.includes('.recovery.') && !existingKeys.has(name)) {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    }
    originalSetItem(name, value);
  };
  await cloud.write(add(exampleWorkspace(), 'rev-13'), 7);
  await waitFor(device, 'conflict');
  assert.throws(() => device.resolve('cloud', device.conflict), /no space for the recovery copy/i);
  assert.ok(device.conflict, 'conflict stays open when recovery copy could not be saved');
  assert.equal(device.recoveries().length, beforeQuotaCount, 'evicted recovery copy is restored on quota failure');
  assert.equal(device.status.mode, 'conflict');
});

test('recovery copies record why they were saved and expire automatically after 30 days', async t => {
  const { cloud, open, waitFor, waitForCloud, storage } = await setup(t);
  storage.removeItem = function (name) { delete this[name]; };
  const start = await cloud.write(exampleWorkspace(), 4);
  const device = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 4, pending: null, sent: null });
  await waitFor(device, 'synced');

  await cloud.write(add(exampleWorkspace(), 'older-cloud'), 3);
  await waitFor(device, 'conflict');
  assert.ok(device.resolve('cloud', device.conflict));
  await waitForCloud(device);

  const copies = device.recoveries();
  assert.equal(copies.length, 1);
  assert.equal(copies[0].reason, 'conflict-cloud');

  // Age the stored copy past 30 days and confirm it is pruned automatically.
  const key = copies[0].id;
  const aged = JSON.parse(storage.getItem(key));
  aged.savedAt = Date.now() - (30 * 24 * 60 * 60 * 1000 + 1000);
  storage.setItem(key, JSON.stringify(aged));
  assert.equal(device.recoveries().length, 0);
  assert.equal(storage.getItem(key), null);
});

test('adopt() invalidates in-flight upload() so stale responses cannot regress revision, generation, or record.base', async t => {
  let holdWrite = null;
  let resumeWrite = null;
  const { cloud, open, waitFor, record, storage, storageKey } = await setup(t, {
    async intercept(type) {
      if (type === 'write' && holdWrite) {
        await holdWrite;
      }
    },
  });
  const start = await cloud.write(exampleWorkspace(), 1);
  const tab1 = await open({ workspace: exampleWorkspace(), revision: start.revision, generation: 1, pending: null, sent: null });
  await waitFor(tab1, 'synced');

  // Hold Tab 1's upload() write response on the wire after the server commits it.
  holdWrite = new Promise(resolve => { resumeWrite = resolve; });
  const tab1Work = add(tab1.workspace, 'tab1-stale');
  assert.ok(tab1.saveWorkspace(tab1Work));
  tab1.wake();
  for (let i = 0; i < 100 && !record().sent; i++) await delay(5);
  assert.ok(record().sent, 'Tab 1 upload has sent and is awaiting server response');

  // Meanwhile Tab 2 saves a newer local change (with generation 5 and its own pending ID) to shared storage, and Tab 1 adopts it!
  const tab2Work = add(exampleWorkspace(), 'tab2-newer');
  const tab2Pending = crypto.randomUUID();
  storage.setItem(storageKey, JSON.stringify({
    workspace: tab2Work,
    revision: start.revision,
    generation: 5,
    pending: tab2Pending,
    sent: null,
    base: { revision: start.revision, workspace: exampleWorkspace() },
  }));
  assert.equal(tab1.adopt(), true);
  assert.equal(record().generation, 5);
  assert.equal(record().pending, tab2Pending);

  // Release Tab 1's stale suspended upload response!
  const sentRevision = cloud.row.revision;
  assert.notEqual(sentRevision, start.revision);
  resumeWrite();
  await delay(30);

  // Tab 1's adopted revision, generation, and record.base MUST NOT be regressed or overwritten by the pre-adopt upload.
  assert.notEqual(record().revision, sentRevision, 'stale pre-adopt upload must not call acknowledge()');
  assert.equal(record().generation, 5);
  assert.deepEqual(record().base, { revision: start.revision, workspace: exampleWorkspace() });
  assert.ok(taskIds(tab1.workspace).has('tab2-newer'));
});

test('adopt() invalidates in-flight openCloud() so stale cloud snapshots cannot raise bogus conflicts', async t => {
  let holdSnapshot = null;
  let resumeSnapshot = null;
  let captureReads = false;
  const { cloud, open, waitFor, record, storage, storageKey } = await setup(t, {
    async intercept(type, _values, filters) {
      if (type === 'read' && captureReads && filters.has('revision') && holdSnapshot) {
        await holdSnapshot;
      }
    },
  });
  const gen1 = await cloud.write(exampleWorkspace(), 1);
  const tab1 = await open({ workspace: exampleWorkspace(), revision: gen1.revision, generation: 1, pending: null, sent: null });
  await waitFor(tab1, 'synced');

  // Cloud moves to gen 2; Tab 1 begins openCloud(gen2) and suspends on fetching the ciphertext.
  const gen2Work = add(exampleWorkspace(), 'from-gen2');
  await cloud.write(gen2Work, 2);
  holdSnapshot = new Promise(resolve => { resumeSnapshot = resolve; });
  captureReads = true;
  tab1.wake();
  await delay(20);

  // While Tab 1 is mid-openCloud(gen2), Tab 2 already pulled/uploaded gen 5 and Tab 1 adopts gen 5!
  const gen5Work = add(gen2Work, 'from-gen5');
  const gen5 = await cloud.write(gen5Work, 5);
  storage.setItem(storageKey, JSON.stringify({
    workspace: gen5Work,
    revision: gen5.revision,
    generation: 5,
    pending: null,
    sent: null,
  }));
  assert.equal(tab1.adopt(), true);
  captureReads = false;
  resumeSnapshot();
  await delay(30);

  assert.equal(tab1.conflict, null, 'stale pre-adopt openCloud() response must not trigger older-generation conflict');
  assert.equal(record().revision, gen5.revision);
  assert.equal(record().generation, 5);
});
