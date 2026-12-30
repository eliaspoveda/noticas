import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import {
  transition, validateState, itemName, isNote, itemCounts, normalizeWorkspace, searchTasks, serializeBackup, parseBackup, WORKSPACE_VERSION, pendingReminders, newTaskTitle, imageTitleFromFile,
} from '../src/core.js';
import { fillSharedList, splitBoard } from '../../core/src/model.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

// Every action happens at a known time, a second after the one before, so the times notes keep can be checked.
const T = 1_800_000_000_000;
let clock = 0;
const act = (state, action) => transition(state, { now: T + 1000 * clock++, ...action });
const list = (state, id) => state.categories.flatMap(category => category.lists).find(item => item.id === id);
const item = (state, listId, id) => list(state, listId).tasks.find(each => each.id === id);
// The example workspace with a note added to its Ideas list, beside its task.
const withNote = (fields = { details: 'Just text' }) => act(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'note', kind: 'note', ...fields });

test('any list takes a note with text and no title, names it by its first line and keeps its times', () => {
  let state = act(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'code', kind: 'note', details: 'Door code 4821\nSide gate', now: T + 5 });
  const note = list(state, 'ideas').tasks[0];
  assert.deepEqual(note, { id: 'code', kind: 'note', title: '', details: 'Door code 4821\nSide gate', done: false, created: T + 5, edited: T + 5 });
  assert.ok(isNote(note));
  assert.ok(!isNote(item(state, 'ideas', 'sketch')));
  assert.equal(itemName(note), 'Door code 4821');
  assert.deepEqual(itemCounts(state.categories[0].lists), { tasks: 3, notes: 1 });
  assert.ok(validateState(state));
  // Editing moves the edited time on; saving it unchanged does not.
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'code', title: 'Gate', details: 'Door code 4821', now: T + 9 });
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'code', title: 'Gate', details: 'Door code 4821', now: T + 20 });
  assert.deepEqual(list(state, 'ideas').tasks[0], { id: 'code', kind: 'note', title: 'Gate', details: 'Door code 4821', done: false, created: T + 5, edited: T + 9 });
  assert.throws(() => act(state, { type: 'task.add', listId: 'ideas', kind: 'note', title: ' ', details: '' }));
  // A task in the same list still needs a title.
  assert.throws(() => act(state, { type: 'task.add', listId: 'ideas', title: '', details: 'No title' }));
});

test('only a note may be untitled, and a list has no kind', () => {
  const state = withNote();
  assert.ok(validateState(state));
  const untitledTask = structuredClone(state);
  delete item(untitledTask, 'ideas', 'note').kind;
  assert.equal(validateState(untitledTask), false);
  const otherKind = structuredClone(state);
  item(otherKind, 'ideas', 'note').kind = 'task';
  assert.equal(validateState(otherKind), false);
  for (const kind of ['notes', 'tasks']) {
    const kindOfList = structuredClone(state);
    list(kindOfList, 'ideas').kind = kind;
    assert.equal(validateState(kindOfList), false);
  }
  assert.throws(() => act(state, { type: 'list.kind', listId: 'ideas', kind: 'notes' }), /Unknown action/);
  // A deleted note waits in undo history untitled.
  assert.ok(validateState(act(state, { type: 'task.delete', listId: 'ideas', taskId: 'note' })));
});

test('a note can have a reminder, and has no completion or subtasks', () => {
  let state = act(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'note', kind: 'note', title: 'Gift for Ana', reminder: { date: '2030-01-01' }, now: T + 1 });
  state = act(state, { type: 'task.toggle', listId: 'ideas', taskId: 'note' });
  state = act(state, { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder: { date: '2030-01-01' } });
  state = act(state, { type: 'task.subtask.add', listId: 'ideas', taskId: 'note', title: 'Wrap it' });
  assert.deepEqual(item(state, 'ideas', 'note'), { id: 'note', kind: 'note', title: 'Gift for Ana', details: '', done: false, created: T + 1, edited: T + 1, reminder: { date: '2030-01-01' } });
  assert.equal(list(state, 'ideas').tasks.length, 2);
  // An older Noticas would take the reminder off, so it is asked to update while there is one, in the trash too.
  assert.equal(state.version, 11);
  assert.ok(validateState(state));
  assert.equal(act(state, { type: 'task.delete', listId: 'ideas', taskId: 'note' }).version, 11);
  state = act(state, { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder: null });
  assert.equal(item(state, 'ideas', 'note').reminder, undefined);
  assert.equal(state.version, 8);
});

test('a task turned into a note is reopened and keeps its reminder, and its subtasks stay where they are as tasks', () => {
  let state = exampleWorkspace();
  state = act(state, { type: 'task.reminder', listId: 'today', taskId: 'draft', reminder: { date: '2030-01-01' } });
  state = act(state, { type: 'task.subtask.add', listId: 'today', taskId: 'draft', id: 'outline', title: 'Outline' });
  const before = structuredClone(list(state, 'today').tasks);
  state = act(state, { type: 'task.kind', listId: 'today', taskId: 'draft', kind: 'note', now: T + 50 });
  assert.deepEqual(list(state, 'today').tasks.map(each => each.id), ['draft', 'outline', 'review']);
  assert.deepEqual(item(state, 'today', 'draft'),
    { id: 'draft', kind: 'note', title: 'Draft the brief', details: 'Start with the outline', done: false, reminder: { date: '2030-01-01' }, created: T + 50, edited: T + 50 });
  assert.deepEqual(item(state, 'today', 'outline'), { id: 'outline', title: 'Outline', details: '', done: false });
  // A completed task turned into a note is open again.
  state = act(state, { type: 'task.kind', listId: 'today', taskId: 'review', kind: 'note', now: T + 60 });
  assert.equal(item(state, 'today', 'review').done, false);
  assert.equal(item(state, 'today', 'review').completedOrder, undefined);
  assert.ok(validateState(state));
  // Undo puts the saved copies back where they were.
  state = act(state, { type: 'task.restore', listId: 'today', index: 0, items: before });
  assert.deepEqual(list(state, 'today').tasks, before);
  assert.ok(validateState(state));
});

test('done on a note\'s reminder takes it off, or moves a repeating one to its next time', () => {
  const remind = reminder => act(withNote({ details: 'Reread this' }), { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder });
  const done = state => act(state, { type: 'task.reminder-done', listId: 'ideas', taskId: 'note', now: new Date(2030, 0, 1, 12).getTime() });
  assert.equal(item(done(remind({ date: '2030-01-01' })), 'ideas', 'note').reminder, undefined);
  const weekly = remind({ date: '2030-01-01', time: '10:00', repeat: { every: 1, unit: 'week' } });
  assert.equal(item(done(weekly), 'ideas', 'note').reminder.date, '2030-01-08');
  // Put off, it goes on from where it was in its series.
  const later = act(weekly, { type: 'task.later', listId: 'ideas', taskId: 'note', date: '2030-01-02', time: '09:00' });
  assert.equal(item(later, 'ideas', 'note').reminder.date, '2030-01-02');
  assert.equal(item(done(later), 'ideas', 'note').reminder.date, '2030-01-08');
  assert.equal(item(done(later), 'ideas', 'note').reminder.time, '10:00');
  // A task is completed instead.
  const task = act(exampleWorkspace(), { type: 'task.reminder', listId: 'today', taskId: 'draft', reminder: { date: '2030-01-01' } });
  assert.deepEqual(act(task, { type: 'task.reminder-done', listId: 'today', taskId: 'draft' }), task);
});

test('a completed task turned into a note leaves its past reminder behind', () => {
  let state = act(exampleWorkspace(), { type: 'task.reminder', listId: 'today', taskId: 'draft', reminder: { date: '2030-01-01', repeat: { every: 1, unit: 'day' } } });
  state = act(state, { type: 'task.toggle', listId: 'today', taskId: 'draft', nextId: 'draft-2' });
  state = act(state, { type: 'task.kind', listId: 'today', taskId: 'draft', kind: 'note' });
  assert.equal(item(state, 'today', 'draft').reminder, undefined);
  assert.ok(item(state, 'today', 'draft-2').reminder);
});

test('an untitled note\'s reminder is named by its first line', () => {
  const state = act(withNote({ details: 'Call the bank\nAsk about the card' }), { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder: { date: '2030-01-01' } });
  const [reminder] = pendingReminders(state);
  assert.deepEqual([reminder.title, reminder.details], ['Call the bank', 'Ask about the card']);
});

test('a shared list\'s pointer marks a reminder as a note\'s, so an older Noticas is asked to update', () => {
  const sharedId = '10000000-0000-4000-8000-000000000001';
  const board = act(withNote({ details: 'Reread this' }), { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder: { date: '2030-01-01', time: '10:00' } });
  Object.assign(list(board, 'ideas'), { sharedId, shared: {} });
  const { workspace, lists } = splitBoard(board);
  const pointer = list(workspace, 'ideas');
  assert.deepEqual(pointer.reminders, { note: { date: '2030-01-01', time: '10:00', note: true } });
  assert.equal(workspace.version, 11);
  assert.equal(lists.get(sharedId).tasks.find(each => each.id === 'note').reminder, undefined, 'the list itself never holds it');
  assert.deepEqual(fillSharedList(pointer, lists.get(sharedId)).tasks.find(each => each.id === 'note').reminder, { date: '2030-01-01', time: '10:00' });
});

test('a task with an image needs no title, and names single or multiple images cleanly', () => {
  const image = { id: '00000000-0000-4000-8000-000000000001', key: 'k'.repeat(43), width: 200, height: 100 };
  const second = { id: '00000000-0000-4000-8000-000000000002', key: 'm'.repeat(43), width: 200, height: 100 };
  const add = fields => act(exampleWorkspace(), { type: 'task.add', listId: 'today', id: 'photo', ...fields });
  const state = add({ title: ' ', images: [image] });
  assert.equal(item(state, 'today', 'photo').title, 'Image');
  assert.ok(validateState(state));
  const two = add({ title: ' ', images: [image, second] });
  assert.equal(item(two, 'today', 'photo').title, '2 images');
  assert.ok(validateState(two));
  assert.equal(item(add({ title: 'Receipt', images: [image, second] }), 'today', 'photo').title, 'Receipt');
  assert.throws(() => add({ title: '' }), /title/);
  assert.throws(() => add({ title: '', details: 'Only text' }), /title/);

  // Single image uses stripped filename when meaningful, falls back to Image for auto-generated names.
  assert.equal(newTaskTitle('', 1, 'receipt.jpg'), 'receipt');
  assert.equal(newTaskTitle('', 1, 'floor.plan.v2.png'), 'floor.plan.v2');
  assert.equal(newTaskTitle('', 1, '/tmp/wifi-password.webp'), 'wifi-password');
  assert.equal(newTaskTitle('Custom', 1, 'receipt.jpg'), 'Custom');
  assert.equal(newTaskTitle('', 2, 'receipt.jpg'), '2 images');
  assert.equal(newTaskTitle('', 3, 'receipt.jpg'), '3 images');
  assert.equal(newTaskTitle('', 1, ''), 'Image');
  assert.equal(newTaskTitle('', 1, '.png'), 'Image');
  assert.equal(newTaskTitle('', 1, 'image.png'), 'Image');
  assert.equal(newTaskTitle('', 1, 'blob'), 'Image');
  assert.equal(newTaskTitle('', 1, '1000012345.jpg'), 'Image');
  assert.equal(newTaskTitle('', 1, 'f47ac10b-58cc-4372-a567-0e02b2c3d479.jpg'), 'Image');
  assert.equal(newTaskTitle('', 1, 'a3f9c01e8b2d47ff01234567.png'), 'Image');
  assert.equal(newTaskTitle('', 1, 'IMG_20261221_161000.jpg'), 'Image');
  assert.equal(newTaskTitle('', 1, 'PXL_20261221_161000123.jpg'), 'Image');
  assert.equal(newTaskTitle('', 1, 'DSC04821.JPG'), 'Image');
  assert.equal(newTaskTitle('', 1, 'IMG-20261221-WA0004.jpg'), 'Image');
  assert.equal(imageTitleFromFile('Screenshot_2026-12-21.png'), 'Screenshot_2026-12-21');
});

test('a file name longer than a title is cut to fit one', () => {
  assert.equal(imageTitleFromFile(`${'x'.repeat(1100)}.png`), 'x'.repeat(1024));
  assert.equal(newTaskTitle('', 1, `${'x'.repeat(1023)}😀.png`), 'x'.repeat(1023));
});

test('a note turned into a task takes its first line as the title if it has none', () => {
  let state = withNote({ details: 'Call the bank\nAsk about the card' });
  state = act(state, { type: 'task.kind', listId: 'ideas', taskId: 'note', kind: 'task' });
  assert.deepEqual(item(state, 'ideas', 'note'), { id: 'note', title: 'Call the bank', details: 'Ask about the card', done: false });
  // Turning an item into the kind it is changes nothing.
  assert.deepEqual(act(state, { type: 'task.kind', listId: 'ideas', taskId: 'note', kind: 'task' }), state);
  assert.ok(validateState(state));
});

test('a very long first line is cut at a word for the title and the rest stays in the text', () => {
  const line = Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ');
  let state = withNote({ details: line });
  state = act(state, { type: 'task.kind', listId: 'ideas', taskId: 'note', kind: 'task' });
  const task = item(state, 'ideas', 'note');
  assert.ok(task.title.length <= 1024);
  assert.equal(`${task.title} ${task.details}`, line);
});

test('a note moved to another list stays a note, and a task moved beside notes stays a task', () => {
  let state = withNote({ details: 'Call the bank', now: T + 3 });
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'note', toListId: 'later', index: 0, done: true });
  assert.deepEqual(list(state, 'later').tasks, [{ id: 'note', kind: 'note', title: '', details: 'Call the bank', done: false, created: T + 3, edited: T + 3 }]);
  state = act(state, { type: 'task.move', listId: 'today', taskId: 'review', toListId: 'later', index: 1, done: true });
  const moved = item(state, 'later', 'review');
  assert.equal(moved.kind, undefined);
  assert.equal(moved.done, true);
  assert.ok(validateState(state));
});

test('a note dropped between a task and its subtasks goes after them, and a task is never put under a note', () => {
  let state = act(exampleWorkspace(), { type: 'task.subtask.add', listId: 'today', taskId: 'draft', id: 'outline', title: 'Outline' });
  state = act(state, { type: 'task.add', listId: 'ideas', id: 'note', kind: 'note', details: 'Idea' });
  const open = () => list(state, 'today').tasks.filter(each => !each.done).map(each => each.id);
  assert.deepEqual(open(), ['draft', 'outline']);
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'note', toListId: 'today', index: 1 });
  assert.deepEqual(open(), ['draft', 'outline', 'note']);
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'sketch', toListId: 'today', index: 4, parentId: 'note' });
  assert.deepEqual(open(), ['draft', 'outline', 'note', 'sketch']);
  assert.equal(item(state, 'today', 'sketch').parentId, undefined);
  assert.ok(validateState(state));
});

test('a deleted note comes back with its own times, and a subtask whose parent has become a note comes back on its own', () => {
  let state = withNote({ details: 'Just text', now: T + 3 });
  state = act(state, { type: 'task.delete', listId: 'ideas', taskId: 'note' });
  assert.ok(validateState(state));
  state = act(state, { type: 'undo', deletedId: 'note', now: T + 99 });
  assert.deepEqual(list(state, 'ideas').tasks[0], { id: 'note', kind: 'note', title: '', details: 'Just text', done: false, created: T + 3, edited: T + 3 });

  state = act(state, { type: 'task.subtask.add', listId: 'today', taskId: 'draft', id: 'outline', title: 'Outline' });
  state = act(state, { type: 'task.delete', listId: 'today', taskId: 'outline' });
  state = act(state, { type: 'task.kind', listId: 'today', taskId: 'draft', kind: 'note' });
  state = act(state, { type: 'undo', deletedId: 'outline' });
  assert.equal(item(state, 'today', 'outline').parentId, undefined);
  assert.ok(validateState(state));
});

test('a workspace is version 8 only while it holds a note, in a list or in the trash', () => {
  assert.ok(WORKSPACE_VERSION >= 8);
  let state = act(exampleWorkspace(), { type: 'list.rename', listId: 'ideas', name: 'Ideas' });
  assert.equal(state.version, 1);
  state = act(state, { type: 'task.kind', listId: 'ideas', taskId: 'sketch', kind: 'note' });
  assert.equal(state.version, 8);
  state = act(state, { type: 'task.delete', listId: 'ideas', taskId: 'sketch' });
  assert.equal(state.version, 8);
  state = act(state, { type: 'undo', deletedId: 'sketch' });
  state = act(state, { type: 'task.kind', listId: 'ideas', taskId: 'sketch', kind: 'task' });
  assert.equal(state.version, 1);
});

// TEMPORARY, with convertNotesLists: remove once every account has been saved as version 8.
test('a workspace saved when lists were for tasks or for notes has each notes list’s items marked as notes on load', () => {
  const old = exampleWorkspace();
  old.version = 7;
  const [today, ideas] = old.categories[0].lists;
  Object.assign(ideas, { kind: 'notes', sortOrder: 'reminder' });
  ideas.tasks.push({ id: 'untitled', title: '', details: 'Only text', done: false, created: T, edited: T });
  // What an older Noticas kept in its trash: a deleted notes list, a category holding one, and a note deleted from one.
  old.trash = [
    { kind: 'list', categoryId: 'work', index: 3, deletedAt: T, entity: { id: 'gone', name: 'Gone', kind: 'notes', tasks: [{ id: 'g1', title: 'G', details: '', done: false }] } },
    { kind: 'category', index: 2, deletedAt: T, entity: { id: 'cat', name: 'Old', lists: [{ id: 'old-notes', name: 'Old notes', kind: 'notes', tasks: [{ id: 'o1', title: 'O', details: '', done: false }] }] } },
    { kind: 'task', categoryId: 'work', listId: 'ideas', index: 0, deletedAt: T, entity: { id: 'd1', title: '', details: 'Deleted note', done: false } },
    { kind: 'task', categoryId: 'work', listId: 'today', index: 0, deletedAt: T, entity: { id: 'd2', title: 'Deleted task', details: '', done: false } },
  ];
  const loaded = normalizeWorkspace(structuredClone(old));
  const [, converted] = loaded.categories[0].lists;
  assert.equal(converted.kind, undefined);
  // An old notes list could not be sorted by reminder: it goes back to its own order.
  assert.equal(converted.sortOrder, undefined);
  assert.deepEqual(converted.tasks.map(each => [each.id, each.kind]), [['sketch', 'note'], ['untitled', 'note']]);
  assert.deepEqual(loaded.categories[0].lists[0].tasks, today.tasks);
  assert.equal(loaded.trash[0].entity.kind, undefined);
  assert.equal(loaded.trash[0].entity.tasks[0].kind, 'note');
  assert.equal(loaded.trash[1].entity.lists[0].tasks[0].kind, 'note');
  assert.equal(loaded.trash[2].entity.kind, 'note');
  assert.equal(loaded.trash[3].entity.kind, undefined);
  assert.equal(loaded.version, 8);
  assert.ok(validateState(loaded));
  // A workspace without notes lists is left as it was.
  const plain = exampleWorkspace();
  assert.deepEqual(normalizeWorkspace(structuredClone(plain)), plain);
});

test('notes are found by search and survive a backup', () => {
  const state = withNote({ details: 'Door code 4821, side gate' });
  const [found] = searchTasks(state, 'side gate');
  assert.equal(found.task.id, 'note');
  assert.equal(found.list.id, 'ideas');
  assert.deepEqual(parseBackup(serializeBackup(state)), state);
});

test('two devices editing different notes merge without questions, and the same note takes its later time', () => {
  const base = act(act(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'a', kind: 'note', details: 'First', now: T + 1 }),
    { type: 'task.add', listId: 'ideas', id: 'b', kind: 'note', details: 'Second', now: T + 2 });
  const device = act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: 'Named here', details: 'First', now: T + 10 });
  const cloud = act(act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: '', details: 'First, more text', now: T + 20 }),
    { type: 'task.add', listId: 'ideas', id: 'c', kind: 'note', details: 'Added there', now: T + 30 });
  // The title changed on one device and the text on the other, so both stand, with the later of the two times.
  const { workspace, issues } = mergeWorkspace(base, device, cloud);
  assert.equal(issues, undefined);
  const merged = list(workspace, 'ideas').tasks;
  assert.deepEqual(merged.find(note => note.id === 'a'), { id: 'a', kind: 'note', title: 'Named here', details: 'First, more text', done: false, created: T + 1, edited: T + 20 });
  assert.ok(merged.some(note => note.id === 'c'));
  assert.ok(validateState(workspace));
  // The same text changed on both is asked about once: there is no question about the time.
  const other = act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: '', details: 'First, other text', now: T + 40 });
  assert.deepEqual(mergeWorkspace(base, cloud, other).issues.map(issue => issue.id), ['field:a:details']);
});
