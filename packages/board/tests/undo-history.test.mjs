import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { transition } from '../src/core.js';
import { createUndoHistory } from '../src/undo-history.js';

test('undoHistory records reversible task and list actions and ignores preferences', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const cat = state.categories[0];
  const list = cat.lists[0];

  // Preference action is ignored.
  const selected = transition(state, { type: 'category.select', categoryId: cat.id });
  assert.equal(history.record(state, { type: 'category.select', categoryId: cat.id }, selected), false);
  assert.equal(history.canUndo(), false);

  // Add task -> undo deletes -> redo restores.
  const addAction = { type: 'task.add', categoryId: cat.id, listId: list.id, id: 'undo-task-1', title: 'Buy milk', details: '' };
  const afterAdd = transition(state, addAction);
  assert.equal(history.record(state, addAction, afterAdd), true);
  state = afterAdd;
  assert.ok(state.categories[0].lists[0].tasks.some(t => t.id === 'undo-task-1'));

  // Edit task -> undo restores previous title/details -> redo reapplies.
  const editAction = { type: 'task.edit', categoryId: cat.id, listId: list.id, taskId: 'undo-task-1', title: 'Buy oat milk', details: 'Unflavored' };
  const afterEdit = transition(state, editAction);
  assert.equal(history.record(state, editAction, afterEdit), true);
  state = afterEdit;
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').title, 'Buy oat milk');

  // Toggle task done.
  const toggleAction = { type: 'task.toggle', categoryId: cat.id, listId: list.id, taskId: 'undo-task-1' };
  const afterToggle = transition(state, toggleAction);
  assert.equal(history.record(state, toggleAction, afterToggle), true);
  state = afterToggle;
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').done, true);

  // Undo toggle.
  const u1 = history.popUndo();
  assert.equal(u1.label, 'Complete task');
  state = transition(state, u1.undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').done, false);

  // Undo edit.
  const u2 = history.popUndo();
  assert.equal(u2.label, 'Edit task');
  state = transition(state, u2.undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').title, 'Buy milk');

  // Undo add.
  const u3 = history.popUndo();
  assert.equal(u3.label, 'Add task');
  state = transition(state, u3.undo);
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'undo-task-1'), false);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), true);

  // Redo add, edit, toggle.
  state = transition(state, history.popRedo().redo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').title, 'Buy milk');
  state = transition(state, history.popRedo().redo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').title, 'Buy oat milk');
  state = transition(state, history.popRedo().redo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'undo-task-1').done, true);
  assert.equal(history.canRedo(), false);
});

test('undoHistory handles task kind conversion, reminder changes, and list clear-completed', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const cat = state.categories[0];
  const list = cat.lists[0];
  const task = list.tasks.find(t => !t.done);

  // Set reminder -> undo clears -> redo restores.
  const remAction = { type: 'task.reminder', categoryId: cat.id, listId: list.id, taskId: task.id, reminder: { date: '2027-01-15', time: '10:00' } };
  const afterRem = transition(state, remAction);
  assert.equal(history.record(state, remAction, afterRem), true);
  state = afterRem;

  // Convert to note -> undo converts back to task.
  const kindAction = { type: 'task.kind', categoryId: cat.id, listId: list.id, taskId: task.id, kind: 'note' };
  const afterKind = transition(state, kindAction);
  assert.equal(history.record(state, kindAction, afterKind), true);
  state = afterKind;
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === task.id).kind, 'note');

  const uKind = history.popUndo();
  state = transition(state, uKind.undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === task.id).kind, undefined);

  const uRem = history.popUndo();
  state = transition(state, uRem.undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === task.id).reminder, undefined);

  // Redo reminder.
  state = transition(state, history.popRedo().redo);
  assert.deepEqual(state.categories[0].lists[0].tasks.find(t => t.id === task.id).reminder, { date: '2027-01-15', time: '10:00' });
});

test('undoHistory restores original list position and category selection when undoing cross-category list moves', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const [fromCat, toCat] = state.categories;
  const originalOrder = fromCat.lists.map(l => l.id);
  const firstListId = originalOrder[0];

  const moveAction = {
    type: 'list.move',
    categoryId: fromCat.id,
    listId: firstListId,
    toCategoryId: toCat.id,
    index: toCat.lists.length,
    selectDestination: true,
  };
  const afterMove = transition(state, moveAction);
  assert.equal(afterMove.selectedId, toCat.id);
  assert.equal(history.record(state, moveAction, afterMove), true);
  state = afterMove;

  const entry = history.popUndo();
  assert.equal(entry.label, 'Move list');
  assert.equal(entry.undo.index, 0);
  assert.equal(entry.undo.selectDestination, true);
  state = transition(state, entry.undo);
  assert.equal(state.selectedId, fromCat.id);
  assert.deepEqual(state.categories[0].lists.map(l => l.id), originalOrder);

  const redoEntry = history.popRedo();
  assert.equal(redoEntry.redo.selectDestination, true);
  state = transition(state, redoEntry.redo);
  assert.equal(state.selectedId, toCat.id);
  assert.equal(state.categories[1].lists.at(-1).id, firstListId);
});
