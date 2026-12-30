// A shared list that leaves a device. On its owner's devices, what the device had not sent is kept as a recovery
// copy first, wherever there is room for it, and the person is told. On the devices of the people it was shared
// with, nothing of a list deleted for everyone is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSharedList, listAsWorkspace, listFromCopy, serializeBackup, transition, validateState } from '../src/core.js';
import { takenBack } from '../../core/src/shared-lists/helpers.js';
import { memoryRecordStore } from './memory-record-store.mjs';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, ok, pin, task } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const titlesIn = copy => JSON.parse(copy.backup).workspace.categories[0].columns[0].tasks.map(item => item.title);

// Pat's list is shared with Sam. `who` has it on a phone and a laptop: Pat, who owns it, unless Sam is named.
async function shared(t, phoneOptions, who = 'pat') {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam]);
  const person = who === 'sam' ? sam : pat;
  const phone = await device(t, server, person, phoneOptions);
  pin(phone, list);
  await phone.round();
  const laptop = await device(t, server, person);
  await laptop.round();
  assert.deepEqual(laptop.titles('Groceries'), ['milk']);
  return { server, pat, sam, person, list, phone, laptop };
}
const addUnsent = phone => phone.act({ type: 'task.add', categoryId: phone.board.categories[0].id, listId: phone.list('Groceries').id, title: 'Unsent', id: 'unsent' });

// Storage with no room left for a recovery copy, as when the workspace has taken most of what a site may keep.
function fullStorage() {
  const storage = memoryStorage();
  const setItem = Object.getPrototypeOf(storage).setItem;
  return Object.create({
    ...Object.getPrototypeOf(storage),
    setItem(name, value) {
      if (name.includes('.recovery.')) throw new Error('QuotaExceededError');
      setItem.call(this, name, value);
    },
  });
}

test('unsent edits are kept when the pointer goes on another of the person’s devices first', async t => {
  const { server, pat, list, phone, laptop } = await shared(t);
  // The phone edits the list without a connection; the owner deletes the list; the laptop sees it gone.
  addUnsent(phone);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await laptop.round();
  assert.equal(pointer(laptop.sync.workspace, list.id), undefined);
  assert.deepEqual([laptop.sync.recoveries(), laptop.notices], [[], []], 'the laptop had nothing unsent to keep');
  // The phone comes back: its workspace arrives without the pointer before it has looked at the list itself.
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.unsent]), [['gone', 'Groceries', true, true]]);
  const [copy] = phone.sync.recoveries();
  assert.deepEqual([copy.side, copy.name], ['list', 'Groceries']);
  assert.deepEqual(titlesIn(copy), ['Unsent', 'milk']);
  assert.deepEqual(await phone.store.ids(), [], 'only then is the list forgotten on the phone');
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  // The copy goes back onto the board as a list of the person's own, beside what is there, replacing nothing.
  const before = phone.sync.workspace;
  const after = transition(before, { type: 'list.import', categoryId: before.categories[0].id, list: listFromCopy(copy.backup) });
  const added = after.categories[0].lists.at(-1);
  assert.deepEqual([added.name, added.tasks.map(item => item.title), isSharedList(added)], ['Groceries', ['Unsent', 'milk'], false]);
  assert.deepEqual(after.categories[0].lists.slice(0, -1), before.categories[0].lists);
});

test('a copy of a shared list goes onto the board with IDs of its own, as often as it is added', () => {
  const content = { tasks: [
    { id: 'a', kind: 'note', title: 'Trip', details: '', done: false, created: 1, edited: 1, at: { title: 5 } },
  ] };
  const tasks = { tasks: [
    { id: 'p', title: 'Pack', details: '', done: false },
    { id: 'c', title: 'Socks', details: '', done: false, parentId: 'p' },
    { id: 'o', title: 'Orphan', details: '', done: false, parentId: 'missing' },
  ] };
  const empty = { categories: [{ id: 'cat', name: 'Home', lists: [] }], trash: [], selectedId: 'cat' };
  let board = transition({ ...listAsWorkspace('x', tasks), ...empty }, { type: 'category.select', categoryId: 'cat' });
  for (const [name, each] of [['Notes', content], ['Packing', tasks], ['Packing', tasks]]) {
    board = transition(board, { type: 'list.import', list: listFromCopy(serializeBackup(listAsWorkspace(name, each))) });
  }
  assert.ok(validateState(board));
  const [notes, first, second] = board.categories[0].lists;
  assert.deepEqual([notes.name, notes.kind, notes.tasks.map(item => [item.title, item.kind, item.at])], ['Notes', undefined, [['Trip', 'note', undefined]]]);
  const [pack, socks, orphan] = first.tasks;
  assert.equal(socks.parentId, pack.id, 'a subtask stays under its task');
  assert.equal(orphan.parentId, undefined, 'a subtask whose task is not in the copy is a task of its own');
  const ids = [notes, first, second].flatMap(list => [list.id, ...list.tasks.map(item => item.id)]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.some(id => ['a', 'p', 'c', 'o'].includes(id)));
  assert.throws(() => listFromCopy('{}'), /backup/);
  // TEMPORARY, with convertNotesLists: a copy saved when lists were for tasks or for notes has its notes marked.
  const old = JSON.parse(serializeBackup(listAsWorkspace('Old notes', { tasks: [{ id: 'u', title: '', details: 'Untitled', done: false, kind: 'note' }] })));
  old.workspace.version = 7;
  // A backup names lists as columns, as it always has.
  const [oldList] = old.workspace.categories[0].columns;
  oldList.kind = 'notes';
  delete oldList.tasks[0].kind;
  const fromOld = listFromCopy(JSON.stringify(old));
  assert.deepEqual([fromOld.kind, fromOld.tasks.map(item => [item.details, item.kind])], [undefined, [['Untitled', 'note']]]);
});

test('a list this device had nothing to send for goes without a copy or a notice', async t => {
  const { pat, list, phone, laptop } = await shared(t);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await laptop.round();
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices, []);
  assert.deepEqual(phone.sync.recoveries(), []);
  assert.deepEqual(await phone.store.ids(), []);
});

test('a record left behind by a device that stopped before it let go of a list is not dropped with unsent edits in it', async t => {
  const server = sharedListsServer();
  const sam = await server.account('sam@example.com');
  // The workspace on the device no longer points to the list, and the list's record is still in the store.
  const store = memoryRecordStore();
  const left = '0b0f6a52-7a53-4c1e-9d0e-0d6a3f1c2b11', sent = '5a3c1d9e-2f47-4b8a-8c21-9e7d6f5a4b3c';
  const content = tasks => ({ version: 1, name: 'Groceries', tasks, trash: [] });
  await store.put(left, { content: content([task('Unsent'), task('milk')]), revision: 'r1', generation: 2, pending: 'p1', sent: null }, null);
  await store.put(sent, { content: content([task('milk')]), revision: 'r1', generation: 2, pending: null, sent: null }, null);
  const again = await device(t, server, sam, { store });
  for (let count = 0; count < 10 && (await store.ids()).length; count++) await again.round(1);
  assert.deepEqual(again.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.unsent]), [['gone', 'Groceries', true, true]]);
  assert.deepEqual(again.sync.recoveries().map(titlesIn), [['Unsent', 'milk']]);
  assert.deepEqual(await store.ids(), [], 'both records are let go of, the one with nothing unsent without a word');
});

test('the owner who deletes a list for everyone keeps no copy of what that device had not sent', async t => {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  const hers = await device(t, server, pat);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  const id = await hers.shared.share('groceries');
  await hers.round();
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', title: 'Unsent', id: 'unsent' });
  await hers.shared.deleteForEveryone(id);
  await hers.round();
  assert.deepEqual(hers.notices, []);
  assert.deepEqual(hers.sync.recoveries(), []);
  assert.deepEqual(await hers.store.ids(), []);
});

test('a gone list’s copy goes into the record store when there is no room for it beside the workspace', async t => {
  const { server, pat, person, list, phone } = await shared(t, { storage: fullStorage() });
  addUnsent(phone);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined, 'the list still leaves the board');
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.stays]), [['gone', 'Groceries', true, undefined]]);
  assert.deepEqual(phone.sync.recoveries(), []);
  const [copy] = phone.shared.recoveries();
  assert.deepEqual([copy.side, copy.name], ['list', 'Groceries']);
  assert.deepEqual(titlesIn(copy), ['Unsent', 'milk']);
  assert.deepEqual(await phone.store.ids(), [copy.id], 'the copy is all the store still holds of the list');
  // The copy is found again when the app next starts, and is removed when the person removes it.
  const again = await device(t, server, person, { store: phone.store });
  for (let count = 0; count < 10 && !again.shared.recoveries().length; count++) await again.round(1);
  assert.deepEqual(again.shared.recoveries().map(each => each.id), [copy.id]);
  await phone.shared.removeRecovery(copy.id);
  assert.deepEqual(phone.shared.recoveries(), []);
  assert.deepEqual(await phone.store.ids(), []);
});

test('with no room anywhere the person is told, the list stays on the device, and it leaves once there is room', async t => {
  const store = memoryRecordStore();
  let full = true;
  const put = store.put;
  store.put = async (id, record, expected) => {
    if (full && id.startsWith('recovery.')) throw new Error('QuotaExceededError');
    return put(id, record, expected);
  };
  let clock = Date.now();
  const { pat, list, phone } = await shared(t, { storage: fullStorage(), store, now: () => clock });
  addUnsent(phone);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await phone.round();
  // Nothing is dropped: the pointer and the record are both still there, and the list shows as not available.
  assert.equal(phone.list('Groceries').unavailable, 'gone');
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.stays]), [['gone', 'Groceries', false, true]]);
  assert.deepEqual(await store.ids(), [list.id]);
  assert.equal((await store.get(list.id)).record.content.tasks.some(item => item.title === 'Unsent'), true);
  // Trying again at once says nothing new.
  await phone.round();
  phone.board = phone.shared.board();
  assert.equal(phone.notices.length, 1);
  // Later the device has room again.
  full = false;
  clock += 60_000;
  phone.board = phone.shared.board();
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.kept, notice.stays]), [['gone', false, true], ['gone', true, undefined]]);
  assert.deepEqual(titlesIn(phone.shared.recoveries()[0]), ['Unsent', 'milk']);
});

test('a list deleted for everyone leaves nothing on the devices of the people it was shared with', async t => {
  const { server, pat, list, phone, laptop } = await shared(t, undefined, 'sam');
  // His phone has changes it never sent when the owner deletes the list.
  addUnsent(phone);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await laptop.round();
  assert.equal(laptop.list('Groceries'), undefined);
  assert.deepEqual(laptop.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.reason]), [['gone', 'Groceries', false, 'list_deleted']]);
  // The phone learns from his workspace that the list is gone: he is told, since it takes his changes with it.
  // Why it went was said on the laptop, which cleared the server's note of it.
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.reason]), [['gone', 'Groceries', false, null]]);
  assert.deepEqual(server.tables.noticas_list_notices, []);
  for (const each of [phone, laptop]) {
    assert.deepEqual([each.sync.recoveries(), each.shared.recoveries(), await each.store.ids()], [[], [], []]);
  }
  assert.equal(server.tables.noticas_shared_lists.length, 0);
});

test('the device that finds a list deleted for everyone keeps none of it, unsent changes included', async t => {
  const { pat, list, phone } = await shared(t, undefined, 'sam');
  addUnsent(phone);
  await ok(pat.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.kept, notice.reason]), [['gone', false, 'list_deleted']]);
  assert.deepEqual([phone.sync.recoveries(), phone.shared.recoveries(), await phone.store.ids()], [[], [], []]);
});

test('taking a list back keeps Recently deleted in the order of its dates, with an entry saved without one first', () => {
  const entry = (id, deleted) => ({ kind: 'task', entity: task(id), index: 0, listId: 'own', categoryId: 'home', ...(deleted ? { deleted } : {}) });
  const workspace = {
    version: 1, selectedId: 'home', haptics: true, trash: [entry('late', 30), entry('undated'), entry('early', 10)],
    categories: [{ id: 'home', name: 'Home', lists: [{ id: 'groceries', name: 'Groceries', tasks: [], sharedId: 'shared', shared: { owner: 'pat', signingKey: 'key', epoch: 1 } }] }],
  };
  const { trash } = takenBack(workspace, 'shared', { version: 1, name: 'Groceries', tasks: [], trash: [] }, 40);
  assert.deepEqual(trash.map(each => each.entity.id), ['undated', 'early', 'late']);
});
