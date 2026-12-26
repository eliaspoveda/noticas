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
