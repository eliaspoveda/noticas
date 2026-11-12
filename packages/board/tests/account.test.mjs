import test from 'node:test';
import assert from 'node:assert/strict';
import { signOutAccount } from '../src/account.js';
import { copy } from '../src/text.js';
import { createSync, transition, workspaceStorageKeys } from '../src/core.js';
import { exampleWorkspace } from '../../core/tests/fixtures.mjs';

test('sign-out keeps a task in the open workspace after a failed save and succeeds after saving it', async t => {
  const owner = 'sign-out-test';
  const { storageKey } = workspaceStorageKeys(owner);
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
