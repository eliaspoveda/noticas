// A shared list that leaves a device: what the device had not sent is kept as a recovery copy first, wherever
// there is room for it, and the person is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRecordStore } from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, ok, pin, task } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const titlesIn = copy => JSON.parse(copy.backup).workspace.categories[0].columns[0].tasks.map(item => item.title);

// Pat's list is shared with Sam, who has it on a phone and a laptop.
async function shared(t, phoneOptions) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam]);
  const phone = await device(t, server, sam, phoneOptions);
  pin(phone, list);
  await phone.round();
  const laptop = await device(t, server, sam);
  await laptop.round();
  assert.deepEqual(laptop.titles('Groceries'), ['milk']);
  return { server, pat, sam, list, phone, laptop };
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
  assert.equal(laptop.sync.recoveries().length, 1);
  // The phone comes back: its workspace arrives without the pointer before it has looked at the list itself.
  await phone.round();
  assert.equal(phone.list('Groceries'), undefined);
  assert.deepEqual(phone.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.unsent]), [['gone', 'Groceries', true, true]]);
  const [copy] = phone.sync.recoveries();
  assert.deepEqual([copy.side, copy.name], ['list', 'Groceries']);
  assert.deepEqual(titlesIn(copy), ['Unsent', 'milk']);
  assert.deepEqual(await phone.store.ids(), [], 'only then is the list forgotten on the phone');
  assert.equal(server.tables.noticas_shared_lists.length, 0);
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
  const { server, pat, sam, list, phone } = await shared(t, { storage: fullStorage() });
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
  const again = await device(t, server, sam, { store: phone.store });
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
