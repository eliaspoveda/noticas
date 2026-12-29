import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InvalidSharedListError, mergeSharedList, NewerWorkspaceError, readSharedList, SHARED_LIST_VERSION, sharedListFits, stampSharedList, TRASH_LIMIT,
} from '../src/core.js';

const T = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const task = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });
const list = (tasks, fields = {}) => ({ version: 1, name: 'Groceries', tasks, trash: [], ...fields });
const deletion = (entity, fields = {}) => ({ kind: 'task', entity, index: 0, deleted: T, ...fields });
// What a device saves after changing `previous` into `next` at `now`.
const edit = (previous, change, now) => stampSharedList(previous, change(structuredClone(previous)), now);
const item = (content, id) => content.tasks.find(entry => entry.id === id);
const ids = content => content.tasks.map(entry => entry.id);
const merge = (base, device, cloud, now = T + DAY) => mergeSharedList(base, device, cloud, now);

test('edits to different tasks and to different fields of one task combine', () => {
  const base = list([task('milk'), task('eggs')]);
  const device = edit(base, next => { item(next, 'milk').done = true; item(next, 'eggs').title = 'Six eggs'; return next; }, T + 10);
  const cloud = edit(base, next => { item(next, 'eggs').details = 'Free range'; return next; }, T + 20);
  const { content, clashes } = merge(base, device, cloud);
  assert.equal(item(content, 'milk').done, true);
  assert.equal(item(content, 'eggs').title, 'Six eggs');
  assert.equal(item(content, 'eggs').details, 'Free range');
  assert.equal(clashes, undefined);
  assert.deepEqual(content.trash, []);
});

test('when both changed the same field, the newer edit wins, not the later save', () => {
  const base = list([task('milk')]);
  const yesterday = edit(base, next => { item(next, 'milk').title = 'Oat milk'; return next; }, T + 5 * DAY);
  const lastWeek = edit(base, next => { item(next, 'milk').title = 'Soy milk'; return next; }, T + 1);
  // A phone that reconnects after a week doesn't overwrite yesterday's edit, and the text it lost is kept.
  let result = merge(base, lastWeek, yesterday, T + 6 * DAY);
  assert.equal(item(result.content, 'milk').title, 'Oat milk');
  assert.deepEqual(result.clashes, [{ id: 'milk', field: 'title', kept: 'theirs', mine: 'Soy milk', theirs: 'Oat milk', entry: result.content.trash[0].entity.id }]);
  assert.deepEqual(result.content.trash.map(entry => [entry.entity.title, entry.replaced]), [['Soy milk', { id: 'milk', field: 'title', at: T + 1 }]]);
  // The other way round, the device's newer edit stands over the saved one, whose text is the one kept.
  result = merge(base, yesterday, lastWeek, T + 6 * DAY);
  assert.equal(item(result.content, 'milk').title, 'Oat milk');
  assert.equal(result.clashes[0].kept, 'mine');
  assert.deepEqual(result.content.trash.map(entry => [entry.entity.title, entry.replaced]), [['Soy milk', { id: 'milk', field: 'title', at: T + 1 }]]);
  assert.equal(item(result.content, 'milk').at.title, T + 5 * DAY);
});

test('text is kept only when it was replaced unseen', () => {
  const base = list([task('milk', { details: 'One litre' })]);
  // An edit made after the other one arrived is an ordinary edit: nothing is kept, however close in time.
  const first = edit(base, next => { item(next, 'milk').details = 'Two litres'; return next; }, T + 1);
  const second = edit(first, next => { item(next, 'milk').details = 'Three litres'; return next; }, T + 2);
  let result = merge(first, second, first);
  assert.equal(item(result.content, 'milk').details, 'Three litres');
  assert.equal(result.clashes, undefined);
  assert.deepEqual(result.content.trash, []);
  // Details both changed from the same starting point: the later stands and the earlier waits in the trash.
  const other = edit(base, next => { item(next, 'milk').details = 'Skimmed'; return next; }, T + 3);
  result = merge(base, other, first);
  assert.equal(item(result.content, 'milk').details, 'Skimmed');
  assert.deepEqual(result.clashes.map(({ field, kept, mine, theirs }) => [field, kept, mine, theirs]), [['details', 'mine', 'Skimmed', 'Two litres']]);
  const [kept] = result.content.trash;
  assert.deepEqual([kept.kind, kept.entity.title, kept.entity.details, kept.replaced.id], ['task', 'milk', 'Two litres', 'milk']);
  // What comes out is a list every device accepts, and merging it again keeps the text once.
  assert.deepEqual(readSharedList(structuredClone(result.content), T + DAY).trash, result.content.trash);
  assert.equal(merge(base, other, result.content).content.trash.length, 1);
  assert.equal(merge(base, other, result.content).clashes, undefined);
  // Text that was only cleared has nothing to keep, and a tick or a date never does.
  const cleared = edit(base, next => { item(next, 'milk').details = ''; return next; }, T + 1);
  assert.deepEqual(merge(base, other, cleared).content.trash, []);
  const ticked = edit(base, next => { item(next, 'milk').done = true; return next; }, T + 1);
  const unticked = edit(ticked, next => { item(next, 'milk').done = false; return next; }, T + 2);
  assert.deepEqual(merge(base, unticked, ticked).content.trash, []);
});

test('equal times break the same way whichever device merges', () => {
  const base = list([task('milk')]);
  const a = edit(base, next => { item(next, 'milk').title = 'Almond'; return next; }, T + 7);
  const b = edit(base, next => { item(next, 'milk').title = 'Barley'; return next; }, T + 7);
  assert.equal(item(merge(base, a, b).content, 'milk').title, item(merge(base, b, a).content, 'milk').title);
});

test('an edit made on a clock that runs behind still replaces what this device had seen', () => {
  const base = edit(list([task('milk')]), next => { item(next, 'milk').title = 'Oat milk'; return next; }, T + 1000);
  // The device's clock is an hour behind the one that made the earlier edit; its edit is still the later one.
  const device = edit(base, next => { item(next, 'milk').title = 'Soy milk'; return next; }, T - 3_600_000);
  assert.equal(item(device, 'milk').at.title, T + 1001);
  assert.equal(item(merge(base, device, base).content, 'milk').title, 'Soy milk');
});

test('when one deleted a task and the other edited it, the edit wins and the task stays', () => {
  const base = list([task('milk'), task('eggs')]);
  const deleted = { ...base, tasks: [task('eggs')], trash: [deletion(task('milk'))] };
  const editedIt = edit(base, next => { item(next, 'milk').details = '2 litres'; return next; }, T + 5);
  for (const [device, cloud] of [[deleted, editedIt], [editedIt, deleted]]) {
    const { content } = merge(base, device, cloud);
    assert.equal(item(content, 'milk').details, '2 litres');
    // It is in the list, so it is not also kept as a deletion.
    assert.deepEqual(content.trash, []);
  }
  // A task nobody edited stays deleted, whoever deleted it.
  assert.deepEqual(ids(merge(base, deleted, base).content), ['eggs']);
  assert.deepEqual(ids(merge(base, base, deleted).content), ['eggs']);
  assert.equal(merge(base, base, deleted).content.trash.length, 1);
});

test('when a parent is deleted and one of its subtasks edited, the subtask stays as a task of its own', () => {
  const base = list([task('trip'), task('tickets', { parentId: 'trip' }), task('hotel', { parentId: 'trip' }), task('other')]);
  const deleted = { ...base, tasks: [task('other')], trash: [deletion(task('trip'), { children: [task('tickets', { parentId: 'trip' }), task('hotel', { parentId: 'trip' })] })] };
  const editedChild = edit(base, next => { item(next, 'tickets').title = 'Train tickets'; return next; }, T + 5);
  for (const [device, cloud] of [[deleted, editedChild], [editedChild, deleted]]) {
    const { content } = merge(base, device, cloud);
    assert.deepEqual(ids(content).sort(), ['other', 'tickets']);
    assert.equal(item(content, 'tickets').title, 'Train tickets');
    assert.equal(item(content, 'tickets').parentId, undefined);
    // The parent is in the trash with its other subtask.
    assert.equal(content.trash.length, 1);
    assert.equal(content.trash[0].entity.id, 'trip');
    assert.deepEqual(content.trash[0].children.map(child => child.id), ['hotel']);
  }
});

test('when both moved or regrouped the same task, the newer move wins', () => {
  const base = list([task('trip'), task('visit'), task('tickets')]);
  const underTrip = edit(base, next => { next.tasks = [task('trip'), task('tickets', { parentId: 'trip' }), task('visit')]; return next; }, T + 10);
  const underVisit = edit(base, next => { item(next, 'tickets').parentId = 'visit'; return next; }, T + 20);
  assert.equal(item(merge(base, underTrip, underVisit).content, 'tickets').parentId, 'visit');
  assert.equal(item(merge(base, underVisit, underTrip).content, 'tickets').parentId, 'visit');
  // Completing and reopening is settled the same way.
  const done = edit(base, next => { Object.assign(item(next, 'visit'), { done: true, completedOrder: 1 }); return next; }, T + 30);
  const renamed = edit(base, next => { item(next, 'visit').done = false; item(next, 'visit').title = 'Visit Ana'; return next; }, T + 40);
  const { content } = merge(base, done, renamed);
  assert.equal(item(content, 'visit').done, true);
  assert.equal(item(content, 'visit').title, 'Visit Ana');
});

test('when both reordered the list, the saved order stays and this device’s new tasks go beside their neighbours', () => {
  const base = list([task('a'), task('b'), task('c'), task('d')]);
  const device = edit(base, next => { next.tasks = [task('d'), task('new', { title: 'New' }), task('c'), task('b'), task('a')]; return next; }, T + 10);
  const cloud = edit(base, next => { next.tasks = [task('b'), task('a'), task('d'), task('c')]; return next; }, T + 20);
  assert.deepEqual(ids(merge(base, device, cloud).content), ['b', 'a', 'd', 'new', 'c']);
  // A reorder on one side only is kept, with the other side's new task where it was put.
  const added = edit(base, next => { next.tasks.splice(1, 0, task('x')); return next; }, T + 30);
  assert.deepEqual(ids(merge(base, device, added).content), ['d', 'new', 'c', 'b', 'a', 'x']);
  assert.deepEqual(ids(merge(base, added, cloud).content), ['b', 'a', 'x', 'd', 'c']);
});

test('every deletion from both is kept, and what either took out of the trash stays out', () => {
  const base = list([task('a'), task('b'), task('keep')], { trash: [deletion(task('old'), { deleted: T - DAY }), deletion(task('purged'), { deleted: T - DAY })] });
  const device = { ...base, tasks: [task('b'), task('keep'), task('old')], trash: [deletion(task('purged'), { deleted: T - DAY }), deletion(task('a'), { deleted: T + 5 })] };
  const cloud = { ...base, tasks: [task('a'), task('keep')], trash: [deletion(task('old'), { deleted: T - DAY }), deletion(task('b'), { deleted: T + 3 })] };
  const { content } = merge(base, stampSharedList(base, device, T + 5), cloud);
  assert.deepEqual(ids(content).sort(), ['keep', 'old']);
  // In the order they were deleted: 'purged' was deleted for good in the cloud, and 'old' was restored here.
  assert.deepEqual(content.trash.map(entry => entry.entity.id), ['b', 'a']);
});

test('the merged trash is trimmed as the trash trims itself', () => {
  const now = T + 40 * DAY;
  const base = list([task('keep')]);
  const cloud = { ...base, trash: [deletion(task('expired'), { deleted: T }), ...Array.from({ length: TRASH_LIMIT }, (_, index) => deletion(task(`c${index}`), { deleted: now - DAY + index }))] };
  const device = { ...base, trash: [deletion(task('mine'), { deleted: now - 5 })] };
  const { content } = merge(base, device, cloud, now);
  assert.equal(content.trash.length, TRASH_LIMIT);
  assert.equal(content.trash.at(-1).entity.id, 'mine');
  assert.ok(!content.trash.some(entry => entry.entity.id === 'expired' || entry.entity.id === 'c0'));
});

test('a list that would pass its size gives up its oldest deletions first, then keeps the saved list and hands back what was added', () => {
  const big = id => task(id, { details: 'x'.repeat(9_000) });
  const base = list(Array.from({ length: 20 }, (_, index) => big(`a${index}`)));
  const cloud = edit(base, next => { for (let index = 0; index < 23; index++) next.tasks.push(big(`c${index}`)); return next; }, T + 5);
  const device = edit(base, next => {
    next.tasks = next.tasks.slice(2);
    next.trash = [deletion(big('a0'), { deleted: T + 1 }), deletion(big('a1'), { deleted: T + 2 })];
    next.tasks.push(big('mine'));
    return next;
  }, T + 6);
  let result = merge(base, device, cloud);
  assert.ok(sharedListFits(result.content));
  assert.ok(ids(result.content).includes('mine'));
  assert.deepEqual(result.content.trash.map(entry => entry.entity.id), ['a1'], 'the oldest deletion gave way');
  // With no trash left to give, the saved list stays as it is.
  const many = edit(base, next => { for (let index = 0; index < 5; index++) next.tasks.push(big(`m${index}`)); return next; }, T + 6);
  const full = edit(base, next => { for (let index = 0; index < 23; index++) next.tasks.push(big(`c${index}`)); return next; }, T + 5);
  result = merge(base, many, full);
  assert.equal(result.content, full);
  assert.deepEqual(result.overflow.map(entry => entry.id), ['m0', 'm1', 'm2', 'm3', 'm4']);
  // The same goes for the 500 items a list can hold.
  const crowded = list(Array.from({ length: 499 }, (_, index) => task(`t${index}`)));
  const two = edit(crowded, next => { next.tasks.push(task('one'), task('two')); return next; }, T + 6);
  const one = edit(crowded, next => { next.tasks.push(task('theirs')); return next; }, T + 5);
  result = merge(crowded, two, one);
  assert.equal(result.content, one);
  assert.deepEqual(result.overflow.map(entry => entry.id), ['one', 'two']);
});

test('an item that doesn’t fit its kind takes its kind’s form', () => {
  const base = list([task('milk')]);
  // A device that was behind adds an untitled item that isn't marked as a note: it becomes a task.
  const device = { ...base, tasks: [...base.tasks, { id: 'note', title: '', details: 'Call the plumber\nabout the tap', done: false, created: T, edited: T, at: { _: T } }] };
  const { content } = merge(base, device, base);
  assert.equal(item(content, 'note').title, 'Call the plumber');
  assert.equal(item(content, 'note').details, 'about the tap');
  assert.equal(item(content, 'note').created, undefined);
  assert.equal(content.version, 1);
  // A note loses a completion and a parent, and a task under a note stands on its own.
  const notes = list([{ id: 'n', kind: 'note', title: '', details: 'A note', done: false, created: T, edited: T }], { version: 2 });
  const withOdd = { ...notes, tasks: [...notes.tasks,
    { id: 'm', kind: 'note', title: 'Done note', details: '', done: true, completedOrder: 1, parentId: 'n' }, task('t', { parentId: 'n' })] };
  const merged = merge(notes, withOdd, notes).content;
  assert.equal(item(merged, 'm').done, false);
  assert.equal(item(merged, 'm').completedOrder, undefined);
  assert.equal(item(merged, 'm').parentId, undefined);
  assert.ok(item(merged, 'm').created > 0);
  assert.equal(item(merged, 't').parentId, undefined);
  assert.equal(merged.version, 2);
});

test('a version that can’t be made into a valid list gives way to the saved one', () => {
  const base = list([task('milk')]);
  const device = { ...base, tasks: [...base.tasks, task('long', { details: 'x'.repeat(10_001) })] };
  assert.deepEqual(merge(base, device, base), { content: null });
});

test('the list’s name follows the newer rename', () => {
  const base = list([task('milk')]);
  const early = edit(base, next => { next.name = 'Food'; return next; }, T + 1);
  const late = edit(base, next => { next.name = 'Shopping'; return next; }, T + 9);
  assert.equal(merge(base, early, late).content.name, 'Shopping');
  assert.equal(merge(base, late, early).content.name, 'Shopping');
  assert.equal(merge(base, early, base).content.name, 'Food');
  assert.equal(merge(base, base, late).content.name, 'Shopping');
});

test('without the version both started from, nothing either side holds is dropped', () => {
  const device = list([task('a', { at: { _: T + 5 } }), task('mine')]);
  const cloud = list([task('a', { title: 'A!', at: { _: T + 9 } }), task('theirs')], { trash: [deletion(task('gone'))] });
  const { content } = merge(null, device, cloud);
  assert.deepEqual(ids(content).sort(), ['a', 'mine', 'theirs']);
  assert.equal(item(content, 'a').title, 'A!');
  // The title this device held is kept beside the deletion, since nothing says it had seen the newer one.
  assert.deepEqual(content.trash.map(entry => [entry.entity.title, entry.replaced?.id]), [['gone', undefined], ['a', 'a']]);
});

test('marking a change gives each changed field its time and counts a new or restored item as changed all over', () => {
  const base = list([task('milk'), task('eggs')], { trash: [deletion(task('old', { at: { _: T - 50, title: T - 20 } }))] });
  const next = edit(base, content => {
    item(content, 'milk').title = 'Oat milk';
    content.tasks.push(task('bread'), content.trash.pop().entity);
    content.name = 'Food';
    return content;
  }, T + 100);
  assert.deepEqual(item(next, 'milk').at, { title: T + 100 });
  assert.equal(item(next, 'eggs').at, undefined);
  assert.deepEqual(item(next, 'bread').at, { _: T + 100 });
  // Undo is a new edit, not a copy put back.
  assert.deepEqual(item(next, 'old').at, { _: T + 100 });
  assert.deepEqual(next.at, { name: T + 100 });
  // Times the board carried along are not trusted: they are worked out from the saved version.
  const forged = stampSharedList(next, { ...next, tasks: next.tasks.map(entry => ({ ...entry, at: { _: T + 9e9 } })) }, T + 200);
  assert.deepEqual(forged, next);
});

test('contents a later Noticas added to a shared list are carried through an edit and a merge', () => {
  const base = { ...list([task('milk')]), people: { members: ['pat'] } };
  const next = edit(base, content => { delete content.people; item(content, 'milk').done = true; return content; }, T + 5);
  assert.deepEqual(next.people, { members: ['pat'] });
  assert.deepEqual(readSharedList(structuredClone(base), T).people, { members: ['pat'] });
  const cloud = { ...base, people: { members: ['pat', 'sam'] } };
  assert.deepEqual(merge(base, next, cloud).content.people, { members: ['pat', 'sam'] });
});

test('a shared list is checked as other people’s input when it arrives', () => {
  const good = list([task('milk', { reminder: { date: '2027-01-01' }, at: { title: T + 9 * DAY, _: T } })], {
    trash: [deletion(task('gone')), deletion(task('expired'), { deleted: T - 40 * DAY })], at: { name: T + 9 * DAY },
  });
  const read = readSharedList(structuredClone(good), T + DAY);
  // Reminders are personal and never come out of a shared list.
  assert.equal(read.tasks[0].reminder, undefined);
  // A time from a clock that runs ahead counts as the moment this device first saw it.
  assert.deepEqual(read.tasks[0].at, { title: T + DAY, _: T });
  assert.deepEqual(read.at, { name: T + DAY });
  assert.deepEqual(read.trash.map(entry => entry.entity.id), ['gone']);

  const invalid = [
    null, [], 'list', { ...good, version: 0 }, { ...good, name: '' }, { ...good, name: 'x'.repeat(41) }, { ...good, kind: 'tasks' },
    { ...good, tasks: 'none' }, { ...good, trash: undefined }, { ...good, tasks: [task('a'), task('a')] },
    { ...good, tasks: [{ id: 'a', title: 5, details: '', done: false }] }, { ...good, tasks: [task('a', { done: 'yes' })] },
    { ...good, tasks: [task('bad id!')] }, { ...good, tasks: [task('gone')] },
    { ...good, trash: [{ kind: 'list', entity: { id: 'l', name: 'L', tasks: [] }, index: 0 }] },
    { ...good, trash: [deletion(task('p'), { children: [task('c', { parentId: 'other' })] })] },
    { ...good, tasks: Array.from({ length: 501 }, (_, index) => task(`t${index}`)) },
    { ...good, tasks: Array.from({ length: 60 }, (_, index) => task(`t${index}`, { details: 'x'.repeat(10_000) })) },
  ];
  for (const value of invalid) assert.throws(() => readSharedList(structuredClone(value), T), InvalidSharedListError, JSON.stringify(value)?.slice(0, 80));
  assert.throws(() => readSharedList({ ...good, version: SHARED_LIST_VERSION + 1 }, T), NewerWorkspaceError);
  // An item of a kind this Noticas doesn't know is read as a task.
  assert.equal(readSharedList({ ...good, tasks: [task('a', { kind: 'task' })] }, T).tasks[0].kind, undefined);
  // An untitled item not marked as a note is given a task's form, so the list always passes.
  const fitted = readSharedList(list([{ id: 'n', title: '', details: 'Buy stamps', done: false }]), T);
  assert.equal(fitted.tasks[0].title, 'Buy stamps');
  // A list is version 2 while it holds a note, and 1 without.
  assert.equal(SHARED_LIST_VERSION, 2);
  assert.equal(readSharedList(structuredClone(good), T + DAY).version, 1);
  const withNote = readSharedList(list([task('milk'), { id: 'n', kind: 'note', title: '', details: 'Buy stamps', done: false }], { version: 2 }), T);
  assert.deepEqual([withNote.version, withNote.tasks[1].kind, withNote.tasks[1].title], [2, 'note', '']);
});

// TEMPORARY, with convertNotesLists: remove once every shared list has been saved as version 2.
test('a shared list saved when lists were for tasks or for notes has a notes list’s items marked as notes on arrival', () => {
  const old = list([
    { id: 'n', title: '', details: 'Gate code 4821', done: false, created: T, edited: T },
    { id: 'm', title: 'Milk', details: '', done: true, completedOrder: 1 },
  ], { kind: 'notes', trash: [deletion({ id: 'gone', title: '', details: 'Old note', done: false })] });
  const read = readSharedList(structuredClone(old), T + DAY);
  assert.equal(read.kind, undefined);
  assert.equal(read.version, 2);
  assert.deepEqual(read.tasks.map(entry => [entry.id, entry.kind, entry.done, entry.completedOrder]), [['n', 'note', false, undefined], ['m', 'note', false, undefined]]);
  assert.equal(read.trash[0].entity.kind, 'note');
  // A task list of that time is read as it was.
  const tasks = list([task('milk')], { trash: [deletion(task('gone'))] });
  assert.deepEqual(readSharedList(structuredClone(tasks), T + DAY), tasks);
});

test('turning an item into a note or a task merges with concurrent edits to it', () => {
  const base = list([task('milk'), task('eggs')]);
  const toNote = edit(base, next => { item(next, 'milk').kind = 'note'; return next; }, T + 10);
  const completed = edit(base, next => { Object.assign(item(next, 'milk'), { done: true, completedOrder: 1 }); return next; }, T + 20);
  // One side turned it into a note while the other completed it: it is a note, and open.
  for (const [device, cloud] of [[toNote, completed], [completed, toNote]]) {
    const { content } = merge(base, device, cloud);
    assert.equal(item(content, 'milk').kind, 'note');
    assert.equal(item(content, 'milk').done, false);
    assert.equal(content.version, 2);
  }
  // From a note, one side turns it into a task while the other edits its text: a task with the new text.
  const backToTask = edit(toNote, next => { delete item(next, 'milk').kind; return next; }, T + 30);
  const described = edit(toNote, next => { item(next, 'milk').details = 'Oat'; return next; }, T + 20);
  for (const [device, cloud] of [[backToTask, described], [described, backToTask]]) {
    const { content } = merge(toNote, device, cloud);
    assert.deepEqual([item(content, 'milk').kind, item(content, 'milk').details, content.version], [undefined, 'Oat', 1]);
  }
});

test('mergeSharedList returns content: null on overflow when existing items or list metadata were edited', () => {
  const big = (id, ch = 'x') => task(id, { details: ch.repeat(9_000) });
  // Base has 20 items (~180 KB); cloud adds 23 items so cloud is right under the 384 KB cap.
  const base = list(Array.from({ length: 20 }, (_, index) => big(`a${index}`)));
  const cloud = edit(base, next => {
    for (let index = 0; index < 23; index++) next.tasks.push(big(`c${index}`));
    return next;
  }, T + 5);

  // Case 1: device only edits existing items (growing details past 384 KB) — no new items at all.
  const editedOnly = edit(base, next => {
    for (let index = 0; index < 10; index++) next.tasks[index].details = 'e'.repeat(10_000);
    return next;
  }, T + 6);
  assert.deepEqual(merge(base, editedOnly, cloud), { content: null });

  // Case 2: device both edits an existing item AND adds new items that overflow the 500-item cap.
  const crowded = list(Array.from({ length: 499 }, (_, index) => task(`t${index}`)));
  const cloudOne = edit(crowded, next => { next.tasks.push(task('theirs')); return next; }, T + 5);
  const editedAndAdded = edit(crowded, next => {
    next.tasks[0].title = 'Important edit';
    next.tasks.push(task('mine'));
    return next;
  }, T + 6);
  assert.deepEqual(merge(crowded, editedAndAdded, cloudOne), { content: null });

  // Case 3: device renames the list AND adds new items that overflow.
  const renamedAndAdded = edit(crowded, next => {
    next.name = 'Renamed';
    next.tasks.push(task('mine'));
    return next;
  }, T + 6);
  assert.deepEqual(merge(crowded, renamedAndAdded, cloudOne), { content: null });
});

test('mergeSharedList unions concurrent image additions, honors deletions from base, and caps at MAX_IMAGES_PER_ITEM', () => {
  const img = id => ({ id, key: 'k'.repeat(43), width: 100, height: 100 });
  const i0 = img('00000000-0000-4000-8000-000000000000');
  const i1 = img('00000000-0000-4000-8000-000000000001');
  const i2 = img('00000000-0000-4000-8000-000000000002');
  const base = list([task('milk', { images: [i0] })]);

  // 1. Both collaborators concurrently add different photos -> both kept cleanly in deterministic order.
  const deviceAdd = edit(base, next => { item(next, 'milk').images = [i0, i1]; return next; }, T + 10);
  const cloudAdd = edit(base, next => { item(next, 'milk').images = [i0, i2]; return next; }, T + 20);
  const m1 = merge(base, deviceAdd, cloudAdd);
  const m2 = merge(base, cloudAdd, deviceAdd);
  assert.deepEqual(item(m1.content, 'milk').images.map(x => x.id), [i0.id, i2.id, i1.id]);
  assert.deepEqual(item(m2.content, 'milk').images, item(m1.content, 'milk').images);
  assert.equal(m1.clashes, undefined);
  assert.deepEqual(m1.content.trash, []);

  // 2. One side deletes a base image while the other adds a new image -> deletion honored and addition kept.
  const removedBase = edit(base, next => { delete item(next, 'milk').images; return next; }, T + 10);
  const m3 = merge(base, removedBase, cloudAdd);
  const m4 = merge(base, cloudAdd, removedBase);
  assert.deepEqual(item(m3.content, 'milk').images.map(x => x.id), [i2.id]);
  assert.deepEqual(item(m4.content, 'milk').images, item(m3.content, 'milk').images);

  // 3. Disjoint deletions of all base images leave `images` omitted (never []).
  const twoBase = list([task('milk', { images: [i0, i1] })]);
  const del0 = edit(twoBase, next => { item(next, 'milk').images = [i1]; return next; }, T + 10);
  const del1 = edit(twoBase, next => { item(next, 'milk').images = [i0]; return next; }, T + 20);
  assert.equal(item(merge(twoBase, del0, del1).content, 'milk').images, undefined);

  // 4. Union exceeding 10 images caps at MAX_IMAGES_PER_ITEM without failing list validation.
  const emptyBase = list([task('milk')]);
  const imgsA = Array.from({ length: 6 }, (_, n) => img(`10000000-0000-4000-8000-${String(n).padStart(12, '0')}`));
  const imgsB = Array.from({ length: 6 }, (_, n) => img(`20000000-0000-4000-8000-${String(n).padStart(12, '0')}`));
  const devMany = edit(emptyBase, next => { item(next, 'milk').images = imgsA; return next; }, T + 10);
  const cloudMany = edit(emptyBase, next => { item(next, 'milk').images = imgsB; return next; }, T + 20);
  const capped = merge(emptyBase, devMany, cloudMany);
  assert.equal(item(capped.content, 'milk').images.length, 10);
  assert.ok(readSharedList(structuredClone(capped.content), T + DAY));
});

// TEMPORARY, with convertNotesLists.
test('contents saved before lists held both have their items marked as notes, the list kind dropped', async () => {
  const { convertSharedListContent } = await import('../../core/src/shared-list.js');
  const content = {
    version: 1, name: 'Ideas', kind: 'notes',
    tasks: [{ id: 'a', title: 'Tent', details: '', done: true, reminder: '2030-01-01T09:00' }, { id: 'b', title: '', details: 'Stove', done: false }],
    trash: [{ kind: 'task', entity: { id: 'c', title: 'Gone', details: '', done: false }, index: 0 }],
  };
  convertSharedListContent(content);
  assert.equal(content.kind, undefined);
  assert.deepEqual(content.tasks.map(item => [item.kind, item.done, item.reminder]), [['note', false, undefined], ['note', false, undefined]]);
  assert.equal(content.trash[0].entity.kind, 'note');
  assert.equal(content.version, SHARED_LIST_VERSION);
  const plain = { version: 1, name: 'Jobs', tasks: [{ id: 'd', title: 'Call', details: '', done: false }], trash: [] };
  convertSharedListContent(plain);
  assert.equal(plain.tasks[0].kind, undefined);
  assert.equal(plain.version, 1);
});

test('subtasks survive when one collaborator deletes a parent task while another edits it', () => {
  const base = list([
    task('party', { title: 'Party' }),
    task('cake', { title: 'Buy cake', parentId: 'party' }),
    task('invites', { title: 'Send invites', parentId: 'party' }),
  ]);
  const edited = edit(base, next => {
    item(next, 'party').title = 'Birthday party';
    return next;
  }, T + 10);
  const deleted = edit(base, next => {
    const [parent, ...children] = next.tasks;
    next.tasks = [];
    next.trash = [{ kind: 'task', entity: parent, children, index: 0, deleted: T + 20 }];
    return next;
  }, T + 20);
  // Both merge directions preserve the parent and its subtasks.
  for (const [dev, cloud] of [[edited, deleted], [deleted, edited]]) {
    const merged = merge(base, dev, cloud);
    assert.ok(merged.content);
    assert.deepEqual(merged.content.tasks.map(t => t.id), ['party', 'cake', 'invites']);
    assert.equal(item(merged.content, 'party').title, 'Birthday party');
    assert.equal(item(merged.content, 'cake').parentId, 'party');
    assert.equal(item(merged.content, 'invites').parentId, 'party');
  }
});

test('readSharedList and mergeSharedList ignore __proto__, constructor, and prototype keys', () => {
  const payload = JSON.parse(
    '{"version":1,"name":"Shop","__proto__":{"polluted":true},"tasks":[{"id":"milk","title":"Milk","details":"","done":false,"__proto__":{"polluted":true},"constructor":{"bad":1},"at":{"__proto__":999,"title":1000}}],"trash":[]}',
  );
  const parsed = readSharedList(payload, T);
  assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
  assert.equal(Object.hasOwn(parsed, '__proto__'), false);
  assert.equal(parsed.polluted, undefined);
  assert.equal(Object.getPrototypeOf(parsed.tasks[0]), Object.prototype);
  assert.equal(Object.hasOwn(parsed.tasks[0], '__proto__'), false);
  assert.equal(Object.hasOwn(parsed.tasks[0], 'constructor'), false);
  assert.equal(parsed.tasks[0].polluted, undefined);
  assert.equal(Object.hasOwn(parsed.tasks[0].at ?? {}, '__proto__'), false);

  const base = list([task('milk', { title: 'Milk' })]);
  const evilCloud = JSON.parse(JSON.stringify(base));
  Object.defineProperty(evilCloud.tasks[0], '__proto__', { value: { injected: true }, enumerable: true, configurable: true });
  const merged = merge(base, base, evilCloud);
  assert.ok(merged.content);
  assert.equal(Object.getPrototypeOf(merged.content.tasks[0]), Object.prototype);
  assert.equal(merged.content.tasks[0].injected, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).injected, undefined);
});
