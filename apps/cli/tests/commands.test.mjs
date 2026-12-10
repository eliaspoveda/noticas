import test from 'node:test';
import assert from 'node:assert/strict';
import { TRASH_LIMIT, validateState } from '../../../packages/core/src/core.js';
import { exampleWorkspace } from '../../../packages/board/tests/fixtures.mjs';
import { execute } from '../src/commands.js';

// Runs commands one after another and returns the last result.
function run(state, ...lines) {
  let result = { state };
  for (const line of lines) result = execute(result.state, line);
  assert.ok(validateState(structuredClone(result.state)));
  return result;
}
const titles = (state, listId) => state.categories.flatMap(category => category.lists).find(list => list.id === listId).tasks.map(task => task.title);
const task = (state, id) => state.categories.flatMap(category => category.lists).flatMap(list => list.tasks).find(entry => entry.id === id);

test('show lists open tasks with their subtasks inside them and counts the completed ones', () => {
  const { state } = run(exampleWorkspace(), ['task', 'add', '--subtask-of', 'draft', 'Outline']);
  const { output, changed } = execute(state, ['show', 'today']);
  assert.equal(changed, false);
  assert.equal(output.tasks.length, 1);
  assert.equal(output.tasks[0].details, 'Start with the outline');
  assert.deepEqual(output.tasks[0].subtasks.map(subtask => subtask.title), ['Outline']);
  assert.equal(output.completedCount, 1);
  assert.equal(execute(state, ['show', 'today', '--completed']).output.completed[0].title, 'Review the brief');
});

test('long IDs are shown by their first characters and found by them', () => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks[0].id = '11111111-aaaa-4000-8000-000000000001';
  state.categories[0].lists[1].tasks[0].id = '11111111-aaaa-4000-8000-000000000002';
  const [first] = execute(state, ['show', 'today']).output.tasks;
  assert.equal(first.id, '11111111-aaaa-4000-8000-000000000001');
  state.categories[0].lists[1].tasks[0].id = '22222222-aaaa-4000-8000-000000000002';
  assert.equal(execute(state, ['show', 'today']).output.tasks[0].id, '11111111');
  assert.equal(execute(state, ['show', '1111']).output.title, 'Draft the brief');
  assert.throws(() => execute(state, ['show', 'nothing']), /No category, list, task or note has the ID/);
});

test('the start of an ID that fits two things is refused', () => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks[0].id = 'abc-1';
  state.categories[0].lists[1].tasks[0].id = 'abc-2';
  assert.throws(() => execute(state, ['task', 'done', 'abc']), /More than one task or note has an ID starting with "abc"/);
});

test('a new task goes to the top unless a place is given', () => {
  const { state } = run(exampleWorkspace(),
    ['task', 'add', 'today', 'On top'], ['task', 'add', 'today', 'At the end', '--last'], ['task', 'add', 'today', 'After the draft', '--after', 'draft']);
  assert.deepEqual(titles(state, 'today').filter(title => title !== 'Review the brief'), ['On top', 'Draft the brief', 'After the draft', 'At the end']);
});

test('moving a task after another keeps that task’s subtasks with it', () => {
  const { state } = run(exampleWorkspace(),
    ['task', 'add', '--subtask-of', 'draft', 'Outline'], ['task', 'add', 'today', 'Send it', '--as', 'x'],
    ['task', 'add', 'today', 'Mover']);
  const mover = state.categories[0].lists[0].tasks[0].id;
  const moved = run(state, ['task', 'move', mover, '--after', 'draft']).state;
  const shown = execute(moved, ['show', 'today']).output.tasks;
  assert.deepEqual(shown.map(entry => entry.title), ['Send it', 'Draft the brief', 'Mover']);
  assert.deepEqual(shown[1].subtasks.map(entry => entry.title), ['Outline']);
});

test('a task becomes a subtask, moves among its siblings and comes back out', () => {
  let { state } = run(exampleWorkspace(), ['task', 'add', '--subtask-of', 'draft', 'Outline'], ['task', 'move', 'sketch', '--subtask-of', 'draft', '--first']);
  let [draft] = execute(state, ['show', 'today']).output.tasks;
  assert.deepEqual(draft.subtasks.map(entry => entry.title), ['Sketch a direction', 'Outline']);
  assert.equal(task(state, 'sketch').parentId, 'draft');

  const outline = draft.subtasks[1].id;
  ({ state } = run(state, ['task', 'move', 'sketch', '--after', outline]));
  [draft] = execute(state, ['show', 'today']).output.tasks;
  assert.deepEqual(draft.subtasks.map(entry => entry.title), ['Outline', 'Sketch a direction']);

  ({ state } = run(state, ['task', 'move', 'sketch', '--after', 'draft']));
  assert.deepEqual(execute(state, ['show', 'today']).output.tasks.map(entry => entry.title), ['Draft the brief', 'Sketch a direction']);
  assert.equal(task(state, 'sketch').parentId, undefined);
});

test('a task with subtasks cannot become a subtask', () => {
  const { state } = run(exampleWorkspace(), ['task', 'add', '--subtask-of', 'draft', 'Outline']);
  assert.throws(() => execute(state, ['task', 'move', 'draft', '--list', 'ideas', '--subtask-of', 'sketch']), /cannot become a subtask/);
});

test('a task whose subtasks are all completed becomes a subtask, and they go to its new parent', () => {
  let { state } = run(exampleWorkspace(), ['task', 'add', '--subtask-of', 'draft', 'Outline']);
  const outline = state.categories[0].lists[0].tasks.find(entry => entry.title === 'Outline').id;
  ({ state } = run(state, ['task', 'done', outline], ['task', 'move', 'draft', '--subtask-of', 'sketch']));
  assert.equal(task(state, 'draft').parentId, 'sketch');
  assert.equal(task(state, outline).parentId, 'sketch');
});

test('a task moves to another list with its subtasks', () => {
  const { state } = run(exampleWorkspace(), ['task', 'add', '--subtask-of', 'draft', 'Outline'], ['task', 'move', 'draft', '--list', 'ideas', '--last']);
  assert.deepEqual(titles(state, 'ideas'), ['Sketch a direction', 'Draft the brief', 'Outline']);
});

test('reminders are set with a date, a time and a repeat, and cleared', () => {
  let { state } = run(exampleWorkspace(), ['task', 'remind', 'draft', '2027-03-01', '08:30', '--weekdays', 'mon,thu', '--until', '2027-06-01']);
  assert.deepEqual(task(state, 'draft').reminder, {
    date: '2027-03-01', time: '08:30', repeat: { every: 1, unit: 'week', start: '2027-03-01', weekdays: [1, 4], until: '2027-06-01' },
  });
  ({ state } = run(state, ['task', 'remind', 'draft', '--clear']));
  assert.equal(task(state, 'draft').reminder, undefined);
  ({ state } = run(state, ['task', 'add', 'today', 'Pay rent', '--date', '2027-01-01', '--every', '1', '--unit', 'month']));
  assert.deepEqual(state.categories[0].lists[0].tasks[0].reminder, { date: '2027-01-01', repeat: { every: 1, unit: 'month', start: '2027-01-01' } });
  assert.throws(() => execute(state, ['task', 'remind', 'draft', 'tomorrow']), /YYYY-MM-DD/);
  assert.throws(() => execute(state, ['task', 'remind', 'draft']), /--clear/);
});

test('completing and reopening a task', () => {
  let { state } = run(exampleWorkspace(), ['task', 'done', 'draft']);
  assert.equal(task(state, 'draft').done, true);
  assert.equal(execute(state, ['task', 'done', 'draft']).changed, false);
  ({ state } = run(state, ['task', 'reopen', 'draft']));
  assert.equal(task(state, 'draft').done, false);
});

test('notes are added, edited and moved with the same commands', () => {
  let { state, output } = run(exampleWorkspace(), ['list', 'add', 'work', 'Journal', '--notes', '--as', 'journal']);
  const journal = output.id;
  ({ state, output } = run(state, ['note', 'add', journal, '--details', 'First line\nSecond line']));
  const note = output.id;
  ({ state } = run(state, ['note', 'edit', note, '--title', 'A title']));
  const shown = execute(state, ['show', note]).output;
  assert.equal(shown.title, 'A title');
  assert.equal(shown.details, 'First line\nSecond line');
  assert.equal(shown.list.name, 'Journal');
  assert.throws(() => execute(state, ['task', 'done', note]), /Notes cannot be completed/);
  assert.throws(() => execute(state, ['task', 'remind', note, '2027-01-01']), /Notes have no reminders/);
  // A note moved to a task list becomes a task.
  ({ state } = run(state, ['task', 'move', note, '--list', 'later']));
  assert.equal(execute(state, ['show', 'later']).output.tasks[0].title, 'A title');
});

test('deleting moves things to the trash, and restore brings them back', () => {
  let { state, output } = run(exampleWorkspace(), ['task', 'delete', 'draft'], ['list', 'delete', 'ideas']);
  assert.equal(output.deleted, true);
  assert.deepEqual(execute(state, ['trash']).output.map(entry => [entry.kind, entry.name]), [['list', 'Ideas'], ['item', 'Draft the brief']]);
  ({ state, output } = run(state, ['restore', 'draft']));
  assert.equal(output.restored, 'draft');
  assert.equal(task(state, 'draft').title, 'Draft the brief');
  ({ state } = run(state, ['restore']));
  assert.deepEqual(execute(state, ['trash']).output, []);
  assert.throws(() => execute(state, ['restore']), /The trash is empty/);
});

test('a deletion that pushes the oldest one out of the trash says so', () => {
  let state = exampleWorkspace();
  for (let i = 0; i <= TRASH_LIMIT; i++) ({ state } = run(state, ['task', 'add', 'later', `Task ${i}`]));
  let output;
  for (const { id } of [...state.categories[0].lists[2].tasks]) ({ state, output } = run(state, ['task', 'delete', id]));
  assert.match(output.note, /removed for good/);
  assert.equal(state.trash.length, TRASH_LIMIT);
});

test('categories and lists are added, renamed, moved and deleted', () => {
  let { state, output } = run(exampleWorkspace(), ['category', 'add', 'Weekly groceries']);
  const groceries = output.id;
  assert.equal(state.categories.at(-1).icon, 'cart');
  // The category the app has open is left as the person chose it there.
  assert.equal(state.selectedId, 'work');
  ({ state } = run(state, ['category', 'move', groceries, '--first'], ['category', 'edit', groceries, '--name', 'Food', '--icon', 'food']));
  assert.deepEqual(state.categories.map(category => category.name), ['Food', 'Work', 'Personal']);
  assert.equal(state.categories[0].icon, 'food');
  assert.throws(() => execute(state, ['category', 'edit', groceries, '--icon', 'unicorn']), /Choose an icon from/);

  ({ state } = run(state, ['list', 'move', 'later', '--before', 'today'], ['list', 'move', 'ideas', '--category', groceries],
    ['list', 'edit', 'today', '--name', 'Now', '--sort', 'name']));
  assert.deepEqual(state.categories[1].lists.map(list => list.name), ['Later', 'Now']);
  assert.deepEqual(state.categories[0].lists.map(list => list.name), ['Ideas']);
  assert.equal(state.categories[1].lists[1].sortOrder, 'name');
  ({ state } = run(state, ['list', 'edit', 'today', '--sort', 'reminder']));
  assert.equal(state.categories[1].lists[1].sortOrder, 'reminder');
  assert.throws(() => execute(state, ['list', 'edit', 'today', '--kind', 'notes', '--sort', 'reminder']), /Notes have no reminders/);
  assert.throws(() => execute(state, ['list', 'edit', 'today', '--sort', 'date']), /manual, name or reminder/);
  ({ state } = run(state, ['list', 'clear-completed', 'today'], ['category', 'delete', groceries]));
  assert.deepEqual(titles(state, 'today'), ['Draft the brief']);
  assert.deepEqual(state.categories.map(category => category.name), ['Work', 'Personal']);
});

test('a CLI limited to some categories sees nothing else, and sees the categories it adds', () => {
  const context = { scope: ['personal'] };
  const state = exampleWorkspace();
  assert.deepEqual(execute(state, ['show'], context).output.categories.map(category => category.name), ['Personal']);
  assert.throws(() => execute(state, ['show', 'draft'], context), /No category, list, task or note/);
  assert.throws(() => execute(state, ['list', 'move', 'home', '--category', 'work'], context), /No category has the ID/);
  assert.deepEqual(execute(state, ['search', 'brief'], context).output, []);
  const added = execute(state, ['category', 'add', 'Travel'], context);
  assert.equal(context.scope.length, 2);
  assert.deepEqual(execute(added.state, ['show'], context).output.categories.map(category => category.name), ['Personal', 'Travel']);
  // Things deleted elsewhere are not its to restore.
  const deleted = execute(state, ['task', 'delete', 'draft']).state;
  assert.deepEqual(execute(deleted, ['trash'], context).output, []);
});

test('a batch can name what it adds and use the name afterwards', () => {
  const names = new Map();
  let { state } = execute(exampleWorkspace(), ['task', 'add', 'later', 'Parent', '--as', 'parent'], { names });
  ({ state } = execute(state, ['task', 'add', '--subtask-of', '@parent', 'Child'], { names }));
  assert.deepEqual(execute(state, ['show', 'later']).output.tasks[0].subtasks.map(entry => entry.title), ['Child']);
});

test('unknown commands, options and missing arguments explain themselves', () => {
  const state = exampleWorkspace();
  assert.throws(() => execute(state, ['task', 'fly', 'draft']), /Unknown command "task fly"/);
  assert.throws(() => execute(state, ['task', 'edit', 'draft', '--colour', 'red']), /Usage: noticas task edit/);
  assert.throws(() => execute(state, ['task', 'edit']), /Usage: noticas task edit/);
  assert.throws(() => execute(state, ['task', 'add', 'today']), /Give the task a title/);
  assert.throws(() => execute(state, ['task', 'move', 'draft', '--first', '--last']), /Choose one of/);
});
