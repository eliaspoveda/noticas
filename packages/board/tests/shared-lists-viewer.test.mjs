// A list shared to view only: the person's devices know it without asking the server, and don't change it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateState } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, pin, task } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);

// Pat's Groceries, shared with Sam in `role`, on a device of his.
async function sharedWithSam(t, role, options = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk')], role });
  const his = await device(t, server, sam, options);
  pin(his, list);
  await his.round();
  return { server, pat, sam, list, his };
}

test('a list shared to view only says so on its pointer, so a device that can’t read the grant knows the role', async t => {
  const storage = memoryStorage();
  const { server, sam, list, his } = await sharedWithSam(t, 'viewer', { storage });
  assert.equal(his.shared.role(list.id), 'viewer');
  assert.equal(pointer(his.sync.workspace, list.id).shared.viewer, true);
  assert.equal(validateState(his.sync.workspace), true);
  await his.round();
  // Another device of his, which can't reach the server's grants.
  server.failure = call => call.table === 'noticas_list_members' ? { message: 'Failed to fetch' } : undefined;
  const other = await device(t, server, sam);
  await other.round();
  assert.equal(other.shared.role(list.id), 'viewer');
  // A list he can edit carries no note, and its role is not known until the grant is read.
  server.failure = null;
  const editing = await sharedWithSam(t, 'editor');
  assert.equal(pointer(editing.his.sync.workspace, editing.list.id).shared.viewer, undefined);
  assert.equal(editing.his.shared.role(editing.list.id), 'editor');
});

test('the note goes when a grant says the person can edit, and stays gone when it meets a device that still has it', async t => {
  const { list, his } = await sharedWithSam(t, 'viewer');
  const noted = his.sync.workspace;
  assert.equal(pointer(noted, list.id).shared.viewer, true);
  const { viewer: _, ...pinned } = pointer(noted, list.id).shared;
  const cleared = { ...noted, categories: noted.categories.map(category => ({ ...category, lists: category.lists.map(each => each.sharedId === list.id ? { ...each, shared: pinned } : each) })) };
  // One device took the note off; the other changed something else.
  const renamed = { ...noted, categories: noted.categories.map((category, index) => index ? category : { ...category, name: 'Home' }) };
  for (const [mine, theirs] of [[cleared, renamed], [renamed, cleared]]) {
    const merged = mergeWorkspace(noted, mine, theirs).workspace;
    assert.equal(pointer(merged, list.id).shared.viewer, undefined);
    assert.equal(validateState(merged), true);
  }
  assert.equal(pointer(mergeWorkspace(noted, renamed, noted).workspace, list.id).shared.viewer, true);
});

// S26: the server refuses a viewer's save, so the device doesn't make one.
test('a board that changes a view-only list is refused before anything is saved, and the list stays readable', async t => {
  const { server, list, his } = await sharedWithSam(t, 'viewer');
  const category = his.board.categories[0].id, groceries = his.list('Groceries').id;
  const own = his.board.categories[0].lists.find(each => !each.sharedId);
  his.act({ type: 'task.add', categoryId: category, listId: own.id, id: 'bank', title: 'Call the bank' });
  await his.round();
  const before = his.board;
  const changes = [
    { type: 'task.add', categoryId: category, listId: groceries, id: 'butter', title: 'Butter' },
    { type: 'task.toggle', categoryId: category, listId: groceries, taskId: 'milk' },
    { type: 'task.delete', categoryId: category, listId: groceries, taskId: 'milk' },
    { type: 'list.rename', categoryId: category, listId: groceries, name: 'Food' },
    // Into the list, and out of it.
    { type: 'task.move', categoryId: category, listId: own.id, taskId: 'bank', toCategoryId: category, toListId: groceries, index: 0 },
    { type: 'task.move', categoryId: category, listId: groceries, taskId: 'milk', toCategoryId: category, toListId: own.id, index: 0 },
  ];
  const { transition } = await import('../src/core.js');
  for (const change of changes) {
    const next = transition(before, { now: Date.now(), ...change });
    assert.notEqual(next, before, change.type);
    assert.equal(his.shared.viewOnly(next)?.sharedId, list.id, change.type);
    assert.equal(his.shared.save(next), false, `${change.type} is not saved`);
  }
  await his.round();
  assert.equal(server.calls.some(call => call.rpc === 'noticas_save_shared_list'), false, 'nothing went to the server');
  his.board = his.shared.board();
  assert.deepEqual([his.titles('Groceries'), his.list('Groceries').unavailable, his.titles(own.name)], [['milk'], undefined, ['Call the bank']]);
  assert.equal(his.shared.list(list.id).status.mode, 'synced');

  // His own reminder on a task of the list is his, and so is where the list sits and everything in his own lists.
  for (const change of [
    { type: 'task.reminder', categoryId: category, listId: groceries, taskId: 'milk', reminder: { date: '2031-05-06', time: '07:30' } },
    { type: 'task.add', categoryId: category, listId: own.id, id: 'plants', title: 'Water the plants' },
  ]) {
    assert.equal(his.shared.viewOnly(transition(his.board, { now: Date.now(), ...change })), null, change.type);
    his.act(change);
  }
  await his.round();
  assert.deepEqual(his.list('Groceries').tasks[0].reminder, { date: '2031-05-06', time: '07:30' });
});

test('a list the person can edit is never taken for view only', async t => {
  const { his } = await sharedWithSam(t, 'editor');
  const category = his.board.categories[0].id;
  const { transition } = await import('../src/core.js');
  const change = { type: 'task.add', categoryId: category, listId: his.list('Groceries').id, id: 'butter', title: 'Butter' };
  assert.equal(his.shared.viewOnly(transition(his.board, { now: Date.now(), ...change })), null);
  his.act(change);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Butter', 'milk']);
});

// Review of S26: every change to the board drops deletions past their 30 days from each shared list's trash too.
test('a view-only list whose old deletions fall out of the trash doesn’t keep the person from changing their own lists', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk'), task('eggs')], role: 'viewer' });
  const hers = await device(t, server, pat);
  pin(hers, list);
  await hers.round();
  hers.board = hers.shared.board();
  hers.act({ type: 'task.delete', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, taskId: 'milk' });
  await hers.round();
  let clock = Date.now();
  const his = await device(t, server, sam, { now: () => clock });
  pin(his, list);
  await his.round();
  his.board = his.shared.board();
  assert.equal(his.board.trash.some(entry => entry.shared === list.id), true, 'her deletion is in the list’s trash');
  const { transition } = await import('../src/core.js');
  const category = his.board.categories[0].id;
  const own = his.board.categories[0].lists.find(each => !each.sharedId);
  // 31 days on, any change to his board leaves her deletion out of it.
  clock += 31 * 24 * 60 * 60 * 1000;
  const change = { type: 'task.add', categoryId: category, listId: own.id, id: 'bank', title: 'Call the bank' };
  const next = transition(his.board, { now: clock, ...change });
  assert.equal(next.trash.some(entry => entry.shared === list.id), false);
  assert.equal(his.shared.viewOnly(next), null, 'his own list is his to change');
  his.act(change);
  await his.round();
  assert.deepEqual(his.titles(own.name), ['Call the bank']);
  // The list's trash is not his to save either: nothing goes to the server, and the list stays readable.
  assert.equal(server.calls.some(call => call.caller === sam.id && call.rpc === 'noticas_save_shared_list'), false);
  assert.equal(his.shared.list(list.id).status.mode, 'synced');
  assert.deepEqual([his.titles('Groceries'), his.list('Groceries').unavailable], [['eggs'], undefined]);
  // A change to the list itself is still refused.
  const edit = transition(his.board, { now: clock, type: 'task.toggle', categoryId: category, listId: his.list('Groceries').id, taskId: 'eggs' });
  assert.equal(his.shared.viewOnly(edit)?.sharedId, list.id);
  assert.equal(his.shared.save(edit), false);
});
