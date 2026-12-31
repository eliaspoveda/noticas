import test from 'node:test';
import assert from 'node:assert/strict';
import { ownWorkspace, restoredWorkspace, serializeBackup, SharedListError, validateState } from '../src/core.js';
import { memoryRecordStore } from './memory-record-store.mjs';
import { MAX_WORKSPACE_BYTES } from '../../core/src/workspace-backup.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, memoryStorage, ok, task } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);

// Pat, with a list of her own to share, and Sam.
async function people(t, { tasks = [task('milk'), task('eggs', { reminder: { date: '2030-01-01', repeat: { every: 1, unit: 'day' } } })] } = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  for (const item of [...tasks].reverse()) hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: item.id, title: item.title });
  for (const item of tasks) if (item.reminder) hers.act({ type: 'task.reminder', categoryId: category, listId: 'groceries', taskId: item.id, reminder: item.reminder });
  await hers.round();
  return { server, pat, sam, hers, his, category };
}

test('sharing a list moves its items into a shared list and leaves a pointer where the list was', async t => {
  const { server, pat, hers } = await people(t);
  const calls = [];
  server.failure = call => { if (call.rpc) calls.push(call.rpc); };
  const id = await hers.shared.share('groceries');
  await hers.round();
  // The list is where it was, with its items, and they are no longer in her workspace.
  const shown = hers.list('Groceries');
  assert.deepEqual([shown.id, shown.sharedId, hers.titles('Groceries')], ['groceries', id, ['milk', 'eggs']]);
  const saved = pointer(hers.sync.workspace, id);
  assert.deepEqual(saved.tasks, []);
  assert.equal(saved.sharing, undefined);
  assert.deepEqual(saved.shared, { owner: pat.id, signingKey: pat.keys.signingPublicKey, epoch: 1 });
  // The starter workspace's notes make it version 8, past the 3 a pointer needs.
  assert.equal(hers.sync.workspace.version, 8);
  assert.ok(validateState(hers.sync.workspace));
  // Her reminder stays hers, as a single alert, and is not in the list.
  assert.deepEqual(saved.reminders, { eggs: { date: '2030-01-01' } });
  assert.deepEqual(shown.tasks[1].reminder, { date: '2030-01-01' });
  assert.equal(hers.shared.role(id), 'owner');
  assert.deepEqual(calls.filter(name => name === 'noticas_create_shared_list').length, 1);
  const row = server.tables.noticas_shared_lists.find(entry => entry.id === id);
  assert.equal(row.owner_id, pat.id);
  assert.ok(!row.ciphertext.includes('milk'));
  // Sharing it again changes nothing.
  assert.equal(await hers.shared.share('groceries'), id);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
});

test('someone with an account is invited, sees who shared what, accepts, and both edit the list', async t => {
  const { server, pat, sam, hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, ' Sam@Example.com ');
  // The owner's record says who is on the list, with the key that was trusted for them.
  assert.deepEqual(pointer(hers.sync.workspace, id).shared.members, [{ id: sam.id, email: 'sam@example.com', role: 'editor', publicKey: sam.keys.publicKey }]);
  assert.deepEqual(await hers.shared.people(id), [{ id: sam.id, email: 'sam@example.com', role: 'editor', state: 'invited' }]);

  const [offer] = await his.shared.invites();
  assert.deepEqual([offer.name, offer.from, offer.role, offer.count], ['Groceries', 'pat@example.com', 'editor', 2]);
  // What he pins comes from this first grant.
  assert.deepEqual(offer.shared, { owner: pat.id, signingKey: pat.keys.signingPublicKey, epoch: 1, email: 'pat@example.com' });
  assert.equal(his.list('Groceries'), undefined, 'nothing is on his board before he accepts');
  const category = his.board.categories[1].id;
  await his.shared.accept(offer, category);
  await his.round();
  assert.deepEqual(his.board.categories[1].lists.at(-1).tasks.map(item => item.title), ['milk', 'eggs']);
  assert.deepEqual(pointer(his.sync.workspace, id).shared, offer.shared);
  assert.deepEqual(await his.shared.invites(), []);
  assert.equal((await hers.shared.people(id))[0].state, 'accepted');
  // Her reminder did not come along.
  assert.equal(his.list('Groceries').tasks[1].reminder, undefined);

  his.act({ type: 'task.add', categoryId: category, listId: his.list('Groceries').id, title: 'Bread' });
  hers.act({ type: 'task.toggle', categoryId: hers.board.categories[0].id, listId: 'groceries', taskId: 'milk' });
  await his.round();
  await hers.round();
  await his.round();
  for (const each of [hers, his]) {
    assert.deepEqual(each.titles('Groceries').sort(), ['Bread', 'eggs', 'milk']);
    assert.equal(each.list('Groceries').tasks.find(item => item.id === 'milk').done, true);
  }
  // Inviting him again changes nothing.
  await hers.shared.invite(id, 'sam@example.com');
  assert.equal(server.tables.noticas_list_members.filter(row => row.list_id === id).length, 2);
});

test('someone with an account who is invited is told by a push to their browsers: once, and once an hour for the same owner', async t => {
  const { server, sam, hers, category } = await people(t);
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, 'sam@example.com');
  await settle();
  assert.deepEqual(server.mail.pushes, [{ kind: 'invited', to: 'sam@example.com', from: 'pat@example.com' }]);
  assert.deepEqual(server.mail.notices, [], 'it never goes by email');
  // The owner's app asks after every grant, and the server tells him once.
  assert.deepEqual(server.calls.filter(call => call.invoke).map(call => [call.body.notice, call.body.userId]), [['invited', sam.id]]);
  await hers.shared.invite(id, 'sam@example.com');
  await settle();
  assert.equal(server.mail.pushes.length, 1);
  // A second list within the hour is asked about too, and is not a second push.
  hers.act({ type: 'list.add', categoryId: category, name: 'Books', id: 'books' });
  await hers.round();
  await hers.shared.share('books', { email: 'sam@example.com' });
  await settle();
  assert.equal(server.calls.filter(call => call.body?.notice === 'invited').length, 2);
  assert.equal(server.mail.pushes.length, 1);
});

test('an invite can be declined, and then nothing of the list reaches that account', async t => {
  const { server, hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, 'sam@example.com');
  const [offer] = await his.shared.invites();
  await his.shared.decline(offer);
  assert.deepEqual(await his.shared.invites(), []);
  assert.equal(server.tables.noticas_list_members.filter(row => row.list_id === id).length, 1);
  assert.equal((await hers.shared.people(id))[0].state, 'missing');
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.equal(his.sync.workspace.version, 8);
});

test('an address already on the list and a changed key are each refused with a reason', async t => {
  const { server, sam, hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await rejectsWith(hers.shared.invite(id, 'pat@example.com'), 'already');
  await rejectsWith(his.shared.invite(id, 'pat@example.com'), 'not-owner');
  await hers.shared.invite(id, 'sam@example.com');
  // Sam's account now shows another key than the one she first trusted for him.
  hers.act({ type: 'list.add', categoryId: hers.board.categories[0].id, name: 'Chores', id: 'chores' });
  const second = await hers.shared.share('chores');
  server.users.get(sam.id).publicKey = (await server.account()).keys.publicKey;
  await rejectsWith(hers.shared.invite(second, 'sam@example.com'), 'key-changed');
  assert.equal(server.tables.noticas_list_members.some(row => row.list_id === second && row.user_id === sam.id), false);
  assert.deepEqual(server.tables.noticas_list_invites, []);
  // The limits the server keeps come back as reasons too.
  server.limits.people = 1;
  await rejectsWith(hers.shared.invite(second, (await server.account('third@example.com')).email), 'full');
});

test('a list too large to be shared is refused before anything changes, and the limit on shared lists leaves the list as it was', async t => {
  const { server, hers, category } = await people(t);
  hers.act({ type: 'list.add', categoryId: category, name: 'Big', id: 'big' });
  for (let index = 0; index < 45; index++) hers.act({ type: 'task.add', categoryId: category, listId: 'big', title: `Task ${index}`, details: 'x'.repeat(9_900) });
  const before = hers.sync.workspace;
  await rejectsWith(hers.shared.share('big'), 'too-large');
  assert.equal(hers.sync.workspace, before);
  assert.equal(server.tables.noticas_shared_lists.length, 0);

  server.limits.owned = 0;
  await rejectsWith(hers.shared.share('groceries'), 'list-limit');
  const list = hers.sync.workspace.categories[0].lists.find(each => each.id === 'groceries');
  assert.equal(list.sharing, undefined);
  assert.equal(list.tasks.length, 2);
  assert.equal(hers.sync.workspace.version, 8);
});

test('sharing that is interrupted is finished the next time the app runs, and the list is made only once', async t => {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  const storage = memoryStorage(), store = memoryRecordStore();
  const first = await device(t, server, pat, { storage, store });
  const category = first.board.categories[0].id;
  first.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  first.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  // The connection drops as the list is being made: the request reaches the server, the answer never comes back.
  let dropped = false;
  server.failure = call => {
    if (call.rpc !== 'noticas_create_shared_list' || dropped) return undefined;
    dropped = true;
    queueMicrotask(() => { server.failure = null; ok(pat.client.rpc(call.rpc, call.args)); });
    return { message: 'Failed to fetch' };
  };
  await rejectsWith(first.shared.share('groceries'), 'offline');
  // The workspace has noted what was being done, and the list is still hers with its items.
  const noted = first.sync.workspace.categories[0].lists.find(each => each.id === 'groceries');
  assert.ok(noted.sharing.id);
  assert.equal(noted.tasks.length, 1);
  assert.equal(first.sync.workspace.version, 8);
  first.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'eggs', title: 'eggs' });
  await first.round();
  first.sync.stop();
  first.shared.stop();

  const again = await device(t, server, pat, { storage, store });
  for (let count = 0; count < 20 && !again.list('Groceries').sharedId; count++) await again.round(1);
  assert.equal(again.list('Groceries').sharedId, noted.sharing.id);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  await again.round();
  // What she added in between went into the shared list.
  assert.deepEqual(again.titles('Groceries'), ['eggs', 'milk']);
  assert.deepEqual(pointer(again.sync.workspace, noted.sharing.id).tasks, []);
  const other = await device(t, server, pat);
  await other.round();
  assert.deepEqual(other.titles('Groceries'), ['eggs', 'milk']);
});

test('unsent edits on another device go into the shared list by task, not into Review changes', async t => {
  const { server, pat, hers, category } = await people(t, { tasks: [task('milk'), task('eggs'), task('rice')] });
  const laptop = await device(t, server, pat);
  await laptop.round();
  // The laptop edits the list while the phone shares it; neither has seen the other's change.
  laptop.act({ type: 'task.edit', categoryId: category, listId: 'groceries', taskId: 'milk', title: 'Oat milk', details: '' });
  laptop.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'bread', title: 'Bread' });
  laptop.act({ type: 'task.delete', categoryId: category, listId: 'groceries', taskId: 'rice' });
  const id = await hers.shared.share('groceries');
  await hers.round();
  await laptop.round();
  assert.equal(laptop.sync.conflict, null);
  await laptop.round();
  await hers.round();
  for (const each of [hers, laptop]) {
    assert.equal(each.sync.conflict, null);
    assert.deepEqual(each.titles('Groceries').sort(), ['Bread', 'Oat milk', 'eggs']);
    assert.deepEqual(pointer(each.sync.workspace, id).tasks, []);
  }
  // What the laptop deleted is in her own trash, where it was put.
  assert.deepEqual(laptop.sync.workspace.trash.map(entry => entry.entity.id), ['rice']);

  // The other way round: the device that shared meets edits the other one uploaded first.
  hers.act({ type: 'list.add', categoryId: category, name: 'Chores', id: 'chores' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'chores', id: 'dust', title: 'Dust' });
  await hers.round();
  await laptop.round();
  laptop.act({ type: 'task.add', categoryId: category, listId: 'chores', id: 'mop', title: 'Mop' });
  laptop.act({ type: 'task.toggle', categoryId: category, listId: 'chores', taskId: 'dust' });
  await laptop.round();
  const chores = await hers.shared.share('chores');
  await hers.round();
  await laptop.round();
  await hers.round();
  for (const each of [hers, laptop]) {
    assert.equal(each.sync.conflict, null);
    assert.deepEqual(each.titles('Chores').sort(), ['Dust', 'Mop']);
    assert.equal(each.list('Chores').tasks.find(item => item.id === 'dust').done, true);
    assert.deepEqual(pointer(each.sync.workspace, chores).tasks, []);
  }
});

test('a list accepted on two devices at once is on the board once', async t => {
  const { server, sam, hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, 'sam@example.com');
  const laptop = await device(t, server, sam);
  const [[first], [second]] = await Promise.all([his.shared.invites(), laptop.shared.invites()]);
  await his.shared.accept(first, his.board.categories[0].id);
  await laptop.shared.accept(second, laptop.board.categories[1].id);
  await his.round();
  await laptop.round();
  await his.round();
  for (const each of [his, laptop]) {
    assert.equal(each.board.categories.flatMap(category => category.lists).filter(list => list.sharedId === id).length, 1);
    assert.deepEqual(each.titles('Groceries'), ['milk', 'eggs']);
  }
});

test('the owner deletes a list for everyone: it leaves both boards, and the other person keeps no copy', async t => {
  const { server, hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, 'sam@example.com');
  await his.shared.accept((await his.shared.invites())[0], his.board.categories[0].id);
  await his.round();
  await rejectsWith(his.shared.deleteForEveryone(id), 'not-owner');
  await hers.shared.deleteForEveryone(id);
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);
  assert.equal(hers.sync.workspace.version, 8);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual([his.sync.recoveries(), his.shared.recoveries()], [[], []]);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.kept, notice.reason]), [['gone', false, 'list_deleted']]);
});

test('a list deleted for everyone from a device that is behind keeps what the others wrote in the owner’s Recently deleted', async t => {
  const { hers, his } = await people(t);
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, 'sam@example.com');
  await his.shared.accept((await his.shared.invites())[0], his.board.categories[0].id);
  await his.round();
  // Sam adds a task that her device has not fetched yet, and her device holds one it has not sent.
  his.act({ type: 'task.add', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, id: 'bread', title: 'Bread' });
  await his.round();
  hers.act({ type: 'task.add', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, id: 'jam', title: 'Jam' });
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  const [entry] = hers.sync.workspace.trash.filter(each => each.kind === 'list');
  assert.deepEqual(entry.entity.tasks.map(item => item.title).sort(), ['Bread', 'Jam', 'eggs', 'milk']);
});

const noted = (target, id = 'groceries') => target.sync.workspace.categories.flatMap(category => category.lists).find(list => list.id === id);
// What a device does with a shared list's folder, in the order it did it among the requests to the server.
function folders(server) {
  const done = [];
  return {
    done,
    images: {
      copy: async (items, sharedId) => { done.push(['copy', sharedId, server.calls.map(call => call.rpc).filter(name => /invite_to_list|add_list_member/.test(name ?? ''))]); },
      empty: async sharedId => { done.push(['empty', sharedId]); },
      take: async (items, sharedId) => { done.push(['take', sharedId, items.flatMap(item => (item.images ?? []).map(image => image.id))]); },
      ready: () => true,
    },
  };
}

test('a list shared in order to invite someone stays the person’s own when the invite can’t go through', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const { done, images } = folders(server);
  const hers = await device(t, server, pat, { images });
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();

  // The list is full before anyone is on it, so the invite is refused.
  server.limits.people = 1;
  await rejectsWith(hers.shared.share('groceries', { email: 'sam@example.com' }), 'full');
  server.limits.people = 10;
  assert.deepEqual(server.tables.noticas_shared_lists, [], 'the shared list made for the invite is deleted again');
  assert.deepEqual(server.tables.noticas_list_invites, []);
  assert.deepEqual(done.map(([what]) => what), ['empty'], 'no picture was copied for an invite that could not go');
  assert.equal(noted(hers).sharing, undefined);
  assert.equal(noted(hers).sharedId, undefined);
  assert.deepEqual(noted(hers).tasks.map(item => item.title), ['milk']);
  assert.equal(hers.sync.workspace.version, 8);
  await hers.round();
  assert.deepEqual(await hers.store.ids(), []);
  assert.deepEqual(hers.notices, []);

  // Someone whose key is not the one first trusted for them is refused the same way.
  hers.act({ type: 'list.add', categoryId: category, name: 'Chores', id: 'chores' });
  await hers.shared.share('chores', { email: 'sam@example.com' });
  server.users.get(sam.id).publicKey = (await server.account()).keys.publicKey;
  await rejectsWith(hers.shared.share('groceries', { email: 'sam@example.com' }), 'key-changed');
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  assert.equal(noted(hers).sharing, undefined);
  assert.deepEqual(noted(hers).tasks.map(item => item.title), ['milk']);
});

test('a list shared with an invite becomes a shared list once the person holds their grant, pictures first', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const { done, images } = folders(server);
  const [hers, his] = await Promise.all([device(t, server, pat, { images }), device(t, server, sam)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  assert.equal(pointer(hers.sync.workspace, id).id, 'groceries');
  assert.deepEqual(pointer(hers.sync.workspace, id).shared.members.map(member => [member.email, member.role]), [['sam@example.com', 'editor']]);
  assert.equal(noted(hers).sharing, undefined);
  // The pictures went into the folder after the address was found to be someone's, and before the grant.
  assert.deepEqual(done, [['copy', id, ['noticas_invite_to_list']]]);
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.email, person.state]), [['sam@example.com', 'invited']]);
  const [offer] = await his.shared.invites();
  assert.equal(offer.name, 'Groceries');
  // Inviting the same person again changes nothing.
  await hers.shared.share('groceries', { email: 'sam@example.com' });
  assert.equal(pointer(hers.sync.workspace, id).shared.members.length, 1);
});

test('a list left half shared for an invite is taken back when the app next starts, not finished with nobody on it', async t => {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  const storage = memoryStorage(), store = memoryRecordStore();
  let clock = Date.now();
  const first = await device(t, server, pat, { storage, store, now: () => clock });
  const category = first.board.categories[0].id;
  first.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  first.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  // The connection drops once the list has been made: neither the invite nor taking the list back gets through.
  server.failure = call => ['noticas_invite_to_list', 'noticas_delete_shared_list'].includes(call.rpc) ? { message: 'Failed to fetch' } : undefined;
  await rejectsWith(first.shared.share('groceries', { email: 'sam@example.com' }), 'offline');
  server.failure = null;
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  assert.equal(noted(first).sharing.hold, true);
  assert.deepEqual(noted(first).tasks.map(item => item.title), ['milk'], 'the list is still hers, with its items');
  await first.round();
  first.sync.stop();
  first.shared.stop();

  // Started again right away, the note may still be another device at work, and is left alone.
  const soon = await device(t, server, pat, { storage, store, now: () => clock });
  await soon.round();
  assert.equal(noted(soon).sharing.hold, true);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  soon.sync.stop();
  soon.shared.stop();

  clock += 10 * 60_000;
  const later = await device(t, server, pat, { storage, store, now: () => clock });
  for (let count = 0; count < 20 && noted(later).sharing; count++) await later.round(1);
  assert.equal(noted(later).sharing, undefined);
  assert.equal(noted(later).sharedId, undefined);
  assert.deepEqual(noted(later).tasks.map(item => item.title), ['milk']);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  await later.round();
  assert.deepEqual(await store.ids(), []);
  assert.deepEqual(later.notices, []);
});

test('an invite that fails leaves nobody recorded on the list and no invite open', async t => {
  const { server, sam, hers } = await people(t);
  const id = await hers.shared.share('groceries');
  const members = () => pointer(hers.sync.workspace, id).shared.members;

  // The server refuses the grant.
  server.failure = call => call.rpc === 'noticas_add_list_member' ? { code: '22023', message: 'Invalid grant' } : undefined;
  await rejectsWith(hers.shared.invite(id, 'sam@example.com'), 'failed');
  server.failure = null;
  assert.equal(members(), undefined);
  assert.deepEqual(server.tables.noticas_list_invites, []);
  assert.deepEqual(await hers.shared.people(id), []);

  // The grant can't be made on this device: nothing was recorded for it.
  const keys = hers.account.keys;
  hers.account.keys = { ...keys, signingKey: keys.privateKey };
  await assert.rejects(hers.shared.invite(id, 'sam@example.com'));
  hers.account.keys = keys;
  assert.equal(members(), undefined);
  assert.deepEqual(server.tables.noticas_list_invites, []);

  // The connection drops and the server says the grant is not there: undone as well.
  server.failure = call => call.rpc === 'noticas_add_list_member' ? { message: 'Failed to fetch' } : undefined;
  await rejectsWith(hers.shared.invite(id, 'sam@example.com'), 'offline');
  server.failure = null;
  assert.equal(members(), undefined);
  assert.deepEqual(server.tables.noticas_list_invites, []);

  // The connection drops after the grant was stored: the person is on the list, and stays in the record.
  let dropped = false;
  server.failure = call => {
    if (call.rpc !== 'noticas_add_list_member' || dropped) return undefined;
    dropped = true;
    queueMicrotask(() => { server.failure = null; ok(hers.account.client.rpc(call.rpc, call.args)); });
    return { message: 'Failed to fetch' };
  };
  await hers.shared.invite(id, 'sam@example.com');
  assert.deepEqual(members().map(member => member.id), [sam.id]);
  assert.deepEqual((await hers.shared.people(id)).map(person => person.state), ['invited']);
});

test('when it can’t be told whether a grant was stored, the person stays in the owner’s record', async t => {
  const { server, sam, hers } = await people(t);
  const id = await hers.shared.share('groceries');
  // Nothing gets through after the invite was recorded.
  let down = false;
  server.failure = call => {
    down ||= call.rpc === 'noticas_add_list_member';
    return down ? { message: 'Failed to fetch' } : undefined;
  };
  await rejectsWith(hers.shared.invite(id, 'sam@example.com'), 'offline');
  server.failure = null;
  assert.deepEqual(pointer(hers.sync.workspace, id).shared.members.map(member => member.id), [sam.id]);
  assert.deepEqual((await hers.shared.people(id)).map(person => person.state), ['missing']);
  // Inviting them again finishes it.
  await hers.shared.invite(id, 'sam@example.com');
  assert.deepEqual((await hers.shared.people(id)).map(person => person.state), ['invited']);
});

// Pat's Groceries shared with Sam, who has it on his board. `images` are her device's picture folders.
async function sharedWithSam(t, { images = null } = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const [hers, his] = await Promise.all([device(t, server, pat, { images: images?.(server) }), device(t, server, sam)]);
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
  return { server, pat, sam, hers, his, category, id, add };
}

test('a list deleted for everyone goes to its owner’s Recently deleted as a list of their own, and to nobody else’s', async t => {
  const { server, hers, his, category, id, add } = await sharedWithSam(t);
  add(his, 'bread');
  his.act({ type: 'task.delete', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, taskId: 'milk' });
  await his.round();
  await hers.round();
  // What her device has not sent yet is kept with the rest.
  add(hers, 'salt');
  const where = hers.category(hers.board.categories[0].name).lists.findIndex(list => list.id === 'groceries');
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  assert.equal(hers.list('Groceries'), undefined);
  await hers.round();

  // Her trash holds the list as one of her own: the items as she saw them, her reminder, and nothing of the sharing.
  assert.equal(hers.sync.workspace.trash.length, 1);
  const [entry] = hers.sync.workspace.trash;
  assert.deepEqual([entry.kind, entry.categoryId, entry.index, entry.entity.id, entry.entity.name], ['list', category, where, 'groceries', 'Groceries']);
  assert.deepEqual(entry.entity.tasks.map(item => [item.id, item.title, item.reminder]), [['salt', 'salt', undefined], ['bread', 'bread', undefined], ['eggs', 'eggs', { date: '2030-01-01' }]]);
  assert.deepEqual(Object.keys(entry.entity).filter(key => ['sharedId', 'shared', 'reminders', 'at', 'unavailable'].includes(key)), []);
  assert.equal(entry.entity.tasks.some(item => 'at' in item), false);
  assert.ok(validateState(hers.sync.workspace));
  assert.equal(hers.sync.workspace.version, 8);
  assert.deepEqual([hers.sync.recoveries(), hers.shared.recoveries(), hers.notices], [[], [], []]);
  // The task Sam deleted from the list is not in her Recently deleted on its own any more.
  assert.deepEqual(hers.board.trash.map(each => each.entity.id), ['groceries']);

  // Restored, it is a list of her own again, where it was, and nobody else has it.
  hers.act({ type: 'undo', deletedId: 'groceries' });
  await hers.round();
  const restored = hers.list('Groceries');
  assert.deepEqual([restored.id, restored.sharedId, restored.shared, hers.titles('Groceries')], ['groceries', undefined, undefined, ['salt', 'bread', 'eggs']]);
  assert.deepEqual(hers.sync.workspace.categories[0].lists.find(list => list.id === 'groceries').tasks.map(item => item.id), ['salt', 'bread', 'eggs']);
  assert.deepEqual(server.tables.noticas_shared_lists, []);

  // Sam has lost the list, and nothing of it is in his Recently deleted or kept as a copy.
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual([his.sync.workspace.trash ?? [], his.board.trash ?? [], his.sync.recoveries(), his.shared.recoveries(), await his.store.ids()], [[], [], [], [], []]);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.kept, notice.reason]), [['gone', false, 'list_deleted']]);
});

test('the pictures of a list deleted for everyone are copied to its owner before the list and its folder go', async t => {
  let done;
  const { server, hers, id } = await sharedWithSam(t, { images: server => { const made = folders(server); done = made.done; return made.images; } });
  done.length = 0;
  const calls = [];
  server.failure = call => { if (call.rpc === 'noticas_delete_shared_list') done.push(['delete', id]); calls.push(call); };
  await hers.shared.deleteForEveryone(id);
  assert.deepEqual(done.map(([what]) => what), ['take', 'delete', 'empty']);
  assert.equal(hers.sync.workspace.trash.length, 1);
});

test('a failed delete RPC never empties the shared list image folder', async t => {
  let done;
  const { server, hers, id } = await sharedWithSam(t, { images: server => { const made = folders(server); done = made.done; return made.images; } });
  done.length = 0;
  server.failure = call => call.rpc === 'noticas_delete_shared_list' ? { message: 'Failed to fetch' } : null;
  await rejectsWith(hers.shared.deleteForEveryone(id), 'offline');
  assert.deepEqual(done.map(([what]) => what), ['take'], 'images.empty must not run when DB delete fails');
});

test('a list is not deleted for everyone while its pictures can’t be copied to its owner', async t => {
  const { server, hers, his, id } = await sharedWithSam(t, {
    images: () => ({ copy: async () => {}, empty: async () => {}, ready: () => true, take: async () => { throw new TypeError('Failed to fetch'); } }),
  });
  await rejectsWith(hers.shared.deleteForEveryone(id), 'offline');
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
  assert.deepEqual(hers.sync.workspace.trash ?? [], []);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk', 'eggs']);
});

test('a list deleted for everyone whose items share an ID with the owner’s own gets new IDs in Recently deleted', async t => {
  const { hers, category, id } = await sharedWithSam(t);
  // Something of her own takes an ID the shared list uses, as after a backup from before the list was shared.
  hers.act({ type: 'list.add', categoryId: category, name: 'Chores', id: 'chores' });
  hers.act({ type: 'task.subtask.add', categoryId: category, listId: 'groceries', taskId: 'milk', id: 'oat', title: 'oat' });
  await hers.round();
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(each => ({ ...each, lists: each.lists.map(list => list.id === 'chores' ? { ...list, tasks: [task('milk')] } : list) })),
  })));
  await hers.shared.deleteForEveryone(id);
  const [entry] = hers.sync.workspace.trash;
  const ids = entry.entity.tasks.map(item => item.id);
  assert.equal(ids.includes('milk'), false);
  assert.deepEqual(entry.entity.tasks.map(item => item.title), ['milk', 'oat', 'eggs']);
  assert.equal(entry.entity.tasks[1].parentId, ids[0], 'a subtask still belongs to its task');
  assert.ok(validateState(hers.sync.workspace));
});

test('a shared list this device can’t read is deleted for everyone with nothing kept', async t => {
  const { server, pat, id } = await sharedWithSam(t);
  // Another of her devices, which has the pointer and never got the list's contents.
  server.failure = call => call.table === 'noticas_shared_lists' && call.kind === 'select' ? { message: 'Failed to fetch' } : null;
  const laptop = await device(t, server, pat);
  assert.equal(laptop.list('Groceries').unavailable !== undefined, true);
  // It still can't read it when the list is deleted.
  assert.equal(await laptop.shared.deleteForEveryone(id), false);
  server.failure = null;
  assert.deepEqual([server.tables.noticas_shared_lists, laptop.sync.workspace.trash ?? []], [[], []]);
});

// The server deletes the list and the answer never arrives.
const loseDeleteAnswer = (server, id) => {
  server.failure = call => {
    if (call.rpc !== 'noticas_delete_shared_list') return null;
    server.failure = null;
    server.tables.noticas_shared_lists.splice(server.tables.noticas_shared_lists.findIndex(row => row.id === id), 1);
    server.tables.noticas_list_members = server.tables.noticas_list_members.filter(row => row.list_id !== id);
    return { message: 'Failed to fetch' };
  };
};
const deleteNotes = workspace => workspace.trash.filter(entry => entry.kind === 'list' && entry.entity.sharing);

test('a list deleted for everyone whose answer is lost is still in its owner’s Recently deleted, and the delete is finished', async t => {
  const { server, pat, hers, his, id, add } = await sharedWithSam(t);
  add(hers, 'salt');
  loseDeleteAnswer(server, id);
  assert.equal(await hers.shared.deleteForEveryone(id), true, 'the list is kept, and the rest is finished later');
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);
  assert.deepEqual(hers.sync.workspace.trash.map(entry => [entry.kind, entry.entity.name, entry.entity.tasks.map(item => item.title)]), [['list', 'Groceries', ['salt', 'milk', 'eggs']]]);
  assert.ok(validateState(hers.sync.workspace));
  assert.deepEqual([hers.sync.recoveries(), hers.shared.recoveries()], [[], []]);
  // Another of her devices finishes the delete it finds noted, and the note goes.
  const laptop = await device(t, server, pat);
  for (let count = 0; count < 5 && deleteNotes(laptop.sync.workspace).length; count++) await laptop.round(1);
  assert.deepEqual(deleteNotes(laptop.sync.workspace), []);
  await laptop.round();
  await hers.round();
  assert.deepEqual(deleteNotes(hers.sync.workspace), []);
  assert.deepEqual(hers.sync.workspace.trash.map(entry => entry.entity.name), ['Groceries']);
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
});

test('a list deleted for everyone stays where it was when the server still has it after a failed delete', async t => {
  const { server, hers, his, id } = await sharedWithSam(t);
  server.failure = call => call.rpc === 'noticas_delete_shared_list' ? { message: 'Failed to fetch' } : null;
  await rejectsWith(hers.shared.deleteForEveryone(id), 'offline');
  server.failure = null;
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
  assert.deepEqual([hers.sync.workspace.trash, hers.sync.recoveries(), hers.notices], [[], [], []]);
  await hers.round();
  await his.round();
  assert.deepEqual([hers.list('Groceries').sharedId, his.titles('Groceries')], [id, ['milk', 'eggs']]);
  // Tried again, it goes.
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  assert.deepEqual([server.tables.noticas_shared_lists, deleteNotes(hers.sync.workspace)], [[], []]);
});

test('a list deleted for everyone stays shared until its server copy is gone, and is deleted on the next start if it was not', async t => {
  const { server, pat, hers, his, id } = await sharedWithSam(t);
  // The connection drops at the server's delete: whether it went through can't be told, so the list stays in her
  // trash with a note, and Sam keeps it for now.
  let down = false;
  server.failure = call => {
    down ||= call.rpc === 'noticas_delete_shared_list';
    return down ? { message: 'Failed to fetch' } : null;
  };
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  await hers.round();
  assert.equal(server.tables.noticas_shared_lists.length, 1);
  assert.equal(deleteNotes(hers.sync.workspace).length, 1);
  server.failure = null;
  const again = await device(t, server, pat, { storage: hers.storage, store: hers.store });
  for (let count = 0; count < 5 && server.tables.noticas_shared_lists.length; count++) await again.round(1);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  await again.round();
  assert.deepEqual(deleteNotes(again.sync.workspace), []);
  // Restored, it is a list of her own with nothing of the sharing on it.
  again.act({ type: 'undo', deletedId: 'groceries' });
  assert.deepEqual([again.list('Groceries').sharing, again.list('Groceries').sharedId], [undefined, undefined]);
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
});

test('a list deleted for everyone into a full trash makes room in it as any deletion does', async t => {
  const { server, hers, category, id } = await sharedWithSam(t);
  const deleted = Date.now() - 1000;
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace,
    trash: Array.from({ length: 200 }, (_, index) => ({ kind: 'task', entity: task(`old-${index}`), categoryId: category, listId: 'gone', index: 0, deleted: deleted + index })),
  })));
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
  assert.ok(validateState(hers.sync.workspace));
  assert.equal(hers.sync.workspace.trash.length, 200);
  assert.deepEqual([hers.sync.workspace.trash[0].entity.id, hers.sync.workspace.trash.at(-1).entity.name], ['old-1', 'Groceries']);
});

test('a list is not deleted for everyone when its owner’s workspace has no room for it', async t => {
  const { server, hers, his, category, id } = await sharedWithSam(t);
  // The list takes more room in her trash than its pointer does on her board.
  hers.act({ type: 'task.edit', categoryId: category, listId: 'groceries', taskId: 'milk', title: 'milk', details: 'y'.repeat(5000) });
  await hers.round();
  // Her own lists fill her workspace to a few hundred bytes short of its limit.
  const fill = size => hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(each => each.id !== category ? each : { ...each, lists: [...each.lists.filter(list => list.id !== 'full'), {
      id: 'full', name: 'Full', tasks: Array.from({ length: Math.ceil(size / 9000) }, (_, index) => task(`full-${index}`, { details: 'x'.repeat(Math.min(9000, size - index * 9000)) })),
    }] }),
  }));
  const used = () => new TextEncoder().encode(serializeBackup(hers.sync.workspace)).byteLength;
  let size = Math.floor((MAX_WORKSPACE_BYTES - used()) * 0.95);
  assert.ok(fill(size));
  for (let count = 0; count < 8; count++) assert.ok(fill(size += Math.floor((MAX_WORKSPACE_BYTES - 40 - used()) * 0.8)));
  assert.ok(MAX_WORKSPACE_BYTES - used() < 100);
  await rejectsWith(hers.shared.deleteForEveryone(id), 'not-saved');
  assert.equal(server.tables.noticas_shared_lists.length, 1, 'nothing is deleted');
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk', 'eggs']);
});

test('a backup exported while a list is being shared holds it as a list of the person’s own, with no note, and restoring it shares nothing and deletes nothing', async t => {
  const { server, hers, category } = await people(t);
  // The connection drops while the list is being shared: the list carries its note.
  server.failure = call => call.rpc === 'noticas_create_shared_list' ? { message: 'Failed to fetch' } : null;
  await assert.rejects(hers.shared.share('groceries'));
  server.failure = null;
  const noted = hers.sync.workspace.categories[0].lists.find(list => list.id === 'groceries');
  assert.ok(noted.sharing);
  const backup = ownWorkspace(hers.board);
  const own = backup.categories[0].lists.find(list => list.id === 'groceries');
  assert.deepEqual([own.sharing, own.tasks.map(item => item.title)], [undefined, ['milk', 'eggs']]);
  // Restored over a workspace in which the list is shared by now, it comes back beside it with IDs of its own.
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await hers.round();
  const restored = restoredWorkspace(backup, hers.board);
  assert.ok(validateState(restoredWorkspace(backup, hers.sync.workspace)));
  assert.ok(hers.shared.save(restored));
  await hers.round();
  hers.board = hers.shared.board();
  const lists = hers.board.categories.find(each => each.id === category).lists.filter(list => list.name === 'Groceries');
  assert.deepEqual(lists.map(list => [list.sharedId, list.sharing, list.tasks.map(item => item.title)]), [[id, undefined, ['milk', 'eggs']], [undefined, undefined, ['milk', 'eggs']]]);
  assert.notEqual(lists[1].id, 'groceries');
  assert.equal(server.tables.noticas_shared_lists.length, 1, 'the shared list is still there');
  assert.ok(validateState(hers.sync.workspace));
});

test('a restored backup keeps a list deleted for everyone whose shared list is still to be deleted, and the delete is finished', async t => {
  const { server, hers, id } = await sharedWithSam(t);
  const backup = ownWorkspace(hers.board);
  let down = false;
  server.failure = call => {
    down ||= call.rpc === 'noticas_delete_shared_list';
    return down ? { message: 'Failed to fetch' } : null;
  };
  await hers.shared.deleteForEveryone(id);
  server.failure = null;
  // The backup, from before the delete, holds the list as it was before it was shared.
  assert.ok(hers.shared.save(restoredWorkspace(backup, hers.board)));
  assert.ok(validateState(hers.sync.workspace));
  const notes = hers.sync.workspace.trash.filter(entry => entry.kind === 'list' && entry.entity.sharing?.id === id);
  assert.equal(notes.length, 1, 'the delete for everyone is still noted');
  const again = await device(t, server, hers.account, { storage: hers.storage, store: hers.store });
  for (let count = 0; count < 5 && server.tables.noticas_shared_lists.length; count++) await again.round(1);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
});

test('restoring a recovery copy of the workspace that holds pointers keeps one pointer for each shared list', async t => {
  const { hers, id } = await sharedWithSam(t);
  const copy = structuredClone(hers.sync.workspace);
  const restored = restoredWorkspace(copy, hers.board);
  assert.deepEqual(restored.categories.flatMap(each => each.lists).filter(list => list.sharedId === id).length, 1);
  assert.ok(hers.shared.save(restored));
  assert.ok(validateState(hers.sync.workspace));
  hers.board = hers.shared.board();
  assert.deepEqual(hers.titles('Groceries'), ['milk', 'eggs']);
});

test('a copy kept of a shared list on the device of someone it was shared with goes when the list is deleted for everyone', async t => {
  const many = Array.from({ length: 201 }, (_, index) => task(`item-${index}`));
  const { server, hers, his, category } = await people(t, { tasks: many });
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await his.shared.accept((await his.shared.invites())[0], his.board.categories[0].id);
  await his.round();
  await hers.round();
  // Pat deletes more than the list's trash can hold in one go, so Sam's device keeps a copy of the list first.
  const listId = hers.list('Groceries').id;
  for (const item of many) hers.act({ type: 'task.delete', categoryId: category, listId, taskId: item.id });
  await hers.round();
  await his.round();
  assert.equal(his.sync.recoveries().length + his.shared.recoveries().length, 1);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.kept]), [['emptied', true]]);

  // Then she deletes it for everyone: nothing of it stays with Sam, that copy included.
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.deepEqual([his.sync.recoveries(), his.shared.recoveries()], [[], []]);
  assert.deepEqual(server.tables.noticas_shared_lists, []);
});

test('inviting a new member immediately after removing another uses the rotated epoch key', async t => {
  const { server, hers, sam, id } = await sharedWithSam(t);
  const alex = await server.account('alex@example.com');
  const bob = await server.account('bob@example.com');
  await hers.shared.invite(id, 'alex@example.com');
  const alexDev = await device(t, server, alex);
  await alexDev.shared.accept((await alexDev.shared.invites())[0], alexDev.board.categories[0].id);
  await alexDev.round();
  await hers.round();

  // Remove Sam (rotates list epoch 1 -> 2), then immediately invite Bob without an intervening sync round.
  await hers.shared.remove(id, sam.id);
  await hers.shared.invite(id, 'bob@example.com');

  const bobGrant = server.tables.noticas_list_members.find(r => r.list_id === id && r.user_id === bob.id);
  assert.equal(bobGrant?.epoch, 2, 'Bob receives a grant for the newly rotated epoch 2');
});
