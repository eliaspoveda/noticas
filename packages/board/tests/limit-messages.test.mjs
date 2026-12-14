import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyState, transition, WorkspaceLimitError } from '../src/core.js';
import { limitMessage, partialMoveMessage, trashGaveWay } from '../src/limit-messages.js';

const items = (count, create) => Array.from({ length: count }, (_, i) => create(i));
const list = (id, count = 0, completed = 0, item = {}) => ({
  id, name: id[0].toUpperCase() + id.slice(1), tasks: [
    ...items(count, i => ({ id: `${id}-${i}`, title: `Task ${i}`, details: '', done: false, ...item })),
    ...items(completed, i => ({ id: `${id}-done-${i}`, title: `Done ${i}`, details: '', done: true, completedOrder: completed - i })),
  ],
});
const board = (...lists) => ({ ...emptyState(), categories: [{ id: 'home', name: 'Home', lists }], selectedId: 'home' });

// The message a refused action shows, after checking the core refused it with a code rather than only a sentence.
function refusal(state, action) {
  try { transition(state, action); }
  catch (error) {
    assert.ok(error instanceof WorkspaceLimitError);
    assert.ok(error.code, `${error.message} has a code`);
    return limitMessage(error, action, state);
  }
  assert.fail('The action was allowed');
}

test('a full list names itself and the item, and says what was not done', () => {
  const state = board(list('full', 500, 3), list('other', 2));
  assert.equal(refusal(state, { type: 'task.add', listId: 'full', title: 'Milk' }),
    '“Full” has 500 open tasks and notes, the most a list can have, so “Milk” wasn’t added. Complete, move or delete some of its tasks or notes to make room.');
  assert.equal(refusal(state, { type: 'task.toggle', listId: 'full', taskId: 'full-done-0' }),
    '“Full” has 500 open tasks and notes, the most a list can have, so “Done 0” stays completed. Complete, move or delete some of its tasks or notes to make room.');
  assert.equal(refusal(state, { type: 'task.move', listId: 'other', taskId: 'other-0', toListId: 'full', index: 0 }),
    '“Full” has 500 open tasks and notes, the most a list can have, so “Task 0” wasn’t moved. Complete, move or delete some of its tasks or notes to make room.');
});

test('restoring into a full list says it was not restored', () => {
  let state = board(list('full', 500), list('spare', 1));
  state = transition(state, { type: 'task.move', listId: 'full', taskId: 'full-0', toListId: 'spare', index: 0 });
  state = transition(state, { type: 'task.delete', listId: 'spare', taskId: 'full-0' });
  // The deleted task came from Spare; fill Spare up to its limit so it can't come back.
  state.categories[0].lists[1].tasks.push(...items(499, i => ({ id: `fill-${i}`, title: 'Fill', details: '', done: false })));
  assert.equal(refusal(state, { type: 'undo', deletedId: 'full-0' }),
    '“Spare” has 500 open tasks and notes, the most a list can have, so “Task 0” wasn’t restored. Complete, move or delete some of its tasks or notes to make room.');
});

test('notes count toward the total, and the message says so', () => {
  const state = board(list('a', 500), list('b', 500), list('c', 500), list('notes', 500, 0, { kind: 'note' }), list('new'));
  assert.equal(refusal(state, { type: 'task.add', listId: 'new', title: 'One more' }),
    'You have 2,000 open tasks and notes, the most Noticas can hold, so “One more” wasn’t added. Complete or delete some to make room.');
});

test('a completed task turned into a note in a full list is refused, since a note is always open', () => {
  const state = board(list('full', 500, 1));
  assert.equal(refusal(state, { type: 'task.kind', listId: 'full', taskId: 'full-done-0', kind: 'note' }),
    '“Full” has 500 open tasks and notes, the most a list can have, so “Done 0” wasn’t turned into a note. Complete, move or delete some of its tasks or notes to make room.');
});

test('a shared list says its completed tasks count', () => {
  const error = new WorkspaceLimitError('', { code: 'list', listId: 'team', listName: 'Team', sharedList: true });
  const state = board({ ...list('team', 100, 400), sharedId: 'shared-team' });
  assert.equal(limitMessage(error, { type: 'task.add', listId: 'team', title: 'Bread' }, state),
    '“Team” has 500 tasks and notes, completed tasks included, the most a shared list can have, so “Bread” wasn’t added. Delete some of its completed tasks or notes to make room.');
});

test('the size limit says Noticas is full, without jargon', () => {
  const error = new WorkspaceLimitError('', { code: 'size' });
  const state = board(list('home', 1));
  assert.equal(limitMessage(error, { type: 'task.add', listId: 'home', title: 'Big' }, state),
    'Noticas is full, so “Big” wasn’t added. Delete completed tasks or notes you no longer need to make room.');
  assert.equal(limitMessage(error, { type: 'task.edit', listId: 'home', taskId: 'home-0', title: 'Bigger' }, state),
    'Noticas is full, so this change wasn’t saved. Delete completed tasks or notes you no longer need to make room.');
  for (const message of [limitMessage(error, { type: 'haptics' }, state), error.message]) assert.doesNotMatch(message, /workspace|MiB/i);
});

test('an error without a code is said as it is', () => {
  const error = new WorkspaceLimitError('Google Tasks doesn’t fit.');
  assert.equal(limitMessage(error, { type: 'category.import' }, board()), 'Google Tasks doesn’t fit.');
});

test('moving several tasks when only some fit says how many moved', () => {
  const error = new WorkspaceLimitError('', { code: 'list', listId: 'full', listName: 'Full', sharedList: false });
  assert.equal(partialMoveMessage(2, 5, error, 'Full'),
    '2 of 5 tasks moved to “Full”. “Full” has no room for the rest. Complete, move or delete some of its tasks or notes to make room.');
});

test('deletions that gave way are named', () => {
  const entry = (id, title) => ({ kind: 'task', entity: { id, title, details: '', done: false } });
  assert.deepEqual(trashGaveWay([entry('a', 'Milk')], ['a']),
    { deleted: 'Noticas is full, so “Milk” was deleted for good instead of kept in Recently deleted.', older: '' });
  assert.deepEqual(trashGaveWay([entry('a', 'Milk'), entry('b', 'Eggs')], ['c']),
    { deleted: '', older: 'Noticas is full, so the 2 oldest items in Recently deleted were deleted for good to make room.' });
  assert.deepEqual(trashGaveWay([], ['c']), { deleted: '', older: '' });
});
