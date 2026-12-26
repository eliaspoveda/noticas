import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteAccountAndImages, ownedListFolders, removeAccountImages } from '../../../supabase/functions/delete-account/account-images.ts';
import {
  accountProofs, PASSWORD_SETTLE_SECONDS, RECENT_SIGN_IN_SECONDS, signInProof,
} from '../../../supabase/functions/delete-account/recent-sign-in.ts';

const now = 1_800_000_000;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = claims => `${encode({ alg: 'ES256' })}.${encode({ sub: 'user', ...claims })}.signature`;

const none = { passwordChangedAt: null };
const signedInRecently = (value, at) => signInProof(value, none, at) === 'recent';

test('account deletion accepts a session signed in within the last ten minutes', () => {
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now - 30 }] }), now), true);
  assert.equal(signedInRecently(token({ amr: [{ method: 'otp', timestamp: now - RECENT_SIGN_IN_SECONDS }] }), now), true);
  assert.equal(signedInRecently(token({
    amr: [{ method: 'password', timestamp: now - 86_400 }, { method: 'recovery', timestamp: now - 60 }],
  }), now), true);
});

test('account deletion rejects old, missing, future or malformed sign-in times', () => {
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now - RECENT_SIGN_IN_SECONDS - 1 }] }), now), false);
  assert.equal(signedInRecently(token({}), now), false);
  assert.equal(signedInRecently(token({ amr: 'password' }), now), false);
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: String(now) }] }), now), false);
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now + 3600 }] }), now), false);
  assert.equal(signedInRecently(token({ amr: [null, 'otp', { method: 'otp' }] }), now), false);
  assert.equal(signedInRecently('not-a-token', now), false);
  assert.equal(signedInRecently('a.%%%.b', now), false);
});

test('a sign-in with a password that just changed does not delete the account', () => {
  // A stolen session that an emailed code opened can set a new password; signing in with it is no proof yet.
  const fresh = token({ amr: [{ method: 'password', timestamp: now - 5 }] });
  assert.equal(signInProof(fresh, { passwordChangedAt: now - 60 }, now), 'password_changed');
  // Waiting out the ten minutes and signing in again doesn't help.
  assert.equal(signInProof(fresh, { passwordChangedAt: now - 3600 }, now), 'password_changed');
  assert.equal(signInProof(fresh, { passwordChangedAt: now - PASSWORD_SETTLE_SECONDS + 1 }, now), 'password_changed');
  assert.equal(signInProof(fresh, { passwordChangedAt: now - PASSWORD_SETTLE_SECONDS }, now), 'recent');
  // A change the server's clock puts ahead of this one is still a recent change.
  assert.equal(signInProof(fresh, { passwordChangedAt: now + 30 }, now), 'password_changed');
  // An old password sign-in is not a recent one, whatever the password did.
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 3600 }] }), { passwordChangedAt: now - 60 }, now), 'none');
  // A code from the mailbox still counts: resetting a forgotten password, then Delete account and start over.
  const reset = token({ amr: [{ method: 'otp', timestamp: now - 5 }] });
  assert.equal(signInProof(reset, { passwordChangedAt: now - 60 }, now), 'recent');
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 5 }, { method: 'otp', timestamp: now - 5 }] }),
    { passwordChangedAt: now - 60 }, now), 'recent');
});

test('a sign-in by a code from the mailbox counts, whatever Auth calls it and whatever the password did', () => {
  for (const method of ['otp', 'magiclink', 'recovery', 'email/signup']) {
    assert.equal(signInProof(token({ amr: [{ method, timestamp: now - 5 }] }), { passwordChangedAt: now - 10 }, now), 'recent', method);
  }
  for (const method of ['oauth', 'sso', undefined]) {
    assert.equal(signInProof(token({ amr: [{ method, timestamp: now - 5 }] }), { passwordChangedAt: now - 10 }, now), 'none', String(method));
  }
});

test('the recorded time is read as seconds, and an unreadable one is not taken for none', () => {
  assert.deepEqual(accountProofs(null), none);
  assert.deepEqual(accountProofs({ password_changed_at: null }), none);
  assert.deepEqual(accountProofs({ password_changed_at: '2026-12-07T10:00:01.5+00:00' }),
    { passwordChangedAt: Date.UTC(2026, 11, 7, 10, 0, 1, 500) / 1000 });
  assert.equal(accountProofs({ password_changed_at: 'yesterday' }), null);
});

// The service-role client as the function uses it: the lists each account owns, auth deletion, and bucket files.
function fakeAdmin({ lists = {}, files = [], failing = {}, onDeleteUser = null }) {
  const owned = new Map(Object.entries(lists).flatMap(([owner, ids]) => ids.map(id => [id, owner])));
  const admin = {
    files: new Set(files),
    removals: [],
    events: [],
    from(table) {
      assert.equal(table, 'noticas_shared_lists');
      return {
        select: columns => {
          assert.equal(columns, 'id');
          return {
            eq: async (column, owner) => {
              assert.equal(column, 'owner_id');
              if (failing.lists) return { data: null, error: failing.lists };
              return { data: [...owned].filter(([, o]) => o === owner).map(([id]) => ({ id })), error: null };
            },
            in: async (column, values) => {
              assert.equal(column, 'id');
              if (failing.surviving) return { data: null, error: failing.surviving };
              return { data: values.filter(id => owned.has(id)).map(id => ({ id })), error: null };
            },
          };
        },
      };
    },
    auth: {
      admin: {
        async deleteUser(id, shouldSoftDelete) {
          assert.equal(shouldSoftDelete, false);
          admin.events.push(['deleteUser', id]);
          if (onDeleteUser) onDeleteUser(owned);
          if (failing.deleteUser) return { error: failing.deleteUser };
          for (const [listId, owner] of [...owned]) {
            if (owner === id) owned.delete(listId);
          }
          return { error: null };
        },
      },
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'noticas-images');
      return {
        async list(folder, { limit }) {
          if (failing.list === folder) return { data: null, error: { message: 'Listing failed' } };
          const names = [...admin.files].filter(path => path.startsWith(`${folder}/`)).map(path => ({ name: path.slice(folder.length + 1) }));
          return { data: names.slice(0, limit), error: null };
        },
        async remove(paths) {
          if (paths.some(path => path.startsWith(`${failing.remove}/`))) return { error: { message: 'Removing failed' } };
          admin.events.push(['remove', paths[0].split('/')[0]]);
          admin.removals.push(paths);
          for (const path of paths) admin.files.delete(path);
          return { error: null };
        },
      };
    } },
  };
  return admin;
}

test('account deletion deletes the user first, then empties only confirmed-orphaned folders', async () => {
  const ownerFiles = Array.from({ length: 1001 }, (_, i) => `owner/${i}`);
  const admin = fakeAdmin({
    lists: { owner: ['list-a', 'list-b'], other: ['list-c'] },
    files: [...ownerFiles, 'list-a/1', 'list-b/1', 'list-b/2', 'list-b/3', 'list-c/1', 'other/1', 'list-joined/1'],
  });
  const result = await deleteAccountAndImages(admin, 'owner');
  assert.equal(result.deleted, true);
  assert.deepEqual(admin.events[0], ['deleteUser', 'owner'], 'deleteUser must run before any storage removal');
  // A list the account is only a member of belongs to its owner, and stays.
  assert.deepEqual([...admin.files].sort(), ['list-c/1', 'list-joined/1', 'other/1']);
  assert.ok(admin.removals.length > 3, 'a folder with more files than one listing returns is emptied in turns');

  const none = fakeAdmin({ files: ['owner/1', 'other/1'] });
  assert.equal((await deleteAccountAndImages(none, 'owner')).deleted, true);
  assert.deepEqual([...none.files], ['other/1']);
});

test('a failed account deletion never wipes any image folders', async t => {
  t.mock.method(console, 'error', () => {});
  const admin = fakeAdmin({
    lists: { owner: ['list-a'] },
    files: ['owner/1', 'list-a/1'],
    failing: { deleteUser: { code: 'internal_error', status: 500 } },
  });
  const result = await deleteAccountAndImages(admin, 'owner');
  assert.equal(result.deleted, false);
  assert.deepEqual([...admin.files].sort(), ['list-a/1', 'owner/1'], 'no image file is removed when deleteUser fails');
  assert.deepEqual(admin.removals, []);
});

test('a shared list concurrently handed over to another owner keeps its images during account deletion', async () => {
  const admin = fakeAdmin({
    lists: { owner: ['list-deleted', 'list-handed-over'] },
    files: ['owner/1', 'list-deleted/1', 'list-handed-over/1'],
    // Simulate a collaborator accepting handover right before deleteUser runs.
    onDeleteUser: owned => { owned.set('list-handed-over', 'new-owner'); },
  });
  const result = await deleteAccountAndImages(admin, 'owner');
  assert.equal(result.deleted, true);
  assert.deepEqual([...admin.files].sort(), ['list-handed-over/1'], 'handed-over list images must never be wiped');
});

test('account deletion handles listing/removal failures safely without destroying unconfirmed folders', async t => {
  t.mock.method(console, 'error', () => {});
  const files = ['owner/1', 'list-a/1', 'list-b/1'];
  const lists = { owner: ['list-a', 'list-b'] };

  // Listing owned lists fails before deleteUser: aborts without touching auth or storage.
  const listFail = fakeAdmin({ lists, files, failing: { lists: { code: '57014', message: 'Timed out' } } });
  assert.equal(await ownedListFolders(listFail, 'owner'), null);
  assert.equal((await deleteAccountAndImages(listFail, 'owner')).deleted, false);
  assert.deepEqual([...listFail.files].sort(), ['list-a/1', 'list-b/1', 'owner/1']);

  // Surviving-list check fails after deleteUser: candidate list folders stay untouched (left to clear-orphan-images), owner folder emptied.
  const checkFail = fakeAdmin({ lists, files, failing: { surviving: { code: '57014', message: 'Timed out' } } });
  assert.equal((await deleteAccountAndImages(checkFail, 'owner')).deleted, true);
  assert.deepEqual([...checkFail.files].sort(), ['list-a/1', 'list-b/1']);

  // Single folder removal error after deleteUser still cleans remaining orphaned folders and returns deleted: true.
  const removeFail = fakeAdmin({ lists, files, failing: { remove: 'list-a' } });
  assert.equal((await deleteAccountAndImages(removeFail, 'owner')).deleted, true);
  assert.deepEqual([...removeFail.files].sort(), ['list-a/1']);
  assert.equal(await removeAccountImages(fakeAdmin({ lists: {}, files: ['owner/1'], failing: { list: 'owner' } }), 'owner', []), false);
});
