import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { isArchivedList, isNote, transition } from '../src/core.js';
import { createUndoHistory } from '../src/undo-history.js';

function applyActions(state, actions) {
  let next = state;
  for (const action of Array.isArray(actions) ? actions : [actions]) {
    next = transition(next, action);
  }
  return next;
}

function runRecorded(history, getState, setState, action) {
  const before = getState();
  const after = transition(before, action);
  history.record(before, action, after);
  setState(after);
  return after;
}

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

test('undoHistory handles task kind conversion (including tasks with subtasks and done state) and reminders', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const cat = state.categories[0];
  const list = cat.lists[0];
  const task = list.tasks.find(t => !t.done && !t.parentId);

  // Set reminder -> undo clears -> redo restores.
  const remAction = { type: 'task.reminder', categoryId: cat.id, listId: list.id, taskId: task.id, reminder: { date: '2027-01-15', time: '10:00' } };
  runRecorded(history, () => state, s => { state = s; }, remAction);

  // Add a subtask and mark parent task done, then convert to note -> undo restores subtasks and done state via task.restore.
  state = transition(state, { type: 'task.subtask.add', categoryId: cat.id, listId: list.id, taskId: task.id, id: 'child-sub-1', title: 'Child step' });
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'child-sub-1'), true);
  state = transition(state, { type: 'task.toggle', categoryId: cat.id, listId: list.id, taskId: task.id });
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === task.id).done, true);

  runRecorded(history, () => state, s => { state = s; }, { type: 'task.kind', categoryId: cat.id, listId: list.id, taskId: task.id, kind: 'note' });
  assert.equal(isNote(state.categories[0].lists[0].tasks.find(t => t.id === task.id)), true);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'child-sub-1')?.parentId, undefined);

  const uKind = history.popUndo();
  state = applyActions(state, uKind.undo);
  const restoredParent = state.categories[0].lists[0].tasks.find(t => t.id === task.id);
  assert.equal(isNote(restoredParent), false);
  assert.equal(restoredParent.done, true);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'child-sub-1')?.parentId, task.id);

  const uRem = history.popUndo();
  state = applyActions(state, uRem.undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === task.id).reminder, undefined);

  state = applyActions(state, history.popRedo().redo);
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

test('undoHistory.batch and extendLastBatch group multi-item delete, archive, move, and convert loops into one atomic Ctrl+Z / Ctrl+Shift+Z step', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const get = () => state;
  const set = next => { state = next; };

  const cat = state.categories[0];
  const listA = cat.lists[0];
  const listB = cat.lists[1];
  state = transition(state, { type: 'task.add', categoryId: cat.id, listId: listA.id, id: 'batch-extra-1', title: 'Second open task', details: '' });
  const openTasks = state.categories[0].lists[0].tasks.filter(t => !t.done && !t.parentId).slice(0, 2);
  assert.equal(openTasks.length, 2);

  // 1. Atomic batch task delete (2 tasks -> 1 Ctrl+Z restores both in reverse order, 1 Ctrl+Shift+Z deletes both).
  let tokenInsideBatch = null;
  history.batch('Delete tasks', () => {
    for (const item of openTasks) {
      runRecorded(history, get, set, { type: 'task.delete', categoryId: cat.id, listId: listA.id, taskId: item.id });
    }
    tokenInsideBatch = history.lastToken();
  });
  const deleteToken = history.lastToken();
  assert.equal(typeof deleteToken, 'symbol');
  assert.equal(tokenInsideBatch, deleteToken);
  for (const item of openTasks) {
    assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === item.id), false);
  }

  const undoDelete = history.popUndo();
  assert.equal(history.canUndo(), false, 'entire batch pushed a single history entry');
  assert.equal(Array.isArray(undoDelete.undo), true);
  assert.equal(undoDelete.undo.length, 2);
  state = applyActions(state, undoDelete.undo);
  for (const item of openTasks) {
    assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === item.id), true);
  }

  const redoDelete = history.popRedo();
  state = applyActions(state, redoDelete.redo);
  for (const item of openTasks) {
    assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === item.id), false);
  }
  // Undo again so tasks remain for next batch checks.
  state = applyActions(state, history.popUndo().undo);

  // 2. Atomic batch convert tasks -> notes -> single Ctrl+Z converts both back to tasks.
  history.batch('Convert to note', () => {
    for (const item of openTasks) {
      runRecorded(history, get, set, { type: 'task.kind', categoryId: cat.id, listId: listA.id, taskId: item.id, kind: 'note' });
    }
  });
  for (const item of openTasks) {
    assert.equal(isNote(state.categories[0].lists[0].tasks.find(t => t.id === item.id)), true);
  }
  state = applyActions(state, history.popUndo().undo);
  for (const item of openTasks) {
    assert.equal(isNote(state.categories[0].lists[0].tasks.find(t => t.id === item.id)), false);
  }

  // 3. Split drag-drop batch move (primary move + extendLastBatch peer move) merges into 1 Ctrl+Z entry.
  const beforeMoveIds = state.categories[0].lists[0].tasks.map(t => t.id);
  history.batch('Move tasks', () => {
    runRecorded(history, get, set, {
      type: 'task.move', categoryId: cat.id, listId: listA.id, taskId: openTasks[0].id, toListId: listB.id, index: 0, withSubtasks: true,
    });
  });
  const primaryMoveToken = history.lastToken();
  history.extendLastBatch(primaryMoveToken, 'Move tasks', () => {
    runRecorded(history, get, set, {
      type: 'task.move', categoryId: cat.id, listId: listA.id, taskId: openTasks[1].id, toListId: listB.id, index: 1, withSubtasks: true,
    });
  });
  const mergedToken = history.lastToken();
  assert.equal(mergedToken, primaryMoveToken);
  assert.ok(state.categories[0].lists[1].tasks.some(t => t.id === openTasks[0].id));
  assert.ok(state.categories[0].lists[1].tasks.some(t => t.id === openTasks[1].id));

  const undoMove = history.popUndo();
  assert.equal(undoMove.token, mergedToken);
  assert.equal(undoMove.undo.length, 2);
  state = applyActions(state, undoMove.undo);
  assert.deepEqual(state.categories[0].lists[0].tasks.map(t => t.id), beforeMoveIds);

  // 4. Atomic batch archive lists -> single Ctrl+Z unarchives all archived lists.
  const listIds = [listA.id, listB.id];
  history.batch('Archive lists', () => {
    for (const listId of listIds) {
      runRecorded(history, get, set, { type: 'list.archive', categoryId: cat.id, listId });
    }
  });
  for (const listId of listIds) {
    assert.equal(isArchivedList(state.categories[0].lists.find(l => l.id === listId)), true);
  }
  state = applyActions(state, history.popUndo().undo);
  for (const listId of listIds) {
    assert.equal(isArchivedList(state.categories[0].lists.find(l => l.id === listId)), false);
  }
});

test('undoHistory reconciles toast Undo with Ctrl+Z both on top of stack and deeper in stack', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const get = () => state;
  const set = next => { state = next; };
  const cat = state.categories[0];
  const list = cat.lists[0];
  state = transition(state, { type: 'task.add', categoryId: cat.id, listId: list.id, id: 'reconcile-extra-1', title: 'Another open task', details: '' });
  const [task1, task2] = state.categories[0].lists[0].tasks.filter(t => !t.done && !t.parentId);

  // Case A: Batch delete followed immediately by toast Undo -> moves batch to redoStack, leaving undoStack clean.
  history.batch('Delete tasks', () => {
    runRecorded(history, get, set, { type: 'task.delete', categoryId: cat.id, listId: list.id, taskId: task1.id });
    runRecorded(history, get, set, { type: 'task.delete', categoryId: cat.id, listId: list.id, taskId: task2.id });
  });
  const tokenA = history.lastToken();
  assert.equal(history.canUndo(), true);

  // Simulate toast Undo running inside withoutRecording + reconcileToastUndo.
  history.withoutRecording(() => {
    runRecorded(history, get, set, { type: 'undo', deletedId: task2.id });
    runRecorded(history, get, set, { type: 'undo', deletedId: task1.id });
  });
  assert.equal(history.reconcileToastUndo(tokenA), true);
  assert.equal(history.canUndo(), false, 'no stale Ctrl+Z entry remains after toast Undo');
  assert.equal(history.canRedo(), true, 'Ctrl+Shift+Z can redo the toast-undone batch');

  // Case B: Batch archive followed by an unrelated edit, then toast Undo on the earlier batch ->
  // splices the batch out from deeper in undoStack so Ctrl+Z undoes only the unrelated edit.
  history.batch('Archive lists', () => {
    runRecorded(history, get, set, { type: 'list.archive', categoryId: cat.id, listId: cat.lists[1].id });
  });
  const tokenB = history.lastToken();
  runRecorded(history, get, set, { type: 'task.edit', categoryId: cat.id, listId: list.id, taskId: task1.id, title: 'Renamed after archive', details: '' });

  history.withoutRecording(() => {
    runRecorded(history, get, set, { type: 'list.unarchive', categoryId: cat.id, listId: cat.lists[1].id });
  });
  assert.equal(history.reconcileToastUndo(tokenB), true);

  const nextUndo = history.popUndo();
  assert.equal(nextUndo.label, 'Edit task');
  assert.equal(history.canUndo(), false, 'earlier toast-undone archive entry was spliced out');

  // revertPop puts a refused entry back onto undoStack.
  history.revertPop(nextUndo, false);
  assert.equal(history.canUndo(), true);
  assert.equal(history.popUndo().label, 'Edit task');
});

test('undoHistory preserves done subtasks (#13), subtask parentId (#15), subtasks added via task.edit (#12), archived lists (#14), and category.add (#36)', () => {
  const history = createUndoHistory();
  let state = exampleWorkspace();
  const get = () => state;
  const set = next => { state = next; };
  const cat = state.categories[0];
  const list = cat.lists[0];
  const parent = list.tasks.find(t => !t.done && !t.parentId);

  // #12: adding subtasks via task.edit without changing title/details records an undoable step.
  runRecorded(history, get, set, {
    type: 'task.edit', categoryId: cat.id, listId: list.id, taskId: parent.id,
    subtasks: [{ id: 'inline-sub-a', title: 'Sub A', details: '' }, { id: 'inline-sub-b', title: 'Sub B', details: '' }],
  });
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'inline-sub-a'), true);
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'inline-sub-b'), true);

  // #13: tick Sub A, then tick parent, then undo parent -> Sub A stays done, Sub B reopens.
  state = transition(state, { type: 'task.toggle', categoryId: cat.id, listId: list.id, taskId: 'inline-sub-a' });
  runRecorded(history, get, set, { type: 'task.toggle', categoryId: cat.id, listId: list.id, taskId: parent.id });
  state = applyActions(state, history.popUndo().undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === parent.id).done, false);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'inline-sub-a').done, true);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'inline-sub-b').done, false);

  // #15: convert subtask to note, then undo -> subtask returns under its parent.
  runRecorded(history, get, set, { type: 'task.kind', categoryId: cat.id, listId: list.id, taskId: 'inline-sub-b', kind: 'note' });
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'inline-sub-b').parentId, undefined);
  state = applyActions(state, history.popUndo().undo);
  assert.equal(state.categories[0].lists[0].tasks.find(t => t.id === 'inline-sub-b').parentId, parent.id);

  // Undo the inline-edit subtask addition (#12).
  state = applyActions(state, history.popUndo().undo);
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'inline-sub-a'), false);
  assert.equal(state.categories[0].lists[0].tasks.some(t => t.id === 'inline-sub-b'), false);

  // #14: deleting an archived list and undoing brings it back archived.
  const secondListId = cat.lists[1].id;
  state = transition(state, { type: 'list.archive', categoryId: cat.id, listId: secondListId });
  runRecorded(history, get, set, { type: 'list.delete', categoryId: cat.id, listId: secondListId });
  state = applyActions(state, history.popUndo().undo);
  assert.equal(isArchivedList(state.categories[0].lists.find(l => l.id === secondListId)), true);

  // #14: archiving a category containing an archived list and undoing keeps the list archived.
  runRecorded(history, get, set, { type: 'category.archive', categoryId: cat.id });
  state = applyActions(state, history.popUndo().undo);
  assert.equal(isArchivedList(state.categories[0].lists.find(l => l.id === secondListId)), true);

  // #36: adding a category is recorded and undoable.
  runRecorded(history, get, set, { type: 'category.add', id: 'new-cat-1', name: 'New Cat' });
  assert.equal(state.categories.some(c => c.id === 'new-cat-1'), true);
  state = applyActions(state, history.popUndo().undo);
  assert.equal(state.categories.some(c => c.id === 'new-cat-1'), false);

  // #41: workspace.delete-completed clears stale undo history.
  runRecorded(history, get, set, { type: 'task.edit', categoryId: cat.id, listId: list.id, taskId: parent.id, title: 'Before clear', details: '' });
  assert.equal(history.canUndo(), true);
  runRecorded(history, get, set, { type: 'workspace.delete-completed' });
  assert.equal(history.canUndo(), false);
});

test('QA round 2 fixes: #73 bullet stripping, #75 subtask->note ordering, #76 category.delete archive restore, #81 import undo selection', () => {
  let state = exampleWorkspace();
  const history = createUndoHistory();
  const get = () => state;
  const set = next => { state = next; };
  const cat = state.categories[0];
  const list = cat.lists[0];

  // #73: untitled bulleted note converted to task strips leading bullet marker.
  state = transition(state, { type: 'task.add', categoryId: cat.id, listId: list.id, id: 'n-bullet', kind: 'note', title: '', details: '• milk\n• eggs' });
  state = transition(state, { type: 'task.kind', categoryId: cat.id, listId: list.id, taskId: 'n-bullet', kind: 'task' });
  const promoted = state.categories[0].lists[0].tasks.find(t => t.id === 'n-bullet');
  assert.equal(promoted.title, 'milk');
  assert.equal(promoted.details, '• eggs');

  // #75: turning first subtask into a note moves it after remaining sibling subtasks so they stay attached.
  state = transition(state, { type: 'task.add', categoryId: cat.id, listId: list.id, id: 'p75', title: 'Parent 75' });
  state = transition(state, {
    type: 'task.edit', categoryId: cat.id, listId: list.id, taskId: 'p75',
    subtasks: [{ id: 's75a', title: 'Sub A', details: '' }, { id: 's75b', title: 'Sub B', details: '' }],
  });
  state = transition(state, { type: 'task.kind', categoryId: cat.id, listId: list.id, taskId: 's75a', kind: 'note' });
  const tasks = state.categories[0].lists[0].tasks;
  const idxP = tasks.findIndex(t => t.id === 'p75');
  const idxB = tasks.findIndex(t => t.id === 's75b');
  const idxA = tasks.findIndex(t => t.id === 's75a');
  assert.equal(idxB, idxP + 1, 'remaining subtask stays directly after parent');
  assert.ok(idxA > idxB, 'converted note moves after remaining sibling subtasks');
  assert.equal(tasks[idxB].parentId, 'p75');

  // #76: deleting a category with an archived list and undoing keeps the list archived.
  const secondListId = cat.lists[1].id;
  state = transition(state, { type: 'list.archive', categoryId: cat.id, listId: secondListId });
  runRecorded(history, get, set, { type: 'category.delete', categoryId: cat.id });
  state = applyActions(state, history.popUndo().undo);
  assert.equal(isArchivedList(state.categories.find(c => c.id === cat.id).lists.find(l => l.id === secondListId)), true);

  // #81: undoing category.import returns to the previously selected category.
  const prevSelected = state.selectedId;
  runRecorded(history, get, set, {
    type: 'category.import',
    categories: [{ id: 'imp-cat', name: 'Imported', icon: 'folder', lists: [{ id: 'imp-l', name: 'L', tasks: [] }] }],
  });
  state = applyActions(state, history.popUndo().undo);
  assert.equal(state.selectedId, prevSelected);
});
