// The first sync of a device: the starter workspace it begins with, and what happens when the cloud already holds a
// workspace by the time this device's own first upload would go.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { initialState, transition, validateState } from '../../core/src/model.js';
import { createSync } from '../../core/src/sync.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { decryptWorkspaceSnapshot, encryptWorkspace, newWorkspaceKey } from '../../core/src/workspace-crypto.js';
import { sampleBoard, starterLessons, withoutLessons } from './fixtures.mjs';

const owner = 'c0ffee00-1111-4222-8333-444455556666';
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const ids = workspace => workspace.categories.flatMap(category => [category.id, ...category.lists.map(list => list.id)]);
// What the person wrote, leaving out the tasks a new account's board starts with.
const titles = workspace => workspace.categories.flatMap(category => category.lists.flatMap(list => withoutLessons(list.tasks).map(task => task.title))).sort();
const lessons = workspace => workspace.categories.flatMap(category => category.lists.flatMap(list => list.tasks.filter(task => starterLessons.has(task.title))));
const names = workspace => workspace.categories.map(category => category.name);
const add = (workspace, listId, title) => transition(workspace, { type: 'task.add', listId, title });

test('an account’s starter workspace has the same IDs on every device, and other IDs for another account', () => {
  const [first, second] = [initialState(owner), initialState(owner)];
  assert.deepEqual(first, second);
  assert.ok(validateState(first));
  assert.equal(new Set(ids(first)).size, ids(first).length);
  for (const id of ids(first)) assert.match(id, uuid);
  const other = initialState('c0ffee00-1111-4222-8333-444455556667');
  assert.equal(new Set([...ids(first), ...ids(other)]).size, 2 * ids(first).length);
  // Its starter tasks too, so one device's ticking or deleting one is the same task on the others.
  assert.equal(new Set([...lessons(first), ...lessons(other)].map(task => task.id)).size, 2 * lessons(first).length);
  // A workspace kept on one device only has new IDs each time.
  assert.equal(new Set([...ids(initialState()), ...ids(initialState())]).size, 2 * ids(first).length);
  // The IDs are part of what devices on different versions agree on, so they are pinned here: numbers 1 and 2.
  assert.deepEqual(ids(sampleBoard(owner)).slice(0, 2), ['9caf1600-6db2-4cc2-a265-9b09edb860b6', '7f487ea1-9732-4f8f-9d61-f08fb84f7881']);
});

// One account's row on the server, and devices that share nothing else.
async function setup(t) {
  const key = await newWorkspaceKey();
  const cloud = { row: null, writes: 0 };
  const client = { from: () => {
    const query = (type, values) => {
      const filters = new Map();
      return {
        eq(field, value) { filters.set(field, value); return this; },
        select() { return this; },
        async maybeSingle() {
          if (type === 'insert') {
            if (cloud.row) return { data: null, error: { code: '23505' } };
          } else if (filters.has('revision') && filters.get('revision') !== cloud.row?.revision) return { data: null };
          if (type !== 'read') {
            cloud.row = { revision: values.revision, ciphertext: values.ciphertext };
            cloud.writes += 1;
          }
          return { data: cloud.row };
        },
      };
    };
    return { select: () => query('read'), update: values => query('update', values), insert: values => query('insert', values) };
  } };
  cloud.read = async () => (await decryptWorkspaceSnapshot(key, owner, cloud.row)).workspace;
  cloud.write = async workspace => {
    const revision = crypto.randomUUID();
    cloud.row = { revision, ciphertext: await encryptWorkspace(key, owner, revision, workspace, 1) };
  };
  function device(options = {}) {
    const storage = Object.create({
      getItem(name) { return this[name] ?? null; },
      setItem(name, value) { this[name] = value; },
    });
    const sync = createSync({
      owner, storage, client, readKey: async () => key, online: () => true, applyWorkspace() {}, canApply: () => true, changed() {}, ...options,
    });
    t.after(() => sync.stop());
    return sync;
  }
  async function until(sync, done, what) {
    for (let i = 0; i < 400 && !done(); i++) {
      if (i % 20 === 0) sync.wake();
      await delay(5);
    }
    assert.ok(done(), `${what}: ${sync.status.mode} ${sync.status.detail ?? ''}`);
  }
  const synced = sync => until(sync, () => sync.status.mode === 'synced' && sync.syncedRevision === cloud.row?.revision, 'synced with the cloud');
  return { key, cloud, device, until, synced };
}

test('two devices that each start before the cloud has a workspace end with one, holding what both added', async t => {
  const { cloud, device, until, synced } = await setup(t);
  // The first device starts and is used, but its first upload has not gone.
  let held = true;
  const first = device({ canUpload: () => !held });
  await first.start();
  await until(first, () => first.hasWorkspace, 'the first device has its starter workspace');
  const [todo, shopping] = first.workspace.categories[0].lists;
  assert.ok(first.saveWorkspace(add(first.workspace, todo.id, 'From the first device')));
  // It also deletes the last starter task, which the second device still has.
  const lesson = todo.tasks.at(-1);
  assert.ok(first.saveWorkspace(transition(first.workspace, { type: 'task.delete', listId: todo.id, taskId: lesson.id })));
  assert.equal(cloud.row, null);

  // A second device signs in meanwhile, finds no workspace either, and uploads its own.
  const second = device();
  await second.start();
  await synced(second);
  assert.ok(second.saveWorkspace(add(second.workspace, shopping.id, 'From the second device')));
  await synced(second);

  // The first device now reaches the cloud. It is not asked to choose, and nothing is there twice.
  held = false;
  await synced(first);
  assert.equal(first.conflict, null);
  assert.deepEqual(titles(first.workspace), ['From the first device', 'From the second device']);
  assert.deepEqual(names(first.workspace), names(initialState(owner)));
  // The starter tasks are there once each, less the one the first device deleted.
  assert.deepEqual(lessons(first.workspace).map(task => task.id), lessons(initialState(owner)).filter(task => task.id !== lesson.id).map(task => task.id));
  assert.deepEqual(first.recoveries(), []);
  await synced(second);
  assert.deepEqual(titles(second.workspace), ['From the first device', 'From the second device']);
  assert.deepEqual(ids(second.workspace), ids(first.workspace));
});

test('a device whose first upload loses to another device’s takes the cloud’s workspace and uploads nothing', async t => {
  const { cloud, device, until, synced } = await setup(t);
  let held = true;
  const late = device({ canUpload: () => !held });
  await late.start();
  await until(late, () => late.hasPendingChanges, 'the late device has its starter workspace to upload');
  const other = device();
  await other.start();
  await synced(other);
  assert.ok(other.saveWorkspace(add(other.workspace, other.workspace.categories[0].lists[1].id, 'Already here')));
  await synced(other);
  const { revision } = cloud.row, { writes } = cloud;

  held = false;
  await synced(late);
  assert.equal(late.conflict, null);
  assert.deepEqual(titles(late.workspace), ['Already here']);
  assert.equal(cloud.row.revision, revision);
  assert.equal(cloud.writes, writes);
});

test('an unused starter workspace gives way to a cloud workspace that began as something else', async t => {
  const { cloud, device, until, synced } = await setup(t);
  let held = true;
  const late = device({ canUpload: () => !held });
  await late.start();
  await until(late, () => late.hasPendingChanges, 'the late device has its starter workspace to upload');
  // As a device on an earlier version left it: a starter workspace with IDs of its own, since changed.
  const started = initialState();
  const unrelated = add(started, started.categories[0].lists[0].id, 'x');
  await cloud.write(unrelated);
  const { revision } = cloud.row;
  held = false;
  await synced(late);
  assert.equal(late.conflict, null);
  assert.deepEqual(ids(late.workspace), ids(unrelated));
  assert.deepEqual(titles(late.workspace), ['x']);
  assert.equal(cloud.row.revision, revision);
});

test('a starter workspace that was used and a cloud workspace that began as something else are still chosen between', async t => {
  const { cloud, device, until, synced } = await setup(t);
  let held = true;
  const late = device({ canUpload: () => !held });
  await late.start();
  await until(late, () => late.hasWorkspace, 'the late device has its starter workspace');
  assert.ok(late.saveWorkspace(add(late.workspace, late.workspace.categories[0].lists[0].id, 'Written here')));
  const elsewhere = initialState();
  await cloud.write(add(elsewhere, elsewhere.categories[0].lists[0].id, 'Written elsewhere'));
  held = false;
  await until(late, () => late.conflict, 'asked which to keep');
  // Two workspaces with nothing in common are still chosen between, and nothing written on either side is dropped.
  assert.equal(late.conflict.first, true);
  assert.deepEqual(titles(late.workspace), ['Written here']);
  assert.deepEqual(titles(late.conflict.workspace), ['Written elsewhere']);
  assert.ok(late.resolve('cloud', late.conflict));
  await synced(late);
  assert.deepEqual(titles(late.workspace), ['Written elsewhere']);
  assert.deepEqual(late.recoveries().map(copy => copy.side), ['device']);
});

test('a device that started blank while locked does not delete cloud starter categories on first merge', async t => {
  const { key, cloud, device, until, synced } = await setup(t);
  await cloud.write(initialState(owner));
  assert.deepEqual(names(await cloud.read()), names(initialState(owner)));

  // First open: key is unavailable (`password` needed), so the device remains at blankRecord() (`emptyState()`, revision: null).
  let unlocked = false;
  const fresh = device({
    readKey: async () => (unlocked ? key : undefined),
  });
  await fresh.start();
  await until(fresh, () => fresh.status.mode === 'password', 'waits for key unlock while blank');
  assert.equal(fresh.workspace.categories.length, 0);

  // User adds a personal category & task locally before unlocking/syncing.
  let ws = transition(fresh.workspace, { type: 'category.add', id: 'urgent-cat', name: 'Urgent' });
  ws = transition(ws, { type: 'list.add', categoryId: 'urgent-cat', id: 'urgent-list', name: 'Today' });
  ws = transition(ws, { type: 'task.add', categoryId: 'urgent-cat', listId: 'urgent-list', title: 'Buy charger' });
  assert.ok(fresh.saveWorkspace(ws));

  // Key becomes available and sync runs: cloud's starter categories MUST survive alongside 'Urgent'.
  unlocked = true;
  await synced(fresh);
  assert.equal(fresh.conflict, null);
  const categoryNames = fresh.workspace.categories.map(c => c.name);
  for (const name of names(initialState(owner))) assert.ok(categoryNames.includes(name), `expected ${name} to survive first merge, got: ${categoryNames}`);
  assert.ok(categoryNames.includes('Urgent'), `expected Urgent to be kept, got: ${categoryNames}`);
  assert.ok(titles(fresh.workspace).includes('Buy charger'));
  assert.deepEqual((await cloud.read()).categories.map(c => c.name), categoryNames);
});

// The sample board is the one versions up to 1.4.0 started with.
for (const [name, mine, theirs] of [
  ['a newer version joins an older one’s board', initialState, sampleBoard],
  ['an older version joins a newer one’s board', sampleBoard, initialState],
]) test(`two devices on different versions that both start an account end with one board: ${name}`, () => {
  const base = mine(owner), cloud = theirs(owner);
  const item = base.categories[0].lists[0].tasks[0];
  const listId = base.categories[0].lists[0].id;
  for (const [change, device, kept] of [
    ['nothing', base, []],
    ['an added task', add(base, listId, 'Mine'), ['Mine']],
    ['a ticked starter task', transition(base, { type: 'task.toggle', listId, taskId: item.id }), []],
  ]) {
    const { workspace } = mergeWorkspace(base, device, cloud);
    assert.ok(workspace && validateState(workspace), `${change}: merges without asking`);
    assert.deepEqual(ids(workspace), ids(cloud), change);
    const all = workspace.categories.flatMap(category => category.lists.flatMap(list => list.tasks));
    assert.equal(new Set(all.map(each => each.id)).size, all.length, change);
    for (const title of kept) assert.ok(all.some(each => each.title === title), `${change} is kept`);
  }
});
