import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { exampleWorkspace, sampleBoard } from './fixtures.mjs';
import {
  emptyState, GoogleTasksFileError, WorkspaceLimitError, completedTasks, groupTasks, importGoogleTasks, parseGoogleTasks,
  readGoogleTasksFile, validateState,
} from '../src/core.js';

const exportOf = lists => JSON.stringify({ kind: 'tasks#taskLists', items: lists.map(([title, items]) => ({ kind: 'tasks#tasks', title, items })) });
const importOf = (lists, workspace = sampleBoard()) => importGoogleTasks(workspace, parseGoogleTasks(exportOf(lists)));
const titles = tasks => tasks.map(task => task.title);
const open = (title, extra = {}) => ({ id: title, title, status: 'needsAction', ...extra });
const done = (title, completed, extra = {}) => ({ id: title, title, status: 'completed', completed, ...extra });

// A zip with one entry, as Google Takeout makes it.
function zipOf(name, text, { deflate = true } = {}) {
  const data = Buffer.from(text);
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
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(sum, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(file.length, 28);
  central.writeUInt32LE(0, 42);
  const directoryAt = local.length + file.length + body.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + file.length, 12);
  end.writeUInt32LE(directoryAt, 16);
  return new Blob([local, file, body, central, file, end]);
}

test('Google Tasks lists arrive in a new category, in Google’s order, with subtasks and completed tasks', () => {
  const { workspace, categories, lists, tasks, completed, leftOut } = importOf([
    ['My Tasks', [
      open('Buy milk', { position: '2', due: '2026-12-03T00:00:00.000Z', notes: 'Oat\r\nor soy' }),
      open('Pick a gift', { position: '1', parent: 'Buy milk' }),
      done('Call the bank', '2026-11-01T10:00:00Z', { position: '0' }),
      done('Find the card', '2026-11-01T09:00:00Z', { parent: 'Call the bank' }),
      done('Pay rent', '2026-11-20T10:00:00Z', { position: '3' }),
      open('Hidden', { hidden: true }), open('Deleted', { deleted: true }), open('   '),
      open('', { notes: 'Note title\nThe rest', position: '9' }),
    ]],
    ['A list name that runs well over forty characters long', []],
  ]);
  assert.equal(validateState(workspace), true);
  assert.equal(workspace.categories.length, sampleBoard().categories.length + 1);
  assert.equal(workspace.selectedId, categories[0].id);
  const [category] = categories;
  assert.equal(category.name, 'Google Tasks');
  assert.deepEqual(category.lists.map(list => list.name), ['My Tasks', 'A list name that runs well over forty c…']);
  assert.deepEqual({ lists, tasks, completed, leftOut }, { lists: 2, tasks: 6, completed: 3, leftOut: 0 });

  const list = category.lists[0].tasks;
  const { active, parents } = groupTasks(list);
  assert.deepEqual(titles(active), ['Buy milk', 'Pick a gift', 'Note title']);
  assert.deepEqual(titles(completedTasks(list)), ['Pay rent', 'Call the bank', 'Find the card']);
  const byTitle = Object.fromEntries(list.map(task => [task.title, task]));
  assert.equal(parents.get(byTitle['Pick a gift'].id), byTitle['Buy milk'].id);
  assert.equal(parents.get(byTitle['Find the card'].id), byTitle['Call the bank'].id);
  assert.deepEqual(byTitle['Buy milk'].reminder, { date: '2026-12-03' });
  assert.equal(byTitle['Buy milk'].details, 'Oat\nor soy');
  assert.equal(byTitle['Note title'].details, 'The rest');
  assert.equal('completedAt' in byTitle['Pay rent'], false);
});

test('Long titles keep their full text in the details, and links from Gmail are added to them', () => {
  const long = 'A'.repeat(1100);
  const [task] = importOf([['Inbox', [open(long, { notes: 'Note', links: [
    { type: 'email', description: 'Re: invoice', link: 'https://mail.google.com/mail/#all/1' }, { link: 'javascript:alert(1)' },
  ] })]]]).categories[0].lists[0].tasks;
  assert.equal(task.title.length, 1024);
  assert.equal(task.details, `${long}\n\nNote\n\nRe: invoice: https://mail.google.com/mail/#all/1`);
});

test('The category name avoids existing categories, and over 30 lists fill more than one category', () => {
  const workspace = exampleWorkspace();
  workspace.categories[1].name = 'google tasks';
  const lists = Array.from({ length: 31 }, (_, n) => [`List ${n + 1}`, []]);
  const { categories } = importOf(lists, workspace);
  assert.deepEqual(categories.map(category => [category.name, category.lists.length]), [['Google Tasks 2', 30], ['Google Tasks 3', 1]]);
});

test('Completed tasks do not count toward a list’s 500', () => {
  const tasks = [
    ...Array.from({ length: 495 }, (_, n) => open(`Open ${n}`)),
    ...Array.from({ length: 10 }, (_, n) => done(`Done ${n}`, new Date(Date.UTC(2026, 0, n + 1)).toISOString())),
  ];
  const result = importOf([['Big', tasks]]);
  const list = result.categories[0].lists[0].tasks;
  assert.equal(list.length, 505);
  assert.equal(result.leftOut, 0);
  assert.equal(titles(completedTasks(list))[0], 'Done 9');
  assert.equal(validateState(result.workspace), true);
});

test('The oldest completed tasks are left out when the workspace would pass its size', () => {
  const notes = 'x'.repeat(10000);
  const tasks = Array.from({ length: 120 }, (_, n) => done(`Done ${n}`, new Date(Date.UTC(2026, 0, n + 1)).toISOString(), { notes }));
  const result = importOf([['Big', tasks]]);
  const kept = titles(completedTasks(result.categories[0].lists[0].tasks));
  assert.ok(result.leftOut > 0);
  assert.equal(kept.length, 120 - result.leftOut);
  // The newest stay, in order; the ones left out are the oldest.
  assert.deepEqual(kept, Array.from({ length: kept.length }, (_, n) => `Done ${119 - n}`));
});

test('An open subtask of a completed task that is left out becomes a task of its own', () => {
  const notes = 'x'.repeat(10000);
  const tasks = [
    done('Old', '2020-01-01T00:00:00Z'), open('Still open', { parent: 'Old' }),
    ...Array.from({ length: 120 }, (_, n) => done(`Done ${n}`, new Date(Date.UTC(2026, 0, n + 1)).toISOString(), { notes })),
  ];
  const result = importOf([['Big', tasks]]);
  const list = result.categories[0].lists[0].tasks;
  assert.ok(result.leftOut > 0);
  assert.equal(list.some(task => task.title === 'Old'), false);
  assert.equal(list.find(task => task.title === 'Still open').parentId, undefined);
  assert.equal(validateState(result.workspace), true);
});

test('Open tasks are never left out: the import stops with a reason instead', () => {
  assert.throws(() => importOf([['Huge', Array.from({ length: 501 }, (_, n) => open(`Task ${n}`))]]),
    error => error instanceof WorkspaceLimitError && error.message === '“Huge” has 501 open tasks. A Noticas list can have up to 500 open tasks.');
  const lists = Array.from({ length: 5 }, (_, n) => [`List ${n}`, Array.from({ length: 400 }, (_, m) => open(`T${n}-${m}`))]);
  assert.throws(() => importOf(lists, exampleWorkspace()), /Google Tasks has 2,000 open tasks, and Noticas has room for 1,99\d more open tasks/);
});

test('Files that are not Google Tasks exports are refused', () => {
  for (const text of ['not json', '{}', '{"items":[{"items":"nope"}]}', '{"format":"noticas-backup"}']) {
    assert.throws(() => parseGoogleTasks(text), GoogleTasksFileError);
  }
  assert.throws(() => parseGoogleTasks('{"items":[]}'), /no task lists/);
});

test('The Takeout .zip is read directly, compressed or not, and Tasks.json works on its own', async () => {
  const json = exportOf([['My Tasks', [open('From the zip')]]]);
  for (const file of [zipOf('Takeout/Tasks/Tasks.json', json), zipOf('Takeout/Tasks/Tasks.json', json, { deflate: false }), new Blob([json])]) {
    assert.equal(await readGoogleTasksFile(file), json);
  }
  await assert.rejects(readGoogleTasksFile(zipOf('Takeout/Mail/All.mbox', 'x')), /no Google Tasks/);
});

test('parseGoogleTasks preserves subtasks of untitled parents and flattens depth >= 2 subtasks', () => {
  const payload = JSON.stringify({
    items: [
      {
        title: 'Work',
        items: [
          // Untitled parent (no title/notes/links) with a child and grandchild
          { id: 'empty-root', title: '   ', position: '0000' },
          { id: 'rescued', title: 'Rescued child', parent: 'empty-root', position: '0001' },
          { id: 'rescued-grand', title: 'Rescued grandchild', parent: 'rescued', position: '0002' },
          // Normal root -> child -> grandchild -> great-grandchild
          { id: 'top', title: 'Top task', position: '0010' },
          { id: 'sub', title: 'Subtask', parent: 'top', position: '0001' },
          { id: 'grand', title: 'Grandchild', parent: 'sub', position: '0002' },
          { id: 'great', title: 'Great-grandchild', parent: 'grand', position: '0003' },
          // Untitled mid-level child whose own child must stay under the group root
          { id: 'empty-sub', title: '', parent: 'top', position: '0004' },
          { id: 'under-empty-sub', title: 'Under empty sub', parent: 'empty-sub', position: '0001' },
        ],
      },
    ],
  });
  const result = importGoogleTasks(emptyState(), parseGoogleTasks(payload));
  const imported = result.categories[0].lists[0].tasks;
  assert.deepEqual(
    imported.map(task => [task.title, task.parentId ?? null]),
    [
      ['Rescued child', null],
      ['Rescued grandchild', imported[0].id],
      ['Top task', null],
      ['Subtask', imported[2].id],
      ['Grandchild', imported[2].id],
      ['Great-grandchild', imported[2].id],
      ['Under empty sub', imported[2].id],
    ],
  );
  assert.equal(validateState(result.workspace), true);
});

test('deeply nested Google Tasks parent chains flatten without stack overflow', () => {
  const depth = 5000;
  const items = Array.from({ length: depth }, (_, i) => ({
    id: `t-${i}`,
    title: `Task ${i}`,
    status: 'needsAction',
    position: String(i).padStart(6, '0'),
    ...(i > 0 ? { parent: `t-${i - 1}` } : {}),
  }));
  const parsed = parseGoogleTasks(JSON.stringify({ items: [{ title: 'Deep', items }] }));
  assert.equal(parsed[0].groups.length, 1);
  assert.equal(parsed[0].groups[0].length, depth);
  assert.equal(parsed[0].groups[0][0].title, 'Task 0');
  assert.equal(parsed[0].groups[0][depth - 1].title, `Task ${depth - 1}`);
});
