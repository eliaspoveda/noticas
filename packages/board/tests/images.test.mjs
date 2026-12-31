// Images in notes and tasks: what the workspace keeps of them, how they survive deleting, restoring and merging, how
// older versions are asked to update, and how the files are encrypted and cleared away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import {
  transition, validateState, itemName, normalizeWorkspace, parseBackup, serializeBackup, NewerWorkspaceError,
  newImage, encryptImage, decryptImage, workspaceImages, sortImageFiles, UNREFERENCED_IMAGE_MS, MAX_IMAGES_PER_ITEM, createSync, WORKSPACE_VERSION,
  createImageFiles, ImageQuotaError, MAX_IMAGE_FILES,
} from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const T = 1_800_000_000_000;
let clock = 0;
const act = (state, action) => transition(state, { now: T + 1000 * clock++, ...action });
const list = (state, id) => state.categories.flatMap(category => category.lists).find(item => item.id === id);
const item = (state, listId, id) => list(state, listId).tasks.find(task => task.id === id);
// Ideas holds a note among its tasks.
const withNotes = () => act(exampleWorkspace(), { type: 'task.kind', listId: 'ideas', taskId: 'sketch', kind: 'note' });
const image = () => newImage(1600, 900);

test('a task and a note keep references to their images, and a note can be only an image', () => {
  const [a, b, c] = [image(), image(), image()];
  let state = act(withNotes(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [a, b] });
  assert.deepEqual(item(state, 'today', 'draft').images, [a, b]);
  state = act(state, { type: 'task.add', listId: 'ideas', id: 'voucher', kind: 'note', images: [c] });
  const note = item(state, 'ideas', 'voucher');
  assert.deepEqual(note.images, [c]);
  assert.equal(note.title + note.details, '');
  assert.equal(itemName(note), 'Image');
  assert.ok(validateState(state));
  // Editing the words keeps the images, and a note with images may lose all its words.
  state = act(state, { type: 'task.edit', listId: 'today', taskId: 'draft', title: 'Brief', details: '' });
  assert.deepEqual(item(state, 'today', 'draft').images, [a, b]);
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'voucher', title: 'Voucher', details: '' });
  state = act(state, { type: 'task.edit', listId: 'ideas', taskId: 'voucher', title: '', details: '' });
  assert.deepEqual(item(state, 'ideas', 'voucher').images, [c]);
  // Removing one image keeps the rest; removing the last drops the field.
  state = act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images: [b] });
  assert.deepEqual(item(state, 'today', 'draft').images, [b]);
  state = act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images: [] });
  assert.ok(!('images' in item(state, 'today', 'draft')));
  // A note that is only its last image is deleted, not emptied.
  assert.throws(() => act(state, { type: 'task.images', listId: 'ideas', taskId: 'voucher', images: [] }));
  // A new task with an image and no title is named Image; one with neither is refused.
  state = act(state, { type: 'task.add', listId: 'today', id: 'photo', title: '', images: [a] });
  assert.equal(item(state, 'today', 'photo').title, 'Image');
  assert.throws(() => act(state, { type: 'task.add', listId: 'today', title: '' }));
});

test('images that are not references, or too many of them, are refused', () => {
  const state = withNotes();
  for (const images of [[{ id: 'x', key: 'y', width: 1, height: 1 }], [{ ...image(), width: 0 }], 'photo.jpg',
    Array.from({ length: MAX_IMAGES_PER_ITEM + 1 }, image)]) {
    assert.throws(() => act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images }));
  }
  const broken = structuredClone(state);
  item(broken, 'today', 'draft').images = [{ id: 'x' }];
  assert.ok(!validateState(broken));
  // Anything else on a reference is left out of what is saved.
  const saved = act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images: [{ ...image(), url: 'blob:x' }] });
  assert.deepEqual(Object.keys(item(saved, 'today', 'draft').images[0]), ['id', 'key', 'width', 'height']);
});

test('a workspace is version 2 only while it holds an image, so only then is an older Noticas asked to update', () => {
  const a = image();
  let state = act(exampleWorkspace(), { type: 'list.rename', listId: 'ideas', name: 'Ideas' });
  assert.equal(state.version, 1);
  state = act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images: [a] });
  assert.equal(state.version, 2);
  assert.equal(parseBackup(serializeBackup(state)).version, 2);
  // In the trash the image is still held, so the version stays; restored and removed, it drops back.
  state = act(state, { type: 'task.delete', listId: 'today', taskId: 'draft' });
  assert.equal(state.version, 2);
  state = act(state, { type: 'undo' });
  assert.deepEqual(item(state, 'today', 'draft').images, [a]);
  state = act(state, { type: 'task.images', listId: 'today', taskId: 'draft', images: [] });
  assert.equal(state.version, 1);
  // What the version before images does with a version 2 workspace: it reads its own highest version as 1.
  assert.throws(() => normalizeWorkspace({ ...state, version: WORKSPACE_VERSION + 1 }), NewerWorkspaceError);
});

test('every image the workspace refers to is found, in lists and in deleted tasks, lists and categories', () => {
  const [a, b, c, d] = [image(), image(), image(), image()];
  let state = act(withNotes(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [a] });
  state = act(state, { type: 'task.images', listId: 'today', taskId: 'review', images: [b] });
  state = act(state, { type: 'task.add', listId: 'ideas', id: 'voucher', kind: 'note', images: [c] });
  state = act(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 'bill', title: 'Bill', images: [d] });
  const all = [a, b, c, d].map(ref => ref.id).sort();
  assert.deepEqual([...workspaceImages(state).keys()].sort(), all);
  state = act(state, { type: 'task.delete', listId: 'today', taskId: 'draft' });
  state = act(state, { type: 'list.delete', listId: 'ideas' });
  state = act(state, { type: 'category.delete', categoryId: 'personal' });
  assert.deepEqual([...workspaceImages(state).keys()].sort(), all);
  // The same holds for a backup, which names lists as it always has.
  assert.deepEqual([...workspaceImages(JSON.parse(serializeBackup(state)).workspace).keys()].sort(), all);
  assert.deepEqual(workspaceImages(state).get(a.id), a);
});

test('images merge like any other field: one device adds an image while the other edits the text', () => {
  const a = image();
  const base = exampleWorkspace();
  const device = act(base, { type: 'task.images', listId: 'today', taskId: 'draft', images: [a] });
  const cloud = act(base, { type: 'task.edit', listId: 'today', taskId: 'draft', title: 'Draft the brief', details: 'Outline first' });
  const { workspace } = mergeWorkspace(base, device, cloud, new Map(), T);
  assert.deepEqual(item(workspace, 'today', 'draft').images, [a]);
  assert.equal(item(workspace, 'today', 'draft').details, 'Outline first');
  assert.equal(workspace.version, 2);
  // Both changing one item's images is a choice to make, described by how many each side has.
  const other = act(base, { type: 'task.images', listId: 'today', taskId: 'draft', images: [image(), image()] });
  const { issues } = mergeWorkspace(base, device, other, new Map(), T);
  assert.deepEqual(issues.map(issue => [issue.field, issue.device, issue.cloud]), [['Images', '1 image', '2 images']]);
});

test('a note moved to another list, turned into a task, or a repeating task done again keeps its images', () => {
  const a = image();
  let state = act(withNotes(), { type: 'task.add', listId: 'ideas', id: 'voucher', kind: 'note', images: [a] });
  state = act(state, { type: 'task.move', listId: 'ideas', taskId: 'voucher', toListId: 'today', index: 0 });
  assert.equal(item(state, 'today', 'voucher').kind, 'note');
  assert.deepEqual(item(state, 'today', 'voucher').images, [a]);
  state = act(state, { type: 'task.kind', listId: 'today', taskId: 'voucher', kind: 'task' });
  assert.deepEqual(item(state, 'today', 'voucher'), { id: 'voucher', title: 'Image', details: '', done: false, images: [a] });
  state = act(state, { type: 'task.reminder', listId: 'today', taskId: 'voucher', reminder: { date: '2027-01-15', repeat: { every: 1, unit: 'week' } } });
  state = act(state, { type: 'task.toggle', listId: 'today', taskId: 'voucher', nextId: 'next' });
  assert.deepEqual(item(state, 'today', 'next').images, [a]);
  assert.ok(validateState(state));
});

test('the command line says how many images an item has in a list, and lists them for an item shown on its own', t => {
  const a = image(), b = image();
  const state = act(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [a, b] });
  const folder = mkdtempSync(join(tmpdir(), 'noticas-img-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const owner = '223db623-5da8-4fa6-ad77-7e98cbc98e07';
  const url = 'http://127.0.0.1:1';
  writeFileSync(join(folder, 'account.json'), JSON.stringify({ id: owner, email: 'img@noticas.test', secrets: 'file', supabaseUrl: url }), { mode: 0o600 });
  writeFileSync(join(folder, 'secrets.json'), JSON.stringify({
    'workspace-key': Buffer.alloc(32, 7).toString('base64url'),
    session: JSON.stringify({ access_token: 'tok', user: { id: owner, email: 'img@noticas.test' } }),
  }), { mode: 0o600 });
  mkdirSync(join(folder, 'workspace'), { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, 'workspace', `noticas.account.${owner}.sync.v1`), JSON.stringify({
    workspace: state, revision: 'rev-1', generation: 1, pending: null, sent: null,
  }), { mode: 0o600 });
  const bin = fileURLToPath(new URL('../../../target/release/noticas', import.meta.url));
  const env = { ...process.env, NOTICAS_HOME: folder, NOTICAS_SECRETS: 'file', NOTICAS_SUPABASE_URL: url, NOTICAS_PUBLISHABLE_KEY: 'test-key' };
  const shownList = JSON.parse(execFileSync(bin, ['show', 'today'], { env, encoding: 'utf8' }));
  // Among the items of its list it says how many it has.
  assert.equal(shownList.tasks.find(task => task.id === 'draft').images, 2);
  // On its own it lists them by the start of their IDs, with their sizes.
  const shownDraft = JSON.parse(execFileSync(bin, ['show', 'draft'], { env, encoding: 'utf8' }));
  assert.deepEqual(shownDraft.images, [a, b].map(each => ({ id: each.id.slice(0, 8), width: 1600, height: 900 })));
  const shownReview = JSON.parse(execFileSync(bin, ['show', 'review'], { env, encoding: 'utf8' }));
  assert.ok(!('images' in shownReview));
});

test('an image is encrypted with its own key and tied to its ID', async () => {
  const a = image(), b = image();
  const bytes = crypto.getRandomValues(new Uint8Array(4096));
  const file = await encryptImage(a, bytes);
  assert.equal(file.byteLength, bytes.byteLength + 28);
  assert.deepEqual(await decryptImage(a, file), bytes);
  // Another image's key does not open it, nor does its own key under another ID, nor a changed file.
  await assert.rejects(decryptImage(b, file));
  await assert.rejects(decryptImage({ ...a, id: b.id }, file));
  file[40] ^= 1;
  await assert.rejects(decryptImage(a, file));
  assert.notEqual(a.key, b.key);
});

test('a file nothing refers to is removed after a day, and a referenced one the server lacks is asked for again', () => {
  const [kept, fresh, old, lost] = [image(), image(), image(), image()];
  const referenced = new Map([[kept.id, kept], [lost.id, lost]]);
  const files = [
    { id: kept.id, uploaded: T - 10 * UNREFERENCED_IMAGE_MS },
    { id: fresh.id, uploaded: T - UNREFERENCED_IMAGE_MS + 1 },
    { id: old.id, uploaded: T - UNREFERENCED_IMAGE_MS },
  ];
  assert.deepEqual(sortImageFiles(files, referenced, T), { remove: [old.id], missing: [lost.id] });
});

test('a clock-ahead device does not prematurely delete freshly uploaded unreferenced images', async t => {
  const { forgetSessionTime, trustSessionToken } = await import('../../core/src/trusted-time.js');
  t.after(() => forgetSessionTime());
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const expSec = Math.floor((T + 3600 * 1000) / 1000);
  trustSessionToken(`${encode({ alg: 'HS256' })}.${encode({ exp: expSec })}.sig`);

  const [fresh, old] = [image(), image()];
  const files = [
    { id: fresh.id, uploaded: T },
    { id: old.id, uploaded: T - UNREFERENCED_IMAGE_MS },
  ];
  // Local device clock is 48 hours ahead of real server time T.
  const clockAhead = T + 2 * UNREFERENCED_IMAGE_MS;
  assert.deepEqual(sortImageFiles(files, new Map(), clockAhead), { remove: [old.id], missing: [] });
});

// A cloud with one workspace row that accepts every upload made over the revision it holds.
function cloud() {
  let row = null;
  const select = () => ({ eq: () => ({ maybeSingle: async () => ({ data: row && { revision: row.revision } }), eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) });
  const written = values => ({ select: () => ({ maybeSingle: async () => { row = { ...values }; return { data: { revision: row.revision } }; } }) });
  return { from: () => ({ select, insert: written, update: values => ({ eq: () => ({ eq: () => written(values) }) }) }) };
}

test('sync says when this device and the cloud hold the same workspace, and only then', async t => {
  const data = new Map();
  const storage = { getItem: name => data.get(name) ?? null, setItem: (name, value) => data.set(name, value) };
  let online = true;
  const settled = [];
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const sync = createSync({
    storage, owner: 'test-owner', client: cloud(), readKey: async () => key, canApply: () => true, applyWorkspace() {}, changed() {},
    online: () => online, settled: workspace => settled.push(workspace),
  });
  t.after(() => sync.stop());
  const until = async done => { for (let i = 0; i < 400 && !done(); i++) await delay(5); };
  await sync.start();
  await until(() => settled.length > 0);
  assert.equal(sync.status.mode, 'synced');
  assert.deepEqual(settled.at(-1), sync.workspace);
  // A change made without a connection waits here: the cloud doesn't hold it, so nothing is settled.
  online = false;
  const before = settled.length;
  const a = image();
  const first = sync.workspace.categories[0].lists[0];
  const next = transition(sync.workspace, { type: 'task.add', categoryId: sync.workspace.categories[0].id, listId: first.id, id: 'photo', title: 'Receipt', images: [a] });
  assert.ok(sync.saveWorkspace(next));
  await delay(900);
  assert.equal(settled.length, before);
  // Back online it uploads, and the settled workspace is the one with the image.
  online = true;
  sync.wake();
  await until(() => settled.length > before);
  assert.ok(workspaceImages(settled.at(-1)).has(a.id));
});

test('a new task or note goes first unless it names the one it goes before or asks for the end', () => {
  let state = exampleWorkspace();
  const ids = () => state.categories.find(category => category.id === 'personal').lists.find(list => list.id === 'home').tasks.map(task => task.id);
  const before = ids();
  const add = (id, position = {}) => { state = act(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id, title: id, ...position }); };
  add('first');
  assert.deepEqual(ids(), ['first', ...before]);
  add('last', { last: true });
  assert.deepEqual(ids(), ['first', ...before, 'last']);
  add('middle', { before: 'last' });
  assert.deepEqual(ids(), ['first', ...before, 'middle', 'last']);
  add('unknown', { before: 'no-such-task' });
  assert.equal(ids()[0], 'unknown');
});

test('Settings shows image storage in megabytes, and the usage a device learns is kept for next time', async () => {
  const { phrases } = await import('../src/text.js');
  const { createImageLibrary } = await import('../src/image-library.js');
  const { IMAGE_QUOTA_BYTES, IMAGE_NEARLY_FULL_BYTES } = await import('../src/core.js');
  const MB = 1024 * 1024;
  assert.equal(phrases.imageUsage(0, IMAGE_QUOTA_BYTES), '0 MB of 100 MB');
  assert.equal(phrases.imageUsage(20_000, IMAGE_QUOTA_BYTES), '0.1 MB of 100 MB');
  assert.equal(phrases.imageUsage(3.46 * MB, IMAGE_QUOTA_BYTES), '3.5 MB of 100 MB');
  assert.equal(phrases.imageUsage(34.4 * MB, IMAGE_QUOTA_BYTES), '34 MB of 100 MB');

  const kept = new Map();
  const storage = /** @type {Storage} */ (/** @type {unknown} */ ({
    getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key),
  }));
  let used = 12 * MB, online = true;
  const files = /** @type {any} */ ({ usage: async () => used });
  const library = () => createImageLibrary({ owner: 'a', files, workspace: () => exampleWorkspace(), storage, online: () => online });
  assert.equal(library().lastUsage(), null);
  assert.equal(await library().usage(), 12 * MB);
  online = false;
  assert.equal(await library().usage(), null);
  assert.equal(library().lastUsage(), 12 * MB);
  assert.equal(createImageLibrary({ owner: 'a', workspace: () => exampleWorkspace(), storage }).synced, false);

  // Dropping below the mark lets a later climb past it be told again.
  kept.set('noticas.account.a.images-nearly-full', '1');
  online = true;
  used = IMAGE_NEARLY_FULL_BYTES + 1;
  await library().usage();
  assert.equal(kept.get('noticas.account.a.images-nearly-full'), '1');
  used = IMAGE_NEARLY_FULL_BYTES - 1;
  await library().usage();
  assert.equal(kept.has('noticas.account.a.images-nearly-full'), false);
});

test('an account keeps at most 2,000 image files however small, and a device says its storage is full', async () => {
  const { sharedListsServer } = await import('./shared-lists-server.mjs');
  const { readFile } = await import('node:fs/promises');
  const server = sharedListsServer();
  const ana = await server.account('ana@example.com');
  const files = createImageFiles({ client: ana.client, owner: ana.id });
  const tiny = new Uint8Array([1]);
  for (let i = 0; i < MAX_IMAGE_FILES - 1; i++) server.files.set(`${ana.id}/${crypto.randomUUID()}`, { bytes: tiny, created_at: new Date(T).toISOString() });
  await files.upload(crypto.randomUUID(), tiny);
  // Far below the bytes quota, the 2,001st file is refused for the number of files.
  await assert.rejects(files.upload(crypto.randomUUID(), tiny), error => error instanceof ImageQuotaError && !error.shared);
  assert.equal(server.files.size, MAX_IMAGE_FILES);
  assert.equal(server.limits.imageFiles, MAX_IMAGE_FILES);
  const migration = await readFile(new URL('../../../supabase/migrations/20261206230000_image_file_limit.sql', import.meta.url), 'utf8');
  assert.match(migration, new RegExp(`noticas_image_files_of\\(p_owner\\) < ${MAX_IMAGE_FILES} `));
  assert.match(migration, new RegExp(`noticas_image_files\\(\\) < ${MAX_IMAGE_FILES} `));
  assert.match(migration, new RegExp(`noticas_image_folder_files\\(l\\.id::text\\) <= ${MAX_IMAGE_FILES}\\n`));
});

test('a picture dragged onto a card in a list with another folder is copied there, though it is on no card between the two steps', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const kept = new Map();
  const storage = /** @type {Storage} */ (/** @type {unknown} */ ({
    getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key),
  }));
  const picture = image();
  const board = (own, shared) => ({
    categories: [{ id: 'c', name: 'Home', lists: [
      { id: 'own', name: 'Own', tasks: [{ id: 'a', title: 'a', details: 'kept', done: false, ...(own ? { images: [picture] } : {}) }] },
      { id: 'list', name: 'Shared', sharedId: 'shared-list', tasks: [{ id: 'b', title: 'b', details: '', done: false, ...(shared ? { images: [picture] } : {}) }] },
    ] }],
    trash: [],
  });
  const [before, between, after] = [board(true, false), board(false, false), board(false, true)];
  let current = before;
  const library = createImageLibrary({
    owner: 'a', files: /** @type {any} */ ({}), listFiles: () => /** @type {any} */ ({}), workspace: () => current, storage, online: () => false,
  });
  const copies = () => JSON.parse(kept.get('noticas.account.a.image-copies') ?? '[]');
  // The app takes the picture off its card, then puts it on the other: two changes.
  current = between;
  library.moved(before, between);
  current = after;
  library.moved(between, after);
  await delay(0);
  assert.deepEqual(copies().map(copy => [copy.id, copy.folder, copy.from]), [[picture.id, 'shared-list', '']]);
  // Undone, it goes back the same way, and a copy is owed to its own folder, which may have let go of it meanwhile.
  current = between;
  library.moved(after, between);
  current = before;
  library.moved(between, before);
  await delay(0);
  assert.ok(copies().some(copy => copy.id === picture.id && copy.folder === '' && copy.from === 'shared-list'));
});

test('the pictures of a recovery copy stay on the device and on the server while the copy does', async () => {
  const { createImageLibrary, recoveryImages } = await import('../src/image-library.js');
  const DAY = 24 * 60 * 60 * 1000;
  // Four pictures the discarded side of a choice held: one this device never showed, one it has, one it has and the
  // server lost, and one only a shared list's copy refers to. And one nothing refers to at all.
  const [unseen, shown, lost, shared, orphan] = [image(), image(), image(), image(), image()];
  const bytes = picture => Uint8Array.from({ length: 64 }, (_, index) => (index + picture.id.charCodeAt(0)) % 251);
  const holding = (...pictures) => {
    const workspace = exampleWorkspace();
    workspace.categories[0].lists[0].tasks[0].images = pictures;
    return serializeBackup(workspace);
  };
  let recoveries = [
    { id: 'r1', side: 'device', savedAt: T, backup: holding(unseen, shown, lost) },
    { id: 'r2', side: 'list', name: 'Shared', sharedId: 'shared-list', savedAt: T, backup: holding(shared) },
    { id: 'r3', side: 'cloud', savedAt: T, backup: 'not a backup' },
  ];
  assert.deepEqual([...recoveryImages(recoveries)].map(([id, { folders }]) => [id, folders]),
    [[unseen.id, ['']], [shown.id, ['']], [lost.id, ['']], [shared.id, ['shared-list']]]);

  // The device's own store of pictures, and the server's folders, in memory.
  const local = new Map();
  const store = /** @type {any} */ ({
    get: async id => local.get(id),
    put: async (id, buffer, pending) => { local.set(id, { bytes: buffer, pending, added: T + 3 * DAY }); },
    setPending: async (id, pending) => { local.get(id).pending = pending; },
    remove: async ids => { for (const id of ids) local.delete(id); },
    list: async () => [...local].map(([id, { pending, added }]) => ({ id, pending, added })),
  });
  const folder = () => {
    const kept = new Map();
    return /** @type {any} */ ({
      kept, usage: async () => 0,
      list: async () => [...kept].map(([id]) => ({ id, uploaded: T })),
      download: async id => kept.get(id) ?? null,
      remove: async ids => { for (const id of ids) kept.delete(id); },
    });
  };
  const own = folder(), listFolder = folder();
  for (const picture of [unseen, shown, orphan]) own.kept.set(picture.id, await encryptImage(picture, bytes(picture)));
  listFolder.kept.set(shared.id, await encryptImage(shared, bytes(shared)));
  for (const picture of [shown, lost, orphan]) local.set(picture.id, { bytes: bytes(picture).buffer, pending: false, added: T });

  const values = new Map();
  const storage = /** @type {Storage} */ (/** @type {unknown} */ ({
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key),
  }));
  const board = exampleWorkspace();
  const library = createImageLibrary({
    owner: 'a', files: own, listFiles: () => listFolder, workspace: () => board, storage, online: () => true, store,
    kept: () => recoveryImages(recoveries),
  });

  // Three days on, every file is old enough to go. Only the one nothing refers to does.
  await library.collect(board, { now: T + 3 * DAY });
  assert.deepEqual([...own.kept.keys()].sort(), [unseen.id, shown.id].sort());
  assert.deepEqual([...local.keys()].sort(), [unseen.id, shown.id, lost.id, shared.id].sort());
  // What this device never showed was fetched and opened, so the copy can be downloaded whole even after another
  // device, which knows nothing of the copy, has removed the files.
  assert.deepEqual(new Uint8Array(local.get(unseen.id).bytes), bytes(unseen));
  assert.deepEqual(new Uint8Array(local.get(shared.id).bytes), bytes(shared));
  // The file the server lost is not put back for a copy: another device would only remove it again.
  assert.equal(local.get(lost.id).pending, false);
  await library.collectList('shared-list', { tasks: [], trash: [] }, { now: T + 3 * DAY });
  assert.deepEqual([...listFolder.kept.keys()], [shared.id]);

  // With the copies removed, their pictures go like any others nothing refers to.
  recoveries = [];
  await library.collect(board, { force: true, now: T + 5 * DAY });
  assert.deepEqual([...own.kept.keys()], []);
  assert.deepEqual([...local.keys()], []);
  await library.collectList('shared-list', { tasks: [], trash: [] }, { force: true, now: T + 5 * DAY });
  assert.deepEqual([...listFolder.kept.keys()], []);
});

test('a recovery copy is downloaded with its pictures, and says which it could not get', async () => {
  const { createBackups } = await import('../src/backups.js');
  const { readBackupFile } = await import('../src/core.js');
  const [here, gone] = [image(), image()];
  const workspace = exampleWorkspace();
  workspace.categories[0].lists[0].tasks[0].images = [here, gone];
  const saved = [];
  const jpeg = Uint8Array.of(0xff, 0xd8, 1, 2, 3);
  const backups = createBackups(/** @type {any} */ ({
    exportToFiles: (file, name) => { saved.push({ file, name }); return true; }, storage: null,
    picture: async picture => picture.id === here.id ? jpeg : null,
  }));
  assert.equal(await backups.downloadCopy(serializeBackup(workspace), 'recovery'), 1);
  assert.match(saved[0].name, /-recovery\.zip$/);
  const read = await readBackupFile(saved[0].file);
  assert.deepEqual(read.workspace.categories[0].lists[0].tasks[0].images, [here, gone]);
  assert.deepEqual([...read.pictures.keys()], [here.id]);
  assert.deepEqual(await read.pictures.get(here.id)(), jpeg);

  // A copy without pictures, or one that can't be read, is still the text it always was.
  assert.equal(await backups.downloadCopy(serializeBackup(exampleWorkspace()), 'device'), 0);
  assert.equal(await backups.downloadCopy('not a backup', 'cloud'), 0);
  assert.deepEqual(saved.slice(1).map(({ file, name }) => [typeof file, /\.json$/.test(name)]), [['string', true], ['string', true]]);
});

test('the starter picture is told from other pictures by its key, whichever account it was made for, and its file matches its size', async () => {
  const { isStarterImage, starterImage, STARTER_IMAGE_FILE, STARTER_IMAGE_SIZE } = await import('../src/core.js');
  const mine = starterImage('account-a');
  assert.deepEqual(starterImage('account-a'), mine, 'the same on every device of the account');
  assert.notEqual(starterImage('account-b').id, mine.id);
  assert.ok(isStarterImage(mine) && isStarterImage(starterImage('account-b')) && isStarterImage(starterImage()));
  assert.ok(!isStarterImage(newImage(STARTER_IMAGE_SIZE.width, STARTER_IMAGE_SIZE.height)));
  assert.ok(!isStarterImage({ ...mine, width: 776 }));
  // The size the reference gives is the JPEG's own, read from its frame header.
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(new URL(`../../core/src/${STARTER_IMAGE_FILE}`, import.meta.url));
  let at = 2;
  while (at < bytes.length && !(bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2)) at += 2 + bytes.readUInt16BE(at + 2);
  assert.deepEqual({ width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }, STARTER_IMAGE_SIZE);
  assert.ok(bytes.length <= 1_000_000);
});

test('the starter picture is always served from the app’s own copy and never uploaded to or downloaded from the server', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const { starterImage } = await import('../src/core.js');
  const kept = new Map();
  const store = /** @type {any} */ ({
    get: async id => kept.get(id),
    put: async (id, bytes, pending) => { kept.set(id, { bytes, pending, added: Date.now() }); },
    setPending: async (id, pending) => { if (kept.has(id)) kept.set(id, { ...kept.get(id), pending }); },
    list: async () => [...kept].map(([id, { pending, added }]) => ({ id, pending, added })),
    remove: async ids => { for (const id of ids) kept.delete(id); },
  });
  const uploads = [], downloads = [], removed = [];
  const mine = starterImage('a'), theirs = starterImage('someone-else'), other = newImage(600, 901);
  // Even if the server holds a file encrypted with the starter picture's known key, the app ignores it.
  const tampered = await encryptImage(mine, new Uint8Array([1, 2, 3, 4]));
  const folder = name => /** @type {any} */ ({
    download: async id => { downloads.push([name, id]); return id === mine.id ? tampered : null; },
    usage: async () => 0,
    upload: async (id, file) => { uploads.push([name, id, file]); },
    list: async () => name === '' ? [{ id: mine.id, uploaded: 0 }] : [],
    remove: async ids => { removed.push([name, ...ids]); },
  });
  const bundled = new Uint8Array([0xff, 0xd8, 0xff, 7, 8, 9]);
  let reads = 0;
  const note = (id, images) => ({ id, kind: 'note', title: '', details: '', done: false, images });
  const board = {
    categories: [{ id: 'c', name: 'Home', lists: [
      { id: 'notes', name: 'Notes', tasks: [note('flowers', [mine]), note('other', [other])] },
      { id: 'list', name: 'Shared', sharedId: 'shared-list', tasks: [note('theirs', [theirs])] },
    ] }],
    trash: [],
  };
  const library = createImageLibrary({
    owner: 'a', files: folder(''), listFiles: () => folder('shared-list'), workspace: () => board, online: () => true, store,
    starterBytes: async () => { reads++; return bundled.buffer.slice(0); },
  });
  // Uploading, copying, and taking never send the starter picture to the server.
  await library.upload();
  await library.copy(board.categories[0].lists[0].tasks.slice(0, 1), 'shared-list');
  await library.take(board.categories[0].lists[1].tasks, 'shared-list');
  assert.deepEqual(uploads, []);
  // Showing and exporting (picture) both use the app's own copy without downloading from the server.
  assert.ok(await library.url(mine));
  assert.ok(await library.url(theirs));
  assert.deepEqual([...await library.picture(mine)], [...bundled]);
  assert.deepEqual([...await library.picture(theirs)], [...bundled]);
  assert.deepEqual(downloads, []);
  assert.equal(reads, 1, 'the app’s copy is read once');
  // Collecting removes any old starter picture previously uploaded to the server, and does not re-upload it.
  await library.collect(board, { force: true, now: 100 * 60 * 60 * 1000 });
  assert.deepEqual(removed, [['', mine.id]]);
  assert.deepEqual(uploads, []);
  // Restoring a backup that includes the starter picture does not upload it either.
  await library.restore(new Map([[mine.id, async () => new Uint8Array([0xff, 0xd8, 9, 9])]]));
  assert.deepEqual(uploads, []);
  // Any other picture of the same size that no device has is not shown.
  assert.equal(await library.url(other), null);
});

test('images.take persists uncached shared images into IndexedDB as pending when personal quota is full', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const { ImageQuotaError } = await import('../src/core.js');
  const pic = newImage(800, 600);
  const plain = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const encrypted = await encryptImage(pic, plain);

  const kept = new Map();
  const store = /** @type {any} */ ({
    get: async id => kept.get(id),
    put: async (id, bytes, pending) => { kept.set(id, { bytes, pending, added: Date.now() }); },
    setPending: async (id, pending) => { if (kept.has(id)) kept.set(id, { ...kept.get(id), pending }); },
    list: async () => [...kept].map(([id, { pending, added }]) => ({ id, pending, added })),
    remove: async ids => { for (const id of ids) kept.delete(id); },
  });
  let warned = false;
  const own = /** @type {any} */ ({
    download: async () => null,
    upload: async () => { throw new ImageQuotaError(false); },
    list: async () => [],
    remove: async () => {},
  });
  const sharedFolder = /** @type {any} */ ({
    download: async id => id === pic.id ? encrypted : null,
    upload: async () => {},
    list: async () => [{ id: pic.id, uploaded: Date.now() }],
    remove: async () => {},
  });
  const library = createImageLibrary({
    owner: 'owner-1', files: own, listFiles: () => sharedFolder,
    workspace: () => ({ categories: [], trash: [] }), online: () => true, store,
    full: () => { warned = true; },
  });

  // Image is NOT cached in IndexedDB yet; personal upload hits quota.
  assert.equal(kept.has(pic.id), false);
  await library.take([{ id: 't1', title: 'Photo', details: '', done: false, images: [pic] }], 'shared-1');
  assert.equal(warned, true);
  assert.ok(kept.has(pic.id), 'uncached image must be persisted to IndexedDB instead of silently dropped');
  assert.equal(kept.get(pic.id).pending, true);
  assert.deepEqual(new Uint8Array(kept.get(pic.id).bytes), plain);

  // If IndexedDB persistence also fails under quota, take() must reject rather than silently dropping the image.
  const brokenStore = /** @type {any} */ ({
    ...store,
    get: async () => undefined,
    put: async () => { throw new Error('IndexedDB full'); },
  });
  const brokenLibrary = createImageLibrary({
    owner: 'owner-1', files: own, listFiles: () => sharedFolder,
    workspace: () => ({ categories: [], trash: [] }), online: () => true, store: brokenStore,
  });
  await assert.rejects(
    brokenLibrary.take([{ id: 't1', title: 'Photo', details: '', done: false, images: [pic] }], 'shared-1'),
    /IndexedDB full/,
  );
});

test('upload preserves pending copies for unavailable shared lists until they load', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const pic = newImage(800, 600);
  const plain = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
  const encrypted = await encryptImage(pic, plain);

  const storageData = new Map();
  const copiesKey = 'noticas.account.owner-1.image-copies';
  storageData.set(copiesKey, JSON.stringify([{ id: pic.id, folder: 'shared-1', from: '' }]));
  const storage = /** @type {any} */ ({
    getItem: key => storageData.get(key) ?? null,
    setItem: (key, val) => { storageData.set(key, val); },
    removeItem: key => { storageData.delete(key); },
  });
  const store = /** @type {any} */ ({
    get: async () => undefined,
    put: async () => {},
    setPending: async () => {},
    list: async () => [],
    remove: async () => {},
  });

  const ownUploads = [];
  const sharedUploads = [];
  const own = /** @type {any} */ ({
    download: async id => id === pic.id ? encrypted : null,
    upload: async id => { ownUploads.push(id); },
    list: async () => [],
    remove: async () => {},
  });
  const sharedFolder = /** @type {any} */ ({
    download: async () => null,
    upload: async id => { sharedUploads.push(id); },
    list: async () => [],
    remove: async () => {},
  });

  // At startup offline, shared list container is still loading (`unavailable: 'loading'`, empty tasks).
  let isOnline = false;
  let currentWorkspace = {
    categories: [{
      id: 'cat-1',
      name: 'Home',
      lists: [
        { id: 'list-1', name: 'Shared', sharedId: 'shared-1', unavailable: 'loading', tasks: [] },
      ],
    }],
    trash: [],
  };
  const library = createImageLibrary({
    owner: 'owner-1',
    files: own,
    listFiles: () => sharedFolder,
    workspace: () => currentWorkspace,
    online: () => isOnline,
    storage,
    store,
  });

  // Offline upload check during loading must NOT prune the copy entry or crash.
  await library.upload();
  assert.ok(storageData.has(copiesKey), 'offline upload must preserve copies for unavailable shared lists');
  assert.equal(library.waiting(), 1);
  assert.equal(library.ready('shared-1'), false);

  // Even when online while still loading, the copy must stay queued.
  isOnline = true;
  await library.upload();
  assert.ok(storageData.has(copiesKey), 'online upload while list still loading must preserve copies');
  assert.equal(sharedUploads.length, 0);

  // Once the shared list finishes loading with the carried/moved item, upload executes the copy.
  currentWorkspace = {
    categories: [{
      id: 'cat-1',
      name: 'Home',
      lists: [
        { id: 'list-1', name: 'Shared', sharedId: 'shared-1', tasks: [{ id: 't1', title: 'Item', details: '', done: false, images: [pic] }] },
      ],
    }],
    trash: [],
  };
  await library.upload();
  assert.deepEqual(sharedUploads, [pic.id]);
  assert.equal(storageData.has(copiesKey), false);
  assert.equal(library.waiting(), 0);
  assert.equal(library.ready('shared-1'), true);
});

test('upload classifies a 403 as ImageQuotaError when used + file.byteLength exceeds IMAGE_QUOTA_BYTES', async () => {
  const { IMAGE_QUOTA_BYTES, ImageQuotaError } = await import('../src/core.js');
  const nearLimitUsed = IMAGE_QUOTA_BYTES - 500_000;
  const fileSize = 800_000;
  const fakeClient = {
    storage: {
      from: () => ({
        upload: async () => ({ error: { statusCode: 403, message: 'new row violates row-level security policy' } }),
      }),
    },
    rpc: async name => name === 'noticas_image_bytes' ? { data: nearLimitUsed, error: null }
      : name === 'noticas_image_files' ? { data: 10, error: null }
      : { data: null, error: null },
  };
  const files = createImageFiles({ client: fakeClient, owner: '11111111-1111-4111-8111-111111111111' });
  await assert.rejects(
    files.upload(crypto.randomUUID(), new Uint8Array(fileSize)),
    error => error instanceof ImageQuotaError && !error.shared,
  );
});

test('createImageAddQueue serializes concurrent adds, deduplicates ids, and caps at MAX_IMAGES_PER_ITEM', async () => {
  const { createImageAddQueue } = await import('../src/image-views.js');
  const { MAX_IMAGES_PER_ITEM } = await import('../src/core.js');
  let images = [];
  const busyStates = [];
  const errors = [];
  let seq = 0;
  const library = {
    async add(file) {
      await new Promise(resolve => setTimeout(resolve, file.delay ?? 0));
      seq += 1;
      return { id: file.id ?? `img-${seq}`, key: 'k', w: 10, h: 10 };
    },
  };
  const enqueue = createImageAddQueue({
    library,
    getImages: () => images,
    isActive: () => true,
    onWaiting() {},
    onBusyChange(busy) { busyStates.push(busy); },
    onError(err) { if (err) errors.push(err); },
    onCommit(merged) {
      images = merged;
      return true;
    },
  });
  await Promise.all([
    enqueue([{ name: 'a.png', type: 'image/png', id: 'dup', delay: 10 }]),
    enqueue([{ name: 'b.png', type: 'image/png', id: 'dup', delay: 0 }]),
  ]);
  assert.deepEqual(images.map(item => item.id), ['dup']);
  assert.deepEqual(busyStates, [true, false]);

  const extras = Array.from({ length: MAX_IMAGES_PER_ITEM + 2 }, (_, i) => ({
    name: `f${i}.png`, type: 'image/png', id: `extra-${i}`,
  }));
  await enqueue(extras);
  assert.equal(images.length, MAX_IMAGES_PER_ITEM);
  assert.ok(errors.length >= 1);
});

test('image upload preserves cross-folder copies queued while store.list() is in flight', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const pic = newImage(400, 300);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const encrypted = await encryptImage(pic, bytes);
  const storageData = new Map();
  const storage = {
    getItem: key => storageData.get(key) ?? null,
    setItem: (key, value) => { storageData.set(key, String(value)); },
    removeItem: key => { storageData.delete(key); },
  };
  let releaseList = null;
  let listStarted = null;
  const listPending = new Promise(resolve => { listStarted = resolve; });
  let pauseOnce = true;
  const store = {
    list: async () => {
      if (pauseOnce) {
        pauseOnce = false;
        listStarted();
        await new Promise(resolve => { releaseList = resolve; });
      }
      return [];
    },
    get: async () => null,
    put: async () => {},
    setPending: async () => {},
    remove: async () => {},
    touch: async () => {},
  };
  const sharedUploads = [];
  const ownFiles = {
    upload: async () => {},
    download: async id => id === pic.id ? encrypted : null,
    list: async () => [pic.id],
    remove: async () => {},
  };
  const sharedFiles = {
    upload: async id => { sharedUploads.push(id); },
    download: async () => null,
    list: async () => [],
    remove: async () => {},
  };

  let currentWorkspace = {
    categories: [{
      id: 'cat-1',
      name: 'Home',
      lists: [
        { id: 'own-1', name: 'Own', tasks: [{ id: 't1', title: 'Item', details: '', done: false, images: [pic] }] },
        { id: 'shared-list', name: 'Shared', sharedId: 'shared-1', tasks: [] },
      ],
    }],
    trash: [],
  };
  const library = createImageLibrary({
    owner: 'owner-1',
    files: ownFiles,
    listFiles: () => sharedFiles,
    workspace: () => currentWorkspace,
    online: () => true,
    storage,
    store,
  });

  // Start upload() and wait until it is suspended at await store.list().
  const firstUpload = library.upload();
  await listPending;

  // While store.list() is pending, move the task with pic into the shared list and call moved().
  const previousWorkspace = currentWorkspace;
  currentWorkspace = {
    categories: [{
      id: 'cat-1',
      name: 'Home',
      lists: [
        { id: 'own-1', name: 'Own', tasks: [] },
        { id: 'shared-list', name: 'Shared', sharedId: 'shared-1', tasks: [{ id: 't1', title: 'Item', details: '', done: false, images: [pic] }] },
      ],
    }],
    trash: [],
  };
  library.moved(previousWorkspace, currentWorkspace);

  releaseList();
  await firstUpload;

  assert.deepEqual(sharedUploads, [pic.id], 'copy queued during store.list() must be uploaded, not pruned');
  assert.equal(library.ready('shared-1'), true);
});

test('images.stop() prevents in-flight upload from writing to storage or IndexedDB after teardown', async () => {
  const { createImageLibrary } = await import('../src/image-library.js');
  const pic = newImage(400, 300);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const storageWrites = [];
  const storeWrites = [];
  const storage = {
    getItem: () => null,
    setItem: (key, value) => { storageWrites.push([key, value]); },
    removeItem: key => { storageWrites.push([key, null]); },
  };
  let releaseUpload = null;
  let uploadStarted = null;
  const uploadInFlight = new Promise(resolve => { uploadStarted = resolve; });
  const store = {
    list: async () => [{ id: pic.id, pending: true }],
    get: async () => ({ bytes: bytes.buffer, pending: true }),
    put: async (...args) => { storeWrites.push(['put', ...args]); },
    setPending: async (...args) => { storeWrites.push(['setPending', ...args]); },
    remove: async (...args) => { storeWrites.push(['remove', ...args]); },
    touch: async () => {},
  };
  const ownFiles = {
    upload: async () => {
      uploadStarted();
      await new Promise(resolve => { releaseUpload = resolve; });
    },
    download: async () => null,
    list: async () => [],
    remove: async () => {},
    usage: async () => 1234,
  };
  const library = createImageLibrary({
    owner: 'owner-1',
    files: ownFiles,
    workspace: () => ({
      categories: [{ id: 'c1', name: 'Home', lists: [{ id: 'l1', name: 'Own', tasks: [{ id: 't1', title: 'Pic', details: '', done: false, images: [pic] }] }] }],
      trash: [],
    }),
    online: () => true,
    storage,
    store,
  });

  const pendingUpload = library.upload();
  await uploadInFlight;
  // Simulate sign-out calling images.stop() while the network upload is still in flight.
  library.stop();
  releaseUpload();
  await pendingUpload;

  assert.deepEqual(storeWrites, [], 'stopped image library must not write back to IndexedDB');
  assert.deepEqual(storageWrites, [], 'stopped image library must not write back to localStorage');
});
