// Moving items between a shared list and the person's own lists, the shared list's trash, reminders on shared
// tasks and the folder a shared list's pictures are kept in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardImages, createImageFiles, ImageQuotaError, newImage } from '../src/core.js';
import { pendingReminders } from '../src/reminder-alerts.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, pin, task } from './shared-lists-devices.mjs';
import { memoryRecordStore } from '../src/core.js';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const ownTitles = workspace => workspace.categories.flatMap(category => category.lists.flatMap(list => list.tasks.map(item => item.title)));
// The saves that reached the server, in order: 'list' for a shared list and 'workspace' for the workspace.
const saves = server => server.calls.flatMap(call => call.rpc === 'noticas_save_shared_list' ? ['list']
  : call.table === 'noticas_workspaces' && call.kind === 'update' ? ['workspace'] : []);

async function pair(t, { hers: herOptions, ...options } = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], options);
  const [hers, his] = await Promise.all([device(t, server, pat, herOptions), device(t, server, sam)]);
  pin(hers, list);
  pin(his, list);
  await hers.round();
  await his.round();
  const category = hers.board.categories[0].id, own = hers.board.categories[0].lists[0].id;
  return { server, pat, sam, list, hers, his, category, own };
}

test('a task moved into a shared list is saved there before it leaves the workspace, and its reminder stays the mover’s own', async t => {
  const { hers, his, list, server, category, own } = await pair(t);
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'cake', title: 'Cake' });
  hers.act({ type: 'task.reminder', categoryId: category, listId: own, taskId: 'cake', reminder: { date: '2030-03-04', time: '08:00', repeat: { every: 1, unit: 'day' } } });
  await hers.round();
  server.calls.length = 0;
  hers.act({ type: 'task.move', categoryId: category, listId: own, taskId: 'cake', toListId: hers.list('Groceries').id, index: 0 });
  assert.deepEqual(hers.titles('Groceries'), ['Cake', 'milk']);
  // The reminder moves into her workspace, on the pointer, and no longer repeats.
  assert.deepEqual(hers.list('Groceries').tasks[0].reminder, { date: '2030-03-04', time: '08:00' });
  assert.deepEqual(pointer(hers.sync.workspace, list.id).reminders, { cake: { date: '2030-03-04', time: '08:00' } });
  assert.equal(hers.sync.readNote('moves').length, 1, 'the move is noted until both sides are written on this device');
  await hers.round();
  assert.deepEqual(saves(server), ['list', 'workspace'], 'a copy, then a removal');
  assert.equal(hers.sync.readNote('moves'), null);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Cake', 'milk']);
  assert.equal(his.list('Groceries').tasks[0].reminder, undefined, 'her reminder is not his');
  assert.equal(ownTitles(hers.sync.workspace).includes('Cake'), false);
  // Her schedule is made from the board, so the shared task alerts her and only her.
  assert.deepEqual(pendingReminders(hers.shared.peek(), 0).map(reminder => reminder.id), ['cake']);
  assert.deepEqual(pendingReminders(his.shared.peek(), 0), []);
});

test('a task moved out of a shared list reaches the workspace first, and someone else’s edit keeps it in the list too', async t => {
  const { hers, his, server, category, own } = await pair(t, { tasks: [task('milk'), task('eggs')] });
  server.calls.length = 0;
  hers.act({ type: 'task.move', categoryId: category, listId: hers.list('Groceries').id, taskId: 'eggs', toListId: own, index: 0 });
  await hers.round();
  assert.deepEqual(saves(server), ['workspace', 'list']);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk']);
  // He renames milk while she moves it out: his edit keeps it in the list, and she keeps her copy.
  his.act({ type: 'task.edit', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, taskId: 'milk', title: 'Oat milk', details: '' });
  await his.round();
  hers.act({ type: 'task.move', categoryId: category, listId: hers.list('Groceries').id, taskId: 'milk', toListId: own, index: 0 });
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Oat milk']);
  assert.deepEqual(hers.titles('Groceries'), ['Oat milk']);
  assert.equal(ownTitles(hers.sync.workspace).includes('milk'), true, 'two copies are better than a lost edit');
  assert.equal(new Set(hers.board.categories.flatMap(each => each.lists.flatMap(each => each.tasks.map(item => item.id)))).size, 3, 'each has an ID of its own on her board');
});

test('items that went both ways between the workspace and a list still all arrive', async t => {
  const { hers, his, category, own } = await pair(t, { tasks: [task('milk')] });
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'cake', title: 'Cake' });
  await hers.round();
  hers.act({ type: 'task.move', categoryId: category, listId: own, taskId: 'cake', toListId: hers.list('Groceries').id, index: 0 });
  hers.act({ type: 'task.move', categoryId: category, listId: hers.list('Groceries').id, taskId: 'milk', toListId: own, index: 0 });
  await hers.round(5);
  assert.equal(hers.sync.hasPendingChanges, false);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Cake']);
  assert.deepEqual(ownTitles(hers.sync.workspace), ['milk']);
});

test('a move that was interrupted is finished when the app next runs', async t => {
  const storage = memoryStorage(), store = memoryRecordStore();
  const { hers, his, list, pat, server, category, own } = await pair(t, { hers: { storage, store } });
  // The device stopped after the workspace let go of the task and before the list's record was written.
  hers.sync.writeNote('moves', [{ key: 'a', from: '', to: list.id, items: [task('cake')] }]);
  // And once before the workspace was saved: the task is still in her own list, and already in the shared one.
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'tea', title: 'tea' });
  hers.act({ type: 'task.add', categoryId: category, listId: hers.list('Groceries').id, id: 'jam', title: 'jam' });
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'jam-1', title: 'jam' });
  await hers.shared.list(list.id).flush();
  hers.sync.writeNote('moves', [...hers.sync.readNote('moves'), { key: 'b', from: '', to: list.id, items: [task('tea')] }, { key: 'c', from: list.id, to: '', items: [task('jam-1')] }]);
  hers.sync.stop();
  hers.shared.stop();
  const again = await device(t, server, pat, { storage, store });
  await again.round();
  assert.deepEqual(again.titles('Groceries').sort(), ['cake', 'jam', 'milk', 'tea']);
  assert.deepEqual(ownTitles(again.sync.workspace), ['jam'], 'tea left her own list once the shared list held it');
  assert.equal(again.sync.readNote('moves'), null);
  await his.round();
  assert.deepEqual(his.titles('Groceries').sort(), ['cake', 'jam', 'milk', 'tea']);
});

test('one deletion from a shared list is deleted for good only by the list’s owner', async t => {
  const { hers, his, list, category } = await pair(t);
  his.act({ type: 'task.delete', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, taskId: 'milk' });
  his.act({ type: 'trash.purge', deletedId: 'milk' });
  assert.deepEqual(his.board.trash.map(entry => entry.entity.id), ['milk'], 'not his to delete for good');
  await his.round();
  await hers.round();
  assert.deepEqual(hers.board.trash.map(entry => [entry.entity.id, entry.shared, entry.categoryId]), [['milk', list.id, category]]);
  hers.act({ type: 'trash.purge', deletedId: 'milk', owned: [list.id] });
  await hers.round();
  await his.round();
  assert.deepEqual(his.board.trash, []);
});

test('a reminder for a shared task that someone else finished is dropped, without the person saving anything', async t => {
  const { hers, his, list } = await pair(t, { tasks: [task('milk'), task('eggs')] });
  const listId = his.list('Groceries').id, category = his.board.categories[0].id;
  his.act({ type: 'task.reminder', categoryId: category, listId, taskId: 'milk', reminder: { date: '2030-01-02' } });
  his.act({ type: 'task.reminder', categoryId: category, listId, taskId: 'eggs', reminder: { date: '2030-01-03' } });
  await his.round();
  hers.act({ type: 'task.toggle', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, taskId: 'milk' });
  await hers.round();
  await his.round();
  assert.deepEqual(pointer(his.sync.workspace, list.id).reminders, { eggs: { date: '2030-01-03' } });
  assert.deepEqual(pendingReminders(his.shared.peek(), 0).map(reminder => reminder.id), ['eggs']);
});

test('a shared list’s pictures belong in the list’s folder, and its contents wait for the ones this device owes it', async t => {
  let ready = false;
  const { hers, his, list, server, pat, sam, category, own } = await pair(t, { hers: { images: { copy: async () => {}, empty: async () => {}, ready: () => ready } } });
  const picture = newImage(800, 600), another = newImage(800, 600);
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'photo', title: 'Photo', images: [picture] });
  hers.act({ type: 'task.add', categoryId: category, listId: hers.list('Groceries').id, id: 'receipt', title: 'Receipt', images: [another] });
  hers.act({ type: 'task.delete', categoryId: category, listId: hers.list('Groceries').id, taskId: 'receipt' });
  assert.deepEqual([...boardImages(hers.board)].map(([id, { folders }]) => [id, folders]).sort(), [[picture.id, ['']], [another.id, [list.id]]].sort());
  ready = true;
  await hers.round();
  ready = false;
  hers.act({ type: 'task.move', categoryId: category, listId: own, taskId: 'photo', toListId: hers.list('Groceries').id, index: 0 });
  assert.deepEqual(boardImages(hers.board).get(picture.id).folders, [list.id]);
  // Until the folder has the picture, neither the list nor the removal from the workspace is uploaded.
  server.calls.length = 0;
  await hers.round();
  assert.deepEqual(saves(server), []);
  ready = true;
  await hers.round();
  assert.deepEqual(saves(server), ['list', 'workspace']);
  await his.round();
  assert.deepEqual(his.list('Groceries').tasks[0].images, [picture]);

  // Everyone on the list reads its folder; someone who can edit adds to it, and nobody else does.
  const file = new Uint8Array([1, 2, 3]);
  const folder = account => createImageFiles({ client: account.client, owner: account.id, folder: list.id });
  await folder(sam).upload(picture.id, file);
  assert.deepEqual([...server.files.keys()], [`${list.id}/${picture.id}`]);
  assert.deepEqual(await folder(pat).download(picture.id), file);
  assert.deepEqual((await folder(pat).list()).map(entry => entry.id), [picture.id]);
  const stranger = await server.account('kim@example.com');
  assert.equal(await folder(stranger).download(picture.id), null);
  await assert.rejects(folder(stranger).upload(another.id, file), error => error instanceof ImageQuotaError && error.shared === true);
});
