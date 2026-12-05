import test from 'node:test';
import assert from 'node:assert/strict';
import { clearOrphanImages, FOLDERS_PER_RUN } from '../../../supabase/functions/clear-orphan-images/orphan-images.ts';

// The service-role client as the function uses it: the folders the database names, and the bucket's files by path.
function fakeAdmin({ orphans = [], files = [], failing = {} }) {
  const admin = {
    files: new Set(files),
    asked: [],
    rpc: async (name, args) => {
      admin.asked.push([name, args]);
      if (failing.folders) return { data: null, error: { message: 'Timed out' } };
      return { data: orphans.map(folder => ({ folder })), error: null };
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
          for (const path of paths) admin.files.delete(path);
          return { error: null };
        },
      };
    } },
  };
  return admin;
}

test('the daily run empties the image folders the database says belong to nobody, and no others', async () => {
  const admin = fakeAdmin({
    orphans: ['gone-list', 'gone-account'],
    files: ['gone-list/1', 'gone-list/2', 'gone-list/3', 'gone-account/1', 'account/1', 'list/1'],
  });
  assert.deepEqual(await clearOrphanImages(admin), { folders: 2, failed: 0 });
  assert.deepEqual([...admin.files].sort(), ['account/1', 'list/1']);
  assert.deepEqual(admin.asked, [['noticas_orphan_image_folders', { p_limit: FOLDERS_PER_RUN }]]);

  assert.deepEqual(await clearOrphanImages(fakeAdmin({ files: ['account/1'] })), { folders: 0, failed: 0 });
});

test('a folder that could not be emptied is counted and the others still go', async t => {
  t.mock.method(console, 'error', () => {});
  const admin = fakeAdmin({ orphans: ['stuck', 'gone-list'], files: ['stuck/1', 'gone-list/1'], failing: { list: 'stuck' } });
  assert.deepEqual(await clearOrphanImages(admin), { folders: 1, failed: 1 });
  assert.deepEqual([...admin.files], ['stuck/1']);

  await assert.rejects(clearOrphanImages(fakeAdmin({ files: ['gone-list/1'], failing: { folders: true } })), /Listing the orphan image folders failed/);
});
