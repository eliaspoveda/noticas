// A list shared to view only: the person's devices know it without asking the server, and don't change it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateState } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, pin, task } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);

// Pat's Groceries, shared with Sam in `role`, on a device of his.
async function sharedWithSam(t, role, options = {}) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk')], role });
  const his = await device(t, server, sam, options);
  pin(his, list);
  await his.round();
  return { server, pat, sam, list, his };
}

test('a list shared to view only says so on its pointer, so a device that can’t read the grant knows the role', async t => {
  const storage = memoryStorage();
  const { server, sam, list, his } = await sharedWithSam(t, 'viewer', { storage });
  assert.equal(his.shared.role(list.id), 'viewer');
  assert.equal(pointer(his.sync.workspace, list.id).shared.viewer, true);
  assert.equal(validateState(his.sync.workspace), true);
  await his.round();
  // Another device of his, which can't reach the server's grants.
  server.failure = call => call.table === 'noticas_list_members' ? { message: 'Failed to fetch' } : undefined;
  const other = await device(t, server, sam);
  await other.round();
  assert.equal(other.shared.role(list.id), 'viewer');
  // A list he can edit carries no note, and its role is not known until the grant is read.
  server.failure = null;
  const editing = await sharedWithSam(t, 'editor');
  assert.equal(pointer(editing.his.sync.workspace, editing.list.id).shared.viewer, undefined);
  assert.equal(editing.his.shared.role(editing.list.id), 'editor');
});

test('the note goes when a grant says the person can edit, and stays gone when it meets a device that still has it', async t => {
  const { list, his } = await sharedWithSam(t, 'viewer');
  const noted = his.sync.workspace;
  assert.equal(pointer(noted, list.id).shared.viewer, true);
  const { viewer: _, ...pinned } = pointer(noted, list.id).shared;
  const cleared = { ...noted, categories: noted.categories.map(category => ({ ...category, lists: category.lists.map(each => each.sharedId === list.id ? { ...each, shared: pinned } : each) })) };
  // One device took the note off; the other changed something else.
  const renamed = { ...noted, categories: noted.categories.map((category, index) => index ? category : { ...category, name: 'Home' }) };
  for (const [mine, theirs] of [[cleared, renamed], [renamed, cleared]]) {
    const merged = mergeWorkspace(noted, mine, theirs).workspace;
    assert.equal(pointer(merged, list.id).shared.viewer, undefined);
    assert.equal(validateState(merged), true);
  }
  assert.equal(pointer(mergeWorkspace(noted, renamed, noted).workspace, list.id).shared.viewer, true);
});
