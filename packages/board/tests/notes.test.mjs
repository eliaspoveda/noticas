import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { transition, validateState, itemName, isNotesList, searchTasks, serializeBackup, parseBackup } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

// Every action happens at a known time, a second after the one before, so the times notes keep can be checked.
const T = 1_800_000_000_000;
let clock = 0;
const act = (state, action) => transition(state, { now: T + 1000 * clock++, ...action });
const list = (state, id) => state.categories.flatMap(category => category.lists).find(item => item.id === id);
// The example workspace with its Ideas list turned into a notes list.
const withNotes = () => act(exampleWorkspace(), { type: 'list.kind', listId: 'ideas', kind: 'notes', now: T });

test('a notes list takes a note with text and no title, names it by its first line and keeps its times', () => {
  let state = withNotes();
  assert.ok(isNotesList(list(state, 'ideas')));
  assert.ok(!isNotesList(list(state, 'today')));
  state = act(state, { type: 'task.add', listId: 'ideas', id: 'code', details: 'Door code 4821\nSide gate', now: T + 5 });
  const note = list(state, 'ideas').tasks[0];
  assert.deepEqual(note, { id: 'code', title: '', details: 'Door code 4821\nSide gate', done: false, created: T + 5, edited: T + 5 });
  assert.equal(itemName(note), 'Door code 4821');
  assert.ok(validateState(state));
  // Editing moves the edited time on; saving it unchanged does not.
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'code', title: 'Gate', details: 'Door code 4821', now: T + 9 });
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'code', title: 'Gate', details: 'Door code 4821', now: T + 20 });
  assert.deepEqual(list(state, 'ideas').tasks[0], { id: 'code', title: 'Gate', details: 'Door code 4821', done: false, created: T + 5, edited: T + 9 });
  assert.throws(() => act(state, { type: 'task.add', listId: 'ideas', title: ' ', details: '' }));
  // A task list still needs a title.
  assert.throws(() => act(state, { type: 'task.add', listId: 'today', title: '', details: 'No title' }));
});

test('only a notes list may hold an untitled item', () => {
  const state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'code', details: 'Just text' });
  assert.ok(validateState(state));
  const moved = structuredClone(state);
  list(moved, 'today').tasks.push(list(moved, 'ideas').tasks.shift());
  assert.equal(validateState(moved), false);
  // A deleted note waits in undo history untitled, whatever becomes of its list.
  const deleted = act(act(state, { type: 'task.delete', listId: 'ideas', taskId: 'code' }), { type: 'list.kind', listId: 'ideas', kind: 'tasks' });
  assert.ok(validateState(deleted));
});

test('a note has no completion, reminder or subtasks', () => {
  let state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'note', title: 'Gift for Ana', reminder: { date: '2030-01-01' }, now: T + 1 });
  state = act(state, { type: 'task.toggle', listId: 'ideas', taskId: 'note' });
  state = act(state, { type: 'task.reminder', listId: 'ideas', taskId: 'note', reminder: { date: '2030-01-01' } });
  state = act(state, { type: 'task.subtask.add', listId: 'ideas', taskId: 'note', title: 'Wrap it' });
  assert.deepEqual(list(state, 'ideas').tasks.find(item => item.id === 'note'), { id: 'note', title: 'Gift for Ana', details: '', done: false, created: T + 1, edited: T + 1 });
  assert.equal(list(state, 'ideas').tasks.length, 2);
});

test('a task moved to a notes list is reopened and loses its reminder, and its subtasks become notes', () => {
  let state = withNotes();
  state = act(state, { type: 'task.reminder', listId: 'today', taskId: 'review', reminder: { date: '2030-01-01' } });
  state = act(state, { type: 'task.subtask.add', listId: 'today', taskId: 'draft', id: 'outline', title: 'Outline' });
  state = act(state, { type: 'task.move', listId: 'today', taskId: 'review', toListId: 'ideas', index: 0, done: false, now: T + 50 });
  state = act(state, { type: 'task.move', listId: 'today', taskId: 'draft', toListId: 'ideas', index: 1, done: false, withSubtasks: true, now: T + 60 });
  assert.deepEqual(list(state, 'ideas').tasks.map(item => item.id), ['review', 'draft', 'outline', 'sketch']);
  for (const note of list(state, 'ideas').tasks) {
    assert.equal(note.done, false);
    assert.equal(note.reminder, undefined);
    assert.equal(note.parentId, undefined);
    assert.equal(note.completedOrder, undefined);
  }
  // It counts as made when it became a note.
  assert.deepEqual(list(state, 'ideas').tasks.map(item => item.created), [T + 50, T + 60, T + 60, T]);
  assert.deepEqual(list(state, 'today').tasks, []);
  assert.ok(validateState(state));
});

test('a note moved to a task list becomes a task, taking its first line as the title if it has none', () => {
  let state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'note', details: 'Call the bank\nAsk about the card' });
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'note', toListId: 'later', index: 0, done: false });
  assert.deepEqual(list(state, 'later').tasks, [{ id: 'note', title: 'Call the bank', details: 'Ask about the card', done: false }]);
  // Dropped on Completed, a note becomes a completed task.
  state = act(state, { type: 'task.add', listId: 'ideas', id: 'done', title: 'Old idea' });
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'done', toListId: 'later', index: 0, done: true });
  const moved = list(state, 'later').tasks.find(item => item.id === 'done');
  assert.equal(moved.done, true);
  assert.ok(moved.completedOrder > 0);
  assert.equal(moved.created, undefined);
  assert.ok(validateState(state));
});

test('a very long first line is cut at a word for the title and the rest stays in the text', () => {
  const line = Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ');
  let state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'long', details: line });
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'long', toListId: 'later', index: 0, done: false });
  const [task] = list(state, 'later').tasks;
  assert.ok(task.title.length <= 1024);
  assert.equal(`${task.title} ${task.details}`, line);
});

test('changing a list to notes and restoring it puts every task back as it was', () => {
  const before = exampleWorkspace();
  const saved = structuredClone(list(before, 'today').tasks);
  let state = act(before, { type: 'list.kind', listId: 'today', kind: 'notes' });
  assert.ok(list(state, 'today').tasks.every(item => !item.done));
  state = act(state, { type: 'list.restore', listId: 'today', kind: 'tasks', tasks: saved });
  assert.deepEqual(list(state, 'today'), list(before, 'today'));
});

test('restoring a list’s kind keeps what came into it since, as tasks, and leaves what went out where it went', () => {
  const before = exampleWorkspace();
  const saved = structuredClone(list(before, 'today').tasks);
  let state = act(before, { type: 'list.kind', listId: 'today', kind: 'notes' });
  // Within the Undo's few seconds a task comes in as a note and one of the list's own goes out.
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'sketch', toListId: 'today', index: 0 });
  state = act(state, { type: 'task.move', listId: 'today', taskId: 'draft', toListId: 'later', index: 0 });
  state = act(state, { type: 'list.restore', listId: 'today', kind: 'tasks', tasks: saved });
  assert.ok(!isNotesList(list(state, 'today')));
  assert.deepEqual(list(state, 'today').tasks, [
    { id: 'sketch', title: 'Sketch a direction', details: '', done: false },
    saved.find(item => item.id === 'review'),
  ]);
  assert.deepEqual(list(state, 'later').tasks.map(item => item.id), ['draft']);
  assert.ok(validateState(state));
});

test('restoring a converted task puts the saved copy back in its old list and slot', () => {
  let state = withNotes();
  const items = structuredClone(list(state, 'today').tasks.filter(item => item.id === 'review'));
  state = act(state, { type: 'task.move', listId: 'today', taskId: 'review', toListId: 'ideas', index: 0, done: false });
  state = act(state, { type: 'task.restore', listId: 'today', index: 1, items });
  assert.deepEqual(list(state, 'today').tasks, list(exampleWorkspace(), 'today').tasks);
  assert.deepEqual(list(state, 'ideas').tasks.map(item => item.id), ['sketch']);
});

test('a deleted note comes back with its own times, and a new list can start as a notes list', () => {
  let state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'note', details: 'Just text', now: T + 3 });
  state = act(state, { type: 'task.delete', listId: 'ideas', taskId: 'note' });
  assert.ok(validateState(state));
  state = act(state, { type: 'undo', deletedId: 'note', now: T + 99 });
  assert.deepEqual(list(state, 'ideas').tasks[0], { id: 'note', title: '', details: 'Just text', done: false, created: T + 3, edited: T + 3 });
  state = act(state, { type: 'list.add', id: 'scraps', name: 'Scraps', kind: 'notes' });
  assert.ok(isNotesList(list(state, 'scraps')));
  assert.ok(validateState(state));
});

test('notes are found by search and survive a backup', () => {
  const state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'code', details: 'Door code 4821, side gate' });
  const [found] = searchTasks(state, 'side gate');
  assert.equal(found.task.id, 'code');
  assert.equal(found.list.id, 'ideas');
  assert.deepEqual(parseBackup(serializeBackup(state)), state);
});

test('two devices editing different notes merge without questions, and the same note takes its later time', () => {
  const base = act(act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'a', details: 'First', now: T + 1 }),
    { type: 'task.add', listId: 'ideas', id: 'b', details: 'Second', now: T + 2 });
  const device = act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: 'Named here', details: 'First', now: T + 10 });
  const cloud = act(act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: '', details: 'First, more text', now: T + 20 }),
    { type: 'task.add', listId: 'ideas', id: 'c', details: 'Added there', now: T + 30 });
  // The title changed on one device and the text on the other, so both stand, with the later of the two times.
  const { workspace, issues } = mergeWorkspace(base, device, cloud);
  assert.equal(issues, undefined);
  const merged = list(workspace, 'ideas').tasks;
  assert.deepEqual(merged.find(note => note.id === 'a'), { id: 'a', title: 'Named here', details: 'First, more text', done: false, created: T + 1, edited: T + 20 });
  assert.ok(merged.some(note => note.id === 'c'));
  assert.ok(validateState(workspace));
  // The same text changed on both is asked about once: there is no question about the time.
  const other = act(base, { type: 'task.edit', listId: 'ideas', taskId: 'a', title: '', details: 'First, other text', now: T + 40 });
  assert.deepEqual(mergeWorkspace(base, cloud, other).issues.map(issue => issue.id), ['field:a:details']);
});
