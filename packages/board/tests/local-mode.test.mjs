import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, transition, validateState } from '../../core/src/model.js';
import { STORAGE_KEY, workspaceStorageKey } from '../../core/src/storage.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { emptyState } from '../../core/src/model.js';
import { starterImage } from '../../core/src/starter-image.js';
import {
  LOCAL_BACKUP_DISMISSED_KEY, LOCAL_EXPORTED_KEY, LOCAL_MODE_KEY,
  clearLocalWorkspaceData, dismissLocalBackupNotice, enableLocalMode, hasLocalUserContent,
  isLocalBackupNoticeDismissed, isLocalModeEnabled, migrateLocalWorkspaceToAccount,
  pruneUntouchedStarter, setAuthHandoff, takeAuthHandoff,
} from '../src/local-mode.js';

function memoryStorage() {
  const map = new Map();
  return new Proxy({
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); },
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
  }, {
    ownKeys: () => [...map.keys()],
    getOwnPropertyDescriptor: (target, prop) => (
      map.has(prop)
        ? { enumerable: true, configurable: true, value: map.get(prop) }
        : Reflect.getOwnPropertyDescriptor(target, prop)
    ),
  });
}

function memoryImageStore() {
  const entries = new Map();
  return {
    entries,
    async get(id) { return entries.get(id); },
    async putMany(list) {
      for (const item of list) entries.set(item.id, { ...item });
    },
    async clear() { entries.clear(); },
  };
}

const accountId = 'c0ffee00-1111-4222-8333-444455556666';

test('local mode flags and handoff round-trip cleanly', () => {
  const storage = memoryStorage();
  const session = memoryStorage();
  assert.equal(isLocalModeEnabled(storage), false);
  enableLocalMode(storage);
  assert.equal(isLocalModeEnabled(storage), true);

  assert.equal(takeAuthHandoff(session), null);
  setAuthHandoff('create', session);
  assert.equal(takeAuthHandoff(session), 'create');
  assert.equal(takeAuthHandoff(session), null);

  assert.equal(isLocalBackupNoticeDismissed(storage), false);
  dismissLocalBackupNotice(storage);
  assert.equal(isLocalBackupNoticeDismissed(storage), true);
});

test('hasLocalUserContent distinguishes untouched starter from user edits', () => {
  const starter = initialState('local');
  assert.equal(hasLocalUserContent(starter), false);

  const listId = starter.categories[0].lists[0].id;
  const edited = transition(starter, { type: 'task.add', listId, title: 'Buy coffee' });
  assert.equal(hasLocalUserContent(edited), true);
});

test('pruneUntouchedStarter keeps only user edits and merges cleanly with an existing cloud board', () => {
  const starter = initialState('local');
  const listId = starter.categories[0].lists[0].id;
  const edited = transition(starter, { type: 'task.add', listId, title: 'Local task' });

  const pruned = pruneUntouchedStarter(edited);
  assert.ok(pruned);
  assert.ok(validateState(pruned));
  // Only the category & list containing the new task remain, without untouched starter tasks.
  assert.equal(pruned.categories.length, 1);
  assert.equal(pruned.categories[0].lists.length, 1);
  assert.deepEqual(pruned.categories[0].lists[0].tasks.map(t => t.title), ['Local task']);

  // Merging with an existing account's cloud workspace preserves both without duplicating untouched starter categories.
  const cloud = transition(initialState(accountId), {
    type: 'task.add',
    listId: initialState(accountId).categories[0].lists[0].id,
    title: 'Cloud task',
  });
  const merged = mergeWorkspace(emptyState(), pruned, cloud);
  assert.ok(merged.workspace);
  assert.equal(merged.issues?.length ?? 0, 0);
  const allTitles = merged.workspace.categories.flatMap(c => c.lists.flatMap(l => l.tasks.map(t => t.title)));
  assert.ok(allTitles.includes('Local task'));
  assert.ok(allTitles.includes('Cloud task'));
});

test('migrateLocalWorkspaceToAccount skips untouched starter board and clears local flag', async () => {
  const storage = memoryStorage();
  const localImages = memoryImageStore();
  const accountImages = memoryImageStore();
  enableLocalMode(storage);
  storage.setItem(STORAGE_KEY, JSON.stringify(initialState('local')));

  const result = await migrateLocalWorkspaceToAccount({
    storage, accountId, fromSignUp: false, localImageStore: localImages, accountImageStore: accountImages,
  });
  assert.deepEqual(result, { migrated: false, skippedReason: 'starter-only' });
  assert.equal(isLocalModeEnabled(storage), false);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(storage.getItem(workspaceStorageKey(accountId)), null);
});

test('migrateLocalWorkspaceToAccount migrates tasks, non-starter images, and welcome-seen on sign-up', async () => {
  const storage = memoryStorage();
  const localImages = memoryImageStore();
  const accountImages = memoryImageStore();
  enableLocalMode(storage);
  storage.setItem('noticas.account.local.welcome-seen', '2027-01-01T00:00:00.000Z');

  const starter = initialState('local');
  const listId = starter.categories[0].lists[0].id;
  const workspace = transition(starter, { type: 'task.add', listId, title: 'My note with photo' });
  const addedTask = workspace.categories[0].lists[0].tasks.find(t => t.title === 'My note with photo');
  const photoId = '11111111-2222-4333-8444-555555555555';
  const photoBytes = new Uint8Array([1, 2, 3, 4]).buffer;
  localImages.entries.set(photoId, { id: photoId, bytes: photoBytes, pending: false, added: 1234 });
  addedTask.images = [
    starterImage('local'),
    { id: photoId, key: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', width: 100, height: 100 },
  ];
  storage.setItem(STORAGE_KEY, JSON.stringify(workspace));

  const result = await migrateLocalWorkspaceToAccount({
    storage, accountId, fromSignUp: true, localImageStore: localImages, accountImageStore: accountImages,
  });
  assert.deepEqual(result, { migrated: true, imageCount: 1 });
  assert.equal(isLocalModeEnabled(storage), false);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(localImages.entries.size, 0);

  // Account sync record is seeded with startedBlank: true and pending revision.
  const record = JSON.parse(storage.getItem(workspaceStorageKey(accountId)));
  assert.equal(record.revision, null);
  assert.equal(record.startedBlank, true);
  assert.ok(record.pending);
  assert.equal(record.workspace.categories.length, starter.categories.length);

  // Only the non-starter photo was copied, marked pending for upload.
  assert.equal(accountImages.entries.size, 1);
  assert.equal(accountImages.entries.get(photoId)?.pending, true);
  assert.equal(storage.getItem(`noticas.account.${accountId}.welcome-seen`), '2027-01-01T00:00:00.000Z');
});

test('migrateLocalWorkspaceToAccount preserves local data if image copy fails', async () => {
  const storage = memoryStorage();
  const localImages = memoryImageStore();
  const failingAccountImages = {
    async putMany() { throw new Error('IDB quota exceeded'); },
  };
  enableLocalMode(storage);
  const starter = initialState('local');
  const listId = starter.categories[0].lists[0].id;
  const workspace = transition(starter, { type: 'task.add', listId, title: 'Has photo' });
  const addedTask = workspace.categories[0].lists[0].tasks.find(t => t.title === 'Has photo');
  const photoId = '22222222-2222-4333-8444-555555555555';
  localImages.entries.set(photoId, { id: photoId, bytes: new Uint8Array([9]).buffer, pending: false, added: 1 });
  addedTask.images = [{ id: photoId, key: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', width: 50, height: 50 }];
  storage.setItem(STORAGE_KEY, JSON.stringify(workspace));

  await assert.rejects(() => migrateLocalWorkspaceToAccount({
    storage, accountId, fromSignUp: true, localImageStore: localImages, accountImageStore: failingAccountImages,
  }));
  // Local workspace and images were NOT deleted.
  assert.ok(storage.getItem(STORAGE_KEY));
  assert.equal(localImages.entries.size, 1);
  assert.equal(storage.getItem(workspaceStorageKey(accountId)), null);
});

test('clearLocalWorkspaceData removes local keys without touching account keys', async () => {
  const storage = memoryStorage();
  const localImages = memoryImageStore();
  storage.setItem(STORAGE_KEY, '{}');
  storage.setItem(LOCAL_MODE_KEY, '1');
  storage.setItem(LOCAL_BACKUP_DISMISSED_KEY, '1');
  storage.setItem(LOCAL_EXPORTED_KEY, '2027-01-01');
  storage.setItem('noticas.recent-searches', '["secret"]');
  storage.setItem('noticas.active-list.cat1', 'list1');
  storage.setItem('noticas.account.local.welcome-seen', '2027-01-01');
  storage.setItem(workspaceStorageKey(accountId), '{"keep":true}');
  localImages.entries.set('img1', { id: 'img1', bytes: new ArrayBuffer(4), pending: false, added: 1 });

  await clearLocalWorkspaceData({ storage, localImageStore: localImages });
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(storage.getItem(LOCAL_MODE_KEY), null);
  assert.equal(storage.getItem(LOCAL_BACKUP_DISMISSED_KEY), null);
  assert.equal(storage.getItem(LOCAL_EXPORTED_KEY), null);
  assert.equal(storage.getItem('noticas.recent-searches'), null);
  assert.equal(storage.getItem('noticas.active-list.cat1'), null);
  assert.equal(storage.getItem('noticas.account.local.welcome-seen'), null);
  assert.equal(localImages.entries.size, 0);
  // Account workspace stays untouched.
  assert.equal(storage.getItem(workspaceStorageKey(accountId)), '{"keep":true}');
});

test('migrateLocalWorkspaceToAccount merges into an already-cached account SyncRecord', async () => {
  const storage = memoryStorage();
  const localImages = memoryImageStore();
  const accountImages = memoryImageStore();
  enableLocalMode(storage);

  // Account already has an unsynced cached record on this device from an earlier sign-out.
  const cachedAccountWorkspace = transition(initialState(accountId), {
    type: 'task.add',
    listId: initialState(accountId).categories[0].lists[0].id,
    title: 'Unsynced cloud task',
  });
  storage.setItem(workspaceStorageKey(accountId), JSON.stringify({
    workspace: cachedAccountWorkspace,
    revision: 'aaaaaaaa-1111-4222-8333-444455556666',
    generation: 2,
    pending: 'bbbbbbbb-1111-4222-8333-444455556666',
    sent: null,
  }));

  // Local mode has a new user task.
  const localWorkspace = transition(initialState('local'), {
    type: 'task.add',
    listId: initialState('local').categories[0].lists[0].id,
    title: 'Added in local mode',
  });
  storage.setItem(STORAGE_KEY, JSON.stringify(localWorkspace));

  const result = await migrateLocalWorkspaceToAccount({
    storage, accountId, fromSignUp: false, localImageStore: localImages, accountImageStore: accountImages,
  });
  assert.deepEqual(result, { migrated: true, imageCount: 0 });
  assert.equal(isLocalModeEnabled(storage), false);
  assert.equal(storage.getItem(STORAGE_KEY), null);

  const updated = JSON.parse(storage.getItem(workspaceStorageKey(accountId)));
  assert.equal(updated.revision, 'aaaaaaaa-1111-4222-8333-444455556666');
  assert.equal(updated.generation, 2);
  assert.ok(updated.pending);
  const allTitles = updated.workspace.categories.flatMap(c => c.lists.flatMap(l => l.tasks.map(t => t.title)));
  assert.ok(allTitles.includes('Unsynced cloud task'));
  assert.ok(allTitles.includes('Added in local mode'));
});
