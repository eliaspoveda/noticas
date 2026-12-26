import test from 'node:test';
import assert from 'node:assert/strict';
import { clearOrphanImages, FOLDERS_PER_RUN } from '../../../supabase/functions/clear-orphan-images/orphan-images.ts';
import { emptyImageFolder, emptyImageFolders, FOLDER_CONCURRENCY, LIST_PAGE_SIZE } from '../../../supabase/functions/_shared/image-folders.ts';

// The service-role client as the function uses it: the folders the database names, and the bucket's files by path.
function fakeAdmin({ orphans = [], files = [], failing = {} }) {
  const admin = {
    files: new Set(files),
    asked: [],
    lists: 0,
    removes: 0,
    rpc: async (name, args) => {
      admin.asked.push([name, args]);
      if (failing.folders) return { data: null, error: { message: 'Timed out' } };
      return { data: orphans.map(folder => ({ folder })), error: null };
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'noticas-images');
      return {
        async list(folder, { limit }) {
          admin.lists++;
          if (failing.list === folder) return { data: null, error: { message: 'Listing failed' } };
          if (failing.throwList === folder) throw new Error('Connection dropped');
          const names = [...admin.files].filter(path => path.startsWith(`${folder}/`)).map(path => ({ name: path.slice(folder.length + 1) }));
          return { data: names.slice(0, limit), error: null };
        },
        async remove(paths) {
          admin.removes++;
          if (failing.remove && paths.some(path => path.startsWith(`${failing.remove}/`))) return { error: { message: 'Removing failed' } };
          if (failing.throwRemove && paths.some(path => path.startsWith(`${failing.throwRemove}/`))) throw new Error('Remove dropped');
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

test('emptyImageFolder skips the trailing list when a page has fewer than LIST_PAGE_SIZE files', async () => {
  const nonEmpty = fakeAdmin({ files: ['f/1', 'f/2', 'f/3'] });
  assert.equal(await emptyImageFolder(nonEmpty.storage.from('noticas-images'), 'f'), true);
  assert.equal(nonEmpty.lists, 1);
  assert.equal(nonEmpty.removes, 1);
  assert.equal(nonEmpty.files.size, 0);

  const empty = fakeAdmin({ files: [] });
  assert.equal(await emptyImageFolder(empty.storage.from('noticas-images'), 'empty'), true);
  assert.equal(empty.lists, 1);
  assert.equal(empty.removes, 0);
});

test('emptyImageFolder paginates when a folder has more than LIST_PAGE_SIZE files', async () => {
  const total = LIST_PAGE_SIZE + 5;
  const files = Array.from({ length: total }, (_, i) => `big/${i}`);
  const admin = fakeAdmin({ files });
  assert.equal(await emptyImageFolder(admin.storage.from('noticas-images'), 'big'), true);
  assert.equal(admin.files.size, 0);
  assert.equal(admin.lists, 2);
  assert.equal(admin.removes, 2);
});

test('emptyImageFolders empties folders in parallel with bounded concurrency', async () => {
  const folders = Array.from({ length: 40 }, (_, i) => `f-${i}`);
  let inFlight = 0;
  let maxInFlight = 0;
  const seen = new Set();
  const bucket = {
    async list(folder) {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight--;
      return { data: [{ name: `${folder}-file` }], error: null };
    },
    async remove(paths) {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(resolve => setTimeout(resolve, 10));
      inFlight--;
      for (const path of paths) seen.add(path);
      return { error: null };
    },
  };

  assert.deepEqual(await emptyImageFolders(bucket, folders), { folders: 40, failed: 0 });
  assert.equal(seen.size, 40);
  assert.ok(maxInFlight > 1, `expected parallel execution, got maxInFlight=${maxInFlight}`);
  assert.ok(maxInFlight <= FOLDER_CONCURRENCY, `expected maxInFlight <= ${FOLDER_CONCURRENCY}, got ${maxInFlight}`);
  assert.deepEqual(await emptyImageFolders(bucket, []), { folders: 0, failed: 0 });
});

test('emptyImageFolders propagates a dropped request and stops starting new folders', async t => {
  t.mock.method(console, 'error', () => {});
  const folders = Array.from({ length: 30 }, (_, i) => `f-${i}`);
  const started = [];
  const bucket = {
    async list(folder) {
      started.push(folder);
      await new Promise(resolve => setTimeout(resolve, 5));
      if (folder === 'f-0') throw new Error('Connection dropped');
      return { data: [{ name: 'a' }], error: null };
    },
    async remove() {
      return { error: null };
    },
  };

  await assert.rejects(emptyImageFolders(bucket, folders, 3), /Connection dropped/);
  assert.ok(started.length < folders.length, `expected worker pool to stop early, started ${started.length} of ${folders.length}`);
});

test('clearOrphanImages records remove errors as failed folders while emptying the rest', async t => {
  t.mock.method(console, 'error', () => {});
  const admin = fakeAdmin({
    orphans: ['ok-1', 'bad', 'ok-2'],
    files: ['ok-1/a', 'bad/a', 'ok-2/a'],
    failing: { remove: 'bad' },
  });
  assert.deepEqual(await clearOrphanImages(admin), { folders: 2, failed: 1 });
  assert.deepEqual([...admin.files], ['bad/a']);
});
