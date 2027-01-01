// Moving items between a shared list and the person's own lists, the shared list's trash, reminders on shared
// tasks and the folder a shared list's pictures are kept in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boardImages, createImageFiles, ImageQuotaError, newImage, ownWorkspace, serializeBackup, starterImage, STORAGE_CONFLICT } from '../src/core.js';
import { encodeWorkspaceData, MAX_WORKSPACE_BYTES } from '../../core/src/workspace-backup.js';
import { pendingReminders } from '../src/reminder-alerts.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, pin, task } from './shared-lists-devices.mjs';
import { memoryRecordStore } from './memory-record-store.mjs';
import { withoutLessons } from './fixtures.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const ownTitles = (workspace, owner) => workspace.categories.flatMap(category => category.lists.flatMap(list => withoutLessons(list.tasks, owner).map(item => item.title)));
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
  assert.equal(ownTitles(hers.sync.workspace, hers.account.id).includes('Cake'), false);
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
  assert.equal(ownTitles(hers.sync.workspace, hers.account.id).includes('milk'), true, 'two copies are better than a lost edit');
  assert.equal(new Set(hers.board.categories.flatMap(each => each.lists.flatMap(each => withoutLessons(each.tasks, hers.account.id).map(item => item.id)))).size, 3, 'each has an ID of its own on her board');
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
  assert.deepEqual(ownTitles(hers.sync.workspace, hers.account.id), ['milk']);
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
  assert.deepEqual(ownTitles(again.sync.workspace, again.account.id), ['jam'], 'tea left her own list once the shared list held it');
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
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'starter-pic', title: 'Starter', images: [starterImage(pat.id)] });
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'photo', title: 'Photo', images: [picture] });
  hers.act({ type: 'task.add', categoryId: category, listId: hers.list('Groceries').id, id: 'receipt', title: 'Receipt', images: [another] });
  hers.act({ type: 'task.delete', categoryId: category, listId: hers.list('Groceries').id, taskId: 'receipt' });
  // The starter picture stays in her own folder.
  assert.deepEqual([...boardImages(hers.board)].map(([id, { folders }]) => [id, folders]).sort(), [[picture.id, ['']], [another.id, [list.id]], [starterImage(pat.id).id, ['']]].sort());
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

test('a reminder that arrives before its task is kept until the task does', async t => {
  const { server, pat, sam, hers, his, list } = await pair(t);
  const laptop = await device(t, server, sam);
  await laptop.round();
  const category = his.board.categories[0].id;
  // He adds a task with a reminder on his phone. The workspace, with the reminder, gets through; the list doesn't.
  his.act({ type: 'task.add', categoryId: category, listId: his.list('Groceries').id, id: 'cake', title: 'Cake' });
  his.act({ type: 'task.reminder', categoryId: category, listId: his.list('Groceries').id, taskId: 'cake', reminder: { date: '2030-03-04', time: '08:00' } });
  server.failure = call => call.rpc === 'noticas_save_shared_list' ? { message: 'Failed to fetch' } : undefined;
  await his.round();
  server.failure = null;
  assert.equal(server.tables.noticas_workspaces.length > 0, true);
  // Pat changes the list meanwhile, so his laptop receives a version of it without the new task.
  hers.act({ type: 'task.add', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, id: 'bread', title: 'Bread' });
  await hers.round();
  await laptop.round();
  assert.deepEqual(laptop.titles('Groceries'), ['Bread', 'milk']);
  assert.deepEqual(pointer(laptop.sync.workspace, list.id).reminders, { cake: { date: '2030-03-04', time: '08:00' } }, 'the reminder waits for its task');
  // A change on the laptop uploads its workspace: the reminder is still in it.
  laptop.act({ type: 'task.add', categoryId: laptop.board.categories[0].id, listId: laptop.board.categories[0].lists[0].id, id: 'own', title: 'Own' });
  await laptop.round();
  // The phone's list gets through, and the reminder is on the task on both devices.
  await his.round();
  await laptop.round();
  assert.deepEqual(laptop.list('Groceries').tasks.find(item => item.id === 'cake').reminder, { date: '2030-03-04', time: '08:00' });
  assert.deepEqual(his.list('Groceries').tasks.find(item => item.id === 'cake').reminder, { date: '2030-03-04', time: '08:00' });
  // Someone finishing the task still takes the reminder away.
  await hers.round();
  hers.act({ type: 'task.toggle', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, taskId: 'cake' });
  await hers.round();
  await laptop.round();
  assert.equal(pointer(laptop.sync.workspace, list.id).reminders, undefined);
  void pat;
});

test('a move that has reached the list and not yet the workspace leaves no second copy on another device', async t => {
  const { server, pat, hers, category, own } = await pair(t);
  hers.act({ type: 'task.add', categoryId: category, listId: own, id: 'cake', title: 'Cake' });
  await hers.round();
  const laptop = await device(t, server, pat);
  await laptop.round();
  // She moves the task into the shared list on her phone: the list uploads, and the connection drops before the workspace does.
  server.calls.length = 0;
  hers.act({ type: 'task.move', categoryId: category, listId: own, taskId: 'cake', toListId: hers.list('Groceries').id, index: 0 });
  await hers.round(1);
  assert.deepEqual(saves(server), ['list']);
  // Her laptop holds the task on both sides for now, the personal one under an ID of the board's own.
  await laptop.round();
  const personal = () => withoutLessons(laptop.board.categories[0].lists.find(each => each.id === own).tasks, laptop.account.id).map(item => item.id);
  assert.deepEqual(laptop.list('Groceries').tasks.map(item => item.id), ['cake', 'milk']);
  assert.deepEqual(personal(), ['cake-1']);
  // Any change on the laptop saves the board: the workspace still knows the task by its own ID.
  const other = laptop.board.categories[0].lists.find(each => each.id !== own && !each.sharedId).id;
  laptop.act({ type: 'task.add', categoryId: category, listId: other, id: 'tea', title: 'Tea' });
  assert.deepEqual(withoutLessons(laptop.sync.workspace.categories[0].lists.find(each => each.id === own).tasks, laptop.account.id).map(item => item.id), ['cake']);
  assert.deepEqual(personal(), ['cake-1'], 'the board still tells the two apart');
  await laptop.round();
  // The phone's workspace gets through: the task is in the shared list alone, on both devices.
  await hers.round(5);
  await laptop.round();
  assert.deepEqual(personal(), []);
  assert.deepEqual(laptop.list('Groceries').tasks.map(item => item.id), ['cake', 'milk']);
  assert.deepEqual(ownTitles(laptop.sync.workspace, laptop.account.id).filter(title => title === 'Cake'), []);
  assert.deepEqual(ownTitles(hers.sync.workspace, hers.account.id).filter(title => title === 'Cake'), []);
});

// Pat's Groceries and Party, both shared with Sam and on both their boards.
async function twoLists(t) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const groceries = await makeSharedList(server, pat, [sam], { name: 'Groceries', tasks: [task('milk'), task('cake')] });
  const party = await makeSharedList(server, pat, [sam], { name: 'Party', tasks: [task('balloons')] });
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  for (const target of [hers, his]) {
    pin(target, groceries);
    pin(target, party);
    await target.round();
  }
  return { server, groceries, party, hers, his };
}
const at = (target, name) => [target.board.categories[0].id, target.list(name).id];

test('a task moved between two shared lists while someone edits it stays in both, and neither list becomes unavailable', async t => {
  const { groceries, party, hers, his } = await twoLists(t);
  // Pat moves the cake to Party; Sam, who hasn't seen that, renames it in Groceries and saves first.
  const [category, from] = at(hers, 'Groceries');
  hers.act({ type: 'task.move', categoryId: category, listId: from, taskId: 'cake', toListId: hers.list('Party').id, index: 0 });
  his.act({ type: 'task.edit', categoryId: at(his, 'Groceries')[0], listId: at(his, 'Groceries')[1], taskId: 'cake', title: 'Chocolate cake', details: '' });
  await his.round();
  await hers.round();
  await his.round();
  for (const target of [hers, his]) {
    target.board = target.shared.board();
    assert.deepEqual([target.list('Groceries').unavailable, target.list('Party').unavailable], [undefined, undefined]);
    assert.deepEqual(target.titles('Groceries'), ['milk', 'Chocolate cake']);
    assert.deepEqual(target.titles('Party'), ['cake', 'balloons']);
    const ids = target.board.categories.flatMap(each => each.lists.flatMap(list => list.tasks.map(item => item.id)));
    assert.equal(new Set(ids).size, ids.length, 'one ID names one thing on the board');
  }
  // The copy in Party is changed and then deleted under its board ID; each list keeps its own ID for it.
  const copy = hers.list('Party').tasks[0].id;
  assert.notEqual(copy, 'cake');
  const [, partyId] = at(hers, 'Party');
  hers.act({ type: 'task.edit', categoryId: category, listId: partyId, taskId: copy, title: 'Lemon cake', details: '' });
  await hers.round();
  assert.deepEqual(hers.shared.list(party.id).content.tasks.map(item => [item.id, item.title]), [['cake', 'Lemon cake'], ['balloons', 'balloons']]);
  assert.deepEqual(hers.shared.list(groceries.id).content.tasks.map(item => [item.id, item.title]), [['milk', 'milk'], ['cake', 'Chocolate cake']]);
  // A reminder on the copy is hers, kept by the list's own ID, and shows on the copy alone.
  hers.act({ type: 'task.reminder', categoryId: category, listId: partyId, taskId: copy, reminder: { date: '2031-01-02' } });
  assert.deepEqual(pointer(hers.sync.workspace, party.id).reminders, { cake: { date: '2031-01-02' } });
  hers.board = hers.shared.board();
  assert.deepEqual([hers.list('Party').tasks[0].reminder, hers.list('Groceries').tasks[1].reminder], [{ date: '2031-01-02' }, undefined]);
  hers.act({ type: 'task.delete', categoryId: category, listId: partyId, taskId: copy });
  await hers.round();
  await his.round();
  his.board = his.shared.board();
  assert.deepEqual([his.titles('Groceries'), his.titles('Party')], [['milk', 'Chocolate cake'], ['balloons']]);
  // What Party deleted waits in its trash, and Groceries, which still has the task, stays available.
  assert.equal(his.list('Groceries').unavailable, undefined);
  assert.deepEqual(his.board.trash.map(entry => [entry.shared, entry.entity.title]), [[party.id, 'Lemon cake']]);
  // Restored from there, it comes back into Party.
  his.act({ type: 'undo', deletedId: his.board.trash[0].entity.id });
  await his.round();
  assert.deepEqual(his.shared.list(party.id).content.tasks.map(item => [item.id, item.title]), [['cake', 'Lemon cake'], ['balloons', 'balloons']]);
});

test('shared-to-personal move does not remove task from shared container when workspace save fails or conflicts', async t => {
  const storage = memoryStorage();
  const { hers, list, server, category, own } = await pair(t, { hers: { storage }, tasks: [task('milk'), task('eggs')] });

  // Case 1: storage conflict on sync.workspace during save() leaves 'eggs' in the shared container.
  const realKey = Object.keys(storage).find(k => k.includes('.sync.v1'));
  assert.ok(realKey);
  storage.setItem(realKey, storage.getItem(realKey) + ' ');
  server.calls.length = 0;

  assert.throws(() => {
    hers.act({ type: 'task.move', categoryId: category, listId: hers.list('Groceries').id, taskId: 'eggs', toListId: own, index: 0 });
  }, new RegExp(STORAGE_CONFLICT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(hers.shared.list(list.id).content.tasks.some(item => item.id === 'eggs'), true, 'eggs must remain in shared container when workspace save conflicts');
});

test('shared-to-personal move preserves shared task when workspace limit throws during save()', async t => {
  const { hers, list, category, own } = await pair(t, { tasks: [task('milk'), task('big', { details: 'z'.repeat(9000) })] });
  // Fill personal workspace using incompressible JSON fields right under MAX_WORKSPACE_BYTES so moving 'big' overflows inside sync.saveWorkspace().
  let lcg = 1;
  const randomChars = n => {
    let out = '';
    for (let i = 0; i < n; i++) {
      lcg = (lcg * 1664525 + 1013904223) >>> 0;
      out += String.fromCharCode(33 + (lcg % 90));
    }
    return out;
  };
  const ws = hers.board;
  const targetList = ws.categories[1].lists[0];
  const fits = () => {
    try { return encodeWorkspaceData(serializeBackup(ownWorkspace(ws))).byteLength <= MAX_WORKSPACE_BYTES; } catch { return false; }
  };
  // Ever smaller pads fill it to the brim, however much the starter board holds.
  for (const length of [9000, 1000, 100, 1]) {
    do targetList.tasks.push({ id: `pad-${targetList.tasks.length}`, title: `P${targetList.tasks.length}`, details: randomChars(length), done: false });
    while (fits());
    targetList.tasks.pop();
  }
  assert.ok(hers.shared.save(ws));
  await hers.round();

  const groceriesId = hers.list('Groceries').id;
  const bigTask = hers.list('Groceries').tasks.find(item => item.id === 'big');
  const nextBoard = structuredClone(hers.board);
  for (const cat of nextBoard.categories) {
    for (const l of cat.lists) {
      if (l.id === groceriesId) l.tasks = l.tasks.filter(item => item.id !== 'big');
      if (l.id === own && cat.id === category) l.tasks.unshift(structuredClone(bigTask));
    }
  }
  assert.throws(() => {
    hers.shared.save(nextBoard);
  }, /Noticas is full/);
  assert.equal(hers.shared.list(list.id).content.tasks.some(item => item.id === 'big'), true, 'big must stay in shared container when workspace hits size limit');
});

test('finishMoves() does not forget a shared-to-personal move whose destination lacks the moved IDs', async t => {
  const storage = memoryStorage(), store = memoryRecordStore();
  const { hers, pat, server, list } = await pair(t, { hers: { storage, store }, tasks: [task('milk')] });
  hers.sync.writeNote('moves', [{ key: 'incomplete-personal-move', from: list.id, to: '', items: [{ id: 'milk', title: 'milk', details: '', done: false }] }]);

  // Reopen the device so finishMoves() runs on startup against the incomplete move note.
  const reopened = await device(t, server, pat, { storage, store });
  await reopened.round();
  assert.ok(reopened.shared.list(list.id).content.tasks.some(item => item.id === 'milk'), 'shared list still keeps milk');
  const remaining = reopened.sync.readNote('moves');
  assert.equal(Array.isArray(remaining) && remaining.some(m => m.key === 'incomplete-personal-move'), true,
    'incomplete move must stay in moves note until destination holds the moved IDs');
});
