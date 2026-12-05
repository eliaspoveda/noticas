import test from 'node:test';
import assert from 'node:assert/strict';
import { removeAccountImages } from '../../../supabase/functions/delete-account/account-images.ts';
import { RECENT_SIGN_IN_SECONDS, signedInRecently } from '../../../supabase/functions/delete-account/recent-sign-in.ts';

const now = 1_800_000_000;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = claims => `${encode({ alg: 'ES256' })}.${encode({ sub: 'user', ...claims })}.signature`;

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
  assert.equal(signedInRecently('not-a-token', now), false);
  assert.equal(signedInRecently('a.%%%.b', now), false);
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
