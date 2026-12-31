import test from 'node:test';
import assert from 'node:assert/strict';
import starter from '../../core/src/starter.json' with { type: 'json' };
import sampleContent from './sample-board.json' with { type: 'json' };
import { blankBoard, exampleWorkspace, sampleBoard } from './fixtures.mjs';
import {
  emptyState, starterImage, transition as act, validateState, completedTasks, groupTasks, sortedTaskGroups, isSortedList, sortOrderOf, taskChildren, previewTaskGroupMove, searchTasks, load, save, serializeBackup, parseBackup, createSync, normalizeNoteFields, STORAGE_CONFLICT, STORAGE_KEY,
} from '../src/core.js';
import { linkify, plainLinkify, cardLinkPillsHTML, linkButtonsHTML, linkLabel, linkDomain } from '../src/text.js';
const memory = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), data }; };

// What the starter board says is free to change in starter.json. These are the rules it has to keep.
function checkStarterWorkspace(workspace, owner) {
  assert.ok(validateState(workspace));
  assert.equal(workspace.selectedId, workspace.categories[0].id);
  const lists = workspace.categories.flatMap(category => category.lists);
  const items = lists.flatMap(list => list.tasks);
  assert.deepEqual(workspace.categories.map(category => [category.name, category.icon]), starter.categories.map(({ name, icon }) => [name, icon]));
  assert.deepEqual(lists.map(list => list.name), starter.categories.flatMap(category => category.lists.map(list => list.name)));
  // New people see from the first board that a list can hold both tasks and notes.
  const [first] = lists;
  assert.deepEqual(new Set(first.tasks.map(item => item.kind ?? 'task')), new Set(['task', 'note']));
  // Its only task holds the lessons as subtasks, so ticking it ticks them in a run and clears the list's tasks.
  const tasks = first.tasks.filter(item => item.kind !== 'note');
  assert.deepEqual(tasks.map(task => task.parentId), [undefined, ...tasks.slice(1).map(() => tasks[0].id)]);
  // Nothing is done, and nothing has a time, so every device of the account starts with the same board.
  for (const item of items) assert.deepEqual([item.done, item.reminder, item.created, item.edited], [false, undefined, undefined, undefined]);
  // The picture ships with the apps, so its reference is the same on every device of the account.
  assert.deepEqual(items.flatMap(item => item.images ?? []), [starterImage(owner)]);
  // It holds notes, which an older Noticas would turn into tasks, so it is version 8.
  assert.equal(workspace.version, 8);
}

test('every starter number below nextId is either in use once or retired', () => {
  const entriesOf = content => content.categories.flatMap(category => [
    ['category', category.id],
    ...category.lists.flatMap(list => [
      ['list', list.id],
      ...list.items.flatMap(item => [
        ['item', item.id],
        ...(item.subtasks ?? []).map(child => ['item', child.id]),
      ]),
    ]),
  ]);
  const entries = entriesOf(starter);
  const numbers = entries.map(([, id]) => id);
  // nextId never goes down, or numbers already given out would be given out again.
  assert.ok(starter.nextId >= 58, `nextId (${starter.nextId}) must never drop below 58`);
  assert.equal(new Set(numbers).size, numbers.length, 'a number is used twice');
  for (const number of [...numbers, ...starter.retired]) assert.ok(Number.isInteger(number) && number >= 1 && number < starter.nextId, `number ${number} must be from 1 up to nextId`);
  // Numbers dropped from earlier starter boards stay retired, so devices on older versions never mix up two things.
  const used = new Set(numbers), retired = new Set(starter.retired);
  for (let number = 1; number < starter.nextId; number++) {
    assert.ok(!(used.has(number) && retired.has(number)), `number ${number} is retired and must not be used again`);
    assert.ok(used.has(number) || retired.has(number), `number ${number} is no longer used: add it to retired in starter.json`);
  }
  // Any number kept from the 1.4.0 starter board must keep its kind (category, list, or item).
  const priorKinds = new Map(entriesOf(sampleContent));
  for (const [kind, number] of entries) {
    if (priorKinds.has(number)) assert.equal(kind, priorKinds.get(number), `number ${number}`);
  }
  // Subtasks only carry id, title, and optional details (matching Rust's SubtaskContent).
  const subtaskKeys = new Set(['id', 'title', 'details']);
  for (const category of starter.categories) {
    for (const list of category.lists) {
      for (const item of list.items) {
        for (const child of item.subtasks ?? []) {
          for (const key of Object.keys(child)) assert.ok(subtaskKeys.has(key), `unexpected subtask key ${key}`);
        }
      }
    }
  }
});

test('a fresh offline workspace starts with the starter board', () => {
  const result = load(memory());
  assert.equal(result.fresh, true);
  checkStarterWorkspace(result.state);
});

test('signed-in workspaces seed only when both local and cloud copies are absent', async t => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  t.after(() => {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  });
  for (const [name, revision, saved] of [
    ['new workspace', null, null],
    ['another device has a workspace', crypto.randomUUID(), null],
    ['a saved workspace with no categories', null, emptyState()],
  ]) await t.test(name, { timeout: 1000 }, async () => {
    const owner = 'test-owner';
    const storage = memory();
    const key = `noticas.account.${owner}.sync.v1`;
    if (saved) storage.setItem(key, JSON.stringify({ workspace: saved, revision: null, pending: null, sent: null }));
    const before = storage.getItem(key);
    const client = { from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: revision ? { revision } : null }) }) }),
    }) };
    let changed;
    const statusChanged = new Promise(resolve => { changed = resolve; });
    const applied = [];
    const sync = createSync({ storage, owner, client, canApply: () => true, applyWorkspace: workspace => applied.push(workspace), changed, readKey: async () => undefined });
    try {
      sync.wake();
      await statusChanged;
      assert.equal(sync.status.mode, 'password');
      if (revision || saved) {
        assert.deepEqual(sync.workspace, emptyState());
        assert.deepEqual(applied, []);
        assert.equal(storage.getItem(key), before);
      } else {
        checkStarterWorkspace(sync.workspace, owner);
        assert.deepEqual(applied, [sync.workspace]);
        assert.deepEqual(JSON.parse(storage.getItem(key)), { workspace: sync.workspace, revision: null, generation: 0, pending: null, sent: null });
      }
    } finally { sync.stop(); }
  });
});

test('search finds literal text in active and completed tasks across categories', () => {
  const state = exampleWorkspace();
  const [work, personal] = state.categories;
  const [active, completed, other] = [
    { id: 'active', title: 'Cafe\u0301 [A]', details: '', done: false },
    { id: 'completed', title: 'Finished', details: 'Earlier details. '.repeat(20) + 'Café [a]', done: true },
    { id: 'other', title: 'Café a', details: '', done: false },
  ];
  work.lists[0].tasks = [active, other];
  personal.lists[0].tasks = [completed];
  const before = structuredClone(state);
  const matches = searchTasks(state, '  CAFÉ [a]  ');
  assert.deepEqual(matches.map(({ category, list, task }) => [category.id, list.id, task.id]), [
    [work.id, work.lists[0].id, active.id],
    [personal.id, personal.lists[0].id, completed.id],
  ]);
  assert.match(matches[1].excerpt, /^….*Café \[a\]$/);
  assert.deepEqual(matches[0].titleMatches, [[0, 4], [5, 8]]);
  assert.deepEqual(matches[0].excerptMatches, []);
  assert.deepEqual(matches[1].titleMatches, []);
  assert.deepEqual(matches[1].excerptMatches.map(([start, end]) => matches[1].excerpt.slice(start, end)), ['Café', '[a]']);
  for (const query of ['  ', ' a ', ' e\u0301 ']) assert.deepEqual(searchTasks(state, query), []);
  assert.deepEqual(searchTasks(state, 'ca').map(({ task }) => task.id), ['active', 'other', 'completed']);
  assert.deepEqual(searchTasks(state, 'ca', { categoryId: work.id }).map(({ task }) => task.id), ['active', 'other']);
  assert.deepEqual(searchTasks(state, 'ca', { categoryId: personal.id }).map(({ task }) => task.id), ['completed']);
  assert.deepEqual(searchTasks(state, 'ca', { categoryId: 'missing' }), []);
  assert.deepEqual(state, before);
});

test('search requires every term and ranks title and phrase matches first', () => {
  const state = exampleWorkspace();
  const [work, personal] = state.categories;
  work.lists[0].tasks = [
    { id: 'split', title: 'Renew policy', details: 'Background. '.repeat(30) + 'Insurance is due soon.', done: false },
    { id: 'details-phrase', title: 'Reminder', details: 'Renew insurance tomorrow.', done: false },
    { id: 'title-words', title: 'Insurance to renew', details: '', done: false },
    { id: 'partial', title: 'Renew passport', details: '', done: false },
    { id: 'title-phrase', title: 'Remember to renew insurance', details: '', done: false },
  ];
  personal.lists[0].tasks = [
    { id: 'title-start', title: 'Renew insurance tomorrow', details: '', done: false },
    { id: 'title-exact', title: 'Renew insurance', details: '', done: true },
  ];

  const matches = searchTasks(state, ' RENEW   insurance ');
  assert.deepEqual(matches.map(({ task }) => task.id), [
    'title-exact', 'title-start', 'title-phrase', 'title-words', 'details-phrase', 'split',
  ]);
  assert.match(matches.at(-1).excerpt, /^….*Insurance is due soon\.$/);
});

test('search highlights repeated and overlapping literal terms', () => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks = [{
    id: 'task', title: 'Weekend <b>', details: 'Weekend & WEEKEND', done: false,
  }];
  const [result] = searchTasks(state, 'wee eek <b>');
  assert.deepEqual(result.titleMatches, [[0, 4], [8, 11]]);
  assert.deepEqual(result.excerptMatches, [[0, 4], [10, 14]]);
});

test('search ignores accents in both queries and tasks while preserving highlight ranges', () => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks = [
    { id: 'cafe', title: 'Café con leche', details: 'Comprar jalapeños y crème brûlée', done: false },
    { id: 'plain', title: 'Cafe plain', details: 'Resume draft', done: false },
    { id: 'resume', title: 'Résumé', details: '', done: false },
  ];
  const unaccented = searchTasks(state, 'cafe');
  assert.deepEqual(unaccented.map(({ task }) => task.id), ['cafe', 'plain']);
  assert.deepEqual(unaccented[0].titleMatches, [[0, 4]]);
  assert.equal(unaccented[0].task.title.normalize().slice(...unaccented[0].titleMatches[0]), 'Café');

  const accented = searchTasks(state, 'café');
  assert.deepEqual(accented.map(({ task }) => task.id), ['cafe', 'plain']);

  const [detailsMatch] = searchTasks(state, 'jalapenos creme brulee');
  assert.equal(detailsMatch.task.id, 'cafe');
  assert.deepEqual(
    detailsMatch.excerptMatches.map(([s, e]) => detailsMatch.excerpt.slice(s, e)),
    ['jalapeños', 'crème', 'brûlée'],
  );

  const [exactMatch] = searchTasks(state, 'resume');
  assert.equal(exactMatch.task.id, 'resume');
  assert.deepEqual(exactMatch.titleMatches, [[0, 6]]);
  assert.deepEqual(searchTasks(state, '\u0301\u0301'), []);
});

test('category lifecycle, isolation and selected fallback', () => {
  let s = exampleWorkspace(); const work = s.categories[0]; const personal = structuredClone(s.categories[1]);
  s = act(s, { type: 'category.add', name: '  Garden  ', id: 'garden' });
  assert.equal(s.selectedId, 'garden'); assert.equal(s.categories[2].name, 'Garden');
  s = act(s, { type: 'category.rename', name: 'Weekend' });
  s = act(s, { type: 'list.add', name: 'Ideas', id: 'garden-ideas' });
  s = act(s, { type: 'task.add', listId: 'garden-ideas', title: 'A seed', details: 'Try this', id: 'seed' });
  assert.deepEqual(s.categories[0], work); assert.deepEqual(s.categories[1], personal);
  s = act(s, { type: 'category.delete' }); assert.equal(s.selectedId, personal.id);
  s = act(s, { type: 'undo' }); assert.equal(s.selectedId, 'garden'); assert.equal(s.categories[2].lists[0].tasks[0].title, 'A seed');
  assert.ok(validateState(s));
});
test('list CRUD, clamped order, independent category and restored position', () => {
  let s = exampleWorkspace(); const original = structuredClone(s.categories[1]);
  const first = s.categories[0].lists[0];
  for (const index of [undefined, NaN, 1.5]) {
    assert.deepEqual(act(s, { type: 'list.move', listId: first.id, index }), s);
  }
  s = act(s, { type: 'list.move', listId: first.id, index: 999 });
  assert.equal(s.categories[0].lists[2].id, first.id);
  assert.deepEqual(s.categories[1], original);
  s = act(s, { type: 'list.rename', listId: first.id, name: 'Now' });
  s = act(s, { type: 'list.delete', listId: first.id });
  s = act(s, { type: 'list.add', name: 'Later', id: 'next-week' });
  s = act(s, { type: 'undo' }); assert.equal(s.categories[0].lists[2].name, 'Now'); assert.equal(s.categories[0].lists[3].name, 'Later');
});
test('a new list left unnamed is discarded without going to the trash, and a list with items is never discarded', () => {
  const start = exampleWorkspace();
  const added = act(start, { type: 'list.add', name: 'New list', id: 'unnamed' });
  const discarded = act(added, { type: 'list.discard', listId: 'unnamed' });
  assert.deepEqual(discarded.categories, start.categories);
  assert.deepEqual(discarded.trash, start.trash);
  const full = start.categories[0].lists.find(list => list.tasks.length);
  assert.deepEqual(act(start, { type: 'list.discard', listId: full.id }), start);
});
test('list transfers move the whole list and keep older deleted tasks recoverable', () => {
  const original = exampleWorkspace();
  const [work, personal] = original.categories;
  const list = work.lists[1];
  const deletedTask = list.tasks.shift();
  original.trash.push({ kind: 'task', entity: deletedTask, index: 0, categoryId: work.id, listId: list.id });
  const transfer = { type: 'list.move', categoryId: work.id, listId: list.id, toCategoryId: personal.id, index: personal.lists.length };

  assert.deepEqual(act(original, { ...transfer, toCategoryId: 'missing' }), original);
  const moved = act(original, transfer);
  assert.deepEqual(moved.categories[0].lists, [work.lists[0], work.lists[2]]);
  assert.deepEqual(moved.categories[1].lists, [...personal.lists, list]);
  assert.equal(moved.selectedId, work.id);
  assert.ok(validateState(moved));
  const restored = act(moved, { type: 'undo' });
  assert.deepEqual(restored.categories[1].lists.at(-1).tasks, [deletedTask, ...list.tasks]);
  assert.deepEqual(act(moved, { ...transfer, categoryId: personal.id, toCategoryId: work.id, index: 1 }), original);
  const browsingPersonal = act(moved, { type: 'category.select', categoryId: personal.id });
  assert.deepEqual(act(browsingPersonal, { ...transfer, categoryId: personal.id, toCategoryId: work.id, index: 1, selectDestination: true }), original);
});
test('tasks can be added, edited, completed, reopened, deleted, and restored', () => {
  let s = sampleBoard(); const listId = s.categories[0].lists[0].id;
  const previousTasks = structuredClone(s.categories[0].lists[0].tasks);
  s = act(s, { type: 'task.add', listId, id: 'new', title: 'Draft', details: 'https://example.org' });
  assert.equal(s.categories[0].lists[0].tasks[0].id, 'new');
  assert.deepEqual(s.categories[0].lists[0].tasks.slice(1), previousTasks);
  s = act(s, { type: 'task.edit', listId, taskId: 'new', title: 'Updated', details: '<b>Text only</b>' });
  s = act(s, { type: 'task.toggle', listId, taskId: 'new' }); assert.equal(s.categories[0].lists[0].tasks[0].done, true);
  s = act(s, { type: 'task.toggle', listId, taskId: 'new' }); assert.equal(s.categories[0].lists[0].tasks[0].done, false);
  assert.equal(s.categories[0].lists[0].tasks[0].title, 'Updated');

  const deletion = { type: 'task.delete', listId, taskId: 'new' };
  const deleted = act(s, deletion);
  assert.deepEqual(deleted.categories[0].lists[0].tasks, previousTasks);
  assert.deepEqual(act(deleted, deletion), deleted);
  assert.ok(validateState(deleted));
  assert.deepEqual(act(deleted, { type: 'undo' }), s);
});
test('a title is one line: line breaks in task, subtask and note titles become spaces, and details keep theirs', () => {
  let s = sampleBoard();
  const [tasks, , notes] = s.categories[0].lists;
  s = act(s, { type: 'task.add', listId: tasks.id, id: 'trip', title: 'Pack\nfor trip', details: 'Bag\nShoes' });
  const trip = () => s.categories[0].lists[0].tasks.find(task => task.id === 'trip');
  assert.deepEqual([trip().title, trip().details], ['Pack for trip', 'Bag\nShoes']);
  s = act(s, { type: 'task.edit', listId: tasks.id, taskId: 'trip', title: ' Pack \r\n\n  for the trip\n', details: '',
    subtasks: [{ id: 'pass', title: 'Pass\nport' }] });
  assert.equal(trip().title, 'Pack for the trip');
  assert.equal(s.categories[0].lists[0].tasks.find(task => task.id === 'pass').title, 'Pass port');
  s = act(s, { type: 'task.add', listId: notes.id, id: 'idea', title: 'Big\nidea', details: 'First\nSecond' });
  const idea = s.categories[0].lists[2].tasks.find(note => note.id === 'idea');
  assert.deepEqual([idea.title, idea.details], ['Big idea', 'First\nSecond']);
});

test('individual deletions can be undone out of order without changing the original task order', () => {
  const workspace = sampleBoard();
  const [list] = workspace.categories[0].lists;
  const ids = ['a', 'b', 'c', 'd', 'e'];
  list.tasks = ids.map(id => ({ id, title: id, details: '', done: false }));
  const deleted = ['c', 'a', 'd'].reduce((state, taskId) =>
    act(state, { type: 'task.delete', listId: list.id, taskId }), workspace);

  for (const order of [['c', 'a', 'd'], ['d', 'c', 'a'], ['a', 'd', 'c']]) {
    let state = deleted;
    const remaining = new Set(['b', 'e']);
    for (const deletedId of order) {
      state = act(state, { type: 'undo', deletedId });
      remaining.add(deletedId);
      assert.deepEqual(state.categories[0].lists[0].tasks.map(task => task.id), ids.filter(id => remaining.has(id)));
      assert.ok(validateState(state));
    }
    assert.deepEqual(state, workspace);
  }
});

test('a targeted Undo can be retried after restoring its containing list', () => {
  const workspace = exampleWorkspace();
  const [list] = workspace.categories[0].lists;
  const [task] = list.tasks;
  const deletion = act(workspace, { type: 'task.delete', listId: list.id, taskId: task.id });
  const bothDeleted = act(deletion, { type: 'list.delete', listId: list.id });
  const undoTask = { type: 'undo', deletedId: task.id };
  assert.throws(() => act(bothDeleted, undoTask), /Restore the containing category or list first/);
  const restoredList = act(bothDeleted, { type: 'undo', deletedId: list.id });
  assert.deepEqual(act(restoredList, undoTask), workspace);
  assert.deepEqual(act(restoredList, { type: 'undo', deletedId: 'missing' }), restoredList);
});
test('new completions appear first and reopening restores the active order', () => {
  const original = exampleWorkspace();
  const list = original.categories[0].lists[0];
  list.tasks.push(
    { id: 'send', title: 'Send the brief', details: '', done: false, parentId: 'draft' },
    { id: 'proof', title: 'Proofread the brief', details: '', done: false, parentId: 'draft' },
    { id: 'file', title: 'File the brief', details: '', done: true },
  );
  const toggle = (workspace, taskId) => act(workspace, { type: 'task.toggle', listId: list.id, taskId });
  const tasks = workspace => workspace.categories[0].lists[0].tasks;
  const completedIds = workspace => completedTasks(tasks(workspace)).map(task => task.id);

  let workspace = toggle(original, 'send');
  assert.deepEqual(completedIds(workspace), ['send', 'review', 'file']);
  workspace = toggle(workspace, 'draft');
  assert.deepEqual(completedIds(workspace), ['draft', 'send', 'proof', 'review', 'file']);
  assert.equal(groupTasks(tasks(workspace)).parents.get('send'), 'draft');
  workspace = parseBackup(serializeBackup(workspace));
  assert.deepEqual(completedIds(workspace), ['draft', 'send', 'proof', 'review', 'file']);

  workspace = toggle(workspace, 'draft');
  assert.deepEqual(workspace, original);
  assert.equal(groupTasks(tasks(workspace)).parents.get('send'), 'draft');
});

test('dragging a completed task honors its drop position in the displayed order', () => {
  let workspace = exampleWorkspace();
  const list = workspace.categories[0].lists[0];
  list.tasks.push({ id: 'send', title: 'Send the brief', details: '', done: false });
  workspace = act(workspace, { type: 'task.toggle', listId: list.id, taskId: 'send' });
  const move = { type: 'task.move', listId: list.id, toListId: list.id, taskId: 'review', done: true };
  workspace = act(workspace, { ...move, index: 1, completedIndex: 0 });
  const completed = completedTasks(workspace.categories[0].lists[0].tasks);
  assert.deepEqual(completed.map(task => task.id), ['review', 'send']);
  workspace = act(workspace, { type: 'task.toggle', listId: list.id, taskId: 'draft' });
  assert.deepEqual(completedTasks(workspace.categories[0].lists[0].tasks).map(task => task.id), ['draft', 'review', 'send']);
});

test('bulk deletion clears only completed tasks in the selected list', () => {
  const state = act(exampleWorkspace(), { type: 'task.delete', listId: 'ideas', taskId: 'sketch' });
  const [today, ideas] = state.categories[0].lists;
  const [draft, review] = today.tasks;
  const child = { id: 'follow-up', title: 'Follow up', details: '', done: false, parentId: review.id };
  const completed = { id: 'sent', title: 'Send the brief', details: '', done: true };
  today.tasks.push(child, completed);
  ideas.tasks.push({ ...completed, id: 'sent-idea' });

  const action = { type: 'list.delete-completed', listId: today.id };
  const updated = act(state, action);
  assert.deepEqual(updated.categories[0].lists[0], { ...today, tasks: [draft, child] });
  assert.deepEqual(updated.categories[0].lists.slice(1), state.categories[0].lists.slice(1));
  assert.deepEqual(updated.categories[1], state.categories[1]);
  assert.deepEqual(updated.trash, state.trash);
  assert.deepEqual(act(updated, action), updated);
  assert.deepEqual(parseBackup(serializeBackup(updated)), updated);
});
test('undo for bulk deletion puts each completed task back where it was', () => {
  const state = exampleWorkspace();
  const today = state.categories[0].lists[0];
  today.tasks.splice(1, 0, { id: 'sent', title: 'Send the brief', details: '', done: true });
  today.tasks.push({ id: 'filed', title: 'File it', details: '', done: true });
  const items = today.tasks.flatMap((task, index) => task.done ? [{ index, task: structuredClone(task) }] : []);
  const cleared = act(state, { type: 'list.delete-completed', listId: today.id });
  const restored = act(cleared, { type: 'list.restore-completed', listId: today.id, items });
  assert.deepEqual(restored.categories[0].lists[0].tasks, today.tasks);
  // A second Undo, or one after the tasks came back some other way, adds no copies.
  assert.deepEqual(act(restored, { type: 'list.restore-completed', listId: today.id, items }).categories[0].lists[0].tasks, today.tasks);
});
test('task moves preserve content and completion within a list, across lists, and after reload', () => {
  let s = exampleWorkspace();
  const original = structuredClone(s);
  const [source, destination] = s.categories[0].lists;
  const moved = structuredClone(source.tasks.at(-1));
  s = act(s, { type: 'task.move', listId: source.id, taskId: moved.id, toListId: source.id, index: 0 });
  assert.deepEqual(s.categories[0].lists[0].tasks[0], moved);
  s = act(s, { type: 'task.move', listId: source.id, taskId: moved.id, toListId: destination.id, index: 1 });
  assert.deepEqual(s.categories[0].lists[1].tasks[1], moved);
  assert.equal(s.categories[0].lists[0].tasks.some(t => t.id === moved.id), false);
  assert.deepEqual(s.categories[1], original.categories[1]);
  assert.deepEqual(s.trash, original.trash);
  assert.equal(taskIds(s).length, new Set(taskIds(s)).size);
  const storage = memory(); save(storage, s, null);
  assert.deepEqual(load(storage).state, s);
  assert.ok(validateState(s));
});
const taskIds = s => s.categories.flatMap(c => c.lists.flatMap(list => list.tasks.map(t => t.id)));
test('task moves handle empty lists, clamped positions and invalid destinations without losing notes', () => {
  let s = exampleWorkspace();
  const source = s.categories[0].lists[0];
  s = act(s, { type: 'list.add', name: 'Empty', id: 'empty' });
  const move = { type: 'task.move', listId: source.id, taskId: source.tasks[0].id, toListId: 'empty', index: 99 };
  for (const toListId of ['missing', s.categories[1].lists[0].id]) assert.deepEqual(act(s, { ...move, toListId }), s);
  assert.deepEqual(act(s, { ...move, index: NaN }), s);
  assert.deepEqual(act(s, { ...move, index: 1.5 }), s);
  s = act(s, move);
  assert.equal(s.categories[0].lists.at(-1).tasks[0].id, move.taskId);
  s = act(s, { ...move, listId: 'empty', toListId: source.id, index: -99 });
  assert.equal(s.categories[0].lists[0].tasks[0].id, move.taskId);
  assert.equal(s.categories[0].lists.at(-1).tasks.length, 0);
});
test('task moves can set completion and order in one transition', () => {
  const state = exampleWorkspace();
  const [source, destination] = state.categories[0].lists;
  const task = source.tasks[0];
  const move = { type: 'task.move', listId: source.id, taskId: task.id, toListId: destination.id, index: 1, done: true };
  const completed = act(state, move);
  assert.equal(completed.categories[0].lists[0].tasks.some(item => item.id === task.id), false);
  assert.deepEqual(completed.categories[0].lists[1].tasks[1], { ...task, done: true });
  const reopened = act(completed, { ...move, listId: destination.id, index: 0, done: false });
  assert.deepEqual(reopened.categories[0].lists[1].tasks[0], task);
  assert.deepEqual(act(state, { ...move, index: NaN }), state);
});
test('v1 backup list keys preserve task details and undo history', () => {
  const task = { id: 'task', title: 'Keep this', details: 'With notes', done: true };
  const list = { id: 'ideas', name: 'Ideas', tasks: [{ ...task, id: 'second' }] };
  const next = { id: 'next', name: 'Next', tasks: [{ ...task, id: 'active' }] };
  const v1 = {
    version: 1, selectedId: 'work', haptics: false,
    categories: [{ id: 'work', name: 'Work', columns: [next] }],
    trash: [
      { kind: 'task', entity: task, index: 0, categoryId: 'personal', columnId: 'ideas' },
      { kind: 'column', entity: list, index: 0, categoryId: 'personal' },
      { kind: 'category', entity: { id: 'personal', name: 'Personal', columns: [
        { ...list, id: 'later', tasks: [{ ...task, id: 'third' }] },
      ] }, index: 1 },
    ],
  };
  const raw = JSON.stringify(v1);
  const storage = memory();
  storage.setItem(STORAGE_KEY, raw);
  const loaded = load(storage);
  assert.equal(loaded.raw, raw);
  assert.equal(loaded.state.categories[0].lists[0].id, 'next');
  assert.deepEqual(loaded.state.categories[0].lists[0].tasks[0], {
    id: 'active', title: task.title, details: task.details, done: true,
  });
  assert.equal(storage.getItem(STORAGE_KEY), raw);

  const backup = { format: 'noticas-backup', version: 1, workspace: v1 };
  assert.deepEqual(parseBackup(JSON.stringify(backup)), loaded.state);
  assert.deepEqual(JSON.parse(serializeBackup(loaded.state)).workspace.categories[0].columns[0].tasks,
    loaded.state.categories[0].lists[0].tasks);

  const owner = 'test-owner';
  const pending = crypto.randomUUID();
  const syncKey = `noticas.account.${owner}.sync.v1`;
  storage.setItem(syncKey, JSON.stringify({ workspace: v1, revision: null, pending, sent: null }));
  const sync = createSync({ owner, storage });
  assert.deepEqual(sync.workspace, loaded.state);
  assert.ok(sync.saveWorkspace(sync.workspace, true));
  assert.deepEqual(JSON.parse(storage.getItem(syncKey)), {
    workspace: loaded.state, revision: null, generation: 0, pending, sent: null,
  });
  sync.stop();

  let restored = loaded.state;
  for (let i = 0; i < 3; i++) restored = act(restored, { type: 'undo' });
  const restoredTasks = restored.categories[1].lists.flatMap(list => list.tasks);
  assert.deepEqual(restoredTasks.map(item => item.id), ['task', 'second', 'third']);
  assert.ok(restoredTasks.every(item => item.details === task.details));
  assert.ok(validateState(restored));
  assert.ok(save(storage, restored, loaded.raw).ok);
  assert.deepEqual(JSON.parse(storage.getItem(STORAGE_KEY)), restored);
});
test('content, selection, haptic preference and order persist', () => {
  let s = exampleWorkspace(); const list = s.categories[0].lists[0];
  s = act(s, { type: 'list.move', listId: list.id, index: 2 });
  s = act(s, { type: 'haptics', enabled: true });
  s = act(s, { type: 'category.select', categoryId: s.categories[1].id });
  const storage = memory(); assert.equal(save(storage,s,null).ok,true); assert.deepEqual(load(storage).state,s);
});
test('a backup round trip preserves workspace order, content, settings and undo history', () => {
  let workspace = exampleWorkspace();
  const [work, personal] = workspace.categories;
  workspace = act(workspace, { type: 'list.delete', listId: work.lists[0].id });
  workspace = act(workspace, { type: 'category.move', categoryId: personal.id, index: 0 });
  workspace = act(workspace, { type: 'category.select', categoryId: personal.id });
  workspace = act(workspace, { type: 'haptics', enabled: true });
  const restored = parseBackup(serializeBackup(workspace));
  assert.deepEqual(restored, workspace);
  assert.deepEqual(act(restored, { type: 'undo' }).categories[1], work);
});
test('restore rejects malformed, unrelated, unsupported and invalid backups', () => {
  const workspace = exampleWorkspace();
  const backup = JSON.parse(serializeBackup(workspace));
  assert.throws(() => parseBackup('{broken'), /valid JSON/);
  assert.throws(() => parseBackup(JSON.stringify(workspace)), /exported from Noticas/);
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 0 })), /backup version/);
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 2 })), /newer version of Noticas/);
  workspace.categories[0].lists[0].tasks[0].details = null;
  assert.throws(() => parseBackup(serializeBackup(workspace)), /workspace data is invalid/);
});
test('a stale workspace cannot overwrite a newer save or recreate a cleared one', () => {
  const storage = memory();
  const first = load(storage);
  assert.equal(save(storage, first.state, first.raw).ok, true);
  const second = load(storage);
  const updated = act(second.state, { type: 'category.add', name: 'Later' });
  const result = save(storage, updated, second.raw);
  assert.equal(result.ok, true);

  assert.deepEqual(save(storage, first.state, second.raw), { ok: false, error: STORAGE_CONFLICT, readOnly: true });
  assert.deepEqual(load(storage).state, updated);
  storage.data.clear();
  assert.equal(save(storage, updated, result.raw).readOnly, true);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});
test('empty saved workspace is never reseeded', () => {
  let s = sampleBoard(); while(s.categories.length) s = act(s,{type:'category.delete'});
  const storage = memory(); save(storage,s,null); const result=load(storage);
  assert.equal(result.state.categories.length,0); assert.equal(result.fresh,undefined); assert.equal(result.state.selectedId,null);
});
test('blocked storage and malformed content preserve existing raw data', () => {
  const storage = memory(); storage.setItem(STORAGE_KEY,'{broken');
  const result=load(storage); assert.equal(result.readOnly,true); assert.equal(storage.getItem(STORAGE_KEY),'{broken');
  assert.equal(save({ getItem: () => null, setItem() { throw new Error('QuotaExceeded'); } }, sampleBoard(), null).ok,false);
  assert.equal(load({ getItem(){throw new Error('Security');}}).readOnly,true);
  const s=exampleWorkspace(); s.categories[0].lists[0].tasks[0].done='yes'; assert.equal(validateState(s),false);
});
test('link parsing preserves literal content and only links website protocols', () => {
  const text = 'Read https://example.com/a?q=1&x=2. (www.example.org) <img onerror=alert(1)> javascript:alert(1) data:text/html,hi';
  const html=linkify(text);
  assert.match(html,/href="https:\/\/example.com\/a\?q=1&amp;x=2"/);
  assert.match(html,/href="https:\/\/www.example.org\/"/);
  assert.match(html,/rel="noopener noreferrer"/); assert.match(html,/&lt;img/); assert.equal((html.match(/<a /g)||[]).length,2);
  assert.equal(linkify('https://user:password@example.com'),'https://user:password@example.com');
  assert.equal(linkify('https://'),'https://');
});
test('links show a short label and keep the full address', () => {
  const url='https://uk.webuy.com/product-detail?id=840353927858&categoryName=PHONE-ACCESSORIES&position=2';
  const html=linkify(`Pixel case ${url}`);
  assert.match(html,/<\/svg>u<\/span>k\.webuy\.com\/product-detail…<\/a>/);
  assert.ok(html.includes(`href="${url.replaceAll('&','&amp;')}"`));
  assert.equal(linkLabel(new URL('https://www.example.com/')),'example.com');
  assert.equal(linkLabel(new URL('https://example.com/a/b')),'example.com/a/b');
  assert.equal(linkLabel(new URL('https://example.com/#top')),'example.com…');
  const long=linkLabel(new URL('https://en.wikipedia.org/wiki/List_of_the_longest_article_titles_ever'));
  assert.ok(long.length<=40 && long.endsWith('…'));
  assert.equal(linkLabel(new URL('https://example.com/caf%C3%A9')),'example.com/café');
  const plain=plainLinkify(`Pixel case ${url}`);
  assert.equal(plain,'Pixel case <span class="link-text">uk.webuy.com/product-detail…</span>');
  assert.ok(!plain.includes('<a '));
  const plainLong=plainLinkify('https://en.wikipedia.org/wiki/List_of_the_longest_article_titles_ever');
  assert.equal(plainLong,'<span class="link-text">en.wikipedia.org/wiki/List_of_the_longest_article_titles_ever</span>');
  const pills=cardLinkPillsHTML(
    'See https://www.x.com/user/status/123 and https://b.example.com/path',
    'More https://www.x.com/user/status/123 https://c.example.com/x https://d.example.com/y',
  );
  assert.equal((pills.match(/class="task-link-pill"/g)||[]).length,3);
  assert.match(pills,/<span>x\.com<\/span>/);
  assert.match(pills,/<span>b\.example\.com<\/span>/);
  assert.match(pills,/class="task-link-more"[^>]*>\+1<\/li>/);
  assert.equal(cardLinkPillsHTML('No links here',''), '');
  assert.equal(linkDomain(new URL('https://www.x.com/user/status/123')),'x.com');
  const detailPills=linkButtonsHTML('https://www.x.com/a/b','https://github.com/org/repo');
  assert.equal((detailPills.match(/class="task-link-pill item-link"/g)||[]).length,2);
  assert.match(detailPills,/<span>x\.com<\/span>/);
  assert.match(detailPills,/<span>github\.com<\/span>/);
});
test('invalid blank names/titles cannot corrupt state', () => {
  const s=sampleBoard(); assert.throws(()=>act(s,{type:'category.add',name:'  '}));
  assert.throws(()=>act(s,{type:'task.add',listId:s.categories[0].lists[0].id,title:'  '}));
  assert.ok(validateState(s));
});

test('completing and reopening a parent also updates its subtasks, and Undo restores their prior status', () => {
  let workspace = blankBoard();
  const list = workspace.categories[0].lists[0];
  const parentId = 'parent';
  workspace = act(workspace, { type: 'task.add', listId: list.id, id: parentId, title: 'Parent' });
  const location = { listId: list.id, taskId: 'child' };
  workspace = act(workspace, { type: 'task.add', listId: list.id, id: 'child', title: 'Child' });
  workspace = act(workspace, { ...location, type: 'task.move', toListId: list.id, index: 1, parentId });
  workspace = parseBackup(serializeBackup(workspace));
  workspace = act(workspace, { type: 'task.subtask.add', listId: list.id, taskId: parentId, id: 'finished', title: 'Already done' });
  workspace = act(workspace, { type: 'task.toggle', listId: list.id, taskId: 'finished' });
  workspace = act(workspace, { type: 'task.add', listId: list.id, id: 'other', title: 'Unrelated task' });
  const tasks = state => state.categories[0].lists[0].tasks;
  const parents = () => groupTasks(tasks(workspace)).parents;
  assert.equal(parents().get('child'), parentId);
  const toggle = { type: 'task.toggle', listId: list.id, taskId: parentId };
  workspace = act(workspace, toggle);
  assert.deepEqual(completedTasks(tasks(workspace)).map(task => task.id), [parentId, 'child', 'finished']);
  assert.equal(parents().get('child'), parentId);
  assert.deepEqual(tasks(workspace).filter(task => !task.done).map(task => task.id), ['other']);
  workspace = parseBackup(serializeBackup(workspace));
  const reopened = tasks(act(workspace, toggle));
  assert.deepEqual(reopened.map(task => task.id), ['other', parentId, 'child', 'finished']);
  assert.ok(reopened.every(task => !task.done && task.completedOrder === undefined));
  assert.deepEqual([...groupTasks(reopened).parents], [['child', parentId], ['finished', parentId]]);
  const undoParentOnly = tasks(act(workspace, { ...toggle, reopenSubtaskIds: [] }));
  assert.deepEqual(completedTasks(undoParentOnly).map(task => task.id), ['child', 'finished']);

  workspace = act(workspace, { ...toggle, reopenSubtaskIds: ['child', 'other'] });
  assert.deepEqual(tasks(workspace).filter(task => !task.done).map(task => task.id), ['other', parentId, 'child']);
  assert.deepEqual(completedTasks(tasks(workspace)).map(task => task.id), ['finished']);
  assert.equal(parents().get('child'), parentId);
});

test('a task whose subtasks are all completed becomes a subtask, and they go to its new parent', () => {
  let workspace = blankBoard();
  const listId = workspace.categories[0].lists[0].id;
  const tasks = state => state.categories[0].lists[0].tasks;
  workspace = act(workspace, { type: 'task.add', listId, id: 'repo', title: 'Make the repository public' });
  workspace = act(workspace, { type: 'task.add', listId, id: 'launch', title: 'Launch' });
  workspace = act(workspace, { type: 'task.subtask.add', listId, taskId: 'launch', id: 'site', title: 'Version the site' });
  workspace = act(workspace, { type: 'task.subtask.add', listId, taskId: 'repo', id: 'audit', title: 'Audit the history' });
  workspace = act(workspace, { type: 'task.toggle', listId, taskId: 'audit' });
  const after = state => tasks(state).filter(task => task.id !== 'repo' && task.id !== 'audit').findIndex(task => task.id === 'site') + 1;
  const nest = state => act(state, { type: 'task.move', listId, taskId: 'repo', toListId: listId, index: after(state), done: false,
    parentId: 'launch', withSubtasks: true });

  const nested = nest(workspace);
  const { parents } = groupTasks(tasks(nested));
  assert.equal(parents.get('repo'), 'launch');
  assert.equal(tasks(nested).find(task => task.id === 'audit').parentId, 'launch');
  assert.ok(validateState(structuredClone(nested)));

  // An open subtask keeps a task at the top level, with its subtasks under it.
  workspace = act(workspace, { type: 'task.subtask.add', listId, taskId: 'repo', id: 'flip', title: 'Flip the switch' });
  const refused = nest(workspace);
  assert.equal(groupTasks(tasks(refused)).parents.get('repo'), undefined);
  assert.equal(groupTasks(tasks(refused)).parents.get('flip'), 'repo');
  assert.equal(tasks(refused).find(task => task.id === 'audit').parentId, 'repo');
});

test('completing the last open subtask leaves its parent open, and reopening a subtask of a done parent reopens the parent', () => {
  let workspace = blankBoard();
  const listId = workspace.categories[0].lists[0].id;
  workspace = act(workspace, { type: 'task.add', listId, id: 'parent', title: 'Parent' });
  for (const id of ['one', 'two', 'three']) {
    workspace = act(workspace, { type: 'task.subtask.add', listId, taskId: 'parent', id, title: id });
  }
  workspace = act(workspace, { type: 'task.add', listId, id: 'other', title: 'Other' });
  const tasks = () => workspace.categories[0].lists[0].tasks;
  const done = () => completedTasks(tasks()).map(task => task.id);
  const toggle = taskId => { workspace = act(workspace, { type: 'task.toggle', listId, taskId }); };

  toggle('one');
  toggle('three');
  assert.deepEqual(done(), ['three', 'one']);
  toggle('two');
  // The parent stays open until it is ticked itself.
  assert.deepEqual(tasks().filter(task => !task.done).map(task => task.id), ['other', 'parent']);
  assert.deepEqual(done(), ['two', 'three', 'one']);
  assert.ok(validateState(workspace));
  toggle('parent');
  // The family is in Completed together, the subtasks in their order below the parent.
  assert.deepEqual(done(), ['parent', 'one', 'two', 'three']);
  assert.deepEqual([...groupTasks(tasks()).parents], [['one', 'parent'], ['two', 'parent'], ['three', 'parent']]);
  assert.ok(validateState(workspace));

  toggle('two');
  assert.deepEqual(tasks().filter(task => !task.done).map(task => task.id), ['other', 'parent', 'two']);
  assert.deepEqual(done(), ['one', 'three']);
  assert.equal(groupTasks(tasks()).parents.get('two'), 'parent');
});

test('adding a subtask keeps the existing children in order and uses the saved task relationship', () => {
  const original = exampleWorkspace();
  const list = original.categories[0].lists[0];
  list.tasks.push(
    { id: 'child', title: 'Existing child', details: '', done: false, parentId: 'draft' },
    { id: 'other', title: 'Other task', details: '', done: false },
  );
  const add = { type: 'task.subtask.add', listId: list.id, taskId: 'draft', id: 'new-child', title: '  New subtask  ' };
  const updated = act(original, add);
  const tasks = updated.categories[0].lists[0].tasks;
  assert.deepEqual(tasks.map(task => task.id), ['draft', 'review', 'child', 'new-child', 'other']);
  assert.deepEqual(tasks[3], { id: 'new-child', title: 'New subtask', details: '', done: false, parentId: 'draft' });
  assert.equal(groupTasks(tasks).parents.get('new-child'), 'draft');
  assert.deepEqual(parseBackup(serializeBackup(updated)), updated);
  assert.deepEqual(act(updated, { ...add, taskId: 'child', id: 'nested' }), updated);
  assert.throws(() => act(original, { ...add, title: ' ' }));
});

test('editing a task saves its new subtasks in order with the title and details', () => {
  const original = exampleWorkspace();
  const action = {
    type: 'task.edit', listId: 'today', taskId: 'draft', title: 'Updated task', details: 'Updated details',
    subtasks: [{ id: 'child', title: ' New subtask ' }, { id: 'another', title: 'Second subtask' }],
  };
  const tasks = act(original, action).categories[0].lists[0].tasks;
  const parent = tasks.find(task => task.id === 'draft');
  assert.equal(parent.title, action.title);
  assert.equal(parent.details, action.details);
  assert.deepEqual(tasks.filter(task => task.parentId === 'draft'), [
    { id: 'child', parentId: 'draft', title: 'New subtask', details: '', done: false },
    { id: 'another', parentId: 'draft', title: 'Second subtask', details: '', done: false },
  ]);
  assert.throws(() => act(original, { ...action, subtasks: [...action.subtasks, { title: ' ' }] }));
  assert.notEqual(original.categories[0].lists[0].tasks.find(task => task.id === 'draft').title, action.title);
});

test('editing a subtask can append siblings under its parent in the same update', () => {
  const action = { type: 'task.subtask.add', listId: 'today', taskId: 'draft' };
  const withFirst = act(exampleWorkspace(), { ...action, id: 'first', title: 'First subtask' });
  const original = act(withFirst, { ...action, id: 'second', title: 'Second subtask' });
  const edit = {
    type: 'task.edit', listId: 'today', taskId: 'first', title: 'Renamed first subtask', details: 'A note',
    subtaskParentId: 'draft', subtasks: [{ id: 'third', title: 'Third subtask' }],
  };
  const tasks = act(original, edit).categories[0].lists[0].tasks;
  assert.deepEqual(tasks.filter(task => task.parentId === 'draft').map(task => task.id), ['first', 'second', 'third']);
  assert.equal(tasks.find(task => task.id === 'first').title, edit.title);
  assert.equal(tasks.find(task => task.id === 'first').details, edit.details);
  assert.ok(act(original, { ...edit, subtaskParentId: 'review' }).categories[0].lists[0].tasks.every(task => task.id !== 'third'));
});

test('creating a task saves its active and completed children together in order', () => {
  const original = exampleWorkspace();
  const action = {
    type: 'task.add', listId: 'today', id: 'parent', title: 'Parent', subtasks: [
      { id: 'first', title: ' First child ' },
      { id: 'second', title: 'Second child', done: true },
      { id: 'third', title: 'Third child' },
    ],
  };
  const updated = act(original, action);
  const tasks = updated.categories[0].lists[0].tasks;
  assert.deepEqual(tasks.slice(0, 4).map(task => task.id), ['parent', 'first', 'second', 'third']);
  assert.equal(tasks[1].title, 'First child');
  assert.ok(tasks.slice(1, 4).every(task => task.parentId === 'parent'));
  assert.deepEqual([...groupTasks(tasks).parents], [['first', 'parent'], ['third', 'parent']]);
  assert.equal(completedTasks(tasks)[0].id, 'second');
  assert.deepEqual(parseBackup(serializeBackup(updated)), updated);
  assert.throws(() => act(original, { ...action, subtasks: [...action.subtasks, { title: ' ' }] }));
  assert.ok(original.categories[0].lists[0].tasks.every(task => task.id !== 'parent'));
});

test('moving a task from its editor carries its open and completed subtasks to the new list', () => {
  const original = exampleWorkspace();
  const add = { type: 'task.subtask.add', listId: 'today', taskId: 'draft' };
  let workspace = act(original, { ...add, id: 'child', title: 'Open subtask' });
  workspace = act(workspace, { ...add, id: 'done', title: 'Completed subtask' });
  workspace = act(workspace, { type: 'task.toggle', listId: 'today', taskId: 'done' });
  workspace = act(workspace, { type: 'task.move', listId: 'today', taskId: 'draft', toListId: 'ideas', index: 0, withSubtasks: true });
  const [source, destination] = workspace.categories[0].lists;
  assert.deepEqual(source.tasks.map(task => task.id), ['review']);
  assert.deepEqual(destination.tasks.map(task => task.id), ['draft', 'child', 'done', 'sketch']);
  assert.equal(groupTasks(destination.tasks).parents.get('child'), 'draft');
  assert.equal(destination.tasks.find(task => task.id === 'done').parentId, 'draft');
  assert.deepEqual(completedTasks(destination.tasks).map(task => task.id), ['done']);
  assert.ok(validateState(workspace));
});

test('task moves can carry a task and its subtasks into a list in another category', () => {
  const original = exampleWorkspace();
  const add = { type: 'task.subtask.add', listId: 'today', taskId: 'draft' };
  let workspace = act(original, { ...add, id: 'child', title: 'Open subtask' });
  workspace = act(workspace, { ...add, id: 'done', title: 'Completed subtask' });
  workspace = act(workspace, { type: 'task.toggle', listId: 'today', taskId: 'done' });
  const move = { type: 'task.move', categoryId: 'work', listId: 'today', taskId: 'draft', toCategoryId: 'personal',
    toListId: 'home', index: 0, withSubtasks: true };
  assert.deepEqual(act(workspace, { ...move, toCategoryId: 'missing' }), workspace);
  assert.deepEqual(act(workspace, { ...move, toListId: 'ideas' }), workspace);
  const moved = act(workspace, move);
  assert.equal(moved.selectedId, 'work');
  assert.deepEqual(moved.categories[0].lists[0].tasks.map(task => task.id), ['review']);
  const home = moved.categories[1].lists[0];
  assert.deepEqual(home.tasks.map(task => task.id), ['draft', 'child', 'done']);
  assert.equal(groupTasks(home.tasks).parents.get('child'), 'draft');
  assert.deepEqual(completedTasks(home.tasks).map(task => task.id), ['done']);
  assert.ok(validateState(moved));

  const single = act(original, { ...move, taskId: 'review', withSubtasks: false });
  assert.equal(single.selectedId, 'work');
  assert.deepEqual(single.categories[1].lists[0].tasks, [original.categories[0].lists[0].tasks[1]]);
  const back = act(single, { ...move, categoryId: 'personal', listId: 'home', taskId: 'review', toCategoryId: 'work',
    toListId: 'today', index: 1, withSubtasks: false });
  assert.deepEqual(back, original);
});

test('reordering a parent moves its active children as a block and keeps completed children linked', () => {
  const workspace = exampleWorkspace();
  const list = workspace.categories[0].lists[0];
  list.tasks.push(
    { id: 'child', title: 'Open child', details: '', done: false, parentId: 'draft' },
    { id: 'done-child', title: 'Completed child', details: '', done: true, parentId: 'draft' },
    { id: 'other', title: 'Other task', details: '', done: false },
  );
  const moved = act(workspace, { type: 'task.move', listId: 'today', taskId: 'draft', toListId: 'today', index: 2, withSubtasks: true });
  const tasks = parseBackup(serializeBackup(moved)).categories[0].lists[0].tasks;
  assert.deepEqual(tasks.filter(task => !task.done).map(task => task.id), ['other', 'draft', 'child']);
  assert.deepEqual(completedTasks(tasks).map(task => task.id), ['review', 'done-child']);
  assert.equal(groupTasks(tasks).parents.get('child'), 'draft');
  assert.equal(tasks.find(task => task.id === 'done-child').parentId, 'draft');
});

test('an open task separated from its saved parent is not treated as its child', () => {
  const workspace = blankBoard();
  const list = workspace.categories[0].lists[0];
  list.tasks = [
    { id: 'parent', title: 'Parent', details: '', done: false },
    { id: 'done-child', title: 'Done child', details: '', done: true, completedOrder: 1, parentId: 'parent' },
    { id: 'other', title: 'Between', details: '', done: false },
    { id: 'detached', title: 'Detached', details: '', done: false, parentId: 'parent' },
  ];
  assert.deepEqual(taskChildren(list.tasks, 'parent').map(task => task.id), ['done-child']);

  const moved = act(workspace, { type: 'task.move', listId: list.id, taskId: 'parent', toListId: list.id, index: 2, withSubtasks: true });
  assert.deepEqual(moved.categories[0].lists[0].tasks.filter(t => !t.done).map(t => t.id), ['other', 'detached', 'parent']);
  assert.equal(groupTasks(moved.categories[0].lists[0].tasks).parents.get('detached'), undefined);

  // Moving the old parent directly above the detached task, or removing the task between them, never re-adopts it.
  const movedAbove = act(workspace, { type: 'task.move', listId: list.id, taskId: 'parent', toListId: list.id, index: 1, withSubtasks: true });
  assert.deepEqual(movedAbove.categories[0].lists[0].tasks.filter(t => !t.done).map(t => t.id), ['other', 'parent', 'detached']);
  assert.equal(groupTasks(movedAbove.categories[0].lists[0].tasks).parents.get('detached'), undefined);

  const betweenDeleted = act(workspace, { type: 'task.delete', listId: list.id, taskId: 'other' });
  assert.equal(groupTasks(betweenDeleted.categories[0].lists[0].tasks).parents.get('detached'), undefined);

  const betweenDone = act(workspace, { type: 'task.toggle', listId: list.id, taskId: 'other' });
  assert.equal(groupTasks(betweenDone.categories[0].lists[0].tasks).parents.get('detached'), undefined);

  const toggled = act(workspace, { type: 'task.toggle', listId: list.id, taskId: 'parent' });
  assert.equal(toggled.categories[0].lists[0].tasks.find(t => t.id === 'detached').done, false);

  const deleted = act(workspace, { type: 'task.delete', listId: list.id, taskId: 'parent' });
  assert.deepEqual(deleted.categories[0].lists[0].tasks.map(t => t.id), ['other', 'detached']);
});

test('a subtask put in another place under its own parent stays its subtask, whichever of them is completed', () => {
  const move = (parentDone, index) => {
    const workspace = exampleWorkspace();
    const list = workspace.categories[0].lists[0];
    list.tasks = [
      { id: 'parent', title: 'Parent', details: '', done: parentDone, ...(parentDone && { completedOrder: 5 }) },
      { id: 'ticked', title: 'Completed child', details: '', done: true, completedOrder: 1, parentId: 'parent' },
      { id: 'new', title: 'New child', details: '', done: false, parentId: 'parent' },
      { id: 'between', title: 'Completed since', details: '', done: true, completedOrder: 3 },
    ];
    const taskId = list.tasks[index === 2 ? 1 : 2].id;
    return act(workspace, { type: 'task.move', listId: 'today', taskId, toListId: 'today', index, parentId: 'parent' })
      .categories[0].lists[0].tasks;
  };
  for (const parentDone of [false, true]) {
    for (const index of [1, 2]) {
      const tasks = move(parentDone, index);
      assert.deepEqual(tasks.filter(task => task.parentId === 'parent').map(task => task.id), ['new', 'ticked']);
    }
  }
});

test('a completed task put under an open one becomes its subtask, one level deep', () => {
  const workspace = exampleWorkspace();
  workspace.categories[0].lists[0].tasks = [
    { id: 'parent', title: 'Parent', details: '', done: false },
    { id: 'child', title: 'Child', details: '', done: false, parentId: 'parent' },
    { id: 'ticked', title: 'Ticked', details: '', done: true, completedOrder: 1 },
  ];
  const under = parentId => act(workspace, { type: 'task.move', listId: 'today', taskId: 'ticked', toListId: 'today', index: 1, parentId })
    .categories[0].lists[0].tasks.find(task => task.id === 'ticked').parentId;
  assert.equal(under('parent'), 'parent');
  assert.equal(under('child'), undefined);
  assert.equal(under('gone'), undefined);
});

test('dropping a parent into Completed completes its children and keeps the group at the drop slot', () => {
  const workspace = exampleWorkspace();
  const [source, destination] = workspace.categories[0].lists;
  source.tasks.push(
    { id: 'active-child', title: 'Open child', details: '', done: false, parentId: 'draft' },
    { id: 'older', title: 'Older completed child', details: '', done: true, completedOrder: 1, parentId: 'draft' },
    { id: 'newer', title: 'Newer completed child', details: '', done: true, completedOrder: 2, parentId: 'draft' },
  );
  destination.tasks.push(
    { id: 'first', title: 'First completed task', details: '', done: true, completedOrder: 2 },
    { id: 'last', title: 'Last completed task', details: '', done: true, completedOrder: 1 },
  );
  const move = { type: 'task.move', listId: source.id, taskId: 'draft', toListId: destination.id,
    index: 2, done: true, completedIndex: 1, withSubtasks: true };
  const original = structuredClone(workspace);
  const preview = previewTaskGroupMove(source, destination, move);
  assert.deepEqual(workspace, original);
  const moved = act(workspace, move);
  const [oldList, newList] = moved.categories[0].lists;
  assert.deepEqual(preview, newList);
  assert.deepEqual(oldList.tasks.map(task => task.id), ['review']);
  assert.deepEqual(completedTasks(newList.tasks).map(task => task.id), ['first', 'draft', 'active-child', 'older', 'newer', 'last']);
  assert.deepEqual([...groupTasks(newList.tasks).parents], [['active-child', 'draft'], ['older', 'draft'], ['newer', 'draft']]);
  assert.deepEqual(newList.tasks.filter(task => !task.done).map(task => task.id), ['sketch']);
  const reopened = act(moved, { type: 'task.toggle', listId: destination.id, taskId: 'draft', reopenSubtaskIds: ['active-child'] });
  assert.equal(groupTasks(reopened.categories[0].lists[1].tasks).parents.get('active-child'), 'draft');

  const reopenMove = { ...move, listId: destination.id, toListId: destination.id, index: 0, done: false, completedIndex: undefined };
  const reopenedList = act(moved, reopenMove).categories[0].lists[1];
  assert.deepEqual(previewTaskGroupMove(newList, newList, reopenMove), reopenedList);
  assert.deepEqual(reopenedList.tasks.filter(task => !task.done).map(task => task.id), ['draft', 'active-child', 'older', 'newer', 'sketch']);
  assert.deepEqual(completedTasks(reopenedList.tasks).map(task => task.id), ['first', 'last']);
  assert.deepEqual([...groupTasks(reopenedList.tasks).parents], [['active-child', 'draft'], ['older', 'draft'], ['newer', 'draft']]);
});


test('list sorting preserves manual order and keeps subtasks with their parents', () => {
  const task = (id, title, extra = {}) => ({ id, title, details: '', done: false, ...extra });
  const tasks = [task('z', 'Zebra'), task('zc', 'child', { parentId: 'z' }), task('a', 'apple'),
    task('d', 'Delta', { done: true, completedOrder: 2 }), task('b', 'Beta', { done: true, completedOrder: 1 })];
  assert.deepEqual(sortedTaskGroups(tasks, 'name').active.map(t => t.id), ['a', 'z', 'zc']);
  assert.deepEqual(sortedTaskGroups(tasks, 'name').completed.map(t => t.id), ['b', 'd']);
  assert.deepEqual(sortedTaskGroups(tasks, 'manual').active.map(t => t.id), ['z', 'zc', 'a']);
  assert.deepEqual(tasks.map(t => t.id), ['z', 'zc', 'a', 'd', 'b']);
  const state = sampleBoard();
  const list = state.categories[0].lists[0];
  const changed = act(state, { type: 'list.sort', listId: list.id, sortOrder: 'name' });
  assert.equal(changed.categories[0].lists[0].sortOrder, 'name');
  assert.ok(validateState(changed));
  assert.equal(parseBackup(serializeBackup(changed)).categories[0].lists[0].sortOrder, 'name');
});

test('a list sorted by reminder shows the soonest first, then tasks without one in their own order', () => {
  const task = (id, reminder, extra = {}) => ({ id, title: id, details: '', done: false, ...(reminder && { reminder }), ...extra });
  const tasks = [task('none1'), task('later', { date: '2026-12-20' }), task('kid', { date: '2026-12-01' }, { parentId: 'later' }),
    task('kid2', null, { parentId: 'later' }), task('none2'), task('morning', { date: '2026-12-10', time: '08:00' }),
    task('noon', { date: '2026-12-10', time: '12:00' }), task('allday', { date: '2026-12-10' }),
    task('old', { date: '2026-11-01' }, { done: true, completedOrder: 1 }), task('new', null, { done: true, completedOrder: 2 })];
  const groups = sortedTaskGroups(tasks, 'reminder');
  // A reminder without a time comes at 09:00; a subtask stays below its task however soon its own reminder is.
  assert.deepEqual(groups.active.map(t => t.id), ['morning', 'allday', 'noon', 'later', 'kid', 'kid2', 'none1', 'none2']);
  // Completed tasks keep the order they were completed in.
  assert.deepEqual(groups.completed.map(t => t.id), sortedTaskGroups(tasks, 'manual').completed.map(t => t.id));

  const state = sampleBoard();
  const [list, other] = state.categories[0].lists;
  const sorted = act(state, { type: 'list.sort', listId: list.id, sortOrder: 'reminder' });
  assert.equal(sorted.categories[0].lists[0].sortOrder, 'reminder');
  assert.ok(isSortedList(sorted.categories[0].lists[0]));
  assert.ok(!isSortedList(other));
  // Older Noticas would refuse this sort order as damaged, so the workspace asks them to update. Without the sample
  // board's notes, that is version 5; its picture alone makes it version 2.
  const plain = structuredClone(state);
  for (const category of plain.categories) category.lists = category.lists.filter(each => !each.tasks.some(item => item.kind === 'note'));
  const plainSorted = act(plain, { type: 'list.sort', listId: list.id, sortOrder: 'reminder' });
  assert.equal(act(plain, { type: 'list.rename', listId: list.id, name: 'Tasks' }).version, 1);
  assert.equal(plainSorted.version, 5);
  assert.equal(act(plainSorted, { type: 'list.sort', listId: list.id, sortOrder: 'manual' }).version, 1);
  // With its notes, the sample board is version 8 either way.
  assert.equal(state.version, 8);
  assert.equal(sorted.version, 8);
  assert.ok(validateState(sorted));
  assert.equal(parseBackup(serializeBackup(sorted)).categories[0].lists[0].sortOrder, 'reminder');

  // Any list can be sorted by reminder. Sorted, its tasks come first and its notes after them: each sorted the same way.
  const note = (id, title) => ({ id, title, details: '', done: false, kind: 'note' });
  const reminded = { ...note('mango', 'Mango'), reminder: { date: '2026-12-05' } };
  const mixed = [note('zebra', 'Zebra'), task('b', { date: '2026-12-20' }), note('apple', 'Apple'), task('a', null), task('c', { date: '2026-12-01' }), reminded];
  assert.deepEqual(sortedTaskGroups(mixed, 'reminder').active.map(t => t.id), ['c', 'b', 'a', 'mango', 'zebra', 'apple']);
  assert.deepEqual(sortedTaskGroups(mixed, 'name').active.map(t => t.id), ['a', 'b', 'c', 'apple', 'mango', 'zebra']);
  const notes = state.categories[0].lists[2];
  assert.equal(act(state, { type: 'list.sort', listId: notes.id, sortOrder: 'reminder' }).categories[0].lists[2].sortOrder, 'reminder');
  assert.equal(sortOrderOf({ sortOrder: 'reminder' }), 'reminder');
});

test('deleting a parent task deletes its child tasks, and Undo brings them all back in place', () => {
  const workspace = exampleWorkspace();
  const list = workspace.categories[0].lists[0];
  const draftIndex = list.tasks.findIndex(task => task.id === 'draft');
  list.tasks.splice(draftIndex + 1, 0,
    { id: 'outline', title: 'Outline', details: '', done: false, parentId: 'draft' },
    { id: 'polish', title: 'Polish', details: '', done: false, parentId: 'draft' });
  list.tasks.push({ id: 'filed', title: 'Filed', details: '', done: true, completedOrder: 9, parentId: 'draft' });
  assert.ok(validateState(workspace));
  const ids = state => state.categories[0].lists[0].tasks.map(task => task.id);

  const deleted = act(workspace, { type: 'task.delete', listId: list.id, taskId: 'draft' });
  assert.deepEqual(ids(deleted).filter(id => ['draft', 'outline', 'polish', 'filed'].includes(id)), []);
  const [entry] = deleted.trash;
  assert.deepEqual(entry.children.map(task => task.id), ['outline', 'polish', 'filed']);
  assert.ok(validateState(deleted));
  assert.equal(validateState(parseBackup(serializeBackup(deleted))), true);

  // Another deletion in the same list keeps its own place when the parent comes back first.
  const both = act(deleted, { type: 'task.delete', listId: list.id, taskId: 'review' });
  const restored = act(both, { type: 'undo', deletedId: 'draft' });
  const { parents } = groupTasks(restored.categories[0].lists[0].tasks);
  assert.equal(parents.get('outline'), 'draft');
  assert.equal(parents.get('polish'), 'draft');
  // Completed tasks show in their saved completion order, so only the shown order has to match.
  const shown = state => {
    const { active, completed } = groupTasks(state.categories[0].lists[0].tasks);
    return [active, completed].map(group => group.map(task => [task.id, task.parentId]));
  };
  assert.deepEqual(shown(act(restored, { type: 'undo', deletedId: 'review' })), shown(workspace));
  assert.deepEqual(shown(act(act(both, { type: 'undo' }), { type: 'undo' })), shown(workspace));
});

test('a deleted task entry is invalid when a stored child belongs to another parent', () => {
  const workspace = exampleWorkspace();
  const list = workspace.categories[0].lists[0];
  list.tasks.push({ id: 'child', title: 'Child', details: '', done: false, parentId: 'draft' });
  const deleted = act(workspace, { type: 'task.delete', listId: list.id, taskId: 'draft' });
  deleted.trash[0].children[0].parentId = 'review';
  assert.equal(validateState(deleted), false);
});
test('a tab takes up another tab’s save and keeps working from it', () => {
  const owner = 'test-owner';
  const storage = memory();
  const key = `noticas.account.${owner}.sync.v1`;
  storage.setItem(key, JSON.stringify({ workspace: sampleBoard(), revision: null, generation: 0, pending: null, sent: null }));
  const first = createSync({ owner, storage, changed() {} });
  const second = createSync({ owner, storage, changed() {} });
  try {
    const added = act(first.workspace, { type: 'category.add', name: 'From the first tab' });
    assert.ok(first.saveWorkspace(added));

    // The second tab's older copy is refused instead of overwriting the first tab's save.
    assert.equal(second.saveWorkspace(act(second.workspace, { type: 'category.add', name: 'Lost' })), false);
    assert.equal(second.error, STORAGE_CONFLICT);
    assert.ok(second.adopt());
    assert.equal(second.error, '');
    assert.equal(second.readOnly, false);
    assert.deepEqual(second.workspace, added);

    const both = act(second.workspace, { type: 'category.add', name: 'From the second tab' });
    assert.ok(second.saveWorkspace(both));
    assert.deepEqual(JSON.parse(storage.getItem(key)).workspace, both);
    assert.equal(first.saveWorkspace(added), false);
    assert.ok(first.adopt());
    assert.deepEqual(first.workspace, both);

    // A save this tab can't read leaves it out of date, to be reloaded.
    storage.setItem(key, '{broken');
    assert.equal(first.adopt(), false);
    assert.equal(first.saveWorkspace(both), false);
    storage.data.delete(key);
    assert.equal(first.adopt(), false);
  } finally {
    first.stop();
    second.stop();
  }
});

test('save() validates workspace state before persisting and refuses invalid states without overwriting storage', () => {
  const storage = memory();
  const initial = blankBoard();
  const seeded = save(storage, initial, null);
  assert.equal(seeded.ok, true);

  // Corrupt workspace with duplicate task IDs fails validateState and must not overwrite storage.
  const corrupt = structuredClone(initial);
  const tasks = corrupt.categories[0].lists[0].tasks;
  tasks.push({ id: 'dup', title: 'One', details: '', done: false });
  tasks.push({ id: 'dup', title: 'Two', details: '', done: false });
  assert.equal(validateState(corrupt), false);

  const rejected = save(storage, corrupt, seeded.raw);
  assert.equal(rejected.ok, false);
  assert.equal(storage.getItem(STORAGE_KEY), seeded.raw);

  // Sync record payloads containing an invalid workspace are also rejected without overwriting storage.
  const syncKey = 'noticas.account.owner.sync.v1';
  const syncInitial = { workspace: initial, revision: null, generation: 0, pending: null, sent: null };
  const syncSeeded = save(storage, syncInitial, null, syncKey);
  assert.equal(syncSeeded.ok, true);
  const syncRejected = save(storage, { ...syncInitial, workspace: corrupt }, syncSeeded.raw, syncKey);
  assert.equal(syncRejected.ok, false);
  assert.equal(storage.getItem(syncKey), syncSeeded.raw);
});

test('normalizeNoteFields and task.kind -> note move title-only text without images into details', () => {
  assert.deepEqual(normalizeNoteFields('  Quick thought  ', '   ', 0), { title: '', details: 'Quick thought' });
  assert.deepEqual(normalizeNoteFields('Heading', 'Body', 0), { title: 'Heading', details: 'Body' });
  assert.deepEqual(normalizeNoteFields('Caption', '', 1), { title: 'Caption', details: '' });
  assert.deepEqual(normalizeNoteFields('', 'Only details', 0), { title: '', details: 'Only details' });

  let state = blankBoard();
  const listId = state.categories[0].lists[0].id;
  state = act(state, { type: 'task.add', listId, id: 't1', title: 'Quick thought', details: '' });
  state = act(state, { type: 'task.add', listId, id: 't2', title: 'With body', details: 'Some details' });
  state = act(state, { type: 'task.kind', listId, taskId: 't1', kind: 'note' });
  state = act(state, { type: 'task.kind', listId, taskId: 't2', kind: 'note' });
  const n1 = state.categories[0].lists[0].tasks.find(item => item.id === 't1');
  const n2 = state.categories[0].lists[0].tasks.find(item => item.id === 't2');
  assert.deepEqual([n1.title, n1.details], ['', 'Quick thought']);
  assert.deepEqual([n2.title, n2.details], ['With body', 'Some details']);

  state = act(state, { type: 'task.kind', listId, taskId: 't1', kind: 'task' });
  const back = state.categories[0].lists[0].tasks.find(item => item.id === 't1');
  assert.deepEqual([back.title, back.details], ['Quick thought', '']);
});
