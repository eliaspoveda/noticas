import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBackupFile, FROM_BACKUP, initialState, ownWorkspace, parseBackup, parseBackupWithShared, readBackupFile, restoredWorkspace,
  serializeBackup, sharedListsForBackup, validateState, withBackupSharedLists, WorkspaceLimitError,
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

test('a backup larger than 4 MiB with many shared lists exports and restores symmetrically', async () => {
  const details = 'x'.repeat(3500);
  const shared = Array.from({ length: 15 }, (_, listIndex) => ({
    name: `Shared ${listIndex}`,
    category: 'Personal',
    tasks: Array.from({ length: 100 }, (_, taskIndex) => ({
      id: `10000000-0000-4000-8000-${String(listIndex * 100 + taskIndex).padStart(12, '0')}`,
      title: `Task ${taskIndex}`,
      details,
      done: false,
    })),
  }));
  const own = ownWorkspace(board());
  const raw = serializeBackup(own, shared);
  assert.ok(Buffer.byteLength(raw) > 4 * 1024 * 1024, 'fixture exceeds legacy 4 MiB cap');
  const parsed = parseBackupWithShared(raw);
  assert.equal(parsed.shared.length, 15);
  assert.ok(validateState(parsed.workspace));

  const archive = await createBackupFile(own, async () => null, null, shared);
  const restored = await readBackupFile(archive.bytes);
  assert.equal(restored.shared.length, 15);
  assert.ok(validateState(restored.workspace));

  // Untrusted JSON > 4 MiB with 0 valid shared entries must still be rejected.
  const bogus = JSON.stringify({
    ...JSON.parse(serializeBackup(own)),
    shared: [{ name: 'Bad', tasks: [{ id: 1 }] }, 'y'.repeat(4_500_000)],
  });
  assert.throws(() => parseBackupWithShared(bogus), WorkspaceLimitError);

  // Oversized backup exceeding scaled limit for its shared list count is rejected on export and import.
  const hugeShared = [{
    name: 'Too Big',
    category: 'Personal',
    tasks: Array.from({ length: 495 }, (_, taskIndex) => ({
      id: `20000000-0000-4000-8000-${String(taskIndex).padStart(12, '0')}`,
      title: `Task ${taskIndex}`,
      details: 'z'.repeat(9800),
      done: false,
    })),
  }];
  assert.throws(() => serializeBackup(own, hugeShared), WorkspaceLimitError);
  const oversizedRaw = JSON.stringify({ ...JSON.parse(serializeBackup(own)), shared: hugeShared });
  assert.throws(() => parseBackupWithShared(oversizedRaw), WorkspaceLimitError);
});
