import test from 'node:test';
import assert from 'node:assert/strict';
import {
  archivedCategories, emptyState, isArchivedCategory, pendingReminders, shownCategories, transition as act, validateState,
  WORKSPACE_VERSION, markdownFiles,
} from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { limitMessage } from '../src/limit-messages.js';

const reminderTask = (id, date = '2099-01-01') => ({ id, title: id, details: '', done: false, reminder: { date, time: '09:00' } });
function board() {
  return {
    ...emptyState(),
    selectedId: 'home',
    categories: [
      { id: 'home', name: 'Home', lists: [{ id: 'chores', name: 'Chores', tasks: [reminderTask('sweep')] }] },
      { id: 'trip', name: 'Trip', lists: [{ id: 'packing', name: 'Packing', tasks: [reminderTask('passport')] }] },
      { id: 'work', name: 'Work', lists: [{ id: 'today', name: 'Today', tasks: [] }] },
    ],
  };
}
const NOW = 1_800_000_000_000;

test('archiving keeps a category whole, in its place, and asks for version 9 while one is archived', () => {
  const s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  assert.equal(s.categories[1].archivedAt, NOW);
  assert.deepEqual(s.categories.map(c => c.id), ['home', 'trip', 'work']);
  assert.equal(s.categories[1].lists[0].tasks[0].title, 'passport');
  assert.equal(s.version, 9);
  assert.equal(WORKSPACE_VERSION, 9);
  assert.ok(validateState(s));
  assert.ok(isArchivedCategory(s.categories[1]));
  assert.deepEqual(archivedCategories(s).map(c => c.id), ['trip']);
  // Archiving again changes nothing; unarchiving takes the workspace back to the version it needs without it.
  assert.equal(act(s, { type: 'category.archive', categoryId: 'trip', now: NOW + 1 }).categories[1].archivedAt, NOW);
  const back = act(s, { type: 'category.unarchive', categoryId: 'trip' });
  assert.equal(back.categories[1].archivedAt, undefined);
  assert.ok(back.version < 9);
});

test('the bar shows the categories in use, and an archived one only while it is open, at the end', () => {
  let s = act(board(), { type: 'category.archive', categoryId: 'home', now: NOW });
  // The open category, archived, gives way to the one beside it.
  assert.equal(s.selectedId, 'trip');
  assert.deepEqual(shownCategories(s).map(c => c.id), ['trip', 'work']);
  s = act(s, { type: 'category.select', categoryId: 'home' });
  assert.deepEqual(shownCategories(s).map(c => c.id), ['trip', 'work', 'home']);
  // With nothing after it in use, the one before it opens.
  s = act(s, { type: 'category.select', categoryId: 'work' });
  s = act(s, { type: 'category.archive', categoryId: 'work', now: NOW });
  assert.equal(s.selectedId, 'trip');
});

test('the last category in use can’t be archived', () => {
  let s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  s = act(s, { type: 'category.archive', categoryId: 'work', now: NOW });
  assert.throws(() => act(s, { type: 'category.archive', categoryId: 'home', now: NOW }), /at least one category/);
});

test('an archived category stays editable', () => {
  let s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  s = act(s, { type: 'task.add', categoryId: 'trip', listId: 'packing', title: 'Charger', now: NOW });
  s = act(s, { type: 'category.rename', categoryId: 'trip', name: 'Old trip' });
  assert.deepEqual(s.categories[1].lists[0].tasks.map(t => t.title).sort(), ['Charger', 'passport']);
  assert.equal(s.categories[1].name, 'Old trip');
  assert.equal(s.categories[1].archivedAt, NOW);
});

test('a deleted archived category comes back from the trash as one in use', () => {
  let s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  s = act(s, { type: 'category.delete', categoryId: 'trip' });
  assert.equal(s.trash.at(-1).entity.archivedAt, undefined);
  assert.ok(s.version < 9);
  s = act(s, { type: 'undo' });
  assert.equal(s.categories[1].id, 'trip');
  assert.equal(s.categories[1].archivedAt, undefined);
});

test('deleting the open category opens the next one in use, passing archived ones', () => {
  let s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  s = act(s, { type: 'category.delete', categoryId: 'home' });
  assert.equal(s.selectedId, 'work');
});

test('an archived category’s reminders don’t go off', () => {
  const s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  assert.deepEqual(pendingReminders(board()).map(r => r.id).sort(), ['passport', 'sweep']);
  assert.deepEqual(pendingReminders(s).map(r => r.id), ['sweep']);
});

test('archivedAt must be a time', () => {
  const s = board();
  s.version = 9;
  s.categories[1].archivedAt = 'yesterday';
  assert.equal(validateState(s), false);
});

test('one device archiving and another renaming keeps both, and unarchiving stands against no change', () => {
  const base = act(board(), { type: 'category.select', categoryId: 'home' });
  const device = act(base, { type: 'category.archive', categoryId: 'trip', now: NOW });
  const cloud = act(base, { type: 'category.rename', categoryId: 'trip', name: 'Lisbon' });
  const { workspace, issues } = mergeWorkspace(base, device, cloud);
  assert.equal(issues, undefined);
  assert.equal(workspace.categories[1].name, 'Lisbon');
  assert.equal(workspace.categories[1].archivedAt, NOW);
  assert.equal(workspace.version, 9);

  const unarchived = act(device, { type: 'category.unarchive', categoryId: 'trip' });
  const merged = mergeWorkspace(device, unarchived, device).workspace;
  assert.equal(merged.categories[1].archivedAt, undefined);
  // Both archived it at different times: the later time stands, and nobody is asked.
  const later = act(base, { type: 'category.archive', categoryId: 'trip', now: NOW + 5 });
  const both = mergeWorkspace(base, device, later);
  assert.equal(both.issues, undefined);
  assert.equal(both.workspace.categories[1].archivedAt, NOW + 5);
});

test('the category limit says how many of them are archived', () => {
  const s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  const message = limitMessage({ code: 'categories', message: '' }, { type: 'category.add' }, s);
  assert.match(message, /most categories Noticas can hold, 1 of them archived/);
});

test('the Markdown export marks an archived category’s folder', () => {
  const s = act(board(), { type: 'category.archive', categoryId: 'trip', now: NOW });
  const paths = JSON.stringify(markdownFiles(s));
  assert.match(paths, /Trip \(archived\)\//);
  assert.match(paths, /Home\//);
});
