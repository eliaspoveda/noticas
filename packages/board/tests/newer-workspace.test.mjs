// What this version does with data a newer version of Noticas saved: it says so, and leaves the data alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { exampleWorkspace } from './fixtures.mjs';
import { transition, WORKSPACE_VERSION } from '../../core/src/model.js';
import { load, normalizeWorkspace, parseBackup } from '../../core/src/storage.js';
import { createSync } from '../../core/src/sync.js';
import { NewerWorkspaceError, serializeBackup } from '../../core/src/workspace-backup.js';
import { decryptWorkspaceSnapshot, encryptWorkspace, newWorkspaceKey } from '../../core/src/workspace-crypto.js';

const owner = 'newer-workspace-test-owner';
const storageKey = `noticas.account.${owner}.sync.v1`;
const add = (workspace, id) => transition(workspace, { type: 'task.add', listId: 'today', id, title: id });
const taskIds = workspace => workspace.categories[0].lists[0].tasks.map(({ id }) => id);
const base64url = bytes => Buffer.from(bytes).toString('base64url');

// A snapshot as a later Noticas would save it: the same envelope, holding a backup of a later version, or, with
// `version` 1, a workspace of this version's format that only a later Noticas accepts.
async function newerRow(key, workspace, generation, version = 2) {
  const revision = crypto.randomUUID();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const backup = { ...JSON.parse(serializeBackup(workspace)), version };
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`noticas.v2:${owner}:${revision}:${generation}`),
  }, key, new TextEncoder().encode(JSON.stringify(backup)));
  return { revision, ciphertext: `v2.${generation}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}` };
}

test('a workspace, a backup and a snapshot from a newer version are each recognised as such', async () => {
  const workspace = exampleWorkspace();
  assert.throws(() => normalizeWorkspace({ ...workspace, version: WORKSPACE_VERSION + 1 }), NewerWorkspaceError);
  // An older or malformed version number is plain invalid data, not a reason to update.
  for (const version of [0, 1.5, '2', undefined]) {
    assert.throws(() => normalizeWorkspace({ ...workspace, version }), error => !(error instanceof NewerWorkspaceError));
  }
  const backup = JSON.parse(serializeBackup(workspace));
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 2 })), NewerWorkspaceError);
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, workspace: { ...backup.workspace, version: WORKSPACE_VERSION + 2 } })), NewerWorkspaceError);

  const key = await newWorkspaceKey();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(key, owner, revision, workspace, 4);
  // A later envelope is recognised without the key being tried on it.
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, { revision, ciphertext: ciphertext.replace(/^v2\./, 'v3.') }), NewerWorkspaceError);
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, await newerRow(key, workspace, 5)), NewerWorkspaceError);
  // The wrong key is still the wrong key.
  await assert.rejects(decryptWorkspaceSnapshot(await newWorkspaceKey(), owner, { revision, ciphertext }), error => !(error instanceof NewerWorkspaceError));
  // A snapshot the key opens but this version's checks refuse, as when a later Noticas raised a limit, is newer too.
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, await newerRow(key, longTitle(), 6, 1)), NewerWorkspaceError);
});

// A workspace with a title longer than this version allows, standing for one a later Noticas allows.
function longTitle() {
  const workspace = exampleWorkspace();
  workspace.categories[0].lists[0].tasks[0].title = 'x'.repeat(100_000);
  return workspace;
}

test('a device without an account leaves newer saved data untouched and asks for an update', () => {
  const raw = JSON.stringify({ ...exampleWorkspace(), version: WORKSPACE_VERSION + 1 });
  const storage = { getItem: () => raw, setItem() { assert.fail('The newer data must not be replaced.'); } };
  const loaded = load(storage);
  assert.equal(loaded.readOnly, true);
  assert.equal(loaded.raw, raw);
  assert.match(loaded.error, /newer version of Noticas\. Update Noticas/);
  assert.deepEqual(loaded.state.categories, []);
});

async function setup(t) {
  const key = await newWorkspaceKey();
  const cloud = { row: null };
  cloud.write = async (workspace, generation) => {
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
          if (filters.has('revision') && filters.get('revision') !== cloud.row?.revision) return { data: null };
          if (type === 'write') cloud.row = values;
          return { data: cloud.row };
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
  const record = () => JSON.parse(storage.getItem(storageKey));
  async function open(saved) {
    if (saved) storage.setItem(storageKey, JSON.stringify(saved));
    const sync = createSync({ owner, storage, client, applyWorkspace() {}, canApply: () => true, changed() {} });
    t.after(() => sync.stop());
    await sync.start();
    return sync;
  }
  async function waitFor(sync, mode) {
    sync.wake();
    for (let i = 0; i < 200 && sync.status.mode !== mode; i++) await delay(5);
    assert.equal(sync.status.mode, mode, sync.status.detail);
  }
  return { key, cloud, storage, open, waitFor, record };
}

test('a device meeting a newer cloud workspace asks for an update, keeps its own edits and uploads nothing', async t => {
  const { key, cloud, open, waitFor, record } = await setup(t);
  const first = await cloud.write(exampleWorkspace(), 1);
  const device = await open({ workspace: exampleWorkspace(), revision: first.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');

  // Another device, already updated, saves the workspace in a later format.
  const newer = cloud.row = await newerRow(key, add(exampleWorkspace(), 'from-newer'), 2);
  await waitFor(device, 'update');
  assert.match(device.status.detail, /newer version of Noticas\. Update Noticas on this device/);
  // It is not a password problem, and this device's copy is as it was.
  assert.equal(device.readOnly, false);
  assert.equal(record().revision, first.revision);
  assert.deepEqual(taskIds(device.workspace), ['draft', 'review']);

  // Work goes on here and is saved here, without replacing what the newer version saved.
  assert.equal(device.saveWorkspace(add(device.workspace, 'made-here')), true);
  assert.equal(device.status.mode, 'update');
  await delay(900);
  assert.equal(device.status.mode, 'update');
  assert.deepEqual(cloud.row, newer);
  assert.deepEqual(taskIds(record().workspace), ['made-here', 'draft', 'review']);
  assert.ok(record().pending);
});

test('a cloud workspace in this format that only a later Noticas accepts asks for an update, not a sign-in', async t => {
  const { key, cloud, open, waitFor, record } = await setup(t);
  const first = await cloud.write(exampleWorkspace(), 1);
  const device = await open({ workspace: exampleWorkspace(), revision: first.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');

  const newer = cloud.row = await newerRow(key, longTitle(), 2, 1);
  await waitFor(device, 'update');
  assert.match(device.status.detail, /Update Noticas on this device/);
  device.saveWorkspace(add(device.workspace, 'made-here'));
  await delay(900);
  assert.equal(device.status.mode, 'update');
  assert.deepEqual(cloud.row, newer);
  assert.deepEqual(taskIds(record().workspace), ['made-here', 'draft', 'review']);
});

test('once the cloud workspace can be read again, the edits made meanwhile are merged with it', async t => {
  const { key, cloud, open, waitFor, record } = await setup(t);
  const first = await cloud.write(exampleWorkspace(), 1);
  const device = await open({ workspace: exampleWorkspace(), revision: first.revision, generation: 1, pending: null, sent: null });
  await waitFor(device, 'synced');
  cloud.row = await newerRow(key, add(exampleWorkspace(), 'from-newer'), 2);
  await waitFor(device, 'update');
  device.saveWorkspace(add(device.workspace, 'made-here'));

  // Stands for this device after its update: the same snapshot, now in a format it reads.
  await cloud.write(add(exampleWorkspace(), 'from-newer'), 3);
  await waitFor(device, 'synced');
  assert.deepEqual(new Set(taskIds(record().workspace)), new Set(['made-here', 'from-newer', 'draft', 'review']));
  assert.deepEqual(new Set(taskIds((await decryptWorkspaceSnapshot(key, owner, cloud.row)).workspace)), new Set(['made-here', 'from-newer', 'draft', 'review']));
});

test('a device whose own saved copy is newer than its Noticas opens nothing and changes nothing', async t => {
  const { storage, open } = await setup(t);
  const saved = JSON.stringify({ workspace: { ...exampleWorkspace(), version: WORKSPACE_VERSION + 1 }, revision: crypto.randomUUID(), generation: 3, pending: null, sent: null });
  storage.setItem(storageKey, saved);
  const device = await open();
  assert.equal(device.status.mode, 'update');
  assert.equal(device.readOnly, true);
  assert.match(device.error, /newer version of Noticas\. Update Noticas on this device/);
  assert.equal(device.saveWorkspace(exampleWorkspace()), false);
  await delay(50);
  assert.equal(storage.getItem(storageKey), saved);
  assert.equal(device.status.mode, 'update');
});
