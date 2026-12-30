import assert from 'node:assert/strict';
import test from 'node:test';
import { showSyncDialog, workspaceCount, workspaceDifferences } from '../src/sync-dialog.js';
import { combineByChoice, workspaceUpdatedAt } from '../src/core.js';

const task = (id, fields = {}) => ({ id, title: id, details: '', done: false, ...fields });
const workspace = categories => ({ version: 1, selectedId: categories[0]?.id ?? '', haptics: true, trash: [], categories });

test('reports tasks only on device, only in cloud, and edited on both sides', () => {
  const device = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a', { title: 'Buy oat milk', done: true }), task('b', { title: 'Local only' })] },
        { id: 'l2', name: 'Later', tasks: [] },
      ],
    },
  ]);
  const cloud = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a', { title: 'Buy soy milk', done: false }), task('c', { title: 'Cloud only' })] },
        { id: 'l2', name: 'Later', tasks: [] },
      ],
    },
  ]);

  const diffs = workspaceDifferences(device, cloud);
  assert.equal(diffs.length, 3);
  assert.deepEqual(diffs[0], {
    id: 'task:a',
    title: 'Buy oat milk',
    context: 'Personal › Today',
    device: 'Title: Buy oat milk\nCompleted',
    cloud: 'Title: Buy soy milk\nOpen',
  });
  assert.deepEqual(diffs[1], {
    id: 'task:b',
    title: 'Local only',
    context: 'Personal › Today',
    device: 'Local only',
    cloud: 'Not in cloud',
  });
  assert.deepEqual(diffs[2], {
    id: 'task:c',
    title: 'Cloud only',
    context: 'Personal › Today',
    device: 'Not on this device',
    cloud: 'Cloud only',
  });
});

test('summarizes whole categories and lists only on one side without repeating their children', () => {
  const device = workspace([
    { id: 'c1', name: 'Personal', lists: [{ id: 'l1', name: 'Today', tasks: [task('a', { title: 'Same' })] }] },
    { id: 'c2', name: 'Work', lists: [{ id: 'l2', name: 'Inbox', tasks: [task('b'), task('c')] }] },
  ]);
  const cloud = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a', { title: 'Same' })] },
        { id: 'l3', name: 'Shopping', tasks: [task('d')] },
      ],
    },
  ]);

  const diffs = workspaceDifferences(device, cloud);
  assert.deepEqual(diffs, [
    { id: 'cat:c2', title: 'Work', context: 'Category', device: '1 list, 2 items', cloud: 'Not in cloud' },
    { id: 'list:l3', title: 'Shopping', context: 'Personal · List', device: 'Not on this device', cloud: '1 task' },
  ]);
});

test('identical content reports no differences', () => {
  const one = workspace([{ id: 'c1', name: 'Personal', lists: [{ id: 'l1', name: 'Today', tasks: [task('a', { reminder: { date: '2027-01-10', time: '09:00', next: 123 } })] }] }]);
  const two = workspace([{ id: 'c1', name: 'Personal', lists: [{ id: 'l1', name: 'Today', tasks: [task('a', { reminder: { date: '2027-01-10', time: '09:00', next: 999 } })] }] }]);
  assert.deepEqual(workspaceDifferences(one, two), []);
});

test('combineByChoice applies mixed per-item selections cleanly', () => {
  const device = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a', { title: 'Device title', done: true }), task('b', { title: 'Device only' })] },
      ],
    },
  ]);
  const cloud = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a', { title: 'Cloud title', done: false }), task('c', { title: 'Cloud only' })] },
      ],
    },
  ]);

  const choices = new Map([
    ['task:a', 'cloud'],
    ['task:b', 'device'],
    ['task:c', 'cloud'],
  ]);
  const { workspace: combined } = combineByChoice(device, cloud, choices, 1_790_000_000_000);
  assert.ok(combined);
  const titles = combined.categories[0].lists[0].tasks.map(t => t.title);
  assert.deepEqual(titles, ['Cloud title', 'Device only', 'Cloud only']);
  assert.equal(workspaceUpdatedAt(combined), 1_790_000_000_000);
});

test('combineByChoice handles a list moved into a cloud-only category without duplicating it', () => {
  const device = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('t1', { title: 'Device edit' })] },
        { id: 'l-dev', name: 'Device Only', tasks: [] },
      ],
    },
  ]);
  const cloud = workspace([
    { id: 'c1', name: 'Personal', lists: [] },
    {
      id: 'c2', name: 'Cloud Folder', lists: [
        { id: 'l1', name: 'Today Renamed', tasks: [task('t1', { title: 'Cloud edit' })] },
        { id: 'l-cld', name: 'Cloud Only', tasks: [task('t2', { title: 'In cloud folder' })] },
      ],
    },
  ]);

  // Picking cloud for the cloud-only category and the moved list (while keeping l-dev and device's task edit).
  const moveChoices = new Map([
    ['cat:c2', 'cloud'],
    ['list:l1', 'cloud'],
    ['list:l-dev', 'device'],
    ['task:t1', 'device'],
  ]);
  const moved = combineByChoice(device, cloud, moveChoices, 1_790_000_000_000);
  assert.ok(moved.workspace, 'combineByChoice must succeed when moving a list into a cloud-only category');
  const c1 = moved.workspace.categories.find(c => c.id === 'c1');
  const c2 = moved.workspace.categories.find(c => c.id === 'c2');
  assert.deepEqual(c1.lists.map(l => l.id), ['l-dev']);
  assert.deepEqual(c2.lists.map(l => l.id), ['l-cld', 'l1']);
  const l1 = c2.lists.find(l => l.id === 'l1');
  assert.equal(l1.name, 'Today Renamed');
  assert.equal(l1.tasks.find(t => t.id === 't1').title, 'Device edit');

  // Picking cloud for the cloud-only category but device for the moved list must keep l1 in c1 without duplicating it in c2.
  const keepChoices = new Map([
    ['cat:c2', 'cloud'],
    ['list:l1', 'device'],
    ['list:l-dev', 'device'],
    ['task:t1', 'device'],
  ]);
  const kept = combineByChoice(device, cloud, keepChoices, 1_790_000_000_000);
  assert.ok(kept.workspace, 'combineByChoice must succeed when keeping a list on device while adding cloud-only category');
  assert.deepEqual(kept.workspace.categories.find(c => c.id === 'c1').lists.map(l => l.id), ['l1', 'l-dev']);
  assert.deepEqual(kept.workspace.categories.find(c => c.id === 'c2').lists.map(l => l.id), ['l-cld']);
});

test('combineByChoice handles a task moved into a cloud-only list and rescuing a list from a dropped device-only category', () => {
  const device = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('t1', { title: 'Moved task' })] },
      ],
    },
    {
      id: 'c-dev', name: 'Device Only Cat', lists: [
        { id: 'l-shared', name: 'Shared List', tasks: [task('t-keep', { title: 'Keep me' })] },
      ],
    },
  ]);
  const cloud = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [] },
        { id: 'l-cld', name: 'Cloud List', tasks: [task('t1', { title: 'Moved task (cloud)' })] },
        { id: 'l-shared', name: 'Shared List (cloud)', tasks: [task('t-keep', { title: 'Keep me' })] },
      ],
    },
  ]);

  const choices = new Map([
    ['cat:c-dev', 'cloud'],
    ['list:l-cld', 'cloud'],
    ['list:l-shared', 'cloud'],
    ['task:t1', 'cloud'],
  ]);
  const combined = combineByChoice(device, cloud, choices, 1_790_000_000_000);
  assert.ok(combined.workspace, 'combineByChoice must not duplicate moved tasks or drop rescued lists');
  assert.equal(combined.workspace.categories.some(c => c.id === 'c-dev'), false);
  const c1 = combined.workspace.categories.find(c => c.id === 'c1');
  assert.deepEqual(c1.lists.find(l => l.id === 'l1').tasks, []);
  assert.deepEqual(c1.lists.find(l => l.id === 'l-cld').tasks.map(t => [t.id, t.title]), [['t1', 'Moved task (cloud)']]);
  const rescued = c1.lists.find(l => l.id === 'l-shared');
  assert.ok(rescued, 'list chosen as cloud must be rescued when its device-only category is dropped');
  assert.equal(rescued.name, 'Shared List (cloud)');
  assert.deepEqual(rescued.tasks.map(t => t.id), ['t-keep']);
});

test('workspaceCount skips shared list tasks so device and cloud counts match', () => {
  const device = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a'), task('b')] },
        { id: 'l2', name: 'Shared', sharedId: 's1', tasks: [task('s-a'), task('s-b'), task('s-c')] },
      ],
    },
  ]);
  const cloud = workspace([
    {
      id: 'c1', name: 'Personal', lists: [
        { id: 'l1', name: 'Today', tasks: [task('a'), task('b')] },
        { id: 'l2', name: 'Shared', sharedId: 's1', tasks: [] },
      ],
    },
  ]);

  assert.equal(workspaceCount(device), '1 category, 2 tasks');
  assert.equal(workspaceCount(cloud), '1 category, 2 tasks');
});

test('showSyncDialog opens fullscreen with a close button for conflicts and compact modal for status', () => {
  const stubDialog = {
    querySelector: () => ({ focus() {}, onclick: null }),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const device = workspace([{ id: 'c1', name: 'Notes', lists: [{ id: 'l1', name: 'Today', tasks: [task('a', { title: 'One' })] }] }]);
  const cloud = workspace([{ id: 'c2', name: 'Personal', lists: [{ id: 'l2', name: 'Inbox', tasks: [task('b', { title: 'Two' })] }] }]);

  let conflictHtml = '';
  showSyncDialog({
    sync: {
      status: { label: 'Needs review', mode: 'conflict', detail: '', error: '' },
      conflict: { workspace: cloud, older: true, updatedAt: 1_790_000_000_000 },
      updatedAt: 1_789_000_000_000,
    },
    workspace: device,
    dialog: stubDialog,
    open: html => { conflictHtml = html; },
    close() {},
    download: async () => 0,
  });
  assert.match(conflictHtml, /class="compact-dialog compact-dialog-fullscreen"/);
  assert.match(conflictHtml, /data-dialog-control="close"/);
  assert.match(conflictHtml, /<span class="sync-change-side"><input type="radio"/);

  let statusHtml = '';
  showSyncDialog({
    sync: {
      status: { label: 'Syncing', mode: 'idle', detail: 'Up to date', error: '' },
      conflict: null,
    },
    workspace: device,
    dialog: stubDialog,
    open: html => { statusHtml = html; },
    close() {},
    download: async () => 0,
  });
  assert.match(statusHtml, /class="compact-dialog compact-dialog-wide"/);
  assert.doesNotMatch(statusHtml, /compact-dialog-fullscreen/);
});
