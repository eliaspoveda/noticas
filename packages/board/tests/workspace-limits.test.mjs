import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  emptyState, parseBackup, serializeBackup, transition, validateState,
  MAX_WORKSPACE_BYTES, MAX_WORKSPACE_CIPHERTEXT_BYTES, MAX_WORKSPACE_GENERATION, TRASH_DAYS, TRASH_LIMIT, WorkspaceLimitError, workspaceFill, workspaceSpace,
  decryptWorkspaceSnapshot, encryptWorkspace, newWorkspaceKey,
} from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

const decryptWorkspace = async (key, owner, row) => (await decryptWorkspaceSnapshot(key, owner, row)).workspace;

const items = (count, create) => Array.from({ length: count }, (_, i) => create(i));
const category = (id, lists = []) => ({ id, name: id, lists });
// A list of `count` open tasks and `completed` completed ones.
const list = (id, count = 0, completed = 0) => ({
  id, name: id, tasks: [
    ...items(count, i => ({ id: `${id}-${i}`, title: 'Task', details: '', done: false })),
    ...items(completed, i => ({ id: `${id}-done-${i}`, title: 'Done', details: '', done: true, completedOrder: completed - i })),
  ],
});
const workspace = (...categories) => ({ ...emptyState(), categories, selectedId: categories[0].id });

test('creation and backup restore enforce each count limit', () => {
  const cases = [
    [workspace(...items(24, i => category(`category-${i}`))), { type: 'category.add', name: 'New' }, /25 categories/,
      state => state.categories.push(category('extra-category'))],
    [workspace(category('home', items(29, i => list(`list-${i}`)))), { type: 'list.add', name: 'New' }, /30 lists/,
      state => state.categories[0].lists.push(list('extra-list'))],
    [workspace(category('home', [list('today', 499)])), { type: 'task.add', listId: 'today', title: 'New' }, /500 open tasks/,
      state => state.categories[0].lists[0].tasks.push(...list('extra', 1).tasks)],
    [workspace(category('home', [500, 500, 500, 499, 0].map((count, i) => list(`list-${i}`, count)))),
      { type: 'task.add', listId: 'list-4', title: 'New' }, /2,000 open tasks and notes/,
      state => state.categories[0].lists[4].tasks.push(...list('extra', 1).tasks)],
  ];
  for (const [base, action, message, exceed] of cases) {
    const full = transition(base, action);
    assert.deepEqual(parseBackup(serializeBackup(full)), full);
    assert.throws(() => transition(full, action), message);
    exceed(full);
    assert.equal(validateState(full), false);
    assert.throws(() => parseBackup(serializeBackup(full)), message);
  }
});

test('completed tasks do not count toward the limits, and reopening one does', () => {
  // 499 open tasks and more completed ones than a list could once hold in all.
  const board = workspace(category('home', [list('today', 499, 600), list('later', 400, 1200)]));
  assert.equal(validateState({ ...board, version: 4 }), true);
  const full = transition(board, { type: 'task.add', listId: 'today', title: 'New' });
  assert.equal(full.categories[0].lists[0].tasks.length, 1100);
  assert.deepEqual(parseBackup(serializeBackup(full)), full);
  // The list has its 500 open tasks: no more can be added, and none of the completed can be reopened.
  assert.throws(() => transition(full, { type: 'task.add', listId: 'today', title: 'One more' }), /500 open tasks/);
  assert.throws(() => transition(full, { type: 'task.toggle', listId: 'today', taskId: 'today-done-0' }), /500 open tasks/);
  // Completing one makes room for another.
  const completed = transition(full, { type: 'task.toggle', listId: 'today', taskId: 'today-0' });
  assert.equal(transition(completed, { type: 'task.add', listId: 'today', title: 'One more' }).categories[0].lists[0].tasks.length, 1101);
});

test('Storage parts the space used into open items, completed tasks and Recently deleted', () => {
  const empty = workspaceSpace(workspace(category('home', [list('today')])));
  assert.equal(empty.completed, 0);
  assert.equal(empty.deleted, 0);

  const base = workspace(category('home', [list('today', 3, 40), list('later', 2)]));
  const state = transition(base, { type: 'task.delete', categoryId: 'home', listId: 'later', taskId: 'later-0' });
  const space = workspaceSpace(state);
  assert.equal(space.used, workspaceFill(state));
  assert.ok(Math.abs(space.open + space.completed + space.deleted - space.used) < 1e-12);
  assert.ok(space.completed > space.open && space.deleted > 0);

  // Deleting the completed tasks for good frees their part and adds nothing to Recently deleted.
  const cleared = workspaceSpace(transition(state, { type: 'list.delete-completed', categoryId: 'home', listId: 'today' }));
  assert.equal(cleared.completed, 0);
  assert.equal(cleared.deleted, space.deleted);
});

test('Storage deletes the completed tasks of every list but shared ones', () => {
  const board = workspace(category('home', [list('today', 2, 3), { ...list('team', 1, 2), sharedId: 'shared-team' }]), category('work', [list('later', 0, 4)]));
  const cleared = transition(board, { type: 'workspace.delete-completed' });
  assert.deepEqual(cleared.categories.flatMap(each => each.lists.map(own => own.tasks.length)), [2, 3, 0]);
  assert.equal(workspaceSpace(cleared).completed, 0);
  assert.equal(cleared.trash.length, 0);
});

test('a workspace states version 4 only while it holds more than older versions allowed', () => {
  const small = transition(workspace(category('home', [list('today', 10, 490)])), { type: 'list.rename', listId: 'today', name: 'Today' });
  assert.equal(small.version, 1);
  // One more completed task than a list could hold, and an older Noticas would call the list over its limit.
  const long = transition(small, { type: 'task.toggle', listId: 'today', taskId: 'today-0' });
  const longer = transition(long, { type: 'task.add', listId: 'today', title: 'New' });
  assert.equal(longer.categories[0].lists[0].tasks.length, 501);
  assert.equal(longer.version, 4);
  assert.equal(transition(longer, { type: 'list.delete-completed', categoryId: 'home', listId: 'today' }).version, 1);
  // More than 2,000 in all, with no list over 500.
  const wide = transition(workspace(category('home', items(5, i => list(`list-${i}`, 1, 400)))), { type: 'task.add', listId: 'list-0', title: 'New' });
  assert.equal(wide.version, 4);
  // A deleted list keeps the version up while the trash holds it.
  const deleted = transition(longer, { type: 'list.delete', listId: 'today' });
  assert.equal(deleted.version, 4);
  assert.equal(transition(deleted, { type: 'trash.purge' }).version, 1);
});

test('moves and undo preserve existing content when the destination is full', () => {
  const board = workspace(category('home', [list('source', 1), list('full', 500)]),
    category('work', items(30, i => list(`work-${i}`))));
  assert.throws(() => transition(board, { type: 'task.move', listId: 'source', taskId: 'source-0', toListId: 'full', index: 0 }), /500 open tasks/);
  assert.throws(() => transition(board, { type: 'list.move', listId: 'source', toCategoryId: 'work', index: 0 }), /30 lists/);
  const deleted = transition(board, { type: 'task.delete', listId: 'full', taskId: 'full-0' });
  const fullAgain = transition(deleted, { type: 'task.add', listId: 'full', title: 'Replacement' });
  assert.throws(() => transition(fullAgain, { type: 'undo' }), /500 open tasks/);
  assert.equal(fullAgain.trash[0].entity.id, 'full-0');
  assert.equal(board.categories[0].lists[0].tasks[0].id, 'source-0');
});

test('UTF-8 backup bytes, encrypted bytes and the database constraint share a boundary', async () => {
  const board = workspace(category('home', [list('notes', 35)]));
  const tasks = board.categories[0].lists[0].tasks;
  for (const task of tasks.slice(1)) task.details = '界'.repeat(10_000);
  const remaining = MAX_WORKSPACE_BYTES - Buffer.byteLength(serializeBackup(board));
  tasks[0].details = '界'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
  const backup = serializeBackup(board);
  assert.equal(Buffer.byteLength(backup), MAX_WORKSPACE_BYTES);
  assert.deepEqual(parseBackup(backup), board);
  assert.throws(() => parseBackup(`${backup} `), WorkspaceLimitError);
  assert.throws(() => transition(board, { type: 'task.add', listId: 'notes', title: 'New' }), /Noticas is full/);
  assert.throws(() => transition(board, { type: 'task.edit', listId: 'notes', taskId: tasks[0].id, title: 'Task', details: `${tasks[0].details}界` }), /Noticas is full/);

  const key = await newWorkspaceKey();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(key, 'owner', revision, board, MAX_WORKSPACE_GENERATION);
  assert.ok(Buffer.byteLength(ciphertext) <= MAX_WORKSPACE_CIPHERTEXT_BYTES);
  assert.ok(Buffer.byteLength(ciphertext) < MAX_WORKSPACE_BYTES / 10, 'compressible workspace shrinks substantially with gzip');
  assert.deepEqual(await decryptWorkspace(key, 'owner', { revision, ciphertext }), board);
  await assert.rejects(decryptWorkspace(key, 'owner', { revision, ciphertext: `${'A'.repeat(MAX_WORKSPACE_CIPHERTEXT_BYTES + 1)}` }), WorkspaceLimitError);
  const migration = await readFile(new URL('../../../supabase/migrations/20261116230000_workspace_generations.sql', import.meta.url), 'utf8');
  assert.match(migration, new RegExp(`octet_length\\(ciphertext\\) <= ${MAX_WORKSPACE_CIPHERTEXT_BYTES}\\)`));
});

test('two valid device snapshots can exceed count or byte limits when combined', () => {
  const base = workspace(...items(24, i => category(`category-${i}`)));
  const device = transition(base, { type: 'category.add', name: 'Device' });
  const cloud = transition(base, { type: 'category.add', name: 'Cloud' });
  assert.match(mergeWorkspace(base, device, cloud).limit, /25 categories/);

  const common = workspace(category('home', [list('notes', 40)]));
  const left = structuredClone(common);
  const right = structuredClone(common);
  for (const task of left.categories[0].lists[0].tasks.slice(0, 20)) task.details = '界'.repeat(10_000);
  for (const task of right.categories[0].lists[0].tasks.slice(20)) task.details = '界'.repeat(10_000);
  assert.deepEqual(parseBackup(serializeBackup(left)), left);
  assert.deepEqual(parseBackup(serializeBackup(right)), right);
  assert.match(mergeWorkspace(common, left, right).limit, /Noticas is full/);
});

const DAY = 24 * 60 * 60 * 1000;
const remove = (state, listId, taskId, now) => transition(state, { type: 'task.delete', listId, taskId, now });
const trashIds = state => state.trash.map(entry => entry.entity.id);

test('the trash keeps deletions for 30 days, up to the last 200, and keeps older entries that have no time', () => {
  const start = Date.UTC(2027, 0, 1);
  let board = workspace(category('home', [list('today', 3)]));
  // A deletion saved before deletions had a time stays until it is pushed out.
  board.trash.push({ kind: 'task', entity: { id: 'saved-earlier', title: 'Task', details: '', done: false }, index: 0, categoryId: 'home', listId: 'today' });
  board = remove(board, 'today', 'today-0', start);
  assert.equal(board.trash.at(-1).deleted, start);
  board = remove(board, 'today', 'today-1', start + (TRASH_DAYS - 1) * DAY);
  assert.ok(validateState(board));
  // Any later change drops what has been in the trash for 30 days.
  board = transition(board, { type: 'haptics', enabled: false, now: start + TRASH_DAYS * DAY });
  assert.deepEqual(trashIds(board), ['saved-earlier', 'today-1']);
  assert.deepEqual(transition(board, { type: 'undo', now: start + TRASH_DAYS * DAY }).categories[0].lists[0].tasks.map(task => task.id), ['today-1', 'today-2']);

  let full = workspace(category('home', [list('many', TRASH_LIMIT + 1)]));
  for (let i = 0; i <= TRASH_LIMIT; i++) full = remove(full, 'many', `many-${i}`, start);
  assert.equal(full.trash.length, TRASH_LIMIT);
  assert.equal(full.trash[0].entity.id, 'many-1');
  assert.ok(validateState(full));
  assert.equal(validateState({ ...full, trash: [{ ...full.trash[0], deleted: 'yesterday' }] }), false);
});

test('the trash gives way, oldest first, rather than stop a change that would pass the size limit', () => {
  const big = 'x'.repeat(10_000);
  let board = workspace(category('home', [list('old', 60), list('new')]));
  for (const task of board.categories[0].lists[0].tasks) task.details = big;
  for (let i = 0; i < 40; i++) board = remove(board, 'old', `old-${i}`, Date.UTC(2027, 0, 1) + i);
  assert.equal(board.trash.length, 40);
  // Live data and trash together pass 1 MiB well before 60 new tasks; each one still goes in.
  // Each change reports what gave way, so the person can be told.
  let dropped = 0;
  for (let i = 0; i < 60; i++) {
    const report = {};
    board = transition(board, { type: 'task.add', listId: 'new', id: `new-${i}`, title: 'Task', details: big }, report);
    dropped += report.trashDropped.length;
  }
  assert.equal(board.categories[0].lists[1].tasks.length, 60);
  assert.equal(dropped, 40 - board.trash.length);
  assert.ok(board.trash.length > 0 && board.trash.length < 40);
  // What is left is the most recent deletions, in order.
  assert.deepEqual(trashIds(board), items(40, i => `old-${i}`).slice(-board.trash.length));
  assert.ok(Buffer.byteLength(serializeBackup(board)) <= MAX_WORKSPACE_BYTES);
  // With nothing left in the trash to give way, the limit stops the change as before.
  board = { ...board, trash: [] };
  assert.throws(() => { for (let i = 60; i < 120; i++) board = transition(board, { type: 'task.add', listId: 'new', id: `new-${i}`, title: 'Task', details: big }); },
    error => error instanceof WorkspaceLimitError && error.code === 'size' && /Noticas is full/.test(error.message));
});

test('a deletion one device let go of after 30 days is not a change for the other to be asked about', () => {
  const start = Date.UTC(2027, 0, 1), later = start + TRASH_DAYS * DAY;
  let base = remove(workspace(category('home', [list('today', 3)])), 'today', 'today-0', start);
  delete base.trash[0].deleted;
  base = remove(base, 'today', 'today-1', start);
  // The device lets the 30-day-old deletion go with its next change. The cloud restores the deletion before it,
  // which moves that one's place in the list: on its own, a change to an entry the device removed.
  const device = transition(base, { type: 'task.edit', listId: 'today', taskId: 'today-2', title: 'Edited', now: later });
  const cloud = transition(base, { type: 'undo', deletedId: 'today-0', now: later - DAY });
  assert.ok(mergeWorkspace(base, device, cloud, new Map(), start).issues);
  const { workspace: merged } = mergeWorkspace(base, device, cloud, new Map(), later);
  assert.deepEqual(merged.categories[0].lists[0].tasks.map(task => [task.id, task.title]), [['today-0', 'Task'], ['today-2', 'Edited']]);
  assert.deepEqual(merged.trash, []);
});
