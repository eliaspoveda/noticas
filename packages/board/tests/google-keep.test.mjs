import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { exampleWorkspace, sampleBoard } from './fixtures.mjs';
import {
  GoogleKeepFileError, WorkspaceLimitError, completedTasks, groupTasks, importGoogleKeep, 
  parseGoogleKeep, prepareGoogleKeepImages, readGoogleKeepFile, validateState,
} from '../src/core.js';

function zipOfEntries(entries, { deflate = true } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const sum = crc32(data);
    const body = deflate ? deflateRawSync(data) : data;
    const file = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    locals.push(local, file, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(file.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, file);
    offset += local.length + file.length + body.length;
  }
  const centralLen = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralLen, 12);
  end.writeUInt32LE(offset, 16);
  return new Blob([...locals, ...centrals, end]);
}

const keepJson = obj => JSON.stringify(obj);

test('Google Keep notes, checklists, labels, archive, pinning, timestamps and annotations import cleanly', async () => {
  const zip = zipOfEntries([
    ['Takeout/Keep/Pinned.json', keepJson({
      title: 'Pinned note',
      textContent: 'Important details',
      isPinned: true,
      isArchived: false,
      isTrashed: false,
      createdTimestampUsec: 1700000000000000,
      userEditedTimestampUsec: 1700000100000000,
    })],
    ['Takeout/Keep/Newer.json', keepJson({
      title: 'Newer unlabeled',
      textContent: 'Body text',
      isPinned: false,
      isArchived: false,
      isTrashed: false,
      annotations: [
        { title: 'Noticas', url: 'https://noticas.org' },
        { title: 'Bad', url: 'javascript:alert(1)' },
      ],
      userEditedTimestampUsec: 1700000900000000,
    })],
    ['Takeout/Keep/Checklist.json', keepJson({
      title: 'Groceries',
      listContent: [
        { text: 'Milk', isChecked: false },
        { text: 'Eggs', isChecked: true },
        { text: '   ', isChecked: false },
      ],
      labels: [{ name: 'Shopping' }, { name: 'IgnoredSecondLabel' }],
      isPinned: false,
      isArchived: false,
      isTrashed: false,
      userEditedTimestampUsec: 1700000500000000,
    })],
    ['Takeout/Keep/Archived.json', keepJson({
      title: 'Old recipe',
      textContent: 'Add salt',
      labels: [{ name: 'Shopping' }],
      isArchived: true,
      isTrashed: false,
    })],
    ['Takeout/Keep/Trashed.json', keepJson({
      title: 'Deleted note',
      textContent: 'Should be ignored',
      isTrashed: true,
    })],
  ]);

  const parsed = parseGoogleKeep(await readGoogleKeepFile(zip));
  const res = importGoogleKeep(sampleBoard(), parsed);
  assert.equal(validateState(res.workspace), true);
  assert.equal(res.categories.length, 1);
  assert.equal(res.categories[0].name, 'Google Keep');
  assert.deepEqual(res.categories[0].lists.map(l => l.name), ['Notes', 'Shopping', 'Archive from Keep']);
  assert.equal(res.notes, 3);
  assert.equal(res.tasks, 3); // Groceries parent + Milk + Eggs
  assert.equal(res.completed, 1);

  // Pinned note comes first in Notes even though Newer has a later timestamp.
  const notesList = res.categories[0].lists[0].tasks;
  assert.deepEqual(notesList.map(i => i.title), ['Pinned note', 'Newer unlabeled']);
  assert.equal(notesList[0].kind, 'note');
  assert.equal(notesList[0].created, 1700000000000);
  assert.equal(notesList[0].edited, 1700000100000);
  assert.equal(notesList[1].details, 'Body text\n\nNoticas: https://noticas.org');

  // Checklist becomes parent task + subtasks in Shopping list.
  const shopping = res.categories[0].lists[1].tasks;
  const { active, parents } = groupTasks(shopping);
  assert.deepEqual(active.map(t => t.title), ['Groceries', 'Milk']);
  assert.deepEqual(completedTasks(shopping).map(t => t.title), ['Eggs']);
  assert.equal(parents.get(active[1].id), active[0].id);

  // Archive from Keep is a visible (not archivedAt) list.
  const archiveList = res.categories[0].lists[2];
  assert.equal(archiveList.archivedAt, undefined);
  assert.equal(archiveList.tasks[0].title, 'Old recipe');
});

test('Google Keep image attachments (including .jpeg/.jpg mismatch) are prepared and attached, while audio is skipped', async () => {
  const zip = zipOfEntries([
    ['Takeout/Keep/PhotoNote.json', keepJson({
      title: '',
      textContent: '',
      attachments: [
        { filePath: 'pic.jpeg', mimetype: 'image/jpeg' },
        { filePath: 'memo.3gp', mimetype: 'audio/3gp' },
      ],
      isTrashed: false,
    })],
    ['Takeout/Keep/pic.jpg', Buffer.from('raw-image-bytes')],
    ['Takeout/Keep/memo.3gp', Buffer.from('raw-audio-bytes')],
  ]);

  const parsed = parseGoogleKeep(await readGoogleKeepFile(zip));
  assert.equal(parsed.imageCount, 1);
  assert.equal(parsed.skippedAttachments, 1);

  const shrink = async blob => ({
    bytes: new Uint8Array([1, 2, 3, 4]).buffer,
    width: 640,
    height: 480,
    seenSize: blob.size,
  });
  const prepared = await prepareGoogleKeepImages(parsed, shrink);
  assert.equal(prepared.importedImages, 1);
  assert.equal(prepared.pictures.size, 1);

  const res = importGoogleKeep(sampleBoard(), parsed, prepared.itemImages);
  assert.equal(validateState(res.workspace), true);
  assert.equal(res.notes, 1);
  assert.equal(res.images, 1);
  const note = res.categories[0].lists[0].tasks[0];
  assert.equal(note.kind, 'note');
  assert.equal(note.images.length, 1);
  assert.equal(note.images[0].width, 640);
  const storedBytes = await prepared.pictures.get(note.images[0].id)();
  assert.deepEqual([...storedBytes], [1, 2, 3, 4]);
});

test('Image-only note whose image fails to shrink is omitted cleanly instead of failing validation', async () => {
  const zip = zipOfEntries([
    ['Takeout/Keep/BadPhoto.json', keepJson({
      title: '',
      textContent: '',
      attachments: [{ filePath: 'corrupt.jpg', mimetype: 'image/jpeg' }],
      isTrashed: false,
    })],
    ['Takeout/Keep/corrupt.jpg', Buffer.from('not-an-image')],
    ['Takeout/Keep/Good.json', keepJson({ title: 'Still here', textContent: 'OK', isTrashed: false })],
  ]);

  const parsed = parseGoogleKeep(await readGoogleKeepFile(zip));
  const prepared = await prepareGoogleKeepImages(parsed, async () => { throw new Error('decode failed'); });
  assert.equal(prepared.importedImages, 0);
  assert.equal(prepared.skippedImages, 1);

  const res = importGoogleKeep(sampleBoard(), parsed, prepared.itemImages);
  assert.equal(validateState(res.workspace), true);
  assert.equal(res.notes, 1);
  assert.equal(res.categories[0].lists[0].tasks[0].title, 'Still here');
});

test('Category name avoids collisions and splits across categories over 30 lists', () => {
  const workspace = exampleWorkspace();
  workspace.categories[1].name = 'google keep';
  const notes = Array.from({ length: 31 }, (_, i) => keepJson({
    title: `Note ${i}`,
    textContent: 'Body',
    labels: [{ name: `Label ${String(i + 1).padStart(2, '0')}` }],
    isTrashed: false,
  }));
  const parsed = parseGoogleKeep(notes);
  const { categories, workspace: next } = importGoogleKeep(workspace, parsed);
  assert.equal(validateState(next), true);
  assert.deepEqual(
    categories.map(c => [c.name, c.lists.length]),
    [['Google Keep 2', 30], ['Google Keep 3', 1]],
  );
});

test('Non-Keep files and empty Keep exports throw GoogleKeepFileError', async () => {
  await assert.rejects(
    async () => parseGoogleKeep(await readGoogleKeepFile(zipOfEntries([['Takeout/Tasks/Tasks.json', '{"items":[]}']]))),
    GoogleKeepFileError,
  );
  assert.throws(() => parseGoogleKeep('{"not":"keep"}'), GoogleKeepFileError);
  assert.throws(() => parseGoogleKeep(keepJson({ title: 'Gone', isTrashed: true })), GoogleKeepFileError);
  assert.throws(() => {
    const workspace = sampleBoard();
    const notes = Array.from({ length: 501 }, (_, i) => keepJson({ title: `N${i}`, textContent: 'x', isTrashed: false }));
    importGoogleKeep(workspace, parseGoogleKeep(notes));
  }, WorkspaceLimitError);
});

test('unlabeled notes and a label named "Notes" merge into one list (#91)', () => {
  const unlabeled = JSON.stringify({ title: 'Plain', textContent: 'hello' });
  const labeledNotes = JSON.stringify({ title: 'Labeled', textContent: 'world', labels: [{ name: 'Notes' }] });
  const parsed = parseGoogleKeep([unlabeled, labeledNotes]);
  assert.equal(parsed.lists.length, 1);
  assert.equal(parsed.lists[0].name, 'Notes');
  assert.equal(parsed.lists[0].groups.length, 2);
});
