// Shared categories in commands and AI apps (S36): shown with `noticas scope shared on`, marked as shared. There
// the command line changes tasks and notes in the category's lists and nothing else: renaming the category, and
// adding, renaming, moving and reordering its lists, stay in the apps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decryptWorkspaceSnapshot, validateState } from '../../../packages/core/src/core.js';
import { sharedListsServer } from '../../../packages/board/tests/shared-lists-server.mjs';
import { device } from '../../../packages/board/tests/shared-lists-devices.mjs';
import { attachSharedListsHttp } from './http-supabase-mock.mjs';

async function sharedHome(t) {
  const server = sharedListsServer();
  const http = await attachSharedListsHttp(t, server);
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', id: 'milk', title: 'Milk' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Chores', id: 'chores' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  for (let turn = 0; turn < 2; turn++) await his.round();
  const [her, him] = await Promise.all([http.computer(pat), http.computer(sam)]);
  for (const cli of [her, him]) assert.equal((await cli.answering('yes', 'scope', 'shared', 'on')).code, 0);
  return { server, http, pat, sam, hers, his, her, him, categoryId };
}
const home = shown => shown.categories.find(category => category.shared);
const names = category => category.lists.map(list => list.name);
const held = (server, categoryId) => JSON.stringify([
  server.tables.noticas_shared_categories.map(row => row.revision),
  server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId).map(row => [row.id, row.revision]),
]);

test('a shared category is shown marked as shared, and a task added in one of its lists reaches everyone in it', async t => {
  const { hers, him } = await sharedHome(t);
  const shown = (await him.run('show')).json;
  const category = home(shown);
  assert.equal(category.name, 'Home');
  assert.deepEqual(names(category), ['Groceries', 'Chores']);
  assert.deepEqual(category.lists[0].tasks.map(item => item.title), ['Milk']);
  const added = await him.run('task', 'add', category.lists[0].id, 'Eggs');
  assert.equal(added.code, 0, added.err);
  const done = await him.run('task', 'done', category.lists[0].tasks[0].id);
  assert.equal(done.code, 0, done.err);
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.deepEqual(hers.list('Groceries').tasks.map(item => [item.title, item.done]), [['Eggs', false], ['Milk', true]]);
});

test('in a shared category the command line changes only tasks and notes: the category and its lists stay as they are', async t => {
  const { server, hers, his, her, him, categoryId } = await sharedHome(t);
  for (const [who, cli, app] of [['someone in it', him, his], ['its owner', her, hers]]) {
    const shown = (await cli.run('show')).json;
    const category = home(shown);
    const [groceries, chores] = category.lists;
    const own = shown.categories.find(each => !each.shared);
    const refusal = new RegExp(`^noticas: The shared category ${category.id} is shared with other people, so here only the tasks and notes in its lists can be changed\\. `
      + 'Rename it, and add, rename, move or reorder its lists, in the Noticas app\\.');
    const before = held(server, categoryId);
    const refused = [
      ['category', 'edit', category.id, '--name', 'House'],
      ['category', 'edit', category.id, '--icon', 'home'],
      ['list', 'add', category.id, 'Errands'],
      ['list', 'edit', groceries.id, '--name', 'Food'],
      ['list', 'move', chores.id, '--first'],
      ['list', 'move', chores.id, '--before', groceries.id],
      ['list', 'move', own.lists[0].id, '--category', category.id],
      ['list', 'move', groceries.id, '--category', own.id],
    ];
    for (const argv of refused) {
      const result = await cli.run(...argv);
      assert.equal(result.code, 1, `${who}: ${argv.join(' ')}`);
      assert.match(result.err, refusal, `${who}: ${argv.join(' ')}`);
      assert.equal(/Home|Groceries|Chores/.test(result.err), false, argv.join(' '));
    }
    const deleting = await cli.run('category', 'delete', category.id);
    assert.equal(deleting.code, 1);
    assert.match(deleting.err, new RegExp(`The shared category ${category.id} is shared with other people, so it can’t be deleted here`));
    assert.equal(deleting.err.includes('Home'), false);
    assert.equal((await cli.run('list', 'delete', groceries.id)).code, 1);
    const [batch] = await cli.mcp(['change', { commands: [['task', 'add', groceries.id, 'Butter'], ['list', 'add', category.id, 'Errands']] }]);
    assert.equal(batch.isError, true);
    assert.match(batch.content[0].text, /Command 2 \(list add .*\): .*only the tasks and notes in its lists can be changed.* Nothing was changed\./);
    assert.equal(held(server, categoryId), before, `${who}: nothing went up`);
    const after = home((await cli.run('show')).json);
    assert.deepEqual([after.name, names(after)], ['Home', ['Groceries', 'Chores']]);
    await app.round();
    assert.deepEqual(app.board.categories.find(each => each.sharedCategoryId).lists.map(list => list.name), ['Groceries', 'Chores']);
    assert.equal((await cli.run('category', 'move', category.id, '--first')).code, 0);
    assert.equal((await cli.run('show')).json.categories[0].id, category.id);
  }
});

test('a list deleted from a category before it was shared is not restored into it from the command line', async t => {
  const server = sharedListsServer();
  const http = await attachSharedListsHttp(t, server);
  const [pat] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const hers = await device(t, server, pat);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Old', id: 'old' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'old', id: 'kept', title: 'Kept' });
  hers.act({ type: 'list.delete', categoryId: 'home', listId: 'old' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const her = await http.computer(pat);
  assert.equal((await her.answering('yes', 'scope', 'shared', 'on')).code, 0);
  const category = home((await her.run('show')).json);
  const before = held(server, categoryId);
  const entry = (await her.run('trash')).json.find(each => each.name === 'Old');
  assert.ok(entry, 'the deleted list is in the trash');
  const restored = await her.run('restore', entry.id);
  assert.equal(restored.code, 1);
  assert.match(restored.err, new RegExp(`The shared category ${category.id} is shared with other people, so here only the tasks and notes in its lists can be changed`));
  assert.deepEqual(names(home((await her.run('show')).json)), ['Groceries']);
  assert.equal(held(server, categoryId), before);
});

test('hydrate_shared_state preserves personal lists inside a shared category across unrelated CLI writes', async t => {
  const { server, http, pat, hers, his, her } = await sharedHome(t);
  const homeCat = hers.category('Home');
  // Simulate an unpromoted personal list waiting inside the shared category (e.g. category update failed while personal workspace saved)
  hers.act({ type: 'list.add', categoryId: homeCat.id, id: 'draft-own', name: 'Draft Own' });
  hers.act({ type: 'task.add', categoryId: homeCat.id, listId: 'draft-own', id: 'draft-task', title: 'Draft Task' });
  server.failure = call => (call.rpc === 'noticas_save_shared_category' || call.rpc === 'noticas_create_category_list')
    ? { message: 'Failed to fetch' }
    : undefined;
  await hers.round();

  // Verify with scope shared on AND scope shared off (an unrelated personal edit must not drop Draft Own!)
  const shownOn = (await her.run('show')).json;
  const sharedCatOn = shownOn.categories.find(c => c.shared);
  assert.ok(sharedCatOn.lists.some(l => l.name === 'Draft Own'), 'personal list in shared category stays visible');

  const offCli = await http.computer(pat);
  const ownList = (await offCli.run('show')).json.categories.find(c => !c.shared).lists[0];
  assert.equal((await offCli.run('task', 'add', ownList.id, 'Unrelated own task')).code, 0);

  const row = server.tables.noticas_workspaces.find(r => r.user_id === pat.id);
  const snap = await decryptWorkspaceSnapshot(pat.workspaceKey, pat.id, row);
  const cloudCat = snap.workspace.categories.find(c => c.sharedCategoryId);
  assert.ok(cloudCat.lists.some(l => !l.sharedId && l.name === 'Draft Own'), 'Draft Own must remain in cloud workspace');

  // When Pat's app device syncs with server healthy and finishes promotion, Draft Own and Draft Task reach Sam
  server.failure = null;
  await hers.round();
  await his.round();
  assert.ok(his.list('Draft Own'), 'personal list inside shared category survived CLI write and promoted');
  assert.deepEqual(his.titles('Draft Own'), ['Draft Task']);
});

test('with_shared_lists enforces CATEGORY_LIMIT (25) when shared categories are hidden by scope shared off', async t => {
  const { server, http, pat, hers } = await sharedHome(t);
  // hers has starter + 1 shared (Home) categories; add personal categories up to 25 total
  const toAdd = 25 - hers.board.categories.length;
  for (let i = 0; i < toAdd; i++) {
    hers.act({ type: 'category.add', id: `extra-cat-${i}`, name: `Extra ${i}` });
  }
  await hers.round();

  const offCli = await http.computer(pat);
  const res = await offCli.run('category', 'add', 'Number 26');
  assert.equal(res.code, 1, 'must reject adding a 26th category when shared category is hidden');
  assert.match(res.err, /25 categories/);

  const row = server.tables.noticas_workspaces.find(r => r.user_id === pat.id);
  const snap = await decryptWorkspaceSnapshot(pat.workspaceKey, pat.id, row);
  assert.equal(snap.workspace.categories.length, 25);
  assert.ok(validateState(structuredClone(snap.workspace)));
});

test('CLI writes to an un-migrated list inside a rotated shared category use the category epoch and rotated key', async t => {
  const { server, http, pat, hers, his, categoryId } = await sharedHome(t);
  const bob = await server.account('bob@example.com');
  const devBob = await device(t, server, bob);
  await hers.shared.inviteToCategory(categoryId, 'bob@example.com');
  await hers.round();
  const [bobOffer] = await devBob.shared.categoryOffers();
  assert.equal(await devBob.shared.acceptCategory(bobOffer), 'added');
  for (let i = 0; i < 2; i++) await devBob.round();

  // Remove Bob to rotate category key to epoch 2, blocking noticas_save_shared_list so list rows stay at epoch 1.
  let blockListSave = true;
  server.failure = call => (blockListSave && call.rpc === 'noticas_save_shared_list') ? { message: 'Failed to fetch' } : undefined;
  await hers.shared.removeFromCategory(categoryId, bob.id);
  await hers.round();
  blockListSave = false;
  server.failure = null;

  const catRowBefore = server.tables.noticas_shared_categories.find(r => r.id === categoryId);
  assert.ok(catRowBefore.epoch >= 2, 'category rotated to epoch >= 2');
  const groceriesSharedId = hers.list('Groceries').sharedId;
  const groceriesRowBefore = server.tables.noticas_shared_lists.find(r => r.id === groceriesSharedId);
  assert.equal(groceriesRowBefore.epoch, 1, 'list row on server is still at epoch 1 before CLI edit');

  // Fresh CLI signs into Pat, loads rotated category key (epoch 2), and writes to Groceries.
  const cli = await http.computer(pat);
  assert.equal((await cli.answering('yes', 'scope', 'shared', 'on')).code, 0);
  const shown = (await cli.run('show')).json;
  const groceries = shown.categories.find(c => c.shared).lists.find(l => l.name === 'Groceries');
  const added = await cli.run('task', 'add', groceries.id, 'After rotation');
  assert.equal(added.code, 0, added.err);

  const groceriesRowAfter = server.tables.noticas_shared_lists.find(r => r.id === groceriesRowBefore.id);
  assert.equal(groceriesRowAfter.epoch, catRowBefore.epoch, 'CLI write upgraded list row to category epoch');

  for (let i = 0; i < 2; i++) {
    await hers.round();
    await his.round();
  }
  assert.ok(his.list('Groceries').tasks.some(t => t.title === 'After rotation'), 'collaborator decrypts item written under rotated category key');
});

test('synthesized shared-category list pointers use epoch floor 1 so un-migrated epoch-1 lists decrypt after category rotation', async t => {
  const { server, http, sam, hers, categoryId } = await sharedHome(t);
  const bob = await server.account('bob@example.com');
  const devBob = await device(t, server, bob);
  await hers.shared.inviteToCategory(categoryId, 'bob@example.com');
  await hers.round();
  const [bobOffer] = await devBob.shared.categoryOffers();
  assert.equal(await devBob.shared.acceptCategory(bobOffer), 'added');
  for (let i = 0; i < 2; i++) await devBob.round();

  // Rotate category to epoch 2 while blocking list migration so Groceries row remains at epoch 1.
  server.failure = call => call.rpc === 'noticas_save_shared_list' ? { message: 'Failed to fetch' } : undefined;
  await hers.shared.removeFromCategory(categoryId, bob.id);
  await hers.round();
  server.failure = null;

  // Strip list pointers inside Sam's cloud workspace shared category so CLI must synthesize them from scratch at cat_epoch >= 2!
  const samWsRow = server.tables.noticas_workspaces.find(r => r.user_id === sam.id);
  const samSnap = await decryptWorkspaceSnapshot(sam.workspaceKey, sam.id, samWsRow);
  const samSharedCat = samSnap.workspace.categories.find(c => c.sharedCategoryId === categoryId);
  samSharedCat.lists = [];
  const { encryptWorkspace } = await import('../../../packages/core/src/core.js');
  const nextRev = crypto.randomUUID();
  samWsRow.revision = nextRev;
  samWsRow.ciphertext = await encryptWorkspace(sam.workspaceKey, sam.id, nextRev, samSnap.workspace, samSnap.generation + 1);

  const samCli = await http.computer(sam);
  assert.equal((await samCli.answering('yes', 'scope', 'shared', 'on')).code, 0);
  const shown = (await samCli.run('show')).json;
  const groceries = shown.categories.find(c => c.shared).lists.find(l => l.name === 'Groceries');
  assert.ok(groceries, 'Groceries synthesized from category content');
  assert.equal(groceries.unavailable, undefined, 'un-migrated epoch-1 list decrypted cleanly despite category epoch >= 2');
  assert.deepEqual(groceries.tasks.map(x => x.title), ['Milk']);

  // Trigger a personal workspace save on Sam's CLI and verify persisted pointer pin.epoch is 1 (not cat_epoch)
  const ownList = shown.categories.find(c => !c.shared).lists[0];
  assert.equal((await samCli.run('task', 'add', ownList.id, 'Save pointers')).code, 0);
  const afterSnap = await decryptWorkspaceSnapshot(sam.workspaceKey, sam.id, server.tables.noticas_workspaces.find(r => r.user_id === sam.id));
  const persistedPtr = afterSnap.workspace.categories.find(c => c.sharedCategoryId === categoryId).lists.find(l => l.sharedId);
  assert.equal(persistedPtr.shared.epoch, 1, 'synthesized shared-category list pointer must have epoch floor 1');
});

test('revoked shared list and category do not serve stale cached content as live while online', async t => {
  const { hers, him, sam, categoryId } = await sharedHome(t);
  // First show caches the shared category and its lists on Sam's CLI.
  const before = (await him.run('show')).json;
  const groceries = home(before).lists.find(l => l.name === 'Groceries');
  assert.deepEqual(groceries.tasks.map(x => x.title), ['Milk']);

  // Pat removes Sam from the shared category (revoking his server access to both category and lists).
  await hers.shared.removeFromCategory(categoryId, sam.id);
  await hers.round();

  // While online, Sam's CLI must NOT serve stale cached tasks as live or allow edits to the revoked list.
  const after = (await him.run('show')).json;
  const revokedList = home(after).lists.find(l => l.id === groceries.id);
  assert.ok(revokedList.unavailable, 'revoked shared list must be marked unavailable');
  assert.equal(revokedList.tasks, undefined, 'stale cached tasks must not be served as live');

  const editAttempt = await him.run('task', 'add', groceries.id, 'Should fail');
  assert.equal(editAttempt.code, 1, 'adding a task to a revoked shared list must fail');
});
