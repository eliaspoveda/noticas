import assert from 'node:assert/strict';
import test from 'node:test';
import { boardDiff, workspaceChanges } from '../src/sync-changes.js';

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
  assert.equal(changes.count, 4);
});

test('a reorder changes no task', () => {
  const lists = tasks => workspace([{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'To-Do', tasks }] }]);
  const changes = workspaceChanges(lists([task('a'), task('b')]), lists([task('b'), task('a')]));
  assert.equal(changes.count, 0);
});

test('reports added, renamed and removed lists', () => {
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
});

test('identical workspaces report nothing', () => {
  const lists = () => workspace([{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'To-Do', tasks: [task('a', { reminder: { at: 1 } })] }] }]);
  const changes = workspaceChanges(lists(), lists());
  assert.equal(changes.count, 0);
});

test('a shared list finishing its initial load reports no added tasks or rename', () => {
  const loading = workspace([{ id: 'c1', name: 'Family', lists: [
    { id: 'l1', name: 'List', tasks: [], unavailable: 'loading' },
  ] }]);
  const loaded = workspace([{ id: 'c1', name: 'Family', lists: [
    { id: 'l1', name: 'Shopping', tasks: [task('a'), task('b')] },
  ] }]);
  assert.equal(workspaceChanges(loading, loaded).count, 0);
  // Going unavailable temporarily does not report its tasks as removed either.
  const errored = workspace([{ id: 'c1', name: 'Family', lists: [
    { id: 'l1', name: 'Shopping', tasks: [], unavailable: 'error' },
  ] }]);
  assert.equal(workspaceChanges(loaded, errored).count, 0);
  // Once loaded, real remote additions and edits still report normally.
  const updated = workspace([{ id: 'c1', name: 'Family', lists: [
    { id: 'l1', name: 'Shopping', tasks: [task('a', { title: 'A!' }), task('b'), task('c')] },
  ] }]);
  const changes = workspaceChanges(loaded, updated);
  assert.deepEqual([...changes.addedTasks], ['c']);
  assert.deepEqual([...changes.editedTasks], ['a']);
  assert.equal(changes.count, 2);
});

test('boardDiff returns none, scoped listIds, or full redraw accurately', () => {
  const base = workspace([
    { id: 'c1', name: 'Home', lists: [
      { id: 'l1', name: 'To-Do', tasks: [task('a'), task('b')] },
      { id: 'l2', name: 'Later', tasks: [task('c')] },
    ] },
    { id: 'c2', name: 'Work', lists: [{ id: 'l3', name: 'Inbox', tasks: [task('d')] }] },
  ]);
  assert.deepEqual(boardDiff(base, base), { kind: 'none' });
  assert.deepEqual(boardDiff(base, structuredClone(base)), { kind: 'none' });

  const oneTaskEdited = structuredClone(base);
  oneTaskEdited.categories[0].lists[0].tasks[0].title = 'Updated';
  assert.deepEqual(boardDiff(base, oneTaskEdited), { kind: 'lists', listIds: ['l1'] });

  const inactiveEdited = structuredClone(base);
  inactiveEdited.categories[1].lists[0].tasks[0].title = 'Remote';
  assert.deepEqual(boardDiff(base, inactiveEdited), { kind: 'none' });

  const renamedList = structuredClone(base);
  renamedList.categories[0].lists[0].name = 'Today';
  assert.deepEqual(boardDiff(base, renamedList), { kind: 'full' });

  const switchedCat = structuredClone(base);
  switchedCat.selectedId = 'c2';
  assert.deepEqual(boardDiff(base, switchedCat), { kind: 'full' });

  const empty = workspace([{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'To-Do', tasks: [] }] }]);
  const firstAdded = structuredClone(empty);
  firstAdded.categories[0].lists[0].tasks.push(task('x'));
  assert.deepEqual(boardDiff(empty, firstAdded), { kind: 'full' });

  const becameShared = structuredClone(base);
  becameShared.categories[0].sharedCategoryId = 'sc-1';
  assert.deepEqual(boardDiff(base, becameShared), { kind: 'full' });
  assert.deepEqual(boardDiff(becameShared, base), { kind: 'full' });
});
