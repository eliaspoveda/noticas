// Devices for the shared lists tests: each is an account's sync engine and shared lists against the in-memory
// server, with the board an app would hold.
import { setTimeout as delay } from 'node:timers/promises';
import {
  createSharedLists, createSync, encryptSharedList, makeListGrant, newListKey, transition, uid,
} from '../src/core.js';
import { memoryRecordStore } from './memory-record-store.mjs';
import { withoutLessons } from './fixtures.mjs';

export const ok = async request => { const { data, error } = await request; if (error) throw Object.assign(new Error(error.message), error); return data; };
export const task = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });

/** Deletes a device's notes for good, as the starter workspace's would otherwise keep it version 8. */
export function dropNotes(self) {
  for (const category of self.board.categories) {
    for (const list of category.lists) {
      for (const item of list.tasks.filter(each => each.kind === 'note')) self.act({ type: 'task.delete', categoryId: category.id, listId: list.id, taskId: item.id });
    }
  }
  self.act({ type: 'trash.purge' });
}

export function memoryStorage() {
  return Object.create({
    getItem(name) { return this[name] ?? null; },
    setItem(name, value) { this[name] = value; },
    removeItem(name) { delete this[name]; },
  });
}

/**
 * One device of an account. `board` is what its app shows; `act` changes it as the app's dispatch does, and
 * `round` runs one check against the server.
 */
export async function device(t, server, account, { storage = memoryStorage(), store = memoryRecordStore(), now = Date.now, canApply = () => true, images = null, lists = {}, online = () => true } = {}) {
  const notices = [];
  /** @type {any} */
  const self = { account, storage, store, notices, board: null, uploads: 0 };
  const sync = createSync({
    storage, owner: account.id, client: account.client, readKey: async () => account.workspaceKey, canApply,
    applyWorkspace: workspace => { self.board = shared.board(workspace); },
    changed() {}, uploaded: () => { self.uploads++; }, online,
    beforeMerge: (base, mine, theirs) => shared.beforeMerge(base, mine, theirs),
    canUpload: () => shared.canUploadWorkspace(),
  });
  const shared = createSharedLists({
    sync, client: account.client, owner: account.id, store, accountKeys: async () => account.keys, now, online,
    changed: () => { self.board = shared.board(); },
    notice: notice => notices.push(notice), images, ...lists,
  });
  t.after(() => { sync.stop(); shared.stop(); });
  Object.assign(self, {
    sync, shared,
    /** Runs checks until nothing waits to go up or come down. */
    async round(times = 3) {
      for (let count = 0; count < times; count++) {
        await sync.refresh();
        await delay(0);
      }
    },
    act(action) {
      self.board = transition(self.board, { now: now(), ...action });
      if (!shared.save(self.board)) throw new Error(sync.error || 'not saved');
    },
    list: name => self.board.categories.flatMap(category => category.lists).find(list => list.name === name),
    titles: name => withoutLessons(self.list(name).tasks, account.id).map(item => item.title),
    category: name => self.board.categories.find(category => category.name === name),
  });
  await sync.start();
  await self.round(1);
  self.board = shared.board();
  return self;
}

/**
 * Makes a shared list on the server by hand, owned by `owner` and granted to `members` as editors, and returns
 * what a pointer to it pins.
 */
export async function makeSharedList(server, owner, members = [], { name = 'Groceries', tasks = [task('milk')], kind, role = 'editor' } = {}) {
  const id = uid();
  const { key, epoch } = await newListKey();
  const grant = (to, as) => makeListGrant({
    listKey: key, signingKey: owner.keys.signingKey, listId: id, epoch, ownerId: owner.id, recipientId: to.id, recipientPublicKey: to.keys.publicKey, role: as,
  });
  const content = { version: 1, name, ...(kind ? { kind } : {}), tasks, trash: [] };
  const revision = uid();
  const own = await grant(owner, 'owner');
  await ok(owner.client.rpc('noticas_create_shared_list', {
    p_id: id, p_revision: revision, p_ciphertext: await encryptSharedList(key, { listId: id, revision, generation: 1, epoch }, content),
    p_wrapped_key: own.wrappedKey, p_signature: own.signature,
  }));
  for (const member of members) {
    await ok(owner.client.rpc('noticas_invite_to_list', { p_list_id: id, p_email: member.email, p_role: role }));
    const theirs = await grant(member, role);
    await ok(owner.client.rpc('noticas_add_list_member', {
      p_list_id: id, p_user_id: member.id, p_epoch: epoch, p_role: role, p_wrapped_key: theirs.wrappedKey, p_signature: theirs.signature,
    }));
  }
  return { id, key, epoch, name, pins: { owner: owner.id, signingKey: owner.keys.signingPublicKey, epoch } };
}

/** Puts a pointer to a shared list into a device's first category, as accepting the list does. */
export function pin(target, list, { category = target.board.categories[0].id, id = uid() } = {}) {
  const saved = target.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(entry => entry.id !== category ? entry
      : { ...entry, lists: [...entry.lists, { id, name: list.name, tasks: [], sharedId: list.id, shared: { ...list.pins } }] }),
  }));
  if (!saved) throw new Error('The pointer was not saved.');
  target.board = target.shared.board();
  return id;
}

/**
 * What a change of key leaves on the server: the list's contents under a new key with the next epoch, and a new
 * grant for everyone in `people`, the owner first.
 */
export async function rotateKey(server, list, people, content) {
  const [owner] = people;
  const row = server.tables.noticas_shared_lists.find(entry => entry.id === list.id);
  const next = await newListKey(row.epoch + 1);
  const revision = uid();
  const generation = row.generation + 1;
  Object.assign(row, {
    epoch: next.epoch, revision, generation,
    ciphertext: await encryptSharedList(next.key, { listId: list.id, revision, generation, epoch: next.epoch }, content),
  });
  for (const account of people) {
    const grant = server.tables.noticas_list_members.find(entry => entry.list_id === list.id && entry.user_id === account.id);
    const made = await makeListGrant({
      listKey: next.key, signingKey: owner.keys.signingKey, listId: list.id, epoch: next.epoch, ownerId: owner.id, recipientId: account.id,
      recipientPublicKey: account.keys.publicKey, role: grant.role,
    });
    Object.assign(grant, { epoch: next.epoch, wrapped_key: made.wrappedKey, signature: made.signature });
  }
  return next;
}
