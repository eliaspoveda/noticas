// People going from a shared list: someone it was shared with leaves it, or its owner takes them off it. Either
// way the list's key is changed by the owner's device, so that what is written afterwards can't be read with the
// key the person who went still holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptSharedList, SharedListError } from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);

// Pat's Groceries, shared with Sam and Kim, who both have it on their boards.
async function shared(t, { lists } = {}) {
  const server = sharedListsServer();
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const [hers, his, kims] = await Promise.all([device(t, server, pat, { lists }), device(t, server, sam), device(t, server, kim)]);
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
