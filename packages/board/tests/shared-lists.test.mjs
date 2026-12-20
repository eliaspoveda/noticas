import test from 'node:test';
import assert from 'node:assert/strict';
import { splitBoard, validateState, WORKSPACE_VERSION } from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, dropNotes, makeSharedList, ok, pin, rotateKey, task } from './shared-lists-devices.mjs';

const personalTasks = workspace => workspace.categories.flatMap(category => category.lists.flatMap(list => list.tasks));
const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);

// Two people, each on one device, with a list the first shared with the second on both boards.
async function pair(t, options) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], options);
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  pin(hers, list);
  pin(his, list);
  await hers.round();
  await his.round();
  return { server, pat, sam, list, hers, his };
}

test('a shared list sits on the board among the person’s own lists, and its items are not in their workspace', async t => {
  const { hers, his, list } = await pair(t);
  for (const each of [hers, his]) {
    assert.deepEqual(each.titles('Groceries'), ['milk']);
    assert.equal(each.list('Groceries').sharedId, list.id);
    // The workspace holds the pointer: the list's place, its last known name and what was pinned.
    const saved = pointer(each.sync.workspace, list.id);
    assert.deepEqual(saved.tasks, []);
    // The owner's device fills its record of the people in from the grants it signed, since this list was made without one.
    const { members, ...pinned } = saved.shared;
    assert.deepEqual(pinned, list.pins);
    assert.deepEqual(members?.map(member => member.email), each === hers ? ['sam@example.com'] : undefined);
    // The starter workspace's notes make it version 8, past the 3 a pointer needs (see the next test).
    assert.equal(each.sync.workspace.version, 8);
    assert.ok(validateState(each.sync.workspace));
    assert.ok(validateState(each.board));
  }
});

test('a workspace states version 3 only while it holds a pointer', async t => {
  const server = sharedListsServer();
  const pat = await server.account();
  const hers = await device(t, server, pat);
  // The starter workspace's notes make it version 8; without them, and the picture one of them holds, it is version 1.
  assert.equal(hers.sync.workspace.version, 8);
  dropNotes(hers);
  assert.equal(hers.sync.workspace.version, 1);
  // Without shared lists the board is the workspace itself, and is saved as before.
  assert.equal(hers.shared.board(), hers.sync.workspace);
  hers.act({ type: 'task.add', listId: hers.board.categories[0].lists[0].id, categoryId: hers.board.categories[0].id, title: 'Mine' });
  assert.equal(hers.board, hers.sync.workspace);
  assert.equal(hers.sync.workspace.version, 1);

  const list = await makeSharedList(server, pat);
  const listId = pin(hers, list);
  assert.equal(hers.sync.workspace.version, 3);
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['milk']);
  // Taking the list off the board leaves no pointer, and the workspace is version 1 again.
  hers.act({ type: 'list.unpin', categoryId: hers.board.categories[0].id, listId });
  assert.equal(hers.sync.workspace.version, 1);
  assert.equal(hers.list('Groceries'), undefined);
  assert.equal(hers.shared.list(list.id), null);
});

test('an edit to a shared list uploads that list and not the workspace, and reaches the other person', async t => {
  const { hers, his, list, server } = await pair(t);
  const category = his.board.categories[0].id, listId = his.list('Groceries').id;
  const before = { uploads: his.uploads, workspace: his.sync.workspace };
  his.act({ type: 'task.add', categoryId: category, listId, title: 'Eggs', id: 'eggs' });
  his.act({ type: 'task.toggle', categoryId: category, listId, taskId: 'milk' });
  assert.equal(his.sync.workspace, before.workspace, 'the workspace was not saved again');
  assert.equal(his.sync.hasPendingChanges, true);
  await his.round();
  assert.equal(his.sync.hasPendingChanges, false);
  assert.equal(his.uploads, before.uploads);
  assert.equal(server.tables.noticas_shared_lists.find(row => row.id === list.id).generation, 2);
  await hers.round();
  assert.deepEqual(hers.titles('Groceries').sort(), ['Eggs', 'milk']);
  assert.equal(hers.list('Groceries').tasks.find(item => item.id === 'milk').done, true);
  // Nothing of the list is in either workspace.
  for (const each of [hers, his]) assert.ok(!personalTasks(each.sync.workspace).some(item => ['eggs', 'milk'].includes(item.id)));
});

test('renaming a shared list renames it for everyone, and each pointer keeps the last name it knew', async t => {
  const { hers, his, list } = await pair(t);
  hers.act({ type: 'list.rename', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, name: 'Food' });
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Food'), ['milk']);
  assert.equal(pointer(hers.sync.workspace, list.id).name, 'Food');
  // His pointer learns the name the next time his workspace is saved.
  his.act({ type: 'task.add', categoryId: his.board.categories[0].id, listId: his.board.categories[0].lists[0].id, title: 'Mine' });
  assert.equal(pointer(his.sync.workspace, list.id).name, 'Food');
});

test('a reminder on a shared task is the person’s own: kept in their workspace by task, never in the list', async t => {
  const { hers, his, list, server } = await pair(t);
  const category = his.board.categories[0].id, listId = his.list('Groceries').id;
  his.act({ type: 'task.reminder', categoryId: category, listId, taskId: 'milk', reminder: { date: '2030-01-02', time: '09:00', repeat: { every: 1, unit: 'week' } } });
  // It doesn't repeat: completing a repeating task would make the next one for everybody.
  assert.deepEqual(his.list('Groceries').tasks[0].reminder, { date: '2030-01-02', time: '09:00' });
  assert.deepEqual(pointer(his.sync.workspace, list.id).reminders, { milk: { date: '2030-01-02', time: '09:00' } });
  await his.round();
  await hers.round();
  assert.equal(server.tables.noticas_shared_lists.find(row => row.id === list.id).generation, 1, 'the list itself did not change');
  assert.equal(hers.list('Groceries').tasks[0].reminder, undefined);
  // Completed by the other person, the task no longer carries his reminder, and the next save drops it.
  hers.act({ type: 'task.toggle', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, taskId: 'milk' });
  await hers.round();
  await his.round();
  assert.equal(his.list('Groceries').tasks[0].reminder, undefined);
  his.act({ type: 'task.add', categoryId: category, listId, title: 'Eggs' });
  assert.equal(pointer(his.sync.workspace, list.id).reminders, undefined);
});

test('what is deleted from a shared list goes to the list’s own trash, where the other person can restore it', async t => {
  const { hers, his, list } = await pair(t, { tasks: [task('trip'), task('tickets', { parentId: 'trip' }), task('milk')] });
  const category = his.board.categories[0].id, listId = his.list('Groceries').id;
  his.act({ type: 'task.delete', categoryId: category, listId, taskId: 'trip' });
  assert.deepEqual(his.board.trash.map(entry => [entry.entity.id, entry.shared]), [['trip', list.id]]);
  assert.deepEqual(his.sync.workspace.trash, [], 'his own trash is untouched');
  await his.round();
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['milk']);
  const [deleted] = hers.board.trash;
  assert.deepEqual([deleted.entity.id, deleted.shared, deleted.listId, deleted.children.map(child => child.id)], ['trip', list.id, hers.list('Groceries').id, ['tickets']]);
  hers.act({ type: 'undo', deletedId: 'trip' });
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['trip', 'tickets', 'milk']);
  assert.deepEqual(his.board.trash, []);
  // Emptying the trash leaves a shared list's deletions unless the list is named as the person's to empty.
  his.act({ type: 'task.delete', categoryId: category, listId, taskId: 'milk' });
  his.act({ type: 'task.add', categoryId: category, listId: his.board.categories[0].lists[0].id, title: 'Mine', id: 'mine' });
  his.act({ type: 'task.delete', categoryId: category, listId: his.board.categories[0].lists[0].id, taskId: 'mine' });
  his.act({ type: 'trash.purge' });
  assert.deepEqual(his.board.trash.map(entry => entry.entity.id), ['milk']);
  his.act({ type: 'trash.purge', owned: [list.id] });
  assert.deepEqual(his.board.trash, []);
});

test('the epoch floor is saved on the pointer when the key changes, and an older board can’t lower it', async t => {
  const { hers, his, list, server, pat, sam } = await pair(t);
  const stale = his.board;
  // The owner changes the key: the contents under the new key and a new grant for each of them.
  await rotateKey(server, list, [pat, sam], { version: 1, name: 'Groceries', tasks: [task('milk'), task('bread')], trash: [] });
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk', 'bread']);
  assert.equal(pointer(his.sync.workspace, list.id).shared.epoch, 2);
  assert.equal(his.shared.pins(list.id).epoch, 2);
  // A board drawn before the change still says epoch 1 on its pointer. Saving it doesn't bring that back.
  assert.equal(pointer(splitBoard(stale).workspace, list.id).shared.epoch, 1);
  his.shared.save({ ...stale, haptics: !stale.haptics });
  assert.equal(pointer(his.sync.workspace, list.id).shared.epoch, 2);
  // The floor travels with the workspace: another of his devices starts from it.
  await his.round();
  const second = await device(t, server, sam);
  assert.equal(second.shared.pins(list.id).epoch, 2);
  await hers.round();
  assert.equal(pointer(hers.sync.workspace, list.id).shared.epoch, 2);
});

test('a list the server no longer vouches for shows as unavailable while the rest of the board carries on', async t => {
  const { his, list, server, sam } = await pair(t);
  const stranger = await server.account();
  const row = server.tables.noticas_shared_lists.find(entry => entry.id === list.id);
  row.owner_id = stranger.id;
  row.revision = crypto.randomUUID();
  await his.round();
  const shown = his.list('Groceries');
  assert.equal(shown.unavailable, 'error');
  assert.deepEqual(shown.tasks, []);
  // Nothing can be put into it, and the person's own lists work as ever.
  const category = his.board.categories[0].id;
  assert.throws(() => his.act({ type: 'task.add', categoryId: category, listId: shown.id, title: 'Eggs' }), /isn’t available/);
  his.board = his.shared.board();
  his.act({ type: 'task.add', categoryId: category, listId: his.board.categories[0].lists[0].id, title: 'Mine' });
  await his.round();
  assert.equal(his.sync.status.mode, 'synced');
  assert.deepEqual(pointer(his.sync.workspace, list.id).shared, list.pins);
  // A device that never held the list shows it the same way, and never as empty.
  const fresh = await device(t, server, sam);
  await fresh.round();
  assert.equal(fresh.list('Groceries').unavailable, 'error');
});

test('a list its owner deleted for everyone leaves the other person’s board, and nothing of it is kept there', async t => {
  const { hers, his, list, server } = await pair(t);
  his.act({ type: 'task.add', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, title: 'Unsent', id: 'unsent' });
  // The owner deletes the list for everyone.
  await ok(hers.account.client.rpc('noticas_delete_shared_list', { p_id: list.id }));
  await his.round();
  assert.equal(his.list('Groceries'), undefined);
  assert.equal(pointer(his.sync.workspace, list.id), undefined);
  // The starter workspace's notes keep it version 8.
  assert.equal(his.sync.workspace.version, 8);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.name, notice.kept, notice.reason]), [['gone', 'Groceries', false, 'list_deleted']]);
  assert.deepEqual([his.sync.recoveries(), his.shared.recoveries(), await his.store.ids()], [[], [], []]);
  // The workspace without the pointer is all that was left to upload.
  assert.equal(his.sync.hasPendingChanges, false);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
});

test('a personal task with the ID of a shared one gets an ID of its own, the same on every device', async t => {
  const { his, list, server, sam } = await pair(t);
  const category = his.board.categories[0].id, own = his.board.categories[0].lists[0].id;
  // His own list comes to hold a task with an ID the shared list uses, as a copy kept after a move can.
  his.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(entry => entry.id !== category ? entry
      : { ...entry, lists: entry.lists.map(each => each.id !== own ? each : { ...each, tasks: [task('milk', { title: 'My milk' }), task('sub', { parentId: 'milk' })] }) }),
  }));
  his.board = his.shared.board();
  assert.ok(validateState(his.board));
  assert.deepEqual(his.list('Groceries').tasks.map(item => item.id), ['milk']);
  assert.deepEqual(his.board.categories[0].lists[0].tasks.map(item => [item.id, item.parentId]), [['milk-1', undefined], ['sub', 'milk-1']]);
  // Another device arrives at the same ID, and the reminders of both name the task by it.
  const second = await device(t, server, sam);
  await his.round();
  await second.round();
  assert.deepEqual(second.board.categories[0].lists[0].tasks.map(item => item.id), ['milk-1', 'sub']);
  assert.deepEqual(his.shared.peek().categories[0].lists[0].tasks.map(item => item.id), ['milk-1', 'sub']);
  // The new ID is the board's alone: a change is saved under the ID the workspace has for the task.
  his.act({ type: 'task.toggle', categoryId: category, listId: own, taskId: 'milk-1' });
  assert.deepEqual(his.sync.workspace.categories[0].lists[0].tasks.map(item => [item.id, item.parentId, item.done]), [['milk', undefined, true], ['sub', 'milk', true]]);
  assert.deepEqual(his.board.categories[0].lists[0].tasks.map(item => [item.id, item.parentId]), [['milk-1', undefined], ['sub', 'milk-1']]);
  assert.equal(pointer(his.sync.workspace, list.id).tasks.length, 0);
});

test('two shared lists that use the same ID are both shown, the second under an ID of the board’s', async t => {
  const server = sharedListsServer();
  const pat = await server.account();
  const first = await makeSharedList(server, pat, [], { name: 'First' });
  const second = await makeSharedList(server, pat, [], { name: 'Second' });
  const hers = await device(t, server, pat);
  pin(hers, first);
  pin(hers, second);
  await hers.round();
  assert.deepEqual([hers.titles('First'), hers.titles('Second')], [['milk'], ['milk']]);
  assert.equal(hers.list('Second').unavailable, undefined);
  assert.notEqual(hers.list('Second').tasks[0].id, 'milk');
  assert.ok(validateState(hers.board));
});

test('the person’s two devices bring their pointers together without Review changes', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account(), server.account()]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk'), task('eggs')] });
  const phone = await device(t, server, sam);
  pin(phone, list);
  await phone.round();
  const laptop = await device(t, server, sam);
  await laptop.round();
  assert.deepEqual(laptop.titles('Groceries'), ['milk', 'eggs']);
  // The key changes and only the laptop learns of it; then each sets a reminder on another task before they sync.
  await rotateKey(server, list, [pat, sam], { version: 1, name: 'Groceries', tasks: [task('milk'), task('eggs')], trash: [] });
  await laptop.round();
  const at = each => ({ categoryId: each.board.categories[0].id, listId: each.list('Groceries').id });
  phone.act({ type: 'task.reminder', ...at(phone), taskId: 'milk', reminder: { date: '2030-01-01' } });
  laptop.act({ type: 'task.reminder', ...at(laptop), taskId: 'eggs', reminder: { date: '2030-02-02' } });
  assert.equal(pointer(phone.sync.workspace, list.id).shared.epoch, 1);
  await laptop.round();
  await phone.round();
  await laptop.round();
  for (const each of [phone, laptop]) {
    assert.equal(each.sync.conflict, null);
    const saved = pointer(each.sync.workspace, list.id);
    assert.deepEqual(saved.reminders, { milk: { date: '2030-01-01' }, eggs: { date: '2030-02-02' } });
    assert.equal(saved.shared.epoch, 2);
  }
  // One device takes the list off its board while the other changes its pointer: the list stays off.
  phone.act({ type: 'list.unpin', ...at(phone) });
  laptop.act({ type: 'task.reminder', ...at(laptop), taskId: 'milk', reminder: null });
  await phone.round();
  await laptop.round();
  await phone.round();
  for (const each of [phone, laptop]) {
    assert.equal(each.sync.conflict, null);
    assert.equal(each.list('Groceries'), undefined);
  }
});

test('a pointer is checked like the rest of the workspace, and a shared list is not deleted, emptied of its kind or lost with its category', async t => {
  const { his } = await pair(t);
  const saved = his.sync.workspace;
  const withPointer = change => ({
    ...saved, categories: saved.categories.map(category => ({ ...category, lists: category.lists.map(each => each.sharedId ? change(structuredClone(each)) : each) })),
  });
  assert.ok(validateState(withPointer(each => ({ ...each, reminders: { milk: { date: '2030-01-01' } } }))));
  const invalid = [
    each => ({ ...each, sharedId: 'not-a-list' }),
    each => { delete each.shared; return each; },
    each => ({ ...each, shared: { ...each.shared, owner: 'someone' } }),
    each => ({ ...each, shared: { ...each.shared, signingKey: 'v1.short' } }),
    each => ({ ...each, shared: { ...each.shared, epoch: 0 } }),
    each => ({ ...each, shared: { ...each.shared, epoch: 1.5 } }),
    each => ({ ...each, shared: { ...each.shared, members: 'everyone' } }),
    each => ({ ...each, reminders: { milk: { date: 'tomorrow' } } }),
    each => ({ ...each, reminders: [] }),
  ];
  for (const change of invalid) assert.equal(validateState(withPointer(change)), false, String(change));
  // A workspace from a later Noticas than this one is still refused by its version.
  assert.equal(validateState({ ...saved, version: WORKSPACE_VERSION + 1 }), false);

  const category = his.board.categories[0].id, listId = his.list('Groceries').id;
  assert.throws(() => his.act({ type: 'list.delete', categoryId: category, listId }), /can’t be moved to the trash/);
  his.board = his.shared.board();
  assert.throws(() => his.act({ type: 'category.delete', categoryId: category }), /shared lists/);
});

test('an editor can turn an item of a shared list into a note, which syncs to everyone and keeps their own reminders', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk', { done: true, completedOrder: 1 }), task('eggs')] });
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  for (const each of [hers, his]) { pin(each, list); await each.round(); }
  // Pat puts a personal reminder on eggs and sorts by reminder.
  const patCat = hers.board.categories[0].id, patList = hers.list('Groceries').id;
  hers.act({ type: 'task.reminder', categoryId: patCat, listId: patList, taskId: 'eggs', reminder: { date: '2027-05-01' } });
  hers.act({ type: 'list.sort', categoryId: patCat, listId: patList, sortOrder: 'reminder' });
  await hers.round();
  assert.equal(hers.shared.list(list.id).content.version, 1, 'a shared list without notes stays version 1');

  // Sam (an editor) turns eggs, and the completed milk, into notes.
  const samCat = his.board.categories[0].id, samList = his.list('Groceries').id;
  const saved = structuredClone(his.list('Groceries').tasks);
  his.act({ type: 'task.kind', categoryId: samCat, listId: samList, taskId: 'eggs', kind: 'note' });
  his.act({ type: 'task.kind', categoryId: samCat, listId: samList, taskId: 'milk', kind: 'note' });
  assert.equal(his.list('Groceries').kind, undefined);
  assert.equal(his.list('Groceries').tasks.find(item => item.id === 'milk').done, false);
  await his.round();
  await hers.round();
  const eggs = hers.list('Groceries').tasks.find(item => item.id === 'eggs');
  assert.equal(eggs.kind, 'note');
  assert.deepEqual(eggs.reminder, { date: '2027-05-01' }, 'Pat’s own reminder stays on it');
  assert.equal(his.list('Groceries').tasks.find(item => item.id === 'eggs').reminder, undefined, 'and is nobody else’s');
  assert.equal(hers.list('Groceries').tasks.find(item => item.id === 'milk').kind, 'note');
  // Any list can be sorted by reminder, so Pat's choice stays.
  assert.equal(hers.list('Groceries').sortOrder, 'reminder');
  // A shared list says it is version 2 while it holds a note.
  assert.equal(hers.shared.list(list.id).content.version, 2);

  // Undo (task.restore) puts the items back as tasks, milk completed again.
  his.act({ type: 'task.restore', categoryId: samCat, listId: samList, index: 0, items: saved });
  await his.round();
  await hers.round();
  assert.deepEqual(hers.list('Groceries').tasks.map(item => [item.id, item.kind, item.done]), [['milk', undefined, true], ['eggs', undefined, false]]);
  assert.equal(hers.shared.list(list.id).content.version, 1);
});

test('text two people changed unseen is kept: the one whose device found it is asked, and the other is told where theirs went', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk', { details: 'One litre' }), task('eggs')] });
  let clock = Date.now();
  const [hers, his] = await Promise.all([device(t, server, pat, { now: () => clock }), device(t, server, sam, { now: () => clock })]);
  for (const each of [hers, his]) { pin(each, list); await each.round(); }
  const edit = (who, id, fields) => who.act({ type: 'task.edit', categoryId: who.board.categories[0].id, listId: who.list('Groceries').id, taskId: id, title: id, ...fields });
  const milk = who => who.list('Groceries').tasks.find(item => item.id === 'milk');
  const replaced = who => who.board.trash.filter(entry => entry.replaced);

  // An edit he makes after hers reached him is an ordinary edit: nothing is kept and nobody is asked.
  edit(hers, 'eggs', { details: 'Six' });
  await hers.round();
  await his.round();
  clock += 1000;
  edit(his, 'eggs', { details: 'Twelve' });
  await his.round();
  await hers.round();
  assert.deepEqual([replaced(hers), replaced(his), hers.notices, his.notices], [[], [], [], []]);

  // She writes, and he writes a moment later without having received hers.
  clock += 1000;
  edit(hers, 'milk', { details: 'Two litres' });
  await hers.round();
  clock += 1000;
  edit(his, 'milk', { details: 'Skimmed' });
  await his.round();
  await his.round();
  assert.equal(milk(his).details, 'Skimmed');
  const [kept] = replaced(his);
  assert.deepEqual([kept.entity.details, kept.replaced.id, kept.replaced.field, kept.shared], ['Two litres', 'milk', 'details', list.id]);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.clashes]), [['clash', [{ id: 'milk', field: 'details', kept: 'mine', mine: 'Skimmed', theirs: 'Two litres', entry: kept.entity.id }]]]);
  // Her device learns that the text it wrote was replaced, once.
  await hers.round();
  assert.equal(milk(hers).details, 'Skimmed');
  assert.deepEqual(hers.notices.map(notice => [notice.kind, notice.name, notice.entry]), [['replaced', 'Groceries', kept.entity.id]]);
  await hers.round();
  assert.equal(hers.notices.length, 1);
  // Restoring it puts her text back into the task and takes it out of the trash, for both.
  hers.act({ type: 'undo', deletedId: kept.entity.id });
  assert.equal(milk(hers).details, 'Two litres');
  await hers.round();
  await his.round();
  assert.deepEqual([milk(his).details, replaced(his), his.titles('Groceries')], ['Two litres', [], ['milk', 'eggs']]);

  // The other way round: his edit is the older one, as from a phone that was offline, so hers stays in the list.
  his.notices.length = hers.notices.length = 0;
  clock += 10_000;
  const later = clock;
  clock -= 5000;
  edit(his, 'milk', { title: 'Oat milk', details: 'Two litres' });
  clock = later;
  edit(hers, 'milk', { title: 'Soy milk', details: 'Two litres' });
  await hers.round();
  await his.round();
  await his.round();
  assert.equal(milk(his).title, 'Soy milk');
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.clashes[0].kept, notice.clashes[0].mine]), [['clash', 'theirs', 'Oat milk']]);
  await hers.round();
  assert.deepEqual(hers.notices, [], 'her text is the one in the list');
  // He keeps both: the title that lost goes into the details, and nothing is left waiting.
  const [waiting] = replaced(his);
  his.act({ type: 'undo', deletedId: waiting.entity.id, values: { details: 'Oat milk\n\nTwo litres' } });
  assert.deepEqual([milk(his).title, milk(his).details, replaced(his)], ['Soy milk', 'Oat milk\n\nTwo litres', []]);
});

test('a replaced text whose task is gone comes back as a task of its own', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam]);
  let clock = Date.now();
  const [hers, his] = await Promise.all([device(t, server, pat, { now: () => clock }), device(t, server, sam, { now: () => clock })]);
  for (const each of [hers, his]) { pin(each, list); await each.round(); }
  const at = who => ({ categoryId: who.board.categories[0].id, listId: who.list('Groceries').id, taskId: 'milk' });
  hers.act({ type: 'task.edit', ...at(hers), title: 'Oat milk' });
  await hers.round();
  clock += 1000;
  his.act({ type: 'task.edit', ...at(his), title: 'Soy milk' });
  await his.round();
  await his.round();
  const [kept] = his.board.trash.filter(entry => entry.replaced);
  assert.equal(kept.entity.title, 'Oat milk');
  his.act({ type: 'task.delete', ...at(his) });
  his.act({ type: 'undo', deletedId: kept.entity.id });
  assert.deepEqual(his.titles('Groceries'), ['Oat milk']);
  assert.deepEqual(his.board.trash.map(entry => [entry.entity.title, entry.replaced]), [['Soy milk', undefined]]);
});

test('overflowing edits to existing items create a recovery copy and notify the user', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const big = (id, ch = 'x') => ({ id, title: id, details: ch.repeat(9_000), done: false });
  const list = await makeSharedList(server, pat, [sam], {
    tasks: Array.from({ length: 20 }, (_, i) => big(`a${i}`)),
  });
  let clock = Date.now();
  const [hers, his] = await Promise.all([device(t, server, pat, { now: () => clock }), device(t, server, sam, { now: () => clock })]);
  for (const each of [hers, his]) { pin(each, list); await each.round(); }

  // Pat fills the list close to 384 KB and syncs.
  const hersListId = hers.list('Groceries').id;
  const hersCatId = hers.board.categories[0].id;
  for (let i = 0; i < 23; i++) {
    hers.act({ type: 'task.add', categoryId: hersCatId, listId: hersListId, id: `c${i}`, title: `c${i}`, details: 'c'.repeat(9_000) });
  }
  await hers.round();

  // Offline, Sam edits existing items so the merged list exceeds 384 KB.
  clock += 1000;
  const hisListId = his.list('Groceries').id;
  const hisCatId = his.board.categories[0].id;
  for (let i = 0; i < 10; i++) {
    his.act({ type: 'task.edit', categoryId: hisCatId, listId: hisListId, taskId: `a${i}`, title: `edited-${i}`, details: 'e'.repeat(10_000) });
  }
  await his.round();

  assert.ok(his.notices.some(notice => notice.kind === 'lost' && notice.kept === true), 'user is told their edits went to Recovery copies');
  assert.equal(his.sync.recoveries().length, 1, 'recovery copy is saved');
  assert.ok(his.sync.recoveries()[0].backup.includes('edited-0'), 'recovery copy preserves edited existing items');
});
