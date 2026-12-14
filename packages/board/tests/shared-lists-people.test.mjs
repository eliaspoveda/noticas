// People going from a shared list: someone it was shared with leaves it, or its owner takes them off it. Either
// way the list's key is changed by the owner's device, so that what is written afterwards can't be read with the
// key the person who went still holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptSharedList, SharedListError, validateState } from '../src/core.js';
import { memoryRecordStore } from './memory-record-store.mjs';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, memoryStorage } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);

// Pat's Groceries, shared with Sam and Kim, who both have it on their boards.
async function shared(t, { lists, online } = {}) {
  const server = sharedListsServer();
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const [hers, his, kims] = await Promise.all([device(t, server, pat, { lists }), device(t, server, sam, { online }), device(t, server, kim)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();
  const id = await hers.shared.share('groceries');
  for (const [account, theirs] of [[sam, his], [kim, kims]]) {
    await hers.shared.invite(id, account.email);
    const [offer] = await theirs.shared.invites();
    await theirs.shared.accept(offer, theirs.board.categories[0].id);
    await theirs.round();
    assert.deepEqual(theirs.titles('Groceries'), ['milk']);
  }
  await hers.round();
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === id);
  const onList = () => server.tables.noticas_list_members.filter(entry => entry.list_id === id).map(entry => entry.user_id);
  const record = () => (pointer(hers.sync.workspace, id).shared.members ?? []).map(member => member.email);
  const add = (target, title) => target.act({ type: 'task.add', categoryId: target.category(target.board.categories.find(each => each.lists.some(list => list.sharedId === id)).name).id, listId: target.list('Groceries').id, title, id: title.toLowerCase() });
  // Rounds on the owner's device until the list's key has changed, which takes more than one look at the server.
  const untilEpoch = async epoch => { for (let count = 0; count < 10 && row().epoch < epoch; count++) await hers.round(1); };
  return { server, pat, sam, kim, hers, his, kims, id, row, onList, record, add, untilEpoch };
}

test('someone leaves a list: it goes from their board with nothing kept, and the owner’s device changes the key', async t => {
  const { server, pat, sam, kim, hers, his, kims, id, row, onList, record, add, untilEpoch } = await shared(t);
  // What his device had not sent goes to the list before he leaves.
  add(his, 'Bread');
  await his.shared.leave(id);
  assert.equal(his.list('Groceries'), undefined);
  assert.equal(pointer(his.sync.workspace, id), undefined);
  await his.round();
  assert.deepEqual([his.notices, his.sync.recoveries(), his.shared.recoveries(), await his.store.ids()], [[], [], [], []]);
  assert.deepEqual(onList().sort(), [pat.id, kim.id].sort());
  assert.deepEqual([row().epoch, row().rotation_due], [1, true]);
  assert.deepEqual(server.tables.noticas_list_notices, [], 'nobody is told about a list they left themself');

  // Her device sees the mark, changes the key for the two who stay, and lets go of him in its record.
  await untilEpoch(2);
  await hers.round();
  assert.deepEqual([row().epoch, row().rotation_due], [2, false]);
  assert.deepEqual(record(), ['kim@example.com']);
  assert.equal(pointer(hers.sync.workspace, id).shared.epoch, 2);
  assert.deepEqual(hers.titles('Groceries'), ['Bread', 'milk']);
  // Kim reads the list under the new key and no longer accepts the old one.
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Bread', 'milk']);
  assert.equal(pointer(kims.sync.workspace, id).shared.epoch, 2);
  add(kims, 'Eggs');
  await kims.round();
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['Eggs', 'Bread', 'milk']);
  assert.equal(server.tables.noticas_list_members.some(entry => entry.user_id === sam.id), false);
});

test('the owner removes someone: they are off the list at once, told why, and keep nothing of it', async t => {
  const { server, pat, sam, kim, hers, his, kims, id, row, onList, record, add } = await shared(t);
  // Sam holds the key as it was, and changes of his that never reached the list.
  const before = { ...row() };
  const samsKey = (await his.shared.list(id).grant({ round: {} })).key;
  await decryptSharedList(samsKey, { listId: id, revision: before.revision, epoch: before.epoch, ciphertext: before.ciphertext }, 1);
  add(his, 'Unsent');

  assert.equal(await hers.shared.remove(id, sam.id), true);
  assert.deepEqual(onList().sort(), [pat.id, kim.id].sort());
  assert.deepEqual([row().epoch, row().rotation_due], [2, false]);
  assert.deepEqual(record(), ['kim@example.com']);
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.email, person.state]), [['kim@example.com', 'accepted']]);
  // What is written from now on can't be opened with the key he held.
  add(hers, 'Secret');
  await hers.round();
  const after = row();
  await assert.rejects(decryptSharedList(samsKey, { listId: id, revision: after.revision, epoch: after.epoch, ciphertext: after.ciphertext }, 1));

  // His device finds the list gone: it leaves his board, he is told he was taken off it, and nothing is kept.
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.reason]), [['gone', 'Groceries', false, 'removed']]);
  assert.deepEqual([his.sync.recoveries(), his.shared.recoveries(), await his.store.ids()], [[], [], []]);
  assert.deepEqual(server.tables.noticas_list_notices, [], 'the server’s note is cleared once it has been said');
  // Kim carries on with the list under the new key.
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Secret', 'milk']);
  add(kims, 'Eggs');
  await kims.round();
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['Eggs', 'Secret', 'milk']);
  // Removing him again, or someone who was never on the list, changes nothing.
  assert.equal(await hers.shared.remove(id, sam.id), true);
  assert.equal(row().epoch, 2);
});

test('a removal that can’t go through now waits in the owner’s record and is finished later', async t => {
  const { server, pat, sam, kim, hers, id, row, onList, untilEpoch } = await shared(t);
  server.failure = call => call.rpc === 'noticas_rotate_list_key' ? { message: 'Failed to fetch' } : null;
  assert.equal(await hers.shared.remove(id, sam.id), false);
  assert.equal(onList().includes(sam.id), true, 'he stays on the list until the key has changed');
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.email, person.state]), [['sam@example.com', 'removing'], ['kim@example.com', 'accepted']]);
  // Another of her devices reads the same record and finishes the removal.
  server.failure = null;
  const laptop = await device(t, server, pat);
  for (let count = 0; count < 10 && row().epoch < 2; count++) await laptop.round(1);
  assert.deepEqual(onList().sort(), [pat.id, kim.id].sort());
  assert.equal(row().epoch, 2);
  await laptop.round();
  assert.deepEqual(pointer(laptop.sync.workspace, id).shared.members.map(member => member.email), ['kim@example.com']);
  // The first device, whose record still says he is to be removed, has nothing left to do and changes no key.
  await hers.round();
  await untilEpoch(2);
  await hers.round();
  assert.equal(row().epoch, 2);
  assert.deepEqual(pointer(hers.sync.workspace, id).shared.members.map(member => member.email), ['kim@example.com']);
});

test('a change of key gives the list to nobody the owner’s record doesn’t name', async t => {
  const { server, hers, id, row, onList } = await shared(t);
  // The server shows someone on the list whom her record has never heard of.
  const stranger = await server.account('mallory@example.com');
  const grant = server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.role === 'editor');
  server.tables.noticas_list_members.push({ ...grant, user_id: stranger.id });
  row().rotation_due = true;
  assert.equal(await hers.shared.rotate(id), false);
  await hers.round();
  assert.equal(row().epoch, 1, 'the key waits: nobody is given it or put off the list on the server’s word');
  assert.equal(onList().includes(stranger.id), true);
});

test('a removal waits while the owner’s device holds changes it has not sent, and loses none of them', async t => {
  const { sam, hers, kims, id, row, onList, add, untilEpoch } = await shared(t);
  add(hers, 'Bread');
  // The list goes up whole with its new key, so it is not taken while the server lacks part of it.
  assert.equal(await hers.shared.remove(id, sam.id), false);
  assert.equal(row().epoch, 1);
  await untilEpoch(2);
  await hers.round();
  assert.equal(row().epoch, 2);
  assert.equal(onList().includes(sam.id), false);
  assert.deepEqual(hers.titles('Groceries'), ['Bread', 'milk']);
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Bread', 'milk']);
});

test('someone can’t leave a list while their latest changes haven’t reached it, and leaves once they have', async t => {
  let connected = true;
  const { server, pat, kim, hers, his, id, onList, add } = await shared(t, { online: () => connected });
  add(his, 'Bread');
  // Offline, he stays on the list until his change has gone.
  connected = false;
  server.failure = () => ({ message: 'Failed to fetch' });
  await rejectsWith(his.shared.leave(id), 'unsent');
  assert.deepEqual(his.titles('Groceries'), ['Bread', 'milk']);
  assert.equal(onList().length, 3);
  connected = true;
  server.failure = null;
  await his.shared.leave(id);
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual(onList().sort(), [pat.id, kim.id].sort());
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['Bread', 'milk'], 'his change reached the list before he left');
});

test('someone whose change the server keeps refusing is told so, and can then leave without it', async t => {
  const { server, pat, kim, hers, his, id, onList, add } = await shared(t);
  add(his, 'Bread');
  server.failure = call => call.rpc === 'noticas_save_shared_list' ? { message: 'refused', code: 'P0001' } : null;
  await rejectsWith(his.shared.leave(id), 'unsent-stuck');
  // The list stays on his board, shown as one whose change can't be saved.
  assert.ok(his.list('Groceries'));
  assert.equal(onList().length, 3);
  await his.shared.leave(id, { dropUnsent: true });
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual(onList().sort(), [pat.id, kim.id].sort());
  server.failure = null;
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['milk']);
});

test('only the people a list was shared with leave it, and only its owner removes people', async t => {
  const { sam, kim, hers, his, id, row } = await shared(t);
  await rejectsWith(hers.shared.leave(id), 'owner-stays');
  await rejectsWith(his.shared.remove(id, kim.id), 'not-owner');
  await rejectsWith(his.shared.rotate(id), 'not-owner');
  assert.equal(row().epoch, 1);
  assert.equal(await hers.shared.remove(id, sam.id), true);
});

test('a device that leaves changes of key to the apps changes none', async t => {
  const { hers, his, id, row } = await shared(t, { lists: { rotates: false } });
  await his.shared.leave(id);
  await hers.round();
  await hers.round();
  assert.deepEqual([row().epoch, row().rotation_due], [1, true]);
});

test('the screens for removing someone and for deleting a list for yourself say what will happen', async () => {
  const { listLeaveHTML, shareDeleteHTML, shareDialogHTML, shareRemoveHTML } = await import('../src/sharing.js');
  const people = [
    { id: 'a', email: 'sam@example.com', role: 'editor', state: 'accepted' },
    { id: 'b', email: 'kim@example.com', role: 'editor', state: 'removing' },
  ];
  const share = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people, from: '' });
  const leave = listLeaveHTML({ name: 'Groceries' });
  const remove = shareRemoveHTML({ name: 'Groceries' }, people[0]);
  for (const page of [share, leave, remove]) assert.ok(!page.includes('undefined'));
  // Someone who is already being removed is not offered for removal again.
  assert.deepEqual([...share.matchAll(/data-remove-person="(\w+)"/g)].map(match => match[1]), ['a']);
  assert.match(share, /Being removed…/);
  assert.match(leave, /Delete for me/);
  assert.match(leave, /Everyone else keeps it/);
  assert.match(remove, /sam@example\.com will lose access to “Groceries”/);
  // Deleting for everyone says the owner can get the list back, unless this device can't read it to keep it.
  const gone = shareDeleteHTML({ name: 'Groceries' });
  const unread = shareDeleteHTML({ name: 'Groceries', unavailable: 'error' });
  for (const page of [gone, unread]) assert.ok(!page.includes('undefined'));
  assert.match(gone, /they keep no copy\. For 30 days you can restore it from Recently deleted/);
  assert.match(unread, /nobody keeps a copy\. This can’t be undone\./);
});

// Pat's Groceries, shared with Sam alone, who has it on his board.
async function sharedWithOne(t, options = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat', 'sam'].map(name => server.account(`${name}@example.com`)));
  const [hers, his] = await Promise.all([device(t, server, pat, options), device(t, server, sam)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'eggs', title: 'eggs' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  hers.act({ type: 'task.reminder', categoryId: category, listId: 'groceries', taskId: 'eggs', reminder: { date: '2030-01-01' } });
  await hers.round();
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await his.shared.accept((await his.shared.invites())[0], his.board.categories[0].id);
  await his.round();
  await hers.round();
  const add = (target, title) => target.act({ type: 'task.add', categoryId: target.board.categories.find(each => each.lists.some(list => list.sharedId === id)).id, listId: target.list('Groceries').id, title, id: title });
  const saved = target => target.sync.workspace.categories.flatMap(each => each.lists).find(list => list.id === 'groceries');
  return { server, pat, sam, hers, his, category, id, add, saved };
}

test('removing the only person on a list makes it the owner’s own list again, where it was', async t => {
  const { server, sam, hers, his, category, id, add, saved } = await sharedWithOne(t);
  add(his, 'bread');
  his.act({ type: 'task.delete', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, taskId: 'milk' });
  await his.round();
  await hers.round();
  const where = hers.board.categories[0].lists.findIndex(list => list.id === 'groceries');

  assert.equal(await hers.shared.remove(id, sam.id), true);
  // The shared list is gone from the server, and the list is hers alone: its items, her reminder, nothing pinned.
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  assert.equal(hers.shared.pins(id), null);
  const mine = saved(hers);
  assert.deepEqual([mine.sharedId, mine.shared, mine.sharing, mine.reminders], [undefined, undefined, undefined, undefined]);
  assert.deepEqual(mine.tasks.map(item => [item.id, item.reminder]), [['bread', undefined], ['eggs', { date: '2030-01-01' }]]);
  assert.equal(mine.tasks.some(item => 'at' in item), false);
  assert.equal(hers.sync.workspace.categories[0].lists.findIndex(list => list.id === 'groceries'), where);
  assert.ok(validateState(hers.sync.workspace));
  // The starter workspace's notes make it version 8.
  assert.equal(hers.sync.workspace.version, 8);
  await hers.round();
  assert.deepEqual([hers.list('Groceries').sharedId, hers.titles('Groceries')], [undefined, ['bread', 'eggs']]);
  assert.deepEqual([hers.notices, hers.sync.recoveries(), hers.shared.recoveries(), await hers.store.ids()], [[], [], [], []]);
  // What was deleted in the list is in her Recently deleted, and restores into the list.
  assert.deepEqual(hers.sync.workspace.trash.map(entry => [entry.kind, entry.entity.id, entry.listId, entry.categoryId, entry.shared]), [['task', 'milk', 'groceries', category, undefined]]);
  hers.act({ type: 'undo', deletedId: 'milk' });
  assert.deepEqual(hers.titles('Groceries').sort(), ['bread', 'eggs', 'milk']);

  // He was taken off it, which is what he is told, and keeps nothing.
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.kept, notice.reason]), [['gone', false, 'removed']]);
  assert.deepEqual([his.sync.recoveries(), his.shared.recoveries(), await his.store.ids()], [[], [], []]);

  // Shared again, it is a new shared list.
  const again = await hers.shared.share('groceries', { email: 'sam@example.com' });
  assert.notEqual(again, id);
  assert.deepEqual(saved(hers).shared.members.map(member => member.email), ['sam@example.com']);
});

test('a list its only other person leaves is taken back by the owner’s device, and nobody is told', async t => {
  const { server, hers, his, id, add, saved } = await sharedWithOne(t);
  add(his, 'bread');
  await his.shared.leave(id);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  for (let count = 0; count < 10 && server.tables.noticas_shared_lists.length; count++) await hers.round(1);
  await hers.round();
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  assert.deepEqual([saved(hers).sharedId, saved(hers).sharing, hers.titles('Groceries')], [undefined, undefined, ['bread', 'milk', 'eggs']]);
  assert.deepEqual([hers.notices, server.tables.noticas_list_notices], [[], []]);
});

test('another of the owner’s devices takes a list that was taken back as a list of their own, without being asked', async t => {
  const { server, pat, sam, hers, id, saved } = await sharedWithOne(t);
  const laptop = await device(t, server, pat);
  assert.equal(laptop.list('Groceries').sharedId, id);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  await hers.round();
  await laptop.round();
  await laptop.round();
  assert.deepEqual([saved(laptop).sharedId, saved(laptop).shared, laptop.titles('Groceries')], [undefined, undefined, ['milk', 'eggs']]);
  assert.deepEqual([laptop.notices, laptop.sync.recoveries(), laptop.shared.recoveries(), laptop.sync.issues ?? []], [[], [], [], []]);
  assert.ok(validateState(laptop.sync.workspace));
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
});

test('a list taken back stays on the board of the owner’s other device while that device can’t take the workspace in', async t => {
  const { server, pat, sam, hers, id, saved } = await sharedWithOne(t);
  let open = true;
  // As while an edit, a menu or a search is open on the laptop.
  const laptop = await device(t, server, pat, { canApply: () => open });
  assert.equal(laptop.list('Groceries').sharedId, id);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  await hers.round();
  open = false;
  for (let count = 0; count < 3; count++) await laptop.round(1);
  // The shared list is gone, and the workspace that says what became of it is still waiting: the list stays as it was.
  assert.deepEqual([laptop.list('Groceries')?.sharedId, laptop.list('Groceries')?.unavailable, laptop.titles('Groceries')], [id, undefined, ['milk', 'eggs']]);
  open = true;
  await laptop.round();
  assert.deepEqual([saved(laptop).sharedId, laptop.list('Groceries').sharedId, laptop.titles('Groceries')], [undefined, undefined, ['milk', 'eggs']]);
  assert.deepEqual([laptop.notices, laptop.sync.recoveries(), laptop.shared.recoveries()], [[], [], []]);
});

test('a list that is gone is shown as not available once its owner’s other device has waited a while for the workspace', async t => {
  let clock = Date.now();
  const { server, pat, sam, hers, id } = await sharedWithOne(t, { now: () => clock });
  let open = true;
  const laptop = await device(t, server, pat, { canApply: () => open, now: () => clock });
  assert.equal(await hers.shared.remove(id, sam.id), true);
  await hers.round();
  open = false;
  for (let count = 0; count < 3; count++) await laptop.round(1);
  assert.deepEqual([laptop.list('Groceries')?.sharedId, laptop.list('Groceries')?.unavailable], [id, undefined]);
  // The workspace still can't be taken in a few minutes later: the list stays, but can no longer be edited.
  clock += 3 * 60_000;
  for (let count = 0; count < 3; count++) await laptop.round(1);
  assert.deepEqual([laptop.list('Groceries')?.sharedId, laptop.list('Groceries')?.unavailable], [id, 'gone']);
  open = true;
  clock += 60_000;
  await laptop.round();
  assert.deepEqual([laptop.list('Groceries').sharedId, laptop.titles('Groceries')], [undefined, ['milk', 'eggs']]);
});

test('a device that let go of its pointer when the shared list went still gets the list that was taken back', async t => {
  const { sam, hers, id } = await sharedWithOne(t);
  const before = structuredClone(hers.sync.workspace);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  await hers.round();
  // The other device found the shared list gone first, and took its pointer off the board.
  const without = { ...before, categories: before.categories.map(category => ({ ...category, lists: category.lists.filter(list => list.sharedId !== id) })) };
  for (const [device, cloud] of [[without, hers.sync.workspace], [hers.sync.workspace, without]]) {
    const { workspace, issues } = mergeWorkspace(before, structuredClone(device), structuredClone(cloud));
    assert.equal(issues, undefined, 'nobody is asked whether to keep the list');
    const list = workspace.categories.flatMap(category => category.lists).find(each => each.id === 'groceries');
    assert.deepEqual([list.sharedId, list.shared, list.tasks.map(item => item.id)], [undefined, undefined, ['milk', 'eggs']]);
  }
});

test('a list is not taken back while its pictures can’t all be copied to its owner, and is once they can', async t => {
  let full = true;
  const taken = [];
  const images = {
    copy: async () => {}, empty: async () => {}, ready: () => true,
    take: async (items, sharedId, options) => { taken.push(options); if (full) throw new Error('Image storage is full.'); },
  };
  const { server, sam, hers, id, saved } = await sharedWithOne(t, { images });
  assert.equal(await hers.shared.remove(id, sam.id), true);
  // He is off the list, and it stays a shared list with nobody on it until its pictures can come along.
  assert.deepEqual(server.tables.noticas_list_members.map(row => row.role), ['owner']);
  assert.equal(saved(hers).sharedId, id);
  assert.deepEqual(saved(hers).shared.members, []);
  assert.deepEqual(taken, [{ all: true }]);
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
  full = false;
  assert.equal(await hers.shared.takeBack(id), true);
  assert.deepEqual([server.tables.noticas_shared_lists, saved(hers).sharedId], [[], undefined]);
});

test('a device that stops after taking a list back and before deleting the shared list finishes when the app next starts', async t => {
  const storage = memoryStorage(), store = memoryRecordStore();
  let clock = Date.now();
  const { server, pat, sam, hers, id, saved } = await sharedWithOne(t, { storage, store, now: () => clock });
  server.failure = call => call.rpc === 'noticas_delete_shared_list' ? { message: 'Failed to fetch' } : null;
  assert.equal(await hers.shared.remove(id, sam.id), true);
  // The list is hers again already, with a note that its shared list is still on the server.
  assert.deepEqual([saved(hers).sharedId, saved(hers).sharing?.id, saved(hers).tasks.map(item => item.id)], [undefined, id, ['milk', 'eggs']]);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  await hers.round();
  hers.sync.stop();
  hers.shared.stop();
  server.failure = null;
  clock += 10 * 60_000;
  const next = await device(t, server, pat, { storage, store, now: () => clock });
  for (let count = 0; count < 10 && server.tables.noticas_shared_lists.length; count++) await next.round(1);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  await next.round();
  assert.deepEqual([saved(next).sharing, next.titles('Groceries')], [undefined, ['milk', 'eggs']]);
});

test('a list taken back and shared again reaches the owner’s other device as the new shared list', async t => {
  const { server, pat, sam, hers, id, saved } = await sharedWithOne(t);
  const laptop = await device(t, server, pat);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  const again = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await hers.round();
  // The laptop never saw the list as her own in between: its pointer is to the shared list that is gone.
  await laptop.round();
  await laptop.round();
  assert.deepEqual([saved(laptop).sharedId, saved(laptop).shared.epoch, laptop.shared.pins(again).epoch], [again, 1, 1]);
  assert.deepEqual(laptop.titles('Groceries'), ['milk', 'eggs']);
  assert.deepEqual([laptop.notices, laptop.sync.recoveries(), laptop.shared.recoveries()], [[], [], []]);
});

// Every state a device's board shows the list in, in order.
function watch(target) {
  const seen = [];
  let board = target.board;
  Object.defineProperty(target, 'board', {
    get: () => board,
    set(next) {
      board = next;
      const list = next.categories.flatMap(category => category.lists).find(each => each.id === 'groceries');
      const state = !list ? 'missing' : list.unavailable ? 'unavailable' : list.sharedId ? 'shared' : 'own';
      if (seen.at(-1) !== state) seen.push(state);
    },
  });
  return seen;
}

test('a list that is taken back never leaves the board of either of the owner’s devices on the way', async t => {
  for (const how of ['leave', 'remove']) {
    const { server, pat, sam, hers, his, id, saved } = await sharedWithOne(t);
    his.act({ type: 'task.delete', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, taskId: 'milk' });
    await his.round();
    await hers.round();
    const laptop = await device(t, server, pat);
    const [first, second] = [watch(hers), watch(laptop)];
    // Both of her devices are open and look at the server at the same time.
    if (how === 'leave') await his.shared.leave(id);
    else await Promise.all([hers.shared.remove(id, sam.id), laptop.round(1)]);
    for (let count = 0; count < 8; count++) await Promise.all([hers.round(1), laptop.round(1)]);
    for (const [target, seen] of [[hers, first], [laptop, second]]) {
      assert.deepEqual(seen.filter(state => state !== 'shared'), ['own'], `${how}: the list went from shared to the owner’s own and was never away`);
      assert.deepEqual([saved(target).sharedId, saved(target).sharing, saved(target).tasks.map(item => item.id)], [undefined, undefined, ['eggs']]);
      assert.deepEqual(target.sync.workspace.trash.map(entry => entry.entity.id), ['milk'], 'what was deleted in the list is kept once');
      assert.equal(target.sync.status.mode, 'synced', 'nobody is asked anything');
      assert.deepEqual([target.notices, target.sync.recoveries(), target.shared.recoveries()], [[], [], []]);
      assert.ok(validateState(target.sync.workspace));
    }
    assert.deepEqual(server.tables.noticas_shared_lists, []);
  }
});
