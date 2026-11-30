import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceChanges } from '../src/sync-changes.js';

const task = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });
const workspace = categories => ({ version: 1, selectedId: categories[0].id, trash: [], categories });

test('reports added, edited, moved-between-lists and removed tasks', () => {
  const before = workspace([
    { id: 'c1', name: 'Home', lists: [
      { id: 'l1', name: 'To-Do', tasks: [task('a'), task('b'), task('c')] },
      { id: 'l2', name: 'Later', tasks: [] },
    ] },
    { id: 'c2', name: 'Work', lists: [{ id: 'l3', name: 'Inbox', tasks: [task('d')] }] },
  ]);
  const after = workspace([
    { id: 'c1', name: 'Home', lists: [
      { id: 'l1', name: 'To-Do', tasks: [task('b', { title: 'B!' }), task('e')] },
      { id: 'l2', name: 'Later', tasks: [task('c')] },
    ] },
    { id: 'c2', name: 'Work', lists: [{ id: 'l3', name: 'Inbox', tasks: [task('d')] }] },
  ]);
  const changes = workspaceChanges(before, after);
  assert.deepEqual([...changes.addedTasks], ['e']);
  assert.deepEqual([...changes.editedTasks].sort(), ['b', 'c']);
  assert.deepEqual([...changes.removedTasks], ['a']);
  assert.deepEqual([...changes.changedLists].sort(), ['l1', 'l2']);
  assert.deepEqual([...changes.changedCategories], ['c1']);
  assert.equal(changes.count, 4);
});

test('a reorder changes the list and category but no task', () => {
  const lists = tasks => workspace([{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'To-Do', tasks }] }]);
  const changes = workspaceChanges(lists([task('a'), task('b')]), lists([task('b'), task('a')]));
  assert.equal(changes.count, 0);
  assert.deepEqual([...changes.changedLists], ['l1']);
  assert.deepEqual([...changes.changedCategories], ['c1']);
});

test('reports added, renamed and removed lists and new categories', () => {
  const before = workspace([{ id: 'c1', name: 'Home', lists: [
    { id: 'l1', name: 'To-Do', tasks: [] }, { id: 'l2', name: 'Old', tasks: [task('x')] },
  ] }]);
  const after = workspace([
    { id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'Today', tasks: [] }, { id: 'l4', name: 'New', tasks: [] }] },
    { id: 'c3', name: 'Trips', lists: [] },
  ]);
  const changes = workspaceChanges(before, after);
  assert.deepEqual([...changes.addedLists], ['l4']);
  assert.deepEqual([...changes.renamedLists], ['l1']);
  assert.deepEqual([...changes.removedLists], ['l2']);
  assert.deepEqual([...changes.removedTasks], ['x']);
  assert.deepEqual([...changes.changedCategories].sort(), ['c1', 'c3']);
});

test('identical workspaces report nothing', () => {
  const lists = () => workspace([{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'To-Do', tasks: [task('a', { reminder: { at: 1 } })] }] }]);
  const changes = workspaceChanges(lists(), lists());
  assert.equal(changes.count, 0);
  assert.equal(changes.changedCategories.size, 0);
});
