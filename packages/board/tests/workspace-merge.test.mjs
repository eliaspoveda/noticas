import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { exampleWorkspace } from './fixtures.mjs';
import { transition } from '../../core/src/model.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { createSync } from '../../core/src/sync.js';
import { encryptWorkspace, decryptWorkspaceSnapshot, newWorkspaceKey } from '../../core/src/workspace-crypto.js';

const decryptWorkspace = async (key, owner, row) => (await decryptWorkspaceSnapshot(key, owner, row)).workspace;

const act = (workspace, type, fields) => transition(workspace, { type, ...fields });
const task = workspace => workspace.categories[0].lists[0].tasks.find(({ id }) => id === 'draft');
const edit = (workspace, details) => act(workspace, 'task.edit', { listId: 'today', taskId: 'draft', title: task(workspace).title, details });
const add = (workspace, id, listId = 'today') => act(workspace, 'task.add', { listId, id, title: id });

test('merges independent fields and new tasks from both sides', () => {
  const base = exampleWorkspace();
  const device = add(edit(base, 'Updated on phone'), 'phone');
  const cloud = add(act(base, 'task.toggle', { listId: 'today', taskId: 'draft' }), 'laptop');
  const { workspace } = mergeWorkspace(base, device, cloud);
  assert.equal(task(workspace).details, 'Updated on phone');
  assert.equal(task(workspace).done, true);
  assert.deepEqual(workspace.categories[0].lists[0].tasks.map(item => item.id), ['phone', 'laptop', 'draft', 'review']);
  assert.equal(task(base).done, false);
});

test('combines a move with a task edit and preserves an independent deletion across a list move', () => {
  const base = exampleWorkspace();
  const moved = act(base, 'list.move', { listId: 'today', toCategoryId: 'personal', index: 1 });
  const device = act(edit(base, 'New details'), 'task.delete', { listId: 'today', taskId: 'review' });
  const { workspace } = mergeWorkspace(base, device, moved);
  assert.deepEqual(workspace.categories[1].lists[1].tasks.map(item => [item.id, item.details]), [['draft', 'New details']]);
  const restored = act(workspace, 'undo');
  assert.deepEqual(restored.categories[1].lists[1].tasks.map(item => item.id), ['draft', 'review']);
});

test('undo restores the original order after both sides delete tasks in one list', () => {
  const base = add(exampleWorkspace(), 'first');
  const device = act(base, 'task.delete', { listId: 'today', taskId: 'first' });
  const cloud = act(base, 'task.delete', { listId: 'today', taskId: 'draft' });
  const { workspace } = mergeWorkspace(base, device, cloud);
  const restored = act(act(workspace, 'undo'), 'undo');
  assert.deepEqual(restored.categories[0].lists[0].tasks, base.categories[0].lists[0].tasks);
});

test('reviews competing detail edits without discarding unrelated changes', () => {
  const base = exampleWorkspace();
  const device = add(edit(base, 'Phone version'), 'phone');
  const cloud = edit(act(base, 'list.rename', { listId: 'ideas', name: 'Inspiration' }), 'Laptop version');
  const { issues } = mergeWorkspace(base, device, cloud);
  assert.deepEqual(issues.map(({ field, device, cloud }) => [field, device, cloud]), [['Details', 'Phone version', 'Laptop version']]);
  const { workspace } = mergeWorkspace(base, device, cloud, new Map([[issues[0].id, { text: 'Combined' }]]));
  assert.equal(task(workspace).details, 'Combined');
  assert.equal(workspace.categories[0].lists[0].tasks[0].id, 'phone');
  assert.equal(workspace.categories[0].lists[1].name, 'Inspiration');
});

test('asks about a deleted list with new tasks and keeps unrelated edits in either outcome', () => {
  const base = exampleWorkspace();
  const device = act(base, 'list.delete', { listId: 'today' });
  const cloud = add(act(base, 'category.rename', { categoryId: 'personal', name: 'Home' }), 'laptop');
  const { issues } = mergeWorkspace(base, device, cloud);
  assert.deepEqual(issues.map(({ title, field }) => [title, field]), [['Today', 'Deletion']]);
  const keep = mergeWorkspace(base, device, cloud, new Map([[issues[0].id, 'cloud']])).workspace;
  assert.equal(keep.categories[0].lists[0].tasks[0].id, 'laptop');
  assert.equal(keep.categories[1].name, 'Home');
  assert.equal(keep.trash.length, 0);
  const remove = mergeWorkspace(base, device, cloud, new Map([[issues[0].id, 'device']])).workspace;
  assert.deepEqual(remove.categories[0].lists.map(list => list.id), ['ideas', 'later']);
  assert.equal(remove.categories[1].name, 'Home');
  assert.equal(remove.trash[0].entity.id, 'today');
});

test('deleting a category keeps a list moved out on another device and Undo does not duplicate it', () => {
  const base = exampleWorkspace();
  const device = act(edit(base, 'Keep this edit'), 'list.move', { listId: 'today', toCategoryId: 'personal', index: 1 });
  const cloud = act(base, 'category.delete', { categoryId: 'work' });
  const { issues } = mergeWorkspace(base, device, cloud);
  assert.deepEqual(issues.map(({ id }) => id), ['delete:work']);
  const { workspace } = mergeWorkspace(base, device, cloud, new Map([['delete:work', 'cloud']]));
  assert.deepEqual(workspace.categories, [device.categories[1]]);
  const restored = act(workspace, 'undo');
  assert.deepEqual(restored.categories[0].lists.map(list => list.id), ['ideas', 'later']);
  assert.deepEqual(restored.categories[1], device.categories[1]);
});

test('asks about contradictory reordering and keeps independent additions', () => {
  const base = exampleWorkspace();
  const device = act(base, 'list.move', { listId: 'ideas', index: 0 });
  const cloud = act(act(base, 'list.move', { listId: 'later', index: 1 }), 'list.add', { id: 'new', name: 'New' });
  const { issues } = mergeWorkspace(base, device, cloud);
  assert.deepEqual(issues.map(({ title, field }) => [title, field]), [['Work', 'Order']]);
  const { workspace } = mergeWorkspace(base, device, cloud, new Map([[issues[0].id, 'device']]));
  assert.deepEqual(workspace.categories[0].lists.map(list => list.id), ['ideas', 'new', 'today', 'later']);
});

test('encrypted sync merges from a persisted base and reviews a later overlapping edit', async t => {
  const owner = 'sync-test-owner';
  const base = exampleWorkspace();
  const key = await newWorkspaceKey();
  let row;
  let beforeWrite;
  let dropResponse = false;
  // Another device writes on top of the current snapshot, so its generation is one higher.
  const generationOf = ciphertext => ciphertext?.startsWith('v2.') ? Number(ciphertext.split('.')[1]) : 0;
  async function setCloud(workspace, generation = generationOf(row?.ciphertext) + 1) {
    const revision = crypto.randomUUID();
    row = { revision, ciphertext: await encryptWorkspace(key, owner, revision, workspace, generation) };
  }
  await setCloud(base);
  const client = { from: () => {
    const query = (type, values) => {
      const filters = new Map();
      return {
        eq(field, value) { filters.set(field, value); return this; },
        select() { return this; },
        async maybeSingle() {
          if (type === 'write' && beforeWrite) {
            const concurrent = beforeWrite;
            beforeWrite = null;
            await concurrent();
          }
          if (filters.has('revision') && filters.get('revision') !== row.revision) return { data: null };
          if (type === 'write') {
            row = values;
            if (dropResponse) {
              dropResponse = false;
              return { error: new Error('Connection lost after upload') };
            }
          }
          return { data: row };
        },
      };
    };
    return { select: () => query('read'), update: values => query('write', values) };
  } };

  const globals = new Map(['navigator', 'indexedDB'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: { open() {
    const result = {
      close() {},
      transaction() {
        const transaction = { objectStore: () => ({ get: () => ({ result: key }) }) };
        queueMicrotask(() => transaction.oncomplete());
        return transaction;
      },
    };
    const request = { result };
    queueMicrotask(() => request.onsuccess());
    return request;
  } } });
  t.after(() => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  const storage = Object.create({
    getItem(name) { return this[name] ?? null; },
    setItem(name, value) { this[name] = value; },
  });
  const storageKey = `noticas.account.${owner}.sync.v1`;
  storage.setItem(storageKey, JSON.stringify({ workspace: base, revision: row.revision, pending: null, sent: null }));
  function open() {
    const sync = createSync({ owner, storage, client, applyWorkspace() {}, canApply: () => true, changed() {} });
    t.after(() => sync.stop());
    return sync;
  }
  async function waitFor(sync, mode) {
    sync.wake();
    for (let i = 0; i < 100 && sync.status.mode !== mode; i++) await delay(10);
    assert.equal(sync.status.mode, mode, sync.status.detail);
  }
  const first = open();
  await first.start();
  await waitFor(first, 'synced');
  assert.ok(first.saveWorkspace(add(base, 'phone')));
  first.stop();

  const second = open();
  await setCloud(add(base, 'laptop'));
  beforeWrite = () => setCloud(add(add(base, 'laptop'), 'tablet'));
  await second.start();
  await waitFor(second, 'synced');
  assert.deepEqual(new Set(second.workspace.categories[0].lists[0].tasks.map(item => item.id)), new Set(['draft', 'review', 'phone', 'laptop', 'tablet']));
  assert.deepEqual(await decryptWorkspace(key, owner, row), second.workspace);

  const common = second.workspace;
  assert.ok(second.saveWorkspace(edit(common, 'Phone')));
  await setCloud(add(edit(common, 'Laptop'), 'another'));
  await waitFor(second, 'conflict');
  const { conflict } = second;
  assert.equal(conflict.issues.length, 1);
  assert.ok(second.resolveMerge(new Map([[conflict.issues[0].id, 'cloud']]), conflict));
  await waitFor(second, 'synced');
  assert.equal(task(second.workspace).details, 'Laptop');
  assert.equal(second.workspace.categories[0].lists[0].tasks[0].id, 'another');
  assert.equal(second.recoveries().length, 2);

  const synced = second.workspace;
  const sent = add(synced, 'sent');
  dropResponse = true;
  beforeWrite = () => assert.ok(second.saveWorkspace(add(sent, 'unsent')));
  assert.ok(second.saveWorkspace(sent));
  second.wake();
  for (let i = 0; i < 100 && dropResponse; i++) await delay(10);
  assert.equal(dropResponse, false);
  second.stop();
  assert.deepEqual(await decryptWorkspace(key, owner, row), sent);

  const third = open();
  await third.start();
  const sentRevision = row.revision;
  for (let i = 0; i < 100 && JSON.parse(storage.getItem(storageKey)).revision !== sentRevision; i++) await delay(10);
  assert.deepEqual(JSON.parse(storage.getItem(storageKey)).base.workspace, sent);
  await setCloud(add(sent, 'remote'));
  await waitFor(third, 'synced');
  assert.equal(third.workspace.categories[0].lists[0].tasks.filter(item => item.id === 'sent').length, 1);
  assert.deepEqual(third.workspace.categories[0].lists[0].tasks.slice(0, 2).map(item => item.id), ['unsent', 'remote']);

  third.stop();
  storage.setItem(storageKey, JSON.stringify({
    workspace: add(third.workspace, 'legacy-device'), revision: row.revision, pending: crypto.randomUUID(), sent: null,
  }));
  await setCloud(add(third.workspace, 'legacy-cloud'));
  const legacy = open();
  await legacy.start();
  await waitFor(legacy, 'conflict');
  assert.equal(legacy.conflict.issues, undefined);
  assert.equal(legacy.conflict.first, false);

  assert.ok(legacy.resolve('device', legacy.conflict));
  await waitFor(legacy, 'synced');
  let nearLimit = legacy.workspace;
  while (nearLimit.categories.length < 24) nearLimit = act(nearLimit, 'category.add', { name: 'Another category' });
  assert.ok(legacy.saveWorkspace(nearLimit));
  await waitFor(legacy, 'synced');
  const deviceAtLimit = act(nearLimit, 'category.add', { name: 'Device category' });
  const cloudAtLimit = act(nearLimit, 'category.add', { name: 'Cloud category' });
  assert.ok(legacy.saveWorkspace(deviceAtLimit));
  await setCloud(cloudAtLimit);
  await waitFor(legacy, 'conflict');
  assert.match(legacy.status.detail, /25 categories/);
  assert.deepEqual(legacy.workspace, deviceAtLimit);
  assert.deepEqual(await decryptWorkspace(key, owner, row), cloudAtLimit);

  await t.test('sync keeps an edited task moved out of a deleted list', async () => {
    legacy.stop();
    await setCloud(base);
    storage.setItem(storageKey, JSON.stringify({ workspace: base, revision: row.revision, pending: null, sent: null }));
    const sync = open();
    const removed = act(base, 'list.delete', { listId: 'today' });
    const moved = act(edit(base, 'Edited on the other device'), 'task.move', {
      listId: 'today', taskId: 'draft', toListId: 'ideas', index: 0,
    });
    assert.ok(sync.saveWorkspace(removed));
    await setCloud(moved);
    await sync.start();
    await waitFor(sync, 'conflict');

    const { conflict } = sync;
    assert.deepEqual(conflict.issues.map(({ id }) => id), ['delete:today']);
    assert.ok(sync.resolveMerge(new Map([['delete:today', 'device']]), conflict));
    await waitFor(sync, 'synced');

    const uploaded = await decryptWorkspace(key, owner, row);
    assert.deepEqual(uploaded.categories[0].lists.map(list => list.id), ['ideas', 'later']);
    assert.deepEqual(uploaded.categories[0].lists[0].tasks, moved.categories[0].lists[1].tasks);
    const restored = act(uploaded, 'undo');
    assert.deepEqual(restored.categories[0].lists[0].tasks.map(task => task.id), ['review']);
    assert.deepEqual(restored.categories[0].lists[1].tasks, moved.categories[0].lists[1].tasks);
  });
});

test('a child task edited on one side while the other deletes its parent is asked about, then kept or deleted once', () => {
  const base = act(exampleWorkspace(), 'task.subtask.add', { listId: 'today', taskId: 'draft', id: 'child', title: 'Child', details: '', done: false });
  const device = act(base, 'task.delete', { listId: 'today', taskId: 'draft' });
  assert.deepEqual(device.trash[0].children.map(child => child.id), ['child']);
  const cloud = act(base, 'task.edit', { listId: 'today', taskId: 'child', title: 'Child, edited', details: '' });
  assert.deepEqual(mergeWorkspace(base, device, cloud).issues.map(({ id }) => id), ['delete:child']);
  const ids = workspace => workspace.categories[0].lists[0].tasks.map(item => item.id);

  const kept = mergeWorkspace(base, device, cloud, new Map([['delete:child', 'cloud']])).workspace;
  assert.equal(ids(kept).includes('child'), true);
  assert.equal(kept.trash[0].children, undefined);
  assert.equal(ids(act(kept, 'undo')).filter(id => id === 'child').length, 1);

  const deleted = mergeWorkspace(base, device, cloud, new Map([['delete:child', 'device']])).workspace;
  assert.equal(ids(deleted).includes('child'), false);
  assert.deepEqual(ids(act(deleted, 'undo')), ['draft', 'child', 'review']);
});

const toggle = (workspace, taskId, extra = {}) => act(workspace, 'task.toggle', { listId: 'today', taskId, ...extra });
const today = workspace => workspace.categories[0].lists[0].tasks;

test('a task completed on both devices is merged without asking where it sits among the completed', () => {
  const base = add(exampleWorkspace(), 'other');
  // The phone completed another task first, so the two devices number the same completion differently.
  const device = toggle(toggle(base, 'other'), 'draft');
  const cloud = toggle(base, 'draft');
  assert.notEqual(task(device).completedOrder, task(cloud).completedOrder);
  const { workspace, issues } = mergeWorkspace(base, device, cloud);
  assert.equal(issues, undefined);
  assert.equal(task(workspace).done, true);
  assert.equal(task(workspace).completedOrder, task(device).completedOrder);
  // Reopened on one device while the other gave it a new place: it is open, and an open task keeps no place.
  const done = toggle(base, 'draft');
  const replaced = toggle(toggle(toggle(done, 'draft'), 'other'), 'draft');
  assert.notEqual(task(replaced).completedOrder, task(done).completedOrder);
  const reopened = mergeWorkspace(done, toggle(done, 'draft'), replaced);
  assert.equal(reopened.issues, undefined);
  assert.equal(task(reopened.workspace).done, false);
  assert.equal(task(reopened.workspace).completedOrder, undefined);
});

test('a repeating task completed on both devices gets one next occurrence, and nobody is asked', () => {
  const reminder = { date: '2026-12-01', repeat: { every: 1, unit: 'week' } };
  const base = act(exampleWorkspace(), 'task.reminder', { listId: 'today', taskId: 'draft', reminder });
  const now = '2026-12-06T10:00:00';
  const device = toggle(base, 'draft', { now, nextId: 'next-phone' });
  const cloud = toggle(base, 'draft', { now, nextId: 'next-laptop' });
  const { workspace, issues } = mergeWorkspace(base, device, cloud);
  assert.equal(issues, undefined);
  assert.deepEqual(today(workspace).map(item => item.id), ['next-phone', 'draft', 'review']);
  assert.equal(task(workspace).reminder.next, 'next-phone');
  // Reopening the merged task takes its one next occurrence back.
  assert.deepEqual(today(toggle(workspace, 'draft')).map(item => item.id), ['draft', 'review']);

  // A next occurrence that was already worked on is the one that stays, with the subtasks made for it.
  const sub = act(base, 'task.subtask.add', { listId: 'today', taskId: 'draft', title: 'Step' });
  const phone = toggle(sub, 'draft', { now, nextId: 'next-phone' });
  const laptop = act(toggle(sub, 'draft', { now, nextId: 'next-laptop' }), 'task.edit',
    { listId: 'today', taskId: 'next-laptop', title: 'Draft the brief', details: 'Changed on the laptop' });
  const kept = mergeWorkspace(sub, phone, laptop);
  assert.equal(kept.issues, undefined);
  const open = today(kept.workspace).filter(item => !item.done);
  assert.deepEqual(open.map(item => [item.title, item.parentId]), [['Draft the brief', undefined], ['Step', 'next-laptop']]);
  assert.equal(open[0].id, 'next-laptop');
  assert.equal(task(kept.workspace).reminder.next, 'next-laptop');

  // When both were worked on, both stay: neither device's work is dropped.
  const both = mergeWorkspace(sub, toggle(phone, 'next-phone', { now, nextId: 'after-phone' }), laptop);
  assert.equal(both.issues, undefined);
  assert.ok(['next-phone', 'next-laptop'].every(id => today(both.workspace).some(item => item.id === id)));

  // A reminder the two devices set differently is still asked about, by its date rather than a hidden field.
  const later = act(base, 'task.reminder', { listId: 'today', taskId: 'draft', reminder: { ...reminder, date: '2026-12-02' } });
  const latest = act(base, 'task.reminder', { listId: 'today', taskId: 'draft', reminder: { ...reminder, date: '2026-12-03' } });
  const differing = mergeWorkspace(base, toggle(latest, 'draft', { now, nextId: 'next-phone' }), toggle(later, 'draft', { now, nextId: 'next-laptop' }));
  assert.deepEqual(differing.issues.map(issue => issue.field), ['Reminder']);
  assert.notEqual(differing.issues[0].device, differing.issues[0].cloud);
});

test('merging a repeating task completed on both devices preserves copies with added images, subtask edits, reminder edits, or moves', async () => {
  const { newImage } = await import('../src/core.js');
  const reminder = { date: '2026-12-01', time: '09:00', repeat: { every: 1, unit: 'week' } };
  let base = act(exampleWorkspace(), 'task.reminder', { listId: 'today', taskId: 'draft', reminder });
  base = act(base, 'task.subtask.add', { listId: 'today', taskId: 'draft', id: 'sub-base', title: 'Step' });
  const now = '2026-12-06T10:00:00';
  const phone = toggle(base, 'draft', { now, nextId: 'next-phone' });
  const laptopDone = toggle(base, 'draft', { now, nextId: 'next-laptop' });
  const laptopSubId = today(laptopDone).find(t => t.parentId === 'next-laptop').id;

  // 1. Cloud copy has an attached image -> must be kept (phone's untouched copy dropped instead).
  const withImg = act(laptopDone, 'task.images', { listId: 'today', taskId: 'next-laptop', images: [newImage(100, 100)] });
  const m1 = mergeWorkspace(base, phone, withImg);
  assert.equal(m1.issues, undefined);
  assert.ok(today(m1.workspace).some(t => t.id === 'next-laptop' && t.images?.length === 1), 'cloud copy with image must survive');

  // 2. Cloud copy has an added subtask -> must be kept.
  const withSub = act(laptopDone, 'task.subtask.add', { listId: 'today', taskId: 'next-laptop', id: 'sub-new', title: 'New step' });
  const m2 = mergeWorkspace(base, phone, withSub);
  assert.equal(m2.issues, undefined);
  assert.ok(today(m2.workspace).some(t => t.id === 'sub-new'), 'cloud copy with added subtask must survive');

  // 3. Cloud copy has an edited subtask -> must be kept.
  const withEditedSub = act(laptopDone, 'task.edit', { listId: 'today', taskId: laptopSubId, title: 'Edited step', details: '' });
  const m3 = mergeWorkspace(base, phone, withEditedSub);
  assert.equal(m3.issues, undefined);
  assert.ok(today(m3.workspace).some(t => t.id === laptopSubId && t.title === 'Edited step'), 'cloud copy with edited subtask must survive');

  // 4. Cloud copy has an edited reminder (date/time/repeat or snooze) -> must be kept.
  const withEditedRem = act(laptopDone, 'task.reminder', { listId: 'today', taskId: 'next-laptop', reminder: { date: '2026-12-15', time: '14:00', repeat: reminder.repeat } });
  const m4 = mergeWorkspace(base, phone, withEditedRem);
  assert.equal(m4.issues, undefined);
  assert.ok(today(m4.workspace).some(t => t.id === 'next-laptop' && t.reminder?.time === '14:00'), 'cloud copy with edited reminder must survive');

  // 5. Cloud copy was moved to another list -> must be kept in that destination list.
  const moved = act(laptopDone, 'task.move', { listId: 'today', taskId: 'next-laptop', toListId: 'later', index: 0 });
  const m5 = mergeWorkspace(base, phone, moved);
  assert.equal(m5.issues, undefined);
  const laterTasks = m5.workspace.categories[0].lists.find(l => l.id === 'later').tasks;
  assert.ok(laterTasks.some(t => t.id === 'next-laptop'), 'cloud copy moved to another list must survive');
});

test('keeps task deleted from a list moved out of a concurrently deleted category in undo history', () => {
  const base = exampleWorkspace();
  const movedAndDeleted = act(
    act(base, 'list.move', { listId: 'today', toCategoryId: 'personal', index: 0 }),
    'task.delete', { categoryId: 'personal', listId: 'today', taskId: 'draft' },
  );
  const deletedCategory = act(base, 'category.delete', { categoryId: 'work' });

  for (const [device, cloud, choice] of [
    [movedAndDeleted, deletedCategory, 'cloud'],
    [deletedCategory, movedAndDeleted, 'device'],
  ]) {
    const merged = mergeWorkspace(base, device, cloud, new Map([['delete:work', choice]]));
    assert.equal(merged.issues, undefined);
    const entry = merged.workspace.trash.find(t => t.entity.id === 'draft');
    assert.ok(entry, `deleted task from moved-out list must remain in standalone trash (${choice})`);
    assert.equal(entry.categoryId, 'personal');
    assert.equal(entry.listId, 'today');

    const afterCategoryUndo = act(merged.workspace, 'undo');
    const restored = act(afterCategoryUndo, 'undo');
    const today = restored.categories.find(c => c.id === 'personal').lists.find(l => l.id === 'today');
    assert.ok(today.tasks.some(t => t.id === 'draft'), `undo must restore deleted task into moved-out list (${choice})`);
  }
});

test('each item takes the form of its own kind when turning it into a note or a task merges with concurrent edits', () => {
  // One device turns a task into a note while the other gives it a reminder and a subtask.
  const base = exampleWorkspace();
  const turnedIntoNote = act(base, 'task.kind', { listId: 'today', taskId: 'draft', kind: 'note', now: 1_800_000_000_000 });
  const remindedAndNested = act(
    act(base, 'task.reminder', { listId: 'today', taskId: 'draft', reminder: { date: '2026-12-20' } }),
    'task.subtask.add', { listId: 'today', taskId: 'draft', id: 'outline', title: 'Outline' },
  );
  const merged = mergeWorkspace(base, turnedIntoNote, remindedAndNested);
  assert.equal(merged.issues, undefined);
  assert.ok(merged.workspace, 'merge must succeed instead of failing validateState');
  const today = merged.workspace.categories[0].lists.find(l => l.id === 'today');
  const note = today.tasks.find(t => t.id === 'draft');
  assert.equal(note.kind, 'note');
  assert.deepEqual(note.reminder, { date: '2026-12-20' });
  assert.equal(note.done, false);
  // The subtask added under it stands on its own as a task.
  const outline = today.tasks.find(t => t.id === 'outline');
  assert.equal(outline.kind, undefined);
  assert.equal(outline.parentId, undefined);
  assert.equal(merged.workspace.version, 11);

  // A note turned into a task on one device while the other empties its title: the task takes its first line.
  const notesBase = act(exampleWorkspace(), 'task.add', {
    listId: 'today', id: 'note-1', kind: 'note', title: 'Named', details: 'First line becomes title\nRest of note', now: 1_800_000_000_000,
  });
  const turnedIntoTask = act(notesBase, 'task.kind', { listId: 'today', taskId: 'note-1', kind: 'task' });
  const untitled = act(notesBase, 'task.edit', { listId: 'today', taskId: 'note-1', title: '', details: 'First line becomes title\nRest of note' });
  const mergedTask = mergeWorkspace(notesBase, turnedIntoTask, untitled);
  assert.equal(mergedTask.issues, undefined);
  assert.ok(mergedTask.workspace);
  const task = mergedTask.workspace.categories[0].lists.find(l => l.id === 'today').tasks.find(t => t.id === 'note-1');
  assert.equal(task.kind, undefined);
  assert.equal(task.title, 'First line becomes title');
  assert.equal(task.details, 'Rest of note');
  assert.equal(task.created, undefined);
  assert.equal(task.edited, undefined);
});

test('a subtask added while another device moves its parent follows the parent to the new list', () => {
  const base = exampleWorkspace();
  const addedSubtask = act(base, 'task.subtask.add', { listId: 'today', taskId: 'draft', id: 'sub-new', title: 'New subtask' });
  const movedParent = act(base, 'task.move', { listId: 'today', taskId: 'draft', toListId: 'ideas', index: 0, withSubtasks: true });
  const merged = mergeWorkspace(base, addedSubtask, movedParent);
  assert.equal(merged.issues, undefined);
  assert.ok(merged.workspace);
  const today = merged.workspace.categories[0].lists.find(l => l.id === 'today');
  const ideas = merged.workspace.categories[0].lists.find(l => l.id === 'ideas');
  assert.equal(today.tasks.some(t => t.id === 'sub-new'), false);
  const sub = ideas.tasks.find(t => t.id === 'sub-new');
  assert.ok(sub, 'subtask must move to the destination list with its parent');
  assert.equal(sub.parentId, 'draft');
});

test('renaming a repeating task before completing it keeps the new title on the next occurrence regardless of merge order', () => {
  const base = act(exampleWorkspace(), 'task.reminder', {
    listId: 'today', taskId: 'draft',
    reminder: { date: '2026-06-01', time: '09:00', repeat: { every: 1, unit: 'month', start: '2026-06-01' } },
  });
  const dev1 = act(base, 'task.toggle', { listId: 'today', taskId: 'draft', nextId: 'next-1', now: '2026-06-01T10:00:00Z' });
  const dev2 = act(
    act(base, 'task.edit', { listId: 'today', taskId: 'draft', title: 'Pay rent 950' }),
    'task.toggle', { listId: 'today', taskId: 'draft', nextId: 'next-2', now: '2026-06-01T10:00:00Z' },
  );
  // Device 1 merges first (device didn't rename, cloud did)
  const merged1 = mergeWorkspace(base, dev1, dev2);
  assert.equal(merged1.issues, undefined);
  const tasks1 = merged1.workspace.categories[0].lists.find(l => l.id === 'today').tasks;
  const open1 = tasks1.filter(t => !t.done && t.reminder?.repeat);
  assert.equal(open1.length, 1);
  assert.equal(open1[0].title, 'Pay rent 950');
  // Device 2 merges first (device renamed, cloud didn't)
  const merged2 = mergeWorkspace(base, dev2, dev1);
  assert.equal(merged2.issues, undefined);
  const tasks2 = merged2.workspace.categories[0].lists.find(l => l.id === 'today').tasks;
  const open2 = tasks2.filter(t => !t.done && t.reminder?.repeat);
  assert.equal(open2.length, 1);
  assert.equal(open2[0].title, 'Pay rent 950');
});

test('mergeWorkspace ignores __proto__, constructor, and prototype keys on top-level and reminder maps', () => {
  const base = exampleWorkspace();
  const device = JSON.parse(JSON.stringify(base));
  const cloud = JSON.parse(JSON.stringify(base));
  Object.defineProperty(cloud, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
  cloud.categories[0].lists[0].reminders = JSON.parse('{"__proto__":{"date":"2026-06-01"},"constructor":{"date":"2026-06-02"}}');
  const merged = mergeWorkspace(base, device, cloud);
  assert.equal(merged.issues, undefined);
  assert.ok(merged.workspace);
  assert.equal(Object.getPrototypeOf(merged.workspace), Object.prototype);
  assert.equal(Object.hasOwn(merged.workspace, '__proto__'), false);
  assert.equal(merged.workspace.polluted, undefined);
  assert.equal(({}).polluted, undefined);
});

test('sync treats PostgREST 5xx and transient Postgres errors as waiting, and 4xx auth/limit errors as error', async t => {
  const owner = 'sync-error-owner';
  const base = exampleWorkspace();
  const key = await newWorkspaceKey();
  const revision = crypto.randomUUID();
  const row = { revision, ciphertext: await encryptWorkspace(key, owner, revision, base, 1) };

  const cases = [
    {
      name: 'rpc 500 with statement timeout code 57014',
      rpcResponse: { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null }, status: 500 },
      expectedMode: 'waiting',
    },
    {
      name: 'rpc 503 with PGRST000 code',
      rpcResponse: { data: null, error: { code: 'PGRST000', message: 'Could not query the database', details: null, hint: null }, status: 503 },
      expectedMode: 'waiting',
    },
    {
      name: 'table select 502 with error code',
      tableResponse: { data: null, error: { code: 'XX000', message: 'Bad Gateway', details: null, hint: null }, status: 502 },
      expectedMode: 'waiting',
    },
    {
      name: 'table select 429 rate limit with error code',
      tableResponse: { data: null, error: { code: 'PGRST999', message: 'Too Many Requests', details: null, hint: null }, status: 429 },
      expectedMode: 'waiting',
    },
    {
      name: 'table select statement timeout 57014 without HTTP status',
      tableResponse: { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null } },
      expectedMode: 'waiting',
    },
    {
      name: 'table select 401 JWT expired stays error',
      tableResponse: { data: null, error: { code: 'PGRST301', message: 'JWT expired', details: null, hint: null }, status: 401 },
      expectedMode: 'error',
    },
    {
      name: 'upload 504 gateway timeout with code is waiting',
      uploadResponse: { data: null, error: { code: '57014', message: 'Gateway Timeout', details: null, hint: null }, status: 504 },
      expectedMode: 'waiting',
    },
    {
      name: 'upload 400 ciphertext size constraint stays error',
      uploadResponse: { data: null, error: { code: '23514', message: 'new row violates check constraint "noticas_workspaces_ciphertext_size"', details: null, hint: null }, status: 400 },
      expectedMode: 'error',
    },
  ];

  for (const tc of cases) {
    await t.test(tc.name, async () => {
      const storage = Object.create({
        getItem(name) { return this[name] ?? null; },
        setItem(name, value) { this[name] = value; },
      });
      const storageKey = `noticas.account.${owner}.sync.v1`;
      storage.setItem(storageKey, JSON.stringify({
        workspace: tc.uploadResponse ? add(base, 'pending-task') : base,
        revision,
        generation: 1,
        pending: tc.uploadResponse ? crypto.randomUUID() : null,
        sent: null,
        keyVerified: true,
        base: tc.uploadResponse ? { revision, workspace: base } : undefined,
      }));
      const client = {
        ...(tc.rpcResponse ? { rpc: async () => tc.rpcResponse } : {}),
        from: () => {
          const query = type => ({
            eq() { return this; },
            select() { return this; },
            async maybeSingle() {
              if (type === 'write' && tc.uploadResponse) return tc.uploadResponse;
              if (tc.tableResponse) return tc.tableResponse;
              return { data: row, error: null, status: 200 };
            },
          });
          return {
            select: () => query('read'),
            update: () => query('write'),
            insert: () => query('write'),
          };
        },
      };
      const sync = createSync({
        owner, storage, client,
        readKey: async () => key,
        online: () => true,
        applyWorkspace() {}, canApply: () => true, changed() {},
      });
      try {
        await sync.start();
        await sync.refresh();
        assert.equal(sync.status.mode, tc.expectedMode, `got ${JSON.stringify(sync.status)}`);
        if (tc.expectedMode === 'waiting') {
          assert.match(sync.status.detail, /will retry/);
        }
      } finally {
        sync.stop();
      }
    });
  }
});

test('resolveDiffs succeeds when a list was moved into a cloud-only category and user picks the cloud category', async () => {
  const owner = 'sync-diff-owner';
  const base = exampleWorkspace();
  const key = await newWorkspaceKey();
  const device = add(base, 'device-only-task');
  const cloudWithCat = act(
    act(base, 'category.add', { id: 'cloud-cat', name: 'Cloud Only' }),
    'list.move', { categoryId: 'work', listId: 'today', toCategoryId: 'cloud-cat', index: 0 },
  );
  const cloudRev = crypto.randomUUID();
  let row = { revision: cloudRev, ciphertext: await encryptWorkspace(key, owner, cloudRev, cloudWithCat, 2) };
  const client = {
    from: () => {
      const query = (type, values) => ({
        eq() { return this; },
        select() { return this; },
        async maybeSingle() {
          if (type === 'write') row = values;
          return { data: row, error: null, status: 200 };
        },
      });
      return {
        select: () => query('read'),
        update: values => query('write', values),
        insert: values => query('write', values),
      };
    },
  };
  const storage = Object.create({
    getItem(name) { return this[name] ?? null; },
    setItem(name, value) { this[name] = value; },
  });
  const storageKey = `noticas.account.${owner}.sync.v1`;
  // No merge base -> triggers diff-based conflict resolution (resolveDiffs).
  storage.setItem(storageKey, JSON.stringify({
    workspace: device, revision: crypto.randomUUID(), generation: 1, pending: crypto.randomUUID(), sent: null, keyVerified: true,
  }));
  const sync = createSync({
    owner, storage, client,
    readKey: async () => key,
    online: () => true,
    applyWorkspace() {}, canApply: () => true, changed() {},
  });
  try {
    await sync.start();
    await sync.refresh();
    assert.equal(sync.status.mode, 'conflict');
    assert.equal(sync.conflict.issues, undefined);
    const choices = new Map([
      ['cat:cloud-cat', 'cloud'],
      ['list:today', 'cloud'],
      ['task:device-only-task', 'device'],
    ]);
    assert.equal(sync.resolveDiffs(choices, sync.conflict), true);
    const cloudCat = sync.workspace.categories.find(c => c.id === 'cloud-cat');
    assert.ok(cloudCat);
    assert.deepEqual(cloudCat.lists.map(l => l.id), ['today']);
    assert.ok(cloudCat.lists[0].tasks.some(t => t.id === 'device-only-task'));
  } finally {
    sync.stop();
  }
});
