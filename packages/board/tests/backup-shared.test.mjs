import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBackupFile, FROM_BACKUP, initialState, ownWorkspace, parseBackup, readBackupFile, restoredWorkspace, serializeBackup, sharedListsForBackup,
  validateState, withBackupSharedLists,
} from '../src/core.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const SHARED = '22222222-2222-4222-8222-222222222222';
const CATEGORY = '33333333-3333-4333-8333-333333333333';
const KEY = 'v1.BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A';
const item = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });

// A board with a list of its own and a shared category holding one shared list, as the app holds it.
function board() {
  const workspace = initialState(OWNER);
  const pointer = {
    id: 'pointer', name: 'Baby', sharedId: SHARED, shared: { owner: OWNER, signingKey: KEY, epoch: 1, category: CATEGORY },
    tasks: [item('a', { at: { _: 1 } }), item('b', { parentId: 'a' }), item('c', { done: true, completedOrder: 1 })],
  };
  workspace.categories.push({
    id: 'family', name: 'Family', sharedCategoryId: CATEGORY, sharedCategory: { owner: OWNER, signingKey: KEY, epoch: 1 }, lists: [pointer],
  });
  return workspace;
}

test('a backup keeps the shared lists the board shows beside the person’s own workspace', () => {
  const shared = sharedListsForBackup(board());
  assert.deepEqual(shared, [{ sharedId: SHARED, name: 'Baby', category: 'Family', tasks: [item('a'), item('b', { parentId: 'a' }), item('c', { done: true, completedOrder: 1 })] }]);
  const text = serializeBackup(ownWorkspace(board()), shared);
  assert.deepEqual(JSON.parse(text).shared, shared);
  // An older Noticas reads the workspace and ignores the rest.
  assert.ok(validateState(parseBackup(text)));
  assert.equal(JSON.parse(serializeBackup(ownWorkspace(board()))).shared, undefined, 'a backup without shared lists is as it was');
});

test('a shared list that hasn’t loaded has nothing to keep', () => {
  const unloaded = board();
  unloaded.categories.at(-1).lists[0].unavailable = 'grant';
  assert.deepEqual(sharedListsForBackup(unloaded), []);
});

test('restoring brings a lost shared list back as a list of the person’s own, with new IDs, never into the shared list', async () => {
  const file = await createBackupFile(ownWorkspace(board()), async () => null, undefined, sharedListsForBackup(board()));
  const backup = await readBackupFile(file.bytes);
  // The shared list was emptied since.
  const now = board();
  now.categories.at(-1).lists[0].tasks = [];
  const { workspace, added, skipped } = withBackupSharedLists(restoredWorkspace(backup.workspace, now), backup.shared, now);
  assert.equal(added, 1);
  assert.equal(skipped, 0);
  assert.ok(validateState(workspace));
  const shared = workspace.categories.find(category => category.sharedCategoryId === CATEGORY);
  assert.deepEqual(shared.lists[0].tasks, [], 'the shared list is left as it is');
  const copy = workspace.categories.find(category => category.name === 'Family' && !category.sharedCategoryId).lists[0];
  assert.equal(copy.name, `Baby${FROM_BACKUP}`);
  assert.equal(copy.sharedId, undefined);
  assert.deepEqual(copy.tasks.map(each => each.title), ['a', 'b', 'c']);
  assert.ok(!copy.tasks.some(each => ['a', 'b', 'c'].includes(each.id)), 'every item has a new ID');
  assert.equal(copy.tasks[1].parentId, copy.tasks[0].id, 'a subtask stays under its parent');
});

test('a shared list still holding the same items needs no copy', () => {
  const backup = sharedListsForBackup(board());
  const { workspace, added } = withBackupSharedLists(restoredWorkspace(ownWorkspace(board()), board()), backup, board());
  assert.equal(added, 0);
  assert.ok(!workspace.categories.some(category => category.lists.some(list => list.name.endsWith(FROM_BACKUP))));
});

test('a copy goes into the person’s category of the same name, and a long name is cut to fit', () => {
  const entry = { name: 'A very long shared list name that fills it', category: 'Personal', tasks: [item('x')] };
  const restored = ownWorkspace(board());
  const { workspace, added } = withBackupSharedLists(restored, [entry], restored);
  assert.equal(added, 1);
  const copy = workspace.categories.find(category => category.name === 'Personal').lists.at(-1);
  assert.ok(copy.name.endsWith(FROM_BACKUP) && copy.name.length <= 40);
});

test('a damaged shared entry is left out and the rest of the backup restores', () => {
  const text = JSON.stringify({ ...JSON.parse(serializeBackup(ownWorkspace(board()))), shared: [{ name: 'Bad', tasks: [{ id: 1 }] }, 'nonsense'] });
  assert.ok(validateState(parseBackup(text)));
});
