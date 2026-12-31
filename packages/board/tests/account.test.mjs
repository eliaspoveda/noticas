import test from 'node:test';
import assert from 'node:assert/strict';
import { endAccountSession, reauthenticate, signOutAccount, signOutPrompt } from '../src/account.js';
import { copy } from '../src/text.js';
import { createSync, transition, workspaceStorageKey } from '../src/core.js';
import { exampleWorkspace } from './fixtures.mjs';

test('sign-out keeps a task in the open workspace after a failed save and succeeds after saving it', async t => {
  const owner = 'sign-out-test';
  const storageKey = workspaceStorageKey(owner);
  const workspace = exampleWorkspace();
  const data = new Map([[storageKey, JSON.stringify({ workspace, revision: null, pending: null, sent: null })]]);
  let quotaExceeded = true;
  const storage = {
    getItem: name => data.get(name) ?? null,
    setItem(name, value) {
      if (quotaExceeded) throw new DOMException('Storage is full', 'QuotaExceededError');
      data.set(name, value);
    },
  };
  const sync = createSync({ owner, storage, changed() {} });
  t.after(() => sync.stop());
  const visibleWorkspace = transition(sync.workspace, { type: 'task.add', listId: 'today', id: 'new-task', title: 'Keep this task' });
  assert.equal(sync.saveWorkspace(visibleWorkspace), false);

  const prepareToLeave = () => sync.saveWorkspace(visibleWorkspace);
  let signedOut = false;
  let closed = false;
  const auth = {
    async signOut(options) {
      assert.deepEqual(options, { scope: 'local' });
      assert.deepEqual(JSON.parse(data.get(storageKey)).workspace, visibleWorkspace);
      signedOut = true;
      return { error: null };
    },
  };
  const close = () => { closed = true; };

  assert.equal(await signOutAccount(auth, prepareToLeave, close), copy.accountSaveBeforeSignOut);
  assert.equal(signedOut, false);
  assert.equal(closed, false);
  assert.deepEqual(JSON.parse(data.get(storageKey)).workspace, workspace);

  quotaExceeded = false;
  assert.equal(await signOutAccount(auth, prepareToLeave, close), null);
  assert.equal(signedOut, true);
  assert.equal(closed, true);
  assert.ok(JSON.parse(data.get(storageKey)).pending);
});

test('signing out before the board is up, with nothing to save yet, still signs out', async () => {
  let closed = false;
  assert.equal(await signOutAccount({ signOut: async () => ({ error: null }) }, null, () => { closed = true; }), null);
  assert.equal(closed, true);
});

function fakeLogin(result) {
  const calls = { signIn: null, signedOut: false, disposed: false };
  const login = {
    auth: {
      async signInWithPassword(details) {
        calls.signIn = details;
        if (result instanceof Error) throw result;
        return result;
      },
      async signOut(options) {
        assert.deepEqual(options, { scope: 'local' });
        calls.signedOut = true;
        return { error: null };
      },
      async dispose() { calls.disposed = true; },
    },
  };
  return { login, calls };
}

const deriveAccountKeys = async (email, password) => ({ credential: `derived:${email}:${password}`, wrappingKey: `wrap:${email}` });
const owner = 'f3a2c1d0-0000-4000-8000-000000000001';

test('deleting from Settings signs in again with the derived credential in a separate client', async () => {
  const { login, calls } = fakeLogin({ data: { session: {}, user: { id: owner } }, error: null });
  const result = await reauthenticate({
    createClient: () => login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'correct horse battery',
  });
  assert.equal(result.client, login);
  assert.deepEqual(result.user, { id: owner });
  assert.equal(result.wrappingKey, 'wrap:owner@noticas.test');
  // A password change sends this along as the current password.
  assert.equal(result.credential, 'derived:owner@noticas.test:correct horse battery');
  assert.deepEqual(calls.signIn, { email: 'owner@noticas.test', password: 'derived:owner@noticas.test:correct horse battery' });
  assert.equal(calls.signedOut, false);
});

test('deleting from Settings rejects a wrong password and ends the extra session', async () => {
  const { login, calls } = fakeLogin({ data: { session: null, user: null }, error: { code: 'invalid_credentials', status: 400 } });
  const result = await reauthenticate({
    createClient: () => login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'wrong',
  });
  assert.deepEqual(result, { error: copy.passwordRejected });
  assert.equal(calls.signedOut, true);
  assert.equal(calls.disposed, true);
});

test('deleting from Settings refuses a sign-in that returns a different account', async () => {
  const { login, calls } = fakeLogin({ data: { session: {}, user: { id: 'someone-else' } }, error: null });
  const result = await reauthenticate({
    createClient: () => login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'pw',
  });
  assert.ok(result.error);
  assert.equal(result.client, undefined);
  assert.equal(calls.signedOut, true);
});

test('deleting from Settings reports rate limits and outages separately from a wrong password', async () => {
  const limited = fakeLogin({ data: {}, error: { status: 429 } });
  assert.deepEqual(await reauthenticate({
    createClient: () => limited.login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'pw',
  }), { error: copy.codeRateLimit });

  const offline = fakeLogin(new TypeError('Failed to fetch'));
  assert.deepEqual(await reauthenticate({
    createClient: () => offline.login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'pw',
  }), { error: copy.deleteAccountFailed });
  assert.equal(offline.calls.disposed, true);

  let created = false;
  assert.deepEqual(await reauthenticate({
    createClient: () => { created = true; }, deriveAccountKeys, id: owner, email: '', password: 'pw',
  }), { error: copy.deleteAccountExpired });
  assert.equal(created, false);
});

test('changing a password or email from Settings reports its own errors after a failed sign-in', async () => {
  const errors = { expired: copy.changeEmailExpired, failed: copy.changeEmailFailed };
  const offline = fakeLogin(new TypeError('Failed to fetch'));
  assert.deepEqual(await reauthenticate({
    createClient: () => offline.login, deriveAccountKeys, id: owner, email: 'owner@noticas.test', password: 'pw', errors,
  }), { error: copy.changeEmailFailed });
  assert.deepEqual(await reauthenticate({
    createClient: () => offline.login, deriveAccountKeys, id: owner, email: '', password: 'pw', errors,
  }), { error: copy.changeEmailExpired });
});

test('signing out stops push reminders while the session still works, without waiting long', async () => {
  const events = [];
  const auth = { async signOut() { events.push('signed out'); return { error: null }; } };
  const stopped = async () => { await new Promise(done => setTimeout(done, 5)); events.push('push stopped'); };
  assert.equal(await signOutAccount(auth, () => true, () => events.push('closed'), stopped), null);
  assert.deepEqual(events, ['push stopped', 'signed out', 'closed']);

  events.length = 0;
  assert.equal(await signOutAccount(auth, () => false, () => events.push('closed'), stopped), copy.accountSaveBeforeSignOut);
  assert.deepEqual(events, [], 'push keeps working when the workspace could not be saved');

  const failing = () => { throw new Error('offline'); };
  assert.equal(await signOutAccount(auth, () => true, () => {}, failing), null);
});

test('the sign-out screen warns when changes or pictures on this device have not synced', () => {
  assert.deepEqual(signOutPrompt({ pendingChanges: false, waitingImages: 0 }), { unsynced: false, detail: copy.signOutDetail, confirm: copy.signOut });
  for (const state of [{ pendingChanges: true, waitingImages: 0 }, { pendingChanges: false, waitingImages: 2 }]) {
    assert.deepEqual(signOutPrompt(state), { unsynced: true, detail: copy.signOutUnsynced, confirm: copy.signOutAnyway });
  }
});

test('account declares hasUnsyncedWork so session expiry can preserve unsynced local data', async () => {
  const { account } = await import('../src/account.js');
  assert.ok('hasUnsyncedWork' in account);
  assert.equal(account.hasUnsyncedWork, null);
});

test('the board opens Settings with the gear button called Settings, and Settings shows Account with the name or email on the right', async t => {
  const { account } = await import('../src/account.js');
  const { icon } = await import('../src/icons.js');
  const { workspaceHTML } = await import('../src/view.js');
  const { accountMenuHTML, settingsHTML } = await import('../src/settings.js');
  const before = { id: account.id, email: account.email, name: account.name, initial: account.initial };
  t.after(() => Object.assign(account, before));

  Object.assign(account, {
    id: owner, email: 'owner@noticas.test', name: 'Pat Smith', initial: 'P',
  });
  const workspace = exampleWorkspace();
  const board = workspaceHTML(workspace, workspace.categories[0], new Map());
  assert.ok(!board.includes('account-avatar'));
  assert.ok(board.includes(`aria-label="Settings" data-tooltip="Settings" aria-haspopup="dialog" aria-controls="editor">${icon('gear')}<span>Settings</span></button>`));

  const settingsWithName = settingsHTML({ haptics: false });
  assert.ok(!settingsWithName.includes('account-avatar'));
  assert.match(settingsWithName, /<div class="settings-page">\s*<section class="settings-actions">\s*<button type="button" data-action="account\.menu" aria-haspopup="dialog">\s*<span>Account<\/span><span class="settings-value">Pat Smith<\/span>\s*<\/button>\s*<\/section>[\s\S]*?data-action="settings\.appearance"/);
  assert.match(settingsWithName, /data-action="category\.manage"[^>]*aria-haspopup="dialog"[^>]*><span>Manage categories<\/span><\/button>/);

  account.name = '';
  const settingsWithEmail = settingsHTML({ haptics: false });
  assert.match(settingsWithEmail, /<button type="button" data-action="account\.menu" aria-haspopup="dialog">\s*<span>Account<\/span><span class="settings-value">owner@noticas\.test<\/span>\s*<\/button>/);

  account.name = 'Pat Smith';
  const accountMenu = accountMenuHTML({ recoveryCodeSetUp: true });
  assert.match(accountMenu, /<span>Name<\/span><span class="settings-value">Pat Smith<\/span>/);
  assert.match(accountMenu, /<span>Email<\/span><span class="settings-value">owner@noticas\.test<\/span>/);
  assert.match(accountMenu, /<span>Recovery code<\/span><span class="settings-value recovery-code-status"><\/span>/);
  assert.match(accountMenuHTML({ recoveryCodeSetUp: false }), /<span>Recovery code<\/span><span class="settings-value recovery-code-status">Not set up<\/span>/);
});

test('Settings groups preferences and data cleanly while keeping Manage categories', async () => {
  const { settingsHTML, dateTimeHTML, appearanceHTML, backupsHTML, storagePageHTML } = await import('../src/settings.js');
  const { workspaceSpace } = await import('../src/core.js');
  const settings = settingsHTML({ haptics: false, trashCount: 2, spaceUsed: 0.1 });
  assert.match(settings, /data-action="settings\.appearance"/);
  assert.match(settings, /data-action="settings\.dateTime"/);
  assert.match(settings, /data-action="category\.manage"/);
  assert.doesNotMatch(settings, /data-action="category\.archived"/);
  assert.match(settings, /data-action="settings\.trash"/);
  const withArchived = settingsHTML({ haptics: false, trashCount: 2, archivedCount: 3, spaceUsed: 0.1 });
  assert.match(withArchived, /data-action="category\.archived"[^>]*>\s*<span>Archived<\/span><span class="settings-value">3<\/span>/);
  assert.match(settings, /data-action="settings\.backups"/);
  assert.match(settings, /data-action="settings\.about"/);
  assert.doesNotMatch(settings, /data-action="settings\.storage"/);
  assert.doesNotMatch(settings, /data-action="settings\.download"/);
  assert.doesNotMatch(settings, /id="week-start-picker"/);
  assert.doesNotMatch(settings, /id="time-format-picker"/);
  assert.doesNotMatch(settings, /id="list-width-picker"/);
  // Storage summary is quiet on the top level until nearly full.
  assert.match(settings, /class="settings-value storage-summary"><\/span>/);
  const full = settingsHTML({ haptics: false, spaceUsed: 0.9 });
  assert.match(full, /class="settings-value storage-summary" data-nearly-full>90%<\/span>/);

  const dateTime = dateTimeHTML();
  assert.match(dateTime, /id="week-start-picker"/);
  assert.match(dateTime, /id="time-format-picker"/);

  const appearance = appearanceHTML();
  assert.match(appearance, /id="corners-picker"/);
  assert.doesNotMatch(appearance, /id="list-width-picker"/);

  const space = workspaceSpace(exampleWorkspace());
  const data = backupsHTML({ hasRecoveryCopies: false, lastExport: 'Not yet', space });
  assert.match(data, /Storage &amp; backups/);
  // Storage, then backups, then files for other apps, each a group of rows.
  const order = ['backup.storage', 'backup.export', 'backup.restore', 'backup.markdown', 'backup.googleTasks']
    .map(action => data.indexOf(`data-action="${action}"`));
  assert.ok(order.every(at => at >= 0), 'every row is on the page');
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(data, /<h3>Storage<\/h3>[\s\S]*?<span>Space used<\/span>/);
  assert.match(data, /<h3>Backup<\/h3>/);
  assert.match(data, /<h3>Other apps<\/h3>/);
  assert.match(data, /id="backup-last-export" class="settings-value">Not yet</);
  assert.doesNotMatch(data, /data-action="backup\.recovery"/);
  assert.match(backupsHTML({ hasRecoveryCopies: true, lastExport: '', space }), /data-action="backup\.recovery"/);
  // The breakdown and its deletions are on Storage's own page, not here.
  assert.doesNotMatch(data, /storage-meter|storage\.deleteCompleted|storage\.emptyTrash/);
  assert.match(data, /class="settings-value storage-share">[^<]+%</);
  assert.match(backupsHTML({ hasRecoveryCopies: false, lastExport: '', space: { ...space, used: 0.9 } }),
    /class="settings-value storage-share" data-nearly-full>90%</);

  const storage = storagePageHTML({ space, completed: 1, purgeable: 2 });
  assert.match(storage, /class="storage-meter"/);
  assert.match(storage, /data-action="storage\.deleteCompleted"/);
  assert.match(storage, /data-action="storage\.emptyTrash"/);
  assert.doesNotMatch(storagePageHTML({ space }), /storage-actions/);
});

test('signOutAccount clears transient service-worker caches before completing sign-out', async () => {
  const deleted = [];
  const originalCaches = globalThis.caches;
  globalThis.caches = { delete: async name => { deleted.push(name); return true; } };
  try {
    let signedOut = false;
    const error = await signOutAccount(
      { signOut: async () => ({ error: null }) },
      () => true,
      () => { signedOut = true; },
    );
    assert.equal(error, null);
    assert.equal(signedOut, true);
    assert.deepEqual(deleted.sort(), ['noticas-reminder-actions', 'noticas-shares']);
  } finally {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});

test('endAccountSession closes workspace before clearing data and always clears transient caches before reload', async () => {
  // 1. Clean sign-out: closeWorkspace must run BEFORE forgetAccount and clearAccountData, and account.id is cleared immediately.
  const events = [];
  const state = {
    id: owner,
    hasUnsyncedWork: () => false,
    closeWorkspace: () => { events.push('closeWorkspace'); },
  };
  await endAccountSession({
    id: owner,
    account: state,
    resettingPassword: false,
    forgetAccount: () => {
      assert.equal(state.id, null, 'account.id must already be cleared before forgetAccount');
      events.push('forgetAccount');
    },
    removeDeviceKey: async () => { events.push('removeDeviceKey'); },
    clearAccountData: async () => { events.push('clearAccountData'); },
    clearCaches: async () => { events.push('clearCaches'); },
    leaveWorkspace: () => { events.push('leaveWorkspace'); },
  });
  assert.deepEqual(events, ['closeWorkspace', 'forgetAccount', 'clearAccountData', 'leaveWorkspace']);

  // 2. Sign-out with unsynced work: must still closeWorkspace first and await clearCaches before leaveWorkspace.
  const unsyncedEvents = [];
  const unsyncedState = {
    id: owner,
    hasUnsyncedWork: () => true,
    closeWorkspace: () => { unsyncedEvents.push('closeWorkspace'); },
  };
  await endAccountSession({
    id: owner,
    account: unsyncedState,
    resettingPassword: false,
    forgetAccount: () => { unsyncedEvents.push('forgetAccount'); },
    removeDeviceKey: async () => { unsyncedEvents.push('removeDeviceKey'); },
    clearAccountData: async () => { unsyncedEvents.push('clearAccountData'); },
    clearCaches: async () => { unsyncedEvents.push('clearCaches'); },
    leaveWorkspace: () => { unsyncedEvents.push('leaveWorkspace'); },
  });
  assert.deepEqual(unsyncedEvents, ['closeWorkspace', 'forgetAccount', 'removeDeviceKey', 'clearCaches', 'leaveWorkspace']);
});
