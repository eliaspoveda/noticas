import test from 'node:test';
import assert from 'node:assert/strict';
import { removeAccountImages } from '../../../supabase/functions/delete-account/account-images.ts';
import {
  accountProofs, PASSWORD_SETTLE_SECONDS, RECENT_SIGN_IN_SECONDS, SIGN_IN_TOKEN_SECONDS, signInProof,
} from '../../../supabase/functions/delete-account/recent-sign-in.ts';

const now = 1_800_000_000;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = claims => `${encode({ alg: 'ES256' })}.${encode({ sub: 'user', ...claims })}.signature`;

const none = { passwordChangedAt: null, signInTokenAt: null };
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
  // A stolen session can be turned into one that sets a new password; signing in with it is no proof yet.
  const fresh = token({ amr: [{ method: 'password', timestamp: now - 5 }] });
  assert.equal(signInProof(fresh, { passwordChangedAt: now - 60, signInTokenAt: null }, now), 'password_changed');
  // Waiting out the ten minutes and signing in again doesn't help.
  assert.equal(signInProof(fresh, { passwordChangedAt: now - 3600, signInTokenAt: null }, now), 'password_changed');
  assert.equal(signInProof(fresh, { passwordChangedAt: now - PASSWORD_SETTLE_SECONDS + 1, signInTokenAt: null }, now), 'password_changed');
  assert.equal(signInProof(fresh, { passwordChangedAt: now - PASSWORD_SETTLE_SECONDS, signInTokenAt: null }, now), 'recent');
  // A change the server's clock puts ahead of this one is still a recent change.
  assert.equal(signInProof(fresh, { passwordChangedAt: now + 30, signInTokenAt: null }, now), 'password_changed');
  // An old password sign-in is not a recent one, whatever the password did.
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 3600 }] }), { passwordChangedAt: now - 60, signInTokenAt: null }, now), 'none');
  // A code from the mailbox still counts: resetting a forgotten password, then Delete account and start over.
  const reset = token({ amr: [{ method: 'otp', timestamp: now - 5 }] });
  assert.equal(signInProof(reset, { passwordChangedAt: now - 60, signInTokenAt: null }, now), 'recent');
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 5 }, { method: 'otp', timestamp: now - 5 }] }),
    { passwordChangedAt: now - 60, signInTokenAt: null }, now), 'recent');
});

test('a sign-in that a QR sign-in token could have made does not delete the account', () => {
  // Any session can ask for a sign-in token, and the session it opens looks like a sign-in by an emailed code.
  const byCode = at => token({ amr: [{ method: 'otp', timestamp: at }] });
  const proofs = signInTokenAt => ({ passwordChangedAt: null, signInTokenAt });
  assert.equal(signInProof(byCode(now - 5), proofs(now - 20), now), 'none');
  assert.equal(signInProof(byCode(now - 5), proofs(now - 5 - SIGN_IN_TOKEN_SECONDS), now), 'none');
  assert.equal(signInProof(byCode(now - 5), proofs(now - 6 - SIGN_IN_TOKEN_SECONDS), now), 'recent');
  // Only the latest token's time is kept, so a token asked for after the sign-in must not clear an earlier one.
  assert.equal(signInProof(byCode(now - 300), proofs(now - 1), now), 'none');
  assert.equal(signInProof(byCode(now - 300), proofs(now + 30), now), 'none');
  // Whatever Auth calls the method, only a password is treated as a password.
  for (const method of ['magiclink', 'recovery', 'email/signup', 'token_refresh', undefined, 7]) {
    assert.equal(signInProof(token({ amr: [{ method, timestamp: now - 5 }] }), proofs(now - 20), now), 'none', String(method));
  }
  // A password sign-in is not what a token makes.
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 5 }] }), proofs(now - 20), now), 'recent');
  // Both routes together: a token's session set a password, and someone signed in with it.
  assert.equal(signInProof(token({ amr: [{ method: 'password', timestamp: now - 5 }] }), { passwordChangedAt: now - 10, signInTokenAt: now - 20 }, now), 'password_changed');
});

test('the recorded times are read as seconds, and an unreadable one is not taken for none', () => {
  assert.deepEqual(accountProofs(null), none);
  assert.deepEqual(accountProofs({ password_changed_at: null, sign_in_token_at: null }), none);
  assert.deepEqual(accountProofs({ password_changed_at: '2026-12-07T10:00:00+00:00', sign_in_token_at: '2026-12-07T10:00:01.5+00:00' }),
    { passwordChangedAt: Date.UTC(2026, 11, 7, 10) / 1000, signInTokenAt: Date.UTC(2026, 11, 7, 10, 0, 1, 500) / 1000 });
  assert.equal(accountProofs({ password_changed_at: 'yesterday', sign_in_token_at: null }), null);
});

// The service-role client as the function uses it: the lists each account owns, and the bucket's files by path.
function fakeAdmin({ lists = {}, files = [], failing = {} }) {
  const admin = {
    files: new Set(files),
    removals: [],
    from(table) {
      assert.equal(table, 'noticas_shared_lists');
      return { select: columns => ({ eq: async (column, owner) => {
        assert.deepEqual([columns, column], ['id', 'owner_id']);
        if (failing.lists) return { data: null, error: failing.lists };
        return { data: (lists[owner] ?? []).map(id => ({ id })), error: null };
      } }) };
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'noticas-images');
      return {
        async list(folder, { limit }) {
          if (failing.list === folder) return { data: null, error: { message: 'Listing failed' } };
          const names = [...admin.files].filter(path => path.startsWith(`${folder}/`)).map(path => ({ name: path.slice(folder.length + 1) }));
          return { data: names.slice(0, Math.min(limit, 2)), error: null };
        },
        async remove(paths) {
          if (paths.some(path => path.startsWith(`${failing.remove}/`))) return { error: { message: 'Removing failed' } };
          admin.removals.push(paths);
          for (const path of paths) admin.files.delete(path);
          return { error: null };
        },
      };
    } },
  };
  return admin;
}

test('account deletion empties the account’s image folder and the folder of each shared list it owns', async () => {
  const admin = fakeAdmin({
    lists: { owner: ['list-a', 'list-b'], other: ['list-c'] },
    files: ['owner/1', 'owner/2', 'owner/3', 'list-a/1', 'list-b/1', 'list-b/2', 'list-b/3', 'list-c/1', 'other/1', 'list-joined/1'],
  });
  assert.equal(await removeAccountImages(admin, 'owner'), true);
  // A list the account is only a member of belongs to its owner, and stays.
  assert.deepEqual([...admin.files].sort(), ['list-c/1', 'list-joined/1', 'other/1']);
  assert.ok(admin.removals.length > 3, 'a folder with more files than one listing returns is emptied in turns');

  const none = fakeAdmin({ files: ['owner/1', 'other/1'] });
  assert.equal(await removeAccountImages(none, 'owner'), true);
  assert.deepEqual([...none.files], ['other/1']);
});

test('account deletion stops when image files could not be listed or removed', async t => {
  t.mock.method(console, 'error', () => {});
  const files = ['owner/1', 'list-a/1'];
  const lists = { owner: ['list-a'] };
  assert.equal(await removeAccountImages(fakeAdmin({ lists, files, failing: { lists: { code: '57014', message: 'Timed out' } } }), 'owner'), false);
  assert.equal(await removeAccountImages(fakeAdmin({ lists, files, failing: { list: 'list-a' } }), 'owner'), false);
  assert.equal(await removeAccountImages(fakeAdmin({ lists, files, failing: { list: 'owner' } }), 'owner'), false);
  assert.equal(await removeAccountImages(fakeAdmin({ lists, files, failing: { remove: 'list-a' } }), 'owner'), false);

  // A database that has no shared lists table yet has no list folders: the account's own folder still goes.
  for (const code of ['42P01', 'PGRST205']) {
    const before = fakeAdmin({ files, failing: { lists: { code, message: 'No such table' } } });
    assert.equal(await removeAccountImages(before, 'owner'), true);
    assert.deepEqual([...before.files], ['list-a/1']);
  }
});
