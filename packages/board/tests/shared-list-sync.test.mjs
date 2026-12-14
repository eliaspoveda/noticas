import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSharedListContainer, encryptSharedList, InvalidSharedListError, ListGrantError, makeListGrant, newListKey,
  NewerWorkspaceError, SHARED_LIST_VERSION, stampSharedList, StaleListEpochError,
} from '../src/core.js';
import { memoryRecordStore } from './memory-record-store.mjs';
import { sharedListsServer } from './shared-lists-server.mjs';

const task = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });
const ok = async request => { const { data, error } = await request; if (error) throw Object.assign(new Error(error.message), error); return data; };
const titles = container => container.content.tasks.map(item => item.title);

// A list its owner made and shared with one editor, as the server holds it.
async function sharedList({ role = 'editor' } = {}) {
  const server = sharedListsServer();
  const [owner, member, stranger] = await Promise.all([server.account('owner@example.com'), server.account('member@example.com'), server.account('other@example.com')]);
  const id = crypto.randomUUID();
  const { key, epoch } = await newListKey();
  const grant = (to, as, signer = owner, from = { key, epoch }) => makeListGrant({
    listKey: from.key, signingKey: signer.keys.signingKey, listId: id, epoch: from.epoch, ownerId: owner.id, recipientId: to.id,
    recipientPublicKey: to.keys.publicKey, role: as,
  });
  const content = { version: 1, name: 'Groceries', tasks: [task('milk')], trash: [] };
  const revision = crypto.randomUUID();
  const own = await grant(owner, 'owner');
  await ok(owner.client.rpc('noticas_create_shared_list', {
    p_id: id, p_revision: revision, p_ciphertext: await encryptSharedList(key, { listId: id, revision, generation: 1, epoch }, content),
    p_wrapped_key: own.wrappedKey, p_signature: own.signature,
  }));
  await ok(owner.client.rpc('noticas_invite_to_list', { p_list_id: id, p_email: member.email, p_role: role }));
  const theirs = await grant(member, role);
  await ok(owner.client.rpc('noticas_add_list_member', {
    p_list_id: id, p_user_id: member.id, p_epoch: epoch, p_role: role, p_wrapped_key: theirs.wrappedKey, p_signature: theirs.signature,
  }));
  const pin = { owner: owner.id, signingKey: owner.keys.signingPublicKey, epoch };
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === id);
  const memberRow = account => server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.user_id === account.id);
  // What a change of key leaves on the server: the contents under the new key and a new grant for everyone.
  async function rotate() {
    const next = await newListKey(row().epoch + 1);
    const saved = row();
    const revision = crypto.randomUUID();
    Object.assign(saved, {
      epoch: next.epoch, revision, generation: saved.generation + 1,
      ciphertext: await encryptSharedList(next.key, { listId: id, revision, generation: saved.generation + 1, epoch: next.epoch }, content),
    });
    for (const account of [owner, member]) {
      const made = await grant(account, account === owner ? 'owner' : role, owner, next);
      Object.assign(memberRow(account), { epoch: next.epoch, wrapped_key: made.wrappedKey, signature: made.signature });
    }
    return next;
  }
  return { server, owner, member, stranger, id, key, epoch, grant, pin, row, memberRow, rotate, content };
}

// One device's copy of the list.
function device(list, account, options = {}) {
  const pinned = options.pin === null ? null : { ...list.pin, ...options.pin };
  const applied = [], floors = [];
  const container = createSharedListContainer({
    id: list.id, owner: account.id, client: account.client, store: options.store ?? memoryRecordStore(),
    pins: () => pinned, accountKeys: async () => account.keys,
    heads: async () => new Map((await ok(account.client.from('noticas_shared_lists').select('id,owner_id,epoch,revision'))).map(row => [row.id, row])),
    raiseFloor: epoch => { pinned.epoch = epoch; floors.push(epoch); },
    online: () => true, applied: change => applied.push(change), now: options.now,
  });
  const edit = change => container.save(stampSharedList(container.content, change(structuredClone(container.content)), options.now?.() ?? Date.now()));
  return { container, applied, floors, pinned, edit };
}

test('a shared list is read with the granted key, and an edit is saved for the others on it', async () => {
  const list = await sharedList();
  const hers = device(list, list.owner), his = device(list, list.member);
  await hers.container.check();
  await his.container.check();
  assert.deepEqual(titles(his.container), ['milk']);
  assert.equal(his.container.status.mode, 'synced');
  assert.equal(his.container.role, 'editor');
  assert.equal(hers.container.role, 'owner');
  // Opening the list from a board accepts the grant, which saving needs.
  assert.ok(list.memberRow(list.member).accepted_at);

  his.edit(content => { content.tasks.push(task('eggs')); return content; });
  assert.equal(his.container.hasPendingChanges, true);
  await his.container.check();
  assert.equal(his.container.hasPendingChanges, false);
  assert.equal(list.row().generation, 2);
  // The server holds only ciphertext.
  assert.ok(!list.row().ciphertext.includes('eggs'));
  await hers.container.check();
  assert.deepEqual(titles(hers.container), ['milk', 'eggs']);
  assert.equal(hers.applied.length, 2);
});

test('edits made on both sides at once are merged without asking anyone', async () => {
  const list = await sharedList();
  const hers = device(list, list.owner), his = device(list, list.member);
  await hers.container.check();
  await his.container.check();
  hers.edit(content => { content.tasks[0].details = '2 litres'; return content; });
  his.edit(content => { content.tasks[0].done = true; content.tasks.push(task('eggs')); return content; });
  await hers.container.check();
  // His save finds hers there, so the function answers with the row and his device merges and saves again.
  await his.container.check();
  assert.equal(his.container.hasPendingChanges, true);
  assert.equal(his.container.content.tasks[0].details, '2 litres');
  await his.container.check();
  assert.equal(his.container.status.mode, 'synced');
  await hers.container.check();
  for (const { container } of [hers, his]) {
    assert.deepEqual(titles(container), ['milk', 'eggs']);
    assert.deepEqual([container.content.tasks[0].details, container.content.tasks[0].done], ['2 litres', true]);
  }
  assert.equal(list.row().generation, 3);
});

test('a list that names another owner than the pinned one is refused', async () => {
  const list = await sharedList();
  const his = device(list, list.member);
  await his.container.check();
  // A server that hands the list to someone else, who signs a grant of a key they chose.
  const forged = await newListKey();
  const grant = await makeListGrant({
    listKey: forged.key, signingKey: list.stranger.keys.signingKey, listId: list.id, epoch: 1, ownerId: list.stranger.id,
    recipientId: list.member.id, recipientPublicKey: list.member.keys.publicKey, role: 'editor',
  });
  const revision = crypto.randomUUID();
  Object.assign(list.row(), {
    owner_id: list.stranger.id, revision, generation: 5,
    ciphertext: await encryptSharedList(forged.key, { listId: list.id, revision, generation: 5, epoch: 1 }, { ...list.content, tasks: [task('planted')] }),
  });
  Object.assign(list.memberRow(list.member), { wrapped_key: grant.wrappedKey, signature: grant.signature });
  await his.container.check();
  assert.equal(his.container.status.mode, 'error');
  assert.ok(his.container.status.error instanceof ListGrantError);
  assert.deepEqual(titles(his.container), ['milk']);

  // The same on a device that has not opened the list yet: nothing is read.
  const fresh = device(list, list.member);
  await fresh.container.check();
  assert.ok(fresh.container.status.error instanceof ListGrantError);
  assert.equal(fresh.container.content, null);
});

test('a grant the pinned owner did not sign as it stands is refused', async () => {
  const list = await sharedList();
  // The server swaps in a grant signed by someone else, while the row still names the owner.
  const forged = await list.grant(list.member, 'editor', list.stranger);
  Object.assign(list.memberRow(list.member), { wrapped_key: forged.wrappedKey, signature: forged.signature });
  const his = device(list, list.member);
  await his.container.check();
  assert.ok(his.container.status.error instanceof ListGrantError);
  assert.equal(his.container.content, null);
  // Nor a grant whose role the server raised: the role is part of what the owner signed.
  const viewer = await sharedList({ role: 'viewer' });
  viewer.memberRow(viewer.member).role = 'editor';
  const raised = device(viewer, viewer.member);
  await raised.container.check();
  assert.ok(raised.container.status.error instanceof ListGrantError);
  // And a device with nothing pinned opens nothing.
  const unpinned = device(list, list.member, { pin: null });
  await unpinned.container.check();
  assert.ok(unpinned.container.status.error instanceof ListGrantError);
});

test('a change of key raises the epoch floor, and nothing from below it is accepted again', async () => {
  const list = await sharedList();
  const his = device(list, list.member);
  await his.container.check();
  const before = { row: { ...list.row() }, grant: { ...list.memberRow(list.member) } };
  await list.rotate();
  await his.container.check();
  assert.equal(his.container.status.mode, 'synced');
  assert.deepEqual(his.floors, [2]);
  assert.equal(his.pinned.epoch, 2);

  // The server brings back the old key with the old contents and the old grant, which the owner did sign.
  Object.assign(list.row(), before.row, { revision: crypto.randomUUID() });
  Object.assign(list.memberRow(list.member), before.grant);
  await his.container.check();
  assert.equal(his.container.status.mode, 'error');
  assert.ok(his.container.status.error instanceof StaleListEpochError);

  // A device that starts from the saved floor refuses the old grant too, even where the row claims the new epoch.
  const restarted = device(list, list.member, { pin: { epoch: 2 } });
  list.row().epoch = 2;
  await restarted.container.check();
  assert.ok(restarted.container.status.error instanceof StaleListEpochError);
  assert.equal(restarted.container.content, null);
});

test('an account taken off a list finds it gone and keeps its copy', async () => {
  const list = await sharedList();
  const his = device(list, list.member);
  await his.container.check();
  his.edit(content => { content.tasks.push(task('eggs')); return content; });
  await ok(list.member.client.rpc('noticas_leave_list', { p_list_id: list.id }));
  await his.container.check();
  assert.equal(his.container.status.mode, 'gone');
  assert.deepEqual(titles(his.container), ['milk', 'eggs']);
  assert.equal(his.container.hasPendingChanges, false, 'nothing is left to upload');
});

test('someone who can only view is refused when saving, and contents that can’t be read are an error, not a wait', async () => {
  const list = await sharedList({ role: 'viewer' });
  const his = device(list, list.member);
  await his.container.check();
  assert.equal(his.container.role, 'viewer');
  his.edit(content => { content.tasks.push(task('eggs')); return content; });
  await his.container.check();
  assert.equal(his.container.status.mode, 'error');
  assert.equal(his.container.status.error.code, '42501');

  for (const [content, kind] of [[{ ...list.content, tasks: 'none' }, InvalidSharedListError], [{ ...list.content, version: SHARED_LIST_VERSION + 1 }, NewerWorkspaceError]]) {
    const other = await sharedList();
    const revision = crypto.randomUUID();
    Object.assign(other.row(), {
      revision, generation: 2, ciphertext: await encryptSharedList(other.key, { listId: other.id, revision, generation: 2, epoch: 1 }, content),
    });
    const reader = device(other, other.member);
    await reader.container.check();
    assert.ok(reader.container.status.error instanceof kind);
  }
  // Ciphertext that doesn't open with the granted key.
  const other = await sharedList();
  const wrong = await newListKey();
  const revision = crypto.randomUUID();
  Object.assign(other.row(), {
    revision, generation: 2, ciphertext: await encryptSharedList(wrong.key, { listId: other.id, revision, generation: 2, epoch: 1 }, other.content),
  });
  const reader = device(other, other.member);
  await reader.container.check();
  assert.equal(reader.container.status.mode, 'error');
  // A connection that fails is waited out.
  other.server.failure = () => ({ message: 'Failed to fetch' });
  const offline = device(list, list.owner);
  list.server.failure = () => ({ message: 'Failed to fetch' });
  await offline.container.check();
  assert.equal(offline.container.status.mode, 'waiting');
});

test('reminders never travel in a shared list, and times from a clock that runs ahead are capped', async () => {
  const list = await sharedList();
  const now = Date.now();
  const revision = crypto.randomUUID();
  const content = { ...list.content, tasks: [task('milk', { reminder: { date: '2030-01-01' }, at: { title: now + 9e9 } })] };
  Object.assign(list.row(), {
    revision, generation: 2, ciphertext: await encryptSharedList(list.key, { listId: list.id, revision, generation: 2, epoch: 1 }, content),
  });
  const his = device(list, list.member, { now: () => now });
  await his.container.check();
  assert.deepEqual(his.container.content.tasks, [task('milk', { at: { title: now } })]);
});
