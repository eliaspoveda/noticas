import test from 'node:test';
import assert from 'node:assert/strict';
import {
  markdownFiles, mergeSharedCategory, newSharedCategory, readSharedCategory, restoredWorkspace, SharedListError, stampSharedCategory, transition, validateState,
} from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, task } from './shared-lists-devices.mjs';

const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);
const names = category => category.lists.map(list => list.name);

// Pat, with a category of her own holding two lists, and Sam.
async function people(t) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', id: 'milk', title: 'Milk' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Chores', id: 'chores' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'chores', id: 'dishes', title: 'Dishes' });
  await hers.round();
  return { server, pat, sam, hers, his };
}

// Pat shares Home with Sam, and Sam accepts it.
async function shared(t) {
  const setup = await people(t);
  const { hers, his } = setup;
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  await his.round();
  await his.round();
  return { ...setup, categoryId };
}

test('a shared category\'s content keeps the later of a delete and a restore, every key, and the saved order', () => {
  const base = newSharedCategory({ name: 'Home' }, 1);
  const a = 'aaaaaaaa-0000-4000-8000-000000000001', b = 'aaaaaaaa-0000-4000-8000-000000000002', c = 'aaaaaaaa-0000-4000-8000-000000000003';
  const key = letter => letter.repeat(43);
  const start = { ...base, lists: [{ id: a, at: 1, keys: { 1: key('a') } }, { id: b, at: 1, keys: { 1: key('b') } }] };
  // One device deletes A and renames; the other adds C and reorders.
  const device = stampSharedCategory(start, { ...start, name: 'House', lists: [start.lists[1]], deleted: [start.lists[0]] }, 5);
  const cloud = stampSharedCategory(start, { ...start, lists: [start.lists[1], start.lists[0], { id: c, at: 0, keys: { 1: key('c') } }] }, 3);
  const merged = mergeSharedCategory(start, readSharedCategory(device), readSharedCategory(cloud));
  assert.equal(merged.name, 'House');
  assert.deepEqual(merged.lists.map(each => each.id), [b, c]);
  assert.deepEqual(merged.deleted.map(each => each.id), [a]);
  // A restore later than the delete stands.
  const restored = stampSharedCategory(merged, { ...merged, lists: [...merged.lists, merged.deleted[0]], deleted: [] }, 9);
  assert.deepEqual(mergeSharedCategory(merged, readSharedCategory(restored), merged).lists.map(each => each.id), [b, c, a]);
  // Keys are never replaced for a list and epoch.
  const other = { ...cloud, lists: cloud.lists.map(each => each.id === b ? { ...each, keys: { 1: key('z'), 2: key('y') } } : each) };
  assert.deepEqual(mergeSharedCategory(null, readSharedCategory(device), readSharedCategory(other)).lists.find(each => each.id === b).keys, { 2: key('y'), 1: key('z') });
});

test('a category is shared with its lists, and the person invited sees it all once they accept', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  const mine = hers.category('Home');
  assert.equal(mine.sharedCategoryId, categoryId);
  assert.deepEqual(names(mine), ['Groceries', 'Chores']);
  assert.ok(mine.lists.every(list => list.shared.category === categoryId && list.shared.owner === pat.id));
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  assert.equal(hers.sync.workspace.version, 7);
  assert.ok(validateState(hers.sync.workspace));
  // The server holds the category and its two lists, owned by Pat, and none of what they say.
  assert.equal(server.tables.noticas_shared_categories.length, 1);
  const rows = server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.owner_id === pat.id && !row.ciphertext.includes('Milk')));
  assert.ok(!server.tables.noticas_shared_categories[0].ciphertext.includes('Home'));
  // Lists shared through a category take nobody of their own.
  assert.equal(server.tables.noticas_list_members.length, 0);

  const his_ = his.category('Home');
  assert.equal(his_.sharedCategory.owner, pat.id);
  assert.deepEqual(names(his_), ['Groceries', 'Chores']);
  assert.deepEqual(his.titles('Groceries'), ['Milk']);
  // The Markdown export holds a shared category as the board shows it.
  const exported = markdownFiles(his.board).find(file => file.name.endsWith('Groceries.md'));
  assert.match(exported?.text ?? '', /Milk/);
  assert.ok(validateState(his.sync.workspace));
  assert.deepEqual((await hers.shared.categoryPeople(categoryId)).map(person => [person.email, person.state]), [['sam@example.com', 'accepted']]);
  assert.equal(server.users.get(sam.id).email, 'sam@example.com');
});

test('everyone in a shared category edits its lists, adds lists, renames it and reorders them', async t => {
  const { hers, his } = await shared(t);
  const home = his.category('Home').id;
  his.act({ type: 'task.add', categoryId: home, listId: his.list('Groceries').id, title: 'Bread' });
  his.act({ type: 'list.add', categoryId: home, name: 'Garden', id: 'garden' });
  his.act({ type: 'task.add', categoryId: home, listId: 'garden', title: 'Water the roses' });
  await his.round();
  await his.round();
  assert.ok(his.list('Garden').sharedId, 'his new list came into the category');
  await hers.round();
  await hers.round();
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Garden']);
  assert.deepEqual(hers.titles('Garden'), ['Water the roses']);
  assert.deepEqual(hers.titles('Groceries').sort(), ['Bread', 'Milk']);

  hers.act({ type: 'category.rename', categoryId: 'home', name: 'House' });
  hers.act({ type: 'list.move', categoryId: 'home', listId: hers.list('Garden').id, index: 0 });
  await hers.round();
  await his.round();
  await his.round();
  assert.equal(his.board.categories.find(category => category.sharedCategoryId)?.name, 'House');
  assert.deepEqual(names(his.category('House')), ['Garden', 'Groceries', 'Chores']);
});

test('a list deleted in a shared category goes for everyone and anyone can restore it', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  const chores = hers.list('Chores');
  hers.act({ type: 'list.delete', categoryId: 'home', listId: chores.id });
  await hers.round();
  await his.round();
  await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries']);
  assert.ok(server.tables.noticas_shared_lists.find(row => row.id === chores.sharedId).deleted_at);
  const deleted = await his.shared.deletedCategoryLists(categoryId);
  assert.deepEqual(deleted.map(each => each.name), ['Chores']);
  await his.shared.restoreCategoryList(categoryId, chores.sharedId);
  await his.round();
  await hers.round();
  await hers.round();
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(hers.titles('Chores'), ['Dishes']);
  // Only the owner removes a deleted list for good.
  hers.act({ type: 'list.delete', categoryId: 'home', listId: hers.list('Chores').id });
  await hers.round();
  await rejectsWith(his.shared.purgeCategoryList(categoryId, chores.sharedId), 'not-owner');
  await hers.shared.purgeCategoryList(categoryId, chores.sharedId);
  assert.equal(server.tables.noticas_shared_lists.some(row => row.id === chores.sharedId), false);
});

test('removing someone changes the category\'s key, and the category leaves their board', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  await hers.shared.removeFromCategory(categoryId, sam.id);
  await hers.round();
  const row = server.tables.noticas_shared_categories[0];
  assert.equal(row.epoch, 2);
  // The lists are saved again under the new epoch.
  await hers.round();
  assert.ok(server.tables.noticas_shared_lists.filter(each => each.category_id === categoryId).every(each => each.epoch === 2));
  await his.round();
  assert.equal(his.category('Home'), undefined);
  assert.ok(his.notices.some(notice => notice.kind === 'category-gone' && notice.reason === 'removed'));
  // Pat still reads and edits it.
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', title: 'Eggs' });
  await hers.round();
  assert.deepEqual(hers.titles('Groceries').sort(), ['Eggs', 'Milk']);
  assert.equal(pat.id, server.tables.noticas_shared_categories[0].owner_id);
});

test('Delete for me takes someone out, and the owner gets the category back once nobody else is in it', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  await his.shared.leaveCategory(categoryId);
  assert.equal(his.category('Home'), undefined);
  await hers.round();
  await hers.round();
  await hers.round();
  const home = hers.category('Home');
  assert.equal(home.sharedCategoryId, undefined);
  assert.deepEqual(names(home), ['Groceries', 'Chores']);
  assert.ok(home.lists.every(list => !list.sharedId));
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  assert.equal(server.tables.noticas_shared_categories.length, 0);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
});

test('Delete for everyone gives the owner the lists back as her own and tells the others', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  await rejectsWith(his.shared.deleteCategoryForEveryone(categoryId), 'not-owner');
  await rejectsWith(hers.shared.leaveCategory(categoryId), 'not-owner');
  const id = await hers.shared.deleteCategoryForEveryone(categoryId);
  assert.equal(id, 'home');
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(hers.titles('Chores'), ['Dishes']);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  await his.round();
  assert.equal(his.category('Home'), undefined);
  assert.ok(his.notices.some(notice => notice.kind === 'category-gone' && notice.reason === 'category_deleted'));
});

test('a shared category stays as it is through a restored backup, and refuses what would split it', async t => {
  const { hers, categoryId } = await shared(t);
  const restored = restoredWorkspace({ ...hers.sync.workspace, categories: [{ id: 'old', name: 'Old', lists: [] }] }, hers.sync.workspace);
  assert.ok(restored.categories.some(category => category.sharedCategoryId === categoryId && category.lists.length === 2));
  assert.ok(validateState(restored));
  // A category of the person's own that holds a list shared on its own can't be shared.
  assert.throws(() => transition(hers.board, { type: 'category.delete', categoryId: 'home' }), /shared category/);
  hers.act({ type: 'category.add', name: 'Work', id: 'work' });
  hers.act({ type: 'list.add', categoryId: 'work', name: 'Plans', id: 'plans' });
  await hers.shared.share('plans');
  await rejectsWith(hers.shared.shareCategory('work'), 'has-shared');
  // A list shared on its own can't move into a shared category, and none moves out without being copied.
  assert.throws(() => transition(hers.board, { type: 'list.move', categoryId: 'work', listId: 'plans', toCategoryId: 'home', index: 0 }), /shared category/);
  assert.throws(() => transition(hers.board, { type: 'list.move', categoryId: 'home', listId: 'groceries', toCategoryId: 'work', index: 0 }), /shared category/);
  assert.equal(task('x').title, 'x');
});

test('a list of one\'s own moves into a shared category as a copy, and one moving out is kept and deleted there', async t => {
  const { hers, his, categoryId } = await shared(t);
  his.act({ type: 'category.add', name: 'Mine', id: 'mine' });
  his.act({ type: 'list.add', categoryId: 'mine', name: 'Books', id: 'books' });
  his.act({ type: 'task.add', categoryId: 'mine', listId: 'books', id: 'dune', title: 'Dune' });
  const home = his.category('Home');
  his.act({ type: 'list.move', categoryId: 'mine', listId: 'books', toCategoryId: home.id, index: home.lists.length });
  await his.round();
  await his.round();
  const books = his.category('Home').lists.find(list => list.name === 'Books');
  assert.equal(books.shared.category, categoryId);
  await hers.round();
  await hers.round();
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Books']);
  assert.deepEqual(hers.titles('Books'), ['Dune']);

  // Pat takes Chores out into a category of her own: she keeps it, and Sam finds it among the deleted lists.
  hers.act({ type: 'category.add', name: 'Own', id: 'own' });
  const chores = hers.category('Home').lists.find(list => list.name === 'Chores');
  await hers.shared.moveOutOfCategory(categoryId, chores.sharedId, 'own');
  await hers.round();
  const own = hers.category('Own');
  assert.deepEqual(names(own), ['Chores']);
  assert.ok(!own.lists[0].sharedId);
  assert.deepEqual(own.lists[0].tasks.map(item => item.title), ['Dishes']);
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Books']);
  await his.round();
  await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Books']);
  assert.deepEqual((await his.shared.deletedCategoryLists(categoryId)).map(list => list.name), ['Chores']);
});
