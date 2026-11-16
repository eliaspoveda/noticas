import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  emptyState, parseBackup, serializeBackup, transition, validateState,
  MAX_WORKSPACE_BYTES, MAX_WORKSPACE_CIPHERTEXT_BYTES, MAX_WORKSPACE_GENERATION, WorkspaceLimitError,
  decryptWorkspace, encryptWorkspace, newWorkspaceKey,
} from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

const items = (count, create) => Array.from({ length: count }, (_, i) => create(i));
const category = (id, lists = []) => ({ id, name: id, lists });
const list = (id, count = 0) => ({
  id, name: id, tasks: items(count, i => ({ id: `${id}-${i}`, title: 'Task', details: '', done: true })),
});
const workspace = (...categories) => ({ ...emptyState(), categories, selectedId: categories[0].id });

test('creation and backup restore enforce each count limit, including completed tasks', () => {
  const cases = [
    [workspace(...items(24, i => category(`category-${i}`))), { type: 'category.add', name: 'New' }, /25 categories/,
      state => state.categories.push(category('extra-category'))],
    [workspace(category('home', items(29, i => list(`list-${i}`)))), { type: 'list.add', name: 'New' }, /30 lists/,
      state => state.categories[0].lists.push(list('extra-list'))],
    [workspace(category('home', [list('today', 499)])), { type: 'task.add', listId: 'today', title: 'New' }, /500 tasks/,
      state => state.categories[0].lists[0].tasks.push(...list('extra', 1).tasks)],
    [workspace(category('home', [500, 500, 500, 499, 0].map((count, i) => list(`list-${i}`, count)))),
      { type: 'task.add', listId: 'list-4', title: 'New' }, /2,000 tasks/,
      state => state.categories[0].lists[4].tasks.push(...list('extra', 1).tasks)],
  ];
  for (const [base, action, message, exceed] of cases) {
    const full = transition(base, action);
    assert.deepEqual(parseBackup(serializeBackup(full)), full);
    assert.throws(() => transition(full, action), message);
    exceed(full);
    assert.equal(validateState(full), false);
    assert.throws(() => parseBackup(serializeBackup(full)), message);
  }
});

test('moves and undo preserve existing content when the destination is full', () => {
  const board = workspace(category('home', [list('source', 1), list('full', 500)]),
    category('work', items(30, i => list(`work-${i}`))));
  assert.throws(() => transition(board, { type: 'task.move', listId: 'source', taskId: 'source-0', toListId: 'full', index: 0 }), /500 tasks/);
  assert.throws(() => transition(board, { type: 'list.move', listId: 'source', toCategoryId: 'work', index: 0 }), /30 lists/);
  const deleted = transition(board, { type: 'task.delete', listId: 'full', taskId: 'full-0' });
  const fullAgain = transition(deleted, { type: 'task.add', listId: 'full', title: 'Replacement' });
  assert.throws(() => transition(fullAgain, { type: 'undo' }), /500 tasks/);
  assert.equal(fullAgain.trash[0].entity.id, 'full-0');
  assert.equal(board.categories[0].lists[0].tasks[0].id, 'source-0');
});

test('UTF-8 backup bytes, encrypted bytes and the database constraint share a boundary', async () => {
  const board = workspace(category('home', [list('notes', 35)]));
  const tasks = board.categories[0].lists[0].tasks;
  for (const task of tasks.slice(1)) task.details = '界'.repeat(10_000);
  const remaining = MAX_WORKSPACE_BYTES - Buffer.byteLength(serializeBackup(board));
  tasks[0].details = '界'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
  const backup = serializeBackup(board);
  assert.equal(Buffer.byteLength(backup), MAX_WORKSPACE_BYTES);
  assert.deepEqual(parseBackup(backup), board);
  assert.throws(() => parseBackup(`${backup} `), WorkspaceLimitError);
  assert.throws(() => transition(board, { type: 'task.add', listId: 'notes', title: 'New' }), /1 MiB/);
  assert.throws(() => transition(board, { type: 'task.edit', listId: 'notes', taskId: tasks[0].id, title: 'Task', details: `${tasks[0].details}界` }), /1 MiB/);

  const key = await newWorkspaceKey();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(key, 'owner', revision, board, MAX_WORKSPACE_GENERATION);
  assert.equal(Buffer.byteLength(ciphertext), MAX_WORKSPACE_CIPHERTEXT_BYTES);
  assert.deepEqual(await decryptWorkspace(key, 'owner', { revision, ciphertext }), board);
  await assert.rejects(decryptWorkspace(key, 'owner', { revision, ciphertext: `${ciphertext}A` }), WorkspaceLimitError);
  const migration = await readFile(new URL('../../../supabase/migrations/20261116230000_workspace_generations.sql', import.meta.url), 'utf8');
  assert.match(migration, new RegExp(`octet_length\\(ciphertext\\) <= ${MAX_WORKSPACE_CIPHERTEXT_BYTES}\\)`));
});

test('two valid device snapshots can exceed count or byte limits when combined', () => {
  const base = workspace(...items(24, i => category(`category-${i}`)));
  const device = transition(base, { type: 'category.add', name: 'Device' });
  const cloud = transition(base, { type: 'category.add', name: 'Cloud' });
  assert.match(mergeWorkspace(base, device, cloud).limit, /25 categories/);

  const common = workspace(category('home', [list('notes', 40)]));
  const left = structuredClone(common);
  const right = structuredClone(common);
  for (const task of left.categories[0].lists[0].tasks.slice(0, 20)) task.details = '界'.repeat(10_000);
  for (const task of right.categories[0].lists[0].tasks.slice(20)) task.details = '界'.repeat(10_000);
  assert.deepEqual(parseBackup(serializeBackup(left)), left);
  assert.deepEqual(parseBackup(serializeBackup(right)), right);
  assert.match(mergeWorkspace(common, left, right).limit, /1 MiB/);
});
