import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import {
  decryptSharedCategory, encryptSharedCategory, exportListKey, markdownFiles, newImage, newListKey, openCategoryGrant, ownWorkspace, restoredWorkspace, SHARED_CATEGORY_MOVE, SHARED_CATEGORY_MOVE_OUT, SharedListError, transition, uid, validateState,
} from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, dropNotes, memoryStorage, task } from './shared-lists-devices.mjs';
import { accountSharedCategories, accountSharedLists, ownedUnseen } from '../src/category-delete.js';
import { sharedListsAtStake, startOverWarningHTML } from '../src/self-service-auth.js';
import { accountDeleteSharedHTML, sharingError } from '../src/sharing.js';

const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);
const names = category => category.lists.map(list => list.name);

// Pat, with a category of her own holding two lists, and Sam. `extra` are more accounts, and `now` is Pat's clock.
async function people(t, { extra = [], now = Date.now, images } = {}) {
  const server = sharedListsServer();
  const accounts = await Promise.all(['pat@example.com', 'sam@example.com', ...extra].map(address => server.account(address)));
  const [pat, sam] = accounts;
  const [hers, his] = await Promise.all([
    device(t, server, pat, { now, ...(images ? { images: images() } : {}) }),
    device(t, server, sam),
  ]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', id: 'milk', title: 'Milk' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Chores', id: 'chores' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'chores', id: 'dishes', title: 'Dishes' });
  await hers.round();
  return { server, pat, sam, hers, his, accounts };
}

// Pat shares Home with Sam, and Sam accepts it.
async function shared(t, options) {
  const setup = await people(t, options);
  const { hers, his } = setup;
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  await his.round();
  await his.round();
  return { ...setup, categoryId };
}

// Someone else joins the category on a device of their own.
async function join(t, { server, hers, categoryId }, account) {
  const theirs = await device(t, server, account);
  await hers.shared.inviteToCategory(categoryId, account.email);
  const [offer] = await theirs.shared.categoryOffers();
  assert.equal(await theirs.shared.acceptCategory(offer), 'added');
  await theirs.round();
  await hers.round();
  return theirs;
}

// Adds a list to Pat's shared Home with `count` tasks, each with `details`, and waits until it is in the category.
async function addBigList(hers, name, id, count, details = '') {
  hers.act({ type: 'list.add', categoryId: 'home', name, id });
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(category => category.id !== 'home' ? category : {
      ...category, lists: category.lists.map(list => list.id !== id ? list
        : { ...list, tasks: Array.from({ length: count }, (_, index) => ({ id: `${id}-${index}`, title: `Task ${index}`, details, done: false })) }),
    }),
  })));
  await hers.round();
  await hers.round();
  assert.ok(hers.list(name).sharedId, `${name} is in the category`);
}
// Runs `then` once, right after the account's next read of a row of `table` has come back.
function afterNextRead(account, table, then) {
  const from = account.client.from.bind(account.client);
  account.client.from = name => {
    const query = from(name);
    if (name !== table) return query;
    account.client.from = from;
    const single = query.maybeSingle.bind(query);
    query.maybeSingle = async () => {
      const answer = await single();
      await then();
      return answer;
    };
    return query;
  };
}
const sharedCategory = each => each.board.categories.find(category => category.sharedCategoryId);
const deletedLists = each => each.sync.workspace.trash.filter(entry => entry.kind === 'list').map(entry => entry.entity.name);

test('a plain move says why a list can’t go into a shared category, and why one can’t leave it that way', async t => {
  const { hers } = await shared(t);
  hers.act({ type: 'category.add', name: 'Own', id: 'own' });
  const home = hers.category('Home');
  // Out of the category: the app leaves a copy through its own step, never through a plain move.
  assert.throws(() => transition(hers.board, { type: 'list.move', categoryId: home.id, listId: home.lists[0].id, toCategoryId: 'own', index: 0 }),
    { message: SHARED_CATEGORY_MOVE_OUT });
  assert.match(SHARED_CATEGORY_MOVE_OUT, /in a shared category/);
  assert.doesNotMatch(SHARED_CATEGORY_MOVE_OUT, /shared on its own/);
  // Into it, a list shared on its own: the sentence that was already there.
  assert.match(SHARED_CATEGORY_MOVE, /shared on its own can’t move into a shared category/);
  assert.notEqual(SHARED_CATEGORY_MOVE_OUT, SHARED_CATEGORY_MOVE);
});

test('the content of a shared category has no merge of two devices’ copies: a device takes the server’s whole', async () => {
  const core = await import('../src/core.js');
  assert.equal('mergeSharedCategory' in core, false);
});

test('a category is shared with its lists, and the person invited sees it all once they accept', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  const mine = hers.category('Home');
  assert.equal(mine.sharedCategoryId, categoryId);
  assert.deepEqual(names(mine), ['Groceries', 'Chores']);
  assert.ok(mine.lists.every(list => list.shared.category === categoryId && list.shared.owner === pat.id));
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  // The starter workspace's notes make it version 8; without them, the shared category makes it version 7.
  assert.equal(hers.sync.workspace.version, 8);
  dropNotes(hers);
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

test('Delete for everyone puts the category into the owner\'s Recently deleted as her own and tells the others', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  await rejectsWith(his.shared.deleteCategoryForEveryone(categoryId), 'not-owner');
  await rejectsWith(hers.shared.leaveCategory(categoryId), 'not-owner');
  const id = await hers.shared.deleteCategoryForEveryone(categoryId);
  assert.equal(id, 'home');
  assert.equal(hers.category('Home'), undefined);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  hers.act({ type: 'undo', deletedId: 'home' });
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(hers.titles('Chores'), ['Dishes']);
  assert.ok(hers.category('Home').lists.every(list => !list.sharedId));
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

test('a list moves from one shared category into another: everyone there gets it, and it is deleted where it was', async t => {
  const taken = [], copied = [];
  const ids = items => items.flatMap(item => (item.images ?? []).map(image => image.id));
  const images = {
    take: async (items, sharedId) => { taken.push([sharedId, ids(items)]); }, copy: async (items, sharedId) => { copied.push([sharedId, ids(items)]); },
    queue() {}, empty: async () => {}, ready: () => true,
  };
  const { server, accounts, hers, his, categoryId } = await shared(t, { images: () => images, extra: ['alex@example.com'] });
  hers.act({ type: 'category.add', name: 'Office', id: 'office' });
  for (const name of ['Plans', 'Bills']) hers.act({ type: 'list.add', categoryId: 'office', name, id: name.toLowerCase() });
  const officeId = await hers.shared.shareCategory('office', { email: 'alex@example.com' });
  await hers.round();
  const picture = newImage(800, 600);
  const chores = hers.category('Home').lists.find(list => list.name === 'Chores');
  await his.round();
  his.act({ type: 'task.add', categoryId: his.category('Home').id, listId: his.list('Chores').id, id: 'sweep', title: 'Sweep', images: [picture] });
  await his.round();

  // A delete the server refuses leaves the list where it was, and the other category never hears of it.
  server.failure = call => call.rpc === 'noticas_delete_category_list' ? { message: 'refused', code: 'P0001' } : null;
  await assert.rejects(hers.shared.moveOutOfCategory(categoryId, chores.sharedId, 'office', 1));
  server.failure = null;
  for (let i = 0; i < 2; i++) await hers.round();
  assert.deepEqual(names(hers.category('Office')), ['Plans', 'Bills']);
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
  assert.equal(server.tables.noticas_shared_lists.filter(row => row.category_id === officeId).length, 2);

  await hers.shared.moveOutOfCategory(categoryId, chores.sharedId, 'office', 1);
  for (let i = 0; i < 3; i++) await hers.round();
  assert.deepEqual(names(hers.category('Office')), ['Plans', 'Chores', 'Bills']);
  const moved = hers.category('Office').lists[1];
  assert.equal(moved.shared.category, officeId);
  assert.notEqual(moved.sharedId, chores.sharedId);
  assert.deepEqual(hers.titles('Chores'), ['Sweep', 'Dishes']);
  assert.deepEqual(names(hers.category('Home')), ['Groceries']);
  assert.ok(taken.some(([from, pictures]) => from === chores.sharedId && pictures.includes(picture.id)));
  assert.ok(copied.some(([to, pictures]) => to === moved.sharedId && pictures.includes(picture.id)));
  // Sam isn't in Office: he loses it from Home, where he can restore it.
  for (let i = 0; i < 2; i++) await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries']);
  assert.deepEqual((await his.shared.deletedCategoryLists(categoryId)).map(list => list.name), ['Chores']);
  // Alex is, and opens it there with everything in it.
  const alex = await device(t, server, accounts[2]);
  const [offer] = await alex.shared.categoryOffers();
  assert.equal(await alex.shared.acceptCategory(offer), 'added');
  for (let i = 0; i < 2; i++) await alex.round();
  assert.deepEqual(names(alex.category('Office')), ['Plans', 'Chores', 'Bills']);
  assert.deepEqual(alex.titles('Chores'), ['Sweep', 'Dishes']);
});

// Pat also shares Books on its own, with Sam, who is in Home, and Alex, who isn't.
async function withBooks(t) {
  const setup = await shared(t, { extra: ['alex@example.com'] });
  const { server, accounts, hers, his } = setup;
  const alex = await device(t, server, accounts[2]);
  hers.act({ type: 'category.add', name: 'Own', id: 'own' });
  hers.act({ type: 'list.add', categoryId: 'own', name: 'Books', id: 'books' });
  for (const id of ['dune', 'emma']) hers.act({ type: 'task.add', categoryId: 'own', listId: 'books', id, title: id });
  const booksId = await hers.shared.share('books', { email: 'sam@example.com' });
  await hers.shared.invite(booksId, 'alex@example.com');
  for (const each of [his, alex]) {
    const offer = (await each.shared.invites(each.board.categories[0].id)).find(found => found.sharedId === booksId);
    await each.shared.accept(offer, each.board.categories.find(category => !category.sharedCategoryId).id);
    await each.round();
    each.notices.length = 0;
  }
  await hers.round();
  return { ...setup, alex, booksId };
}
const holding = (each, name) => each.board.categories.filter(category => category.lists.some(list => list.name === name)).map(category => category.name);

test('a list its owner shares on its own moves into a shared category, and those who aren’t in it are named first', async t => {
  const { server, sam, hers, his, alex, categoryId, booksId } = await withBooks(t);
  const { people: left, sure } = await hers.shared.leftOut(booksId, categoryId);
  assert.deepEqual([left.map(person => person.email), sure], [['alex@example.com'], true]);
  await rejectsWith(his.shared.moveIntoCategory(booksId, categoryId), 'not-owner');

  // Something Pat deleted in it can still be restored, and what Sam wrote last comes along.
  hers.act({ type: 'task.delete', categoryId: 'own', listId: hers.list('Books').id, taskId: 'emma' });
  await hers.round();
  await his.round();
  const at = his.board.categories.find(category => category.lists.some(list => list.name === 'Books'));
  his.act({ type: 'task.add', categoryId: at.id, listId: his.list('Books').id, id: 'ulysses', title: 'ulysses' });
  await his.round();

  const moved = await hers.shared.moveIntoCategory(booksId, categoryId, 1);
  for (let i = 0; i < 3; i++) await hers.round();
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Books', 'Chores']);
  assert.deepEqual(holding(hers, 'Books'), ['Home']);
  assert.deepEqual([hers.list('Books').sharedId, hers.list('Books').shared.category], [moved, categoryId]);
  assert.deepEqual(hers.titles('Books'), ['ulysses', 'dune']);
  // Both lists can be on one board for a while, so the items don't keep their IDs.
  assert.ok(hers.list('Books').tasks.every(item => !['ulysses', 'dune'].includes(item.id)));
  assert.ok(!server.tables.noticas_shared_lists.some(row => row.id === booksId));
  assert.deepEqual(deletedLists(hers), [], 'a list that moved is not among the deleted ones');
  assert.ok(hers.sync.workspace.trash.some(entry => entry.entity.title === 'emma' && entry.listId === hers.list('Books').id));
  assert.equal(validateState(hers.sync.workspace), true);

  for (let i = 0; i < 3; i++) { await his.round(); await alex.round(); }
  assert.deepEqual(holding(his, 'Books'), ['Home']);
  assert.deepEqual(his.titles('Books'), ['ulysses', 'dune']);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'gone').map(({ reason, into }) => [reason, into]), [['moved', 'Home']]);
  assert.deepEqual(holding(alex, 'Books'), []);
  assert.deepEqual(alex.notices.filter(notice => notice.kind === 'gone').map(({ reason, into }) => [reason, into]), [['list_deleted', undefined]]);
  assert.ok(sam.id);
});

test('a list shared on its own that can’t be moved into a shared category stays with everyone on it', async t => {
  const { server, hers, his, alex, categoryId, booksId } = await withBooks(t);
  const stays = async why => {
    for (let i = 0; i < 2; i++) for (const each of [hers, his, alex]) await each.round();
    for (const each of [hers, his, alex]) {
      assert.equal(each.list('Books')?.sharedId, booksId, why);
      assert.deepEqual(each.titles('Books'), ['emma', 'dune'], why);
      assert.equal(each.board.categories.flatMap(category => category.lists).filter(list => list.name === 'Books').length, 1, why);
      assert.deepEqual(each.notices.filter(notice => notice.kind === 'gone'), [], why);
    }
    assert.deepEqual(deletedLists(hers), [], why);
  };
  for (const rpc of ['noticas_create_category_list', 'noticas_delete_shared_list']) {
    server.failure = call => call.rpc === rpc ? { message: 'refused', code: 'P0001' } : null;
    await assert.rejects(hers.shared.moveIntoCategory(booksId, categoryId));
    server.failure = null;
    await stays(rpc);
  }
});

test('what someone changes in a list while it is moving into a shared category comes along', async t => {
  const { pat, hers, his, categoryId, booksId } = await withBooks(t);
  const rpc = pat.client.rpc.bind(pat.client);
  let wrote = false;
  pat.client.rpc = (name, args) => name !== 'noticas_create_category_list' ? rpc(name, args) : (async () => {
    const answer = await rpc(name, args);
    if (!wrote) {
      wrote = true;
      const at = his.board.categories.find(category => category.lists.some(list => list.sharedId === booksId));
      his.act({ type: 'task.add', categoryId: at.id, listId: at.lists.find(list => list.sharedId === booksId).id, id: 'ulysses', title: 'ulysses' });
      await his.round();
    }
    return answer;
  })();
  await hers.shared.moveIntoCategory(booksId, categoryId);
  assert.ok(wrote);
  for (let i = 0; i < 3; i++) { await hers.round(); await his.round(); }
  for (const each of [hers, his]) {
    assert.deepEqual(holding(each, 'Books'), ['Home']);
    assert.deepEqual(each.titles('Books').sort(), ['dune', 'emma', 'ulysses']);
  }
});

test('someone who doesn’t own the category is told they can’t see everyone in it', async t => {
  const { hers, his, categoryId } = await shared(t);
  his.act({ type: 'category.add', name: 'Mine', id: 'mine' });
  his.act({ type: 'list.add', categoryId: 'mine', name: 'Films', id: 'films' });
  const id = await his.shared.share('films', { email: 'pat@example.com' });
  const { people: left, sure } = await his.shared.leftOut(id, categoryId);
  // Pat owns the category, so she is in it whatever Sam can see.
  assert.deepEqual([left, sure], [[], false]);
  assert.ok(hers);
});

test('lists of one\'s own go into a shared category where they were put, for everyone in it', async t => {
  const { hers, his } = await shared(t);
  his.act({ type: 'category.add', name: 'Mine', id: 'mine' });
  for (const name of ['Books', 'Films', 'Games']) his.act({ type: 'list.add', categoryId: 'mine', name, id: name.toLowerCase() });
  const home = his.category('Home').id;
  // Films goes first, and Books and Games together between the two that were there.
  his.act({ type: 'list.move', categoryId: 'mine', listId: 'films', toCategoryId: home, index: 0 });
  his.act({ type: 'list.move', categoryId: 'mine', listId: 'books', toCategoryId: home, index: 2 });
  his.act({ type: 'list.move', categoryId: 'mine', listId: 'games', toCategoryId: home, index: 3 });
  const order = ['Films', 'Groceries', 'Books', 'Games', 'Chores'];
  assert.deepEqual(names(his.category('Home')), order);
  for (let i = 0; i < 3; i++) await his.round();
  assert.ok(his.category('Home').lists.every(list => list.sharedId));
  assert.deepEqual(names(his.category('Home')), order);
  await hers.round();
  await hers.round();
  assert.deepEqual(names(hers.category('Home')), order);
});

// ---- Review of 11 December 2026, S27 to S42 ----

// S27
test('a category too large to come back stays shared with nobody, and comes back once there is room', async t => {
  let clock = Date.now();
  const { server, hers, his, categoryId } = await shared(t, { now: () => clock });
  // Five more lists of 450 open tasks: more than the 2,000 a workspace holds.
  for (let n = 0; n < 5; n++) await addBigList(hers, `Big ${n}`, `big${n}`, 450);
  await his.shared.leaveCategory(categoryId);
  for (let i = 0; i < 4; i++) await hers.round();
  // Nothing was deleted: the category is still shared, with every list, on the server and on the board.
  assert.equal(server.tables.noticas_shared_categories.length, 1);
  assert.equal(server.tables.noticas_shared_lists.length, 7);
  assert.equal(sharedCategory(hers)?.lists.length, 7);
  assert.equal(hers.titles('Big 4').length, 450);
  const room = hers.shared.categoryRoom(categoryId);
  assert.equal(room?.reason, 'tasks');
  assert.ok(room.over >= 252, 'it says by how much');
  assert.equal(hers.notices.filter(notice => notice.kind === 'category-no-room').length, 1);
  // She deletes a list from it. It then fits, and comes back with the deleted list in Recently deleted.
  hers.act({ type: 'list.delete', categoryId: 'home', listId: hers.list('Big 4').id });
  await hers.round();
  clock += 61_000;
  for (let i = 0; i < 4; i++) await hers.round();
  const home = hers.category('Home');
  assert.equal(home.sharedCategoryId, undefined);
  assert.deepEqual(names(home), ['Groceries', 'Chores', 'Big 0', 'Big 1', 'Big 2', 'Big 3']);
  assert.ok(home.lists.every(list => !list.sharedId));
  assert.equal(hers.titles('Big 3').length, 450);
  assert.deepEqual(deletedLists(hers), ['Big 4']);
  assert.equal(hers.sync.workspace.trash.find(entry => entry.entity.name === 'Big 4').entity.tasks.length, 450);
  assert.equal(server.tables.noticas_shared_categories.length, 0);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  // The note that the shared category was still to be deleted is gone with it.
  assert.equal(home.sharing, undefined);
  assert.equal(hers.shared.categoryRoom(categoryId), null);
  assert.ok(validateState(hers.sync.workspace));
  // The deleted list comes back into the category from Recently deleted, once there is room for it.
  hers.act({ type: 'list.delete', categoryId: 'home', listId: hers.list('Big 3').id });
  hers.act({ type: 'undo', deletedId: hers.sync.workspace.trash.find(entry => entry.entity.name === 'Big 4').entity.id });
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Big 0', 'Big 1', 'Big 2', 'Big 4']);
});

// S27
test('Delete for everyone keeps what Recently deleted has room for, says which lists it has not, and is never refused', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  // Four lists of about 300 KiB: together more than a workspace's 1 MiB.
  for (let n = 0; n < 4; n++) await addBigList(hers, `Big ${n}`, `big${n}`, 30, 'x'.repeat(10_000));
  const plan = await hers.shared.categoryDeletePlan(categoryId);
  assert.deepEqual(plan.kept.map(list => list.name), ['Groceries', 'Chores', 'Big 0', 'Big 1', 'Big 2']);
  assert.deepEqual(plan.lost.map(list => list.name), ['Big 3']);
  // Without the person's word that those lists may go, nothing is deleted.
  await rejectsWith(hers.shared.deleteCategoryForEveryone(categoryId), 'will-lose');
  assert.equal(server.tables.noticas_shared_lists.length, 6);
  assert.equal(sharedCategory(hers)?.lists.length, 6);
  const id = await hers.shared.deleteCategoryForEveryone(categoryId, { losing: plan.lost.map(list => list.id) });
  assert.equal(id, 'home');
  assert.equal(hers.category('Home'), undefined);
  const entry = hers.sync.workspace.trash.find(each => each.kind === 'category' && each.entity.id === 'home');
  assert.deepEqual(names(entry.entity), ['Groceries', 'Chores', 'Big 0', 'Big 1', 'Big 2']);
  assert.equal(entry.entity.lists[2].tasks.length, 30);
  assert.equal(entry.entity.sharedCategoryId, undefined);
  assert.equal(entry.entity.sharing, undefined, 'the shared category is deleted, so its note is gone');
  assert.equal(server.tables.noticas_shared_categories.length, 0);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  assert.ok(validateState(hers.sync.workspace));
  // It comes back from Recently deleted as a category of her own.
  hers.act({ type: 'undo', deletedId: 'home' });
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Big 0', 'Big 1', 'Big 2']);
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  await his.round();
  assert.ok(his.notices.some(notice => notice.kind === 'category-gone' && notice.reason === 'category_deleted'));
});

// S27
test('a category that leaves the board while its delete is being planned is reported as gone', async t => {
  const { pat, hers, categoryId } = await shared(t);
  afterNextRead(pat, 'noticas_shared_categories', () => {
    hers.shared.edit(workspace => ({ ...workspace, categories: workspace.categories.filter(category => category.sharedCategoryId !== categoryId) }));
  });
  await rejectsWith(hers.shared.categoryDeletePlan(categoryId), 'missing');
});

test('a Delete for everyone whose answer is lost, or that stops before the server, is finished later and loses nothing', async t => {
  let clock = Date.now();
  const { server, pat, hers, categoryId } = await shared(t, { now: () => clock });
  const rpc = pat.client.rpc.bind(pat.client);
  // The server is not reached: the category is put back as it was, and the person is told.
  pat.client.rpc = (name, args) => name === 'noticas_delete_shared_category' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(name, args);
  await rejectsWith(hers.shared.deleteCategoryForEveryone(categoryId), 'offline');
  assert.deepEqual(names(sharedCategory(hers)), ['Groceries', 'Chores']);
  assert.equal(server.tables.noticas_shared_lists.length, 2);
  assert.ok(validateState(hers.sync.workspace));
  // The server deletes it and the answer is lost. Whether it is gone can't be asked either.
  const from = pat.client.from.bind(pat.client);
  pat.client.rpc = async (name, args) => {
    const answer = await rpc(name, args);
    if (name !== 'noticas_delete_shared_category') return answer;
    pat.client.from = () => { throw new TypeError('Failed to fetch'); };
    throw new TypeError('Failed to fetch');
  };
  await hers.shared.deleteCategoryForEveryone(categoryId);
  pat.client.rpc = rpc;
  pat.client.from = from;
  const entry = () => hers.sync.workspace.trash.find(each => each.kind === 'category' && each.entity.id === 'home');
  assert.deepEqual(names(entry().entity), ['Groceries', 'Chores']);
  assert.deepEqual(entry().entity.lists[0].tasks.map(item => item.title), ['Milk']);
  assert.equal(entry().entity.sharing?.id, categoryId, 'the workspace notes that the shared category may still be there');
  // A backup never holds the note, so restoring one deletes nothing on the server.
  assert.equal(ownWorkspace(hers.sync.workspace).trash.find(each => each.kind === 'category').entity.sharing, undefined);
  clock += 31_000;
  for (let i = 0; i < 3; i++) await hers.round();
  assert.equal(entry().entity.sharing, undefined);
  assert.equal(server.tables.noticas_shared_categories.length, 0);
});

// S27
test('a category whose delete on the server never happened is deleted there by the owner\'s other device', async t => {
  const { server, pat, hers, categoryId } = await shared(t);
  const second = await device(t, server, pat);
  await second.round();
  const rpc = pat.client.rpc.bind(pat.client);
  const from = pat.client.from.bind(pat.client);
  // The first device saves the category into Recently deleted and can't reach the server for the delete.
  pat.client.rpc = (name, args) => {
    if (name !== 'noticas_delete_shared_category') return rpc(name, args);
    pat.client.from = () => { throw new TypeError('Failed to fetch'); };
    return Promise.reject(new TypeError('Failed to fetch'));
  };
  await hers.shared.deleteCategoryForEveryone(categoryId);
  // Its workspace goes up, and then it stops for good.
  pat.client.from = from;
  await hers.round();
  hers.sync.stop();
  hers.shared.stop();
  pat.client.rpc = rpc;
  assert.equal(server.tables.noticas_shared_categories.length, 1);
  for (let i = 0; i < 4; i++) await second.round();
  assert.equal(server.tables.noticas_shared_categories.length, 0);
  assert.equal(server.tables.noticas_shared_lists.length, 0);
  const entry = second.sync.workspace.trash.find(each => each.kind === 'category' && each.entity.id === 'home');
  assert.deepEqual(names(entry.entity), ['Groceries', 'Chores']);
  assert.equal(entry.entity.sharing, undefined);
  assert.equal(second.category('Home'), undefined);
});

// S27
test('the confirmation names the lists Recently deleted has no room for, and the Share page says why a category can\'t come back', async () => {
  const { categoryLeaveHTML, shareCategoryDialogHTML } = await import('../src/sharing.js');
  const category = { id: 'home', name: 'Home', lists: [] };
  // While the lists are being measured, the delete can't be confirmed.
  assert.match(categoryLeaveHTML(category, true, null), /id="confirm-category-leave" disabled/);
  const fits = categoryLeaveHTML(category, true, { kept: [{ name: 'Groceries' }], lost: [] });
  assert.doesNotMatch(fits, /disabled|category-delete-room/);
  const tight = categoryLeaveHTML(category, true, { kept: [{ name: 'Groceries' }, { name: 'Chores' }], lost: [{ name: 'Big <3>' }] });
  assert.match(tight, /Your Recently deleted has room for 2 of its lists, not for all of them\. “Big &lt;3&gt;” will be gone for good\./);
  assert.match(categoryLeaveHTML(category, true, { kept: [], lost: [{ name: 'A' }, { name: 'B' }] }), /has no room for its lists\. These will be gone for good: “A”, “B”\./);
  // Someone leaving is asked nothing about room.
  assert.doesNotMatch(categoryLeaveHTML(category, false), /disabled|category-delete-room/);
  const page = room => shareCategoryDialogHTML({ category, shared: true, owner: true, people: [], room });
  assert.match(page({ reason: 'tasks', over: 252 }), /can’t become your own again yet: you would have 252 more open tasks and notes than the 2,000 Noticas holds/);
  assert.match(page({ reason: 'size', over: 300_000 }), /Noticas would be 293 KB too full/);
  assert.doesNotMatch(page(null), /share-category-room/);
  // While someone is still in it, there is nothing to say.
  assert.doesNotMatch(shareCategoryDialogHTML({ category, shared: true, owner: true, people: [{ id: 'a', email: 'sam@example.com', state: 'accepted' }], room: { reason: 'tasks', over: 1 } }), /share-category-room/);
});

// S28
test('a second change of key right after the first leaves every list readable', async t => {
  const setup = await shared(t, { extra: ['tom@example.com', 'ann@example.com'] });
  const { server, pat, sam, hers, his, categoryId, accounts: [, , tom, ann] } = setup;
  await join(t, setup, tom);
  const anns = await join(t, setup, ann);
  await his.round();
  await anns.round();
  const rpc = pat.client.rpc.bind(pat.client);
  let rotations = 0;
  pat.client.rpc = async (name, args) => {
    // Pat's own device is slow to save the lists again under the second key,
    if (name === 'noticas_save_shared_list') return { data: null, error: { message: 'timeout' } };
    // and Ann's saves them under it just before the third key arrives.
    if (name === 'noticas_rotate_category_key' && ++rotations === 2) await anns.round();
    return rpc(name, args);
  };
  await hers.shared.removeFromCategory(categoryId, tom.id);
  await hers.shared.removeFromCategory(categoryId, sam.id);
  pat.client.rpc = rpc;
  const rows = () => server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId);
  assert.equal(server.tables.noticas_shared_categories[0].epoch, 3);
  assert.deepEqual(rows().map(row => row.epoch), [2, 2], 'the lists were saved under the second key meanwhile');
  // A device that opens the category now reads both lists, whose rows are under a key the content still holds.
  const second = await device(t, server, pat);
  for (let i = 0; i < 3; i++) await second.round();
  assert.deepEqual(sharedCategory(second).lists.map(list => [list.name, list.unavailable ?? null]), [['Groceries', null], ['Chores', null]]);
  assert.deepEqual(second.titles('Groceries'), ['Milk']);
  assert.deepEqual(second.titles('Chores'), ['Dishes']);
  // The lists are then saved again under the third key, and everyone left goes on changing them.
  for (let i = 0; i < 3; i++) { await second.round(); await anns.round(); }
  assert.deepEqual(rows().map(row => row.epoch), [3, 3]);
  anns.act({ type: 'task.add', categoryId: sharedCategory(anns).id, listId: anns.list('Groceries').id, title: 'Bread' });
  for (let i = 0; i < 2; i++) { await anns.round(); await second.round(); }
  assert.deepEqual(second.titles('Groceries').sort(), ['Bread', 'Milk']);
});

// S28
test('a change of key takes in what someone saved while it was being made', async t => {
  const setup = await shared(t, { extra: ['tom@example.com'] });
  const { server, pat, hers, his, categoryId, accounts: [, , tom] } = setup;
  await join(t, setup, tom);
  await his.round();
  // Sam adds a list after Pat's device has read the category for the change of key, and before the change lands.
  afterNextRead(pat, 'noticas_shared_categories', async () => {
    const home = sharedCategory(his).id;
    his.act({ type: 'list.add', categoryId: home, name: 'Garden', id: 'garden' });
    his.act({ type: 'task.add', categoryId: home, listId: 'garden', title: 'Water the roses' });
    await his.round();
    await his.round();
  });
  await hers.shared.removeFromCategory(categoryId, tom.id);
  assert.equal(server.tables.noticas_shared_categories[0].epoch, 2);
  for (let i = 0; i < 3; i++) { await hers.round(); await his.round(); }
  assert.deepEqual(names(sharedCategory(his)), ['Groceries', 'Chores', 'Garden']);
  assert.deepEqual(his.titles('Garden'), ['Water the roses']);
  assert.deepEqual(names(sharedCategory(hers)), ['Groceries', 'Chores', 'Garden']);
  assert.deepEqual(hers.titles('Garden'), ['Water the roses']);
  const second = await device(t, server, pat);
  for (let i = 0; i < 3; i++) await second.round();
  assert.deepEqual(second.titles('Garden'), ['Water the roses']);
});

// Pat fills Home up to `count` lists, and Sam sees them all.
async function fill({ hers, his }, count) {
  for (let n = 3; n <= count; n++) hers.act({ type: 'list.add', categoryId: 'home', name: `L${n}`, id: `l${n}` });
  for (let i = 0; i < 4; i++) await hers.round();
  for (let i = 0; i < 3; i++) await his.round();
  assert.equal(sharedCategory(his).lists.filter(list => list.sharedId).length, count);
}

// S29
test('a list that finds the category full is kept as a list of the person\'s own, and they are told', async t => {
  const setup = await shared(t);
  const { server, hers, his, categoryId } = setup;
  await fill(setup, 29);
  // Pat adds the thirtieth and it reaches the server. Sam, who has not looked yet, adds one with a task in it.
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Hers', id: 'hers30' });
  for (let i = 0; i < 3; i++) await hers.round();
  const home = sharedCategory(his).id;
  his.act({ type: 'list.add', categoryId: home, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: home, listId: 'sams', id: 'important', title: 'Important' });
  for (let i = 0; i < 4; i++) await his.round();
  // The category has its thirty lists, and Sam's is a list of his own in a category of his own.
  assert.equal(sharedCategory(his).lists.length, 30);
  assert.ok(sharedCategory(his).lists.every(list => list.sharedId));
  const kept = his.board.categories.find(category => category.lists.some(list => list.id === 'sams'));
  assert.ok(kept && !kept.sharedCategoryId, 'the list is in a category of his own');
  assert.equal(his.list('Sams').sharedId, undefined);
  assert.deepEqual(his.titles('Sams'), ['Important']);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'category-list-aside').map(({ list, to }) => [list, to]), [['Sams', kept.name]]);
  assert.ok(validateState(his.sync.workspace));
  // Nothing of it is left in the category, on the server or in its content.
  assert.equal(server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId).length, 30);
  await hers.round();
  assert.equal(sharedCategory(hers).lists.length, 30);
});

// S29
test('with no category of their own to take it, the list that finds the category full goes to Recently deleted', async t => {
  const setup = await shared(t);
  const { hers, his } = setup;
  await fill(setup, 29);
  // Sam keeps nothing but the shared category on his board.
  for (const category of his.board.categories.filter(each => !each.sharedCategoryId)) his.act({ type: 'category.delete', categoryId: category.id });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Hers', id: 'hers30' });
  for (let i = 0; i < 3; i++) await hers.round();
  const home = sharedCategory(his).id;
  his.act({ type: 'list.add', categoryId: home, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: home, listId: 'sams', id: 'important', title: 'Important' });
  for (let i = 0; i < 4; i++) await his.round();
  assert.equal(sharedCategory(his).lists.length, 30);
  const entry = his.sync.workspace.trash.find(each => each.kind === 'list' && each.entity.id === 'sams');
  assert.deepEqual(entry?.entity.tasks.map(item => item.title), ['Important']);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'category-list-aside').map(({ list, to }) => [list, to]), [['Sams', null]]);
  assert.ok(validateState(his.sync.workspace));
});

// ---- S30: a delete or a restore that stopped between the list's row and the category's content ----

// Fails the account's saves of a category's content until the returned function is called.
function failingContentSaves(account) {
  const rpc = account.client.rpc.bind(account.client);
  account.client.rpc = (name, args) => name === 'noticas_save_shared_category' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(name, args);
  return () => { account.client.rpc = rpc; };
}
const deletedNames = async (device, categoryId) => (await device.shared.deletedCategoryLists(categoryId)).map(list => list.name);

test('a delete that stopped before the category noted it is finished at the next look, and the list is in Recently deleted lists', async t => {
  const { server, pat, hers, his, categoryId } = await shared(t);
  const chores = hers.list('Chores');
  const mend = failingContentSaves(pat);
  hers.act({ type: 'list.delete', categoryId: 'home', listId: chores.id });
  await hers.round();
  mend();
  assert.ok(server.tables.noticas_shared_lists.find(row => row.id === chores.sharedId).deleted_at, 'the server took the delete');
  // The delete happened, so nothing says it failed.
  assert.deepEqual(hers.notices.filter(notice => notice.kind === 'category-change-failed'), []);
  for (let turn = 0; turn < 3; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(names(hers.category('Home')), ['Groceries']);
  assert.deepEqual(names(his.category('Home')), ['Groceries']);
  assert.deepEqual(await deletedNames(hers, categoryId), ['Chores']);
  assert.deepEqual(await deletedNames(his, categoryId), ['Chores']);
  // And it can be restored from there.
  await his.shared.restoreCategoryList(categoryId, chores.sharedId);
  for (let turn = 0; turn < 2; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
});

test('a delete that stopped is finished by someone else’s device too', async t => {
  const { pat, hers, his, categoryId } = await shared(t);
  const chores = hers.list('Chores');
  failingContentSaves(pat);
  hers.act({ type: 'list.delete', categoryId: 'home', listId: chores.id });
  await hers.round();
  hers.shared.stop();
  for (let turn = 0; turn < 3; turn++) await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries']);
  assert.deepEqual(await deletedNames(his, categoryId), ['Chores']);
});

test('a restore that stopped before the category noted it is finished at the next look, and the list is back on every board', async t => {
  const { server, sam, hers, his, categoryId } = await shared(t);
  const chores = hers.list('Chores');
  hers.act({ type: 'list.delete', categoryId: 'home', listId: chores.id });
  for (let turn = 0; turn < 3; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(await deletedNames(his, categoryId), ['Chores']);
  const mend = failingContentSaves(sam);
  await his.shared.restoreCategoryList(categoryId, chores.sharedId);
  mend();
  assert.equal(server.tables.noticas_shared_lists.find(row => row.id === chores.sharedId).deleted_at ?? null, null, 'the server took the restore');
  for (let turn = 0; turn < 3; turn++) { await his.round(); await hers.round(); }
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(hers.titles('Chores'), ['Dishes']);
  assert.deepEqual(await deletedNames(hers, categoryId), []);
});

// ---- S31: who a change of key gives the new key to ----

// Whether an account can open the category with the grant its member row holds now.
async function opens(server, categoryId, owner, account) {
  const row = server.tables.noticas_category_members.find(each => each.category_id === categoryId && each.user_id === account.id);
  const category = server.tables.noticas_shared_categories.find(each => each.id === categoryId);
  if (!row || row.epoch !== category.epoch) return false;
  try {
    const opened = await openCategoryGrant({
      privateKey: account.keys.privateKey, categoryId, ownerId: owner.id, ownerSigningKey: owner.keys.signingPublicKey, recipientId: account.id,
      recipientPublicKey: account.keys.publicKey, epoch: row.epoch, role: row.role, wrappedKey: row.wrapped_key, signature: row.signature,
    });
    await decryptSharedCategory(opened.key, { categoryId, revision: category.revision, epoch: category.epoch, ciphertext: category.ciphertext });
    return true;
  } catch { return false; }
}
const membersOf = device => (sharedCategory(device)?.sharedCategory.members ?? []).map(member => member.email).sort();

test('a change of key gives nothing to a member row the owner’s record doesn’t hold, and waits', async t => {
  const setup = await shared(t, { extra: ['tom@example.com', 'mallory@example.com'] });
  const { server, pat, sam, hers, his, categoryId, accounts } = setup;
  const [, , tom, mallory] = accounts;
  await join(t, setup, tom);
  // The server puts Mallory among the category's people by itself.
  server.tables.noticas_category_members.push({ ...server.tables.noticas_category_members.find(row => row.category_id === categoryId && row.user_id === sam.id), user_id: mallory.id });
  // Pat removes Tom, which changes the key: it waits, since someone on the server's list is in no record of hers.
  await rejectsWith(hers.shared.removeFromCategory(categoryId, tom.id), 'record-behind');
  assert.equal(server.tables.noticas_shared_categories.find(row => row.id === categoryId).epoch, 1, 'the key was not changed');
  assert.equal(await opens(server, categoryId, pat, mallory), false, 'Mallory holds no grant Pat made');
  assert.deepEqual(membersOf(hers), ['sam@example.com', 'tom@example.com'], 'and is in nobody’s record');
  // Nobody was taken out over it either.
  assert.ok(server.tables.noticas_category_members.some(row => row.category_id === categoryId && row.user_id === sam.id));
  // With that row gone, the removal goes through, and Mallory never held anything.
  server.tables.noticas_category_members.splice(server.tables.noticas_category_members.findIndex(row => row.user_id === mallory.id), 1);
  await hers.shared.removeFromCategory(categoryId, tom.id);
  assert.equal(server.tables.noticas_shared_categories.find(row => row.id === categoryId).epoch, 2);
  assert.equal(await opens(server, categoryId, pat, sam), true);
  assert.equal(await opens(server, categoryId, pat, tom), false);
  await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
});

test('a record that lost someone is put back from the grant the owner signed, and they keep the category through a change of key', async t => {
  const setup = await shared(t, { extra: ['tom@example.com'] });
  const { server, pat, sam, hers, his, categoryId, accounts } = setup;
  const tom = accounts[2];
  await join(t, setup, tom);
  await hers.round();
  // Pat's record loses Sam, as a workspace that came back from before he was added has it.
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace, categories: workspace.categories.map(category => category.sharedCategoryId !== categoryId ? category
      : { ...category, sharedCategory: { ...category.sharedCategory, members: category.sharedCategory.members.filter(member => member.email !== 'sam@example.com') } }),
  })));
  await hers.round();
  assert.deepEqual(membersOf(hers), ['tom@example.com']);
  await hers.shared.removeFromCategory(categoryId, tom.id);
  assert.deepEqual(membersOf(hers), ['sam@example.com'], 'Sam is in the record again');
  assert.equal(server.tables.noticas_shared_categories.find(row => row.id === categoryId).epoch, 2);
  assert.equal(await opens(server, categoryId, pat, sam), true, 'and holds the new key');
  await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
});

test('someone the record lost is never taken out because their key can’t be asked for', async t => {
  const setup = await shared(t, { extra: ['tom@example.com'] });
  const { server, pat, sam, hers, categoryId, accounts } = setup;
  const tom = accounts[2];
  await join(t, setup, tom);
  await hers.round();
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace, categories: workspace.categories.map(category => category.sharedCategoryId !== categoryId ? category
      : { ...category, sharedCategory: { ...category.sharedCategory, members: category.sharedCategory.members.filter(member => member.email !== 'sam@example.com') } }),
  })));
  await hers.round();
  const rpc = pat.client.rpc.bind(pat.client);
  pat.client.rpc = (name, args) => name === 'noticas_category_people_keys' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(name, args);
  await rejectsWith(hers.shared.removeFromCategory(categoryId, tom.id), 'record-behind');
  assert.ok(server.tables.noticas_category_members.some(row => row.category_id === categoryId && row.user_id === sam.id), 'Sam is still in the category');
  assert.equal(await opens(server, categoryId, pat, sam), true);
  // A key the server names that Pat's signature doesn't cover puts nobody into the record.
  const other = await server.account('eve@example.com');
  pat.client.rpc = (name, args) => name === 'noticas_category_people_keys'
    ? Promise.resolve({ data: [{ user_id: sam.id, email: 'sam@example.com', public_key: other.keys.publicKey }], error: null }) : rpc(name, args);
  await rejectsWith(hers.shared.removeFromCategory(categoryId, tom.id), 'record-behind');
  assert.deepEqual(membersOf(hers), ['tom@example.com']);
  assert.equal(server.tables.noticas_shared_categories.find(row => row.id === categoryId).epoch, 1);
});

// ---- S33: one account's two devices each putting the category on the board ----

test('a category that two devices of one account each put on the board is there once', async t => {
  const { server, sam, hers, his } = await people(t);
  const clock = Date.now();
  const second = await device(t, server, sam, { now: () => clock });
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  // Sam's other device sees the invite offer before the first one's workspace has arrived and accepts it explicitly.
  const [offer2] = await second.shared.categoryOffers();
  assert.ok(offer2, 'the second device sees the offer explicitly instead of silently auto-adopting');
  assert.equal(await second.shared.acceptCategory(offer2), 'added');
  const holds = () => second.sync.workspace.categories.some(category => category.sharedCategoryId === categoryId);
  assert.ok(holds(), 'the second device put it on its board too');
  // On it, Sam puts a list of his own into the category he sees.
  const mine = second.sync.workspace.categories.find(category => category.sharedCategoryId === categoryId).id;
  second.act({ type: 'list.add', categoryId: mine, name: 'Sams', id: 'sams' });
  second.act({ type: 'task.add', categoryId: mine, listId: 'sams', id: 'important', title: 'Important' });
  for (let turn = 0; turn < 4; turn++) { await his.round(); await second.round(); await hers.round(); }
  for (const each of [his, second]) {
    const found = each.sync.workspace.categories.filter(category => category.sharedCategoryId === categoryId);
    assert.equal(found.length, 1, 'one category in the workspace');
    assert.equal(validateState(each.sync.workspace), true);
    assert.deepEqual(each.board.categories.filter(category => category.name === 'Home').map(names), [['Groceries', 'Chores', 'Sams']]);
    assert.deepEqual(each.titles('Sams'), ['Important']);
  }
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Sams']);
});

// ---- S34: a list restored from Recently deleted into a category shared since ----

test('a list restored into a category that was shared since it was deleted is said to be shared now', async t => {
  const { hers, his } = await people(t);
  hers.act({ type: 'category.add', name: 'Own', id: 'own' });
  hers.act({ type: 'list.add', categoryId: 'own', name: 'Errands', id: 'errands' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Diary', id: 'diary' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'diary', id: 'entry', title: 'Entry' });
  hers.act({ type: 'list.delete', categoryId: 'home', listId: 'diary' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  await his.shared.acceptCategory(offer);
  await his.round();
  const said = () => hers.notices.filter(notice => notice.kind === 'category-list-restored').map(({ categoryId: id, name, list }) => [id, name, list]);
  hers.act({ type: 'undo', deletedId: 'diary' });
  assert.deepEqual(said(), [[categoryId, 'Home', 'Diary']]);
  for (let turn = 0; turn < 3; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores', 'Diary']);
  // A move says so in the app itself, and a new list needs no telling: neither is said again here.
  hers.act({ type: 'list.move', listId: 'errands', categoryId: 'own', toCategoryId: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'New', id: 'new' });
  await hers.round();
  assert.equal(said().length, 1);
});

// ---- S35: what deleting an account says about shared categories ----

const paragraphs = html => [...html.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map(match => match[1]);

test('starting over counts the shared categories an account owns and is in', async t => {
  const { pat, sam } = await shared(t);
  assert.deepEqual(await sharedListsAtStake(pat.client), { owned: 0, people: 0, joined: 0, categories: 1, categoryPeople: 1, joinedCategories: 0 });
  assert.deepEqual(await sharedListsAtStake(sam.client), { owned: 0, people: 0, joined: 0, categories: 0, categoryPeople: 0, joinedCategories: 1 });
  assert.deepEqual(paragraphs(startOverWarningHTML(await sharedListsAtStake(pat.client))), [
    'The category you share will be deleted with its lists for everyone in it: 1 person, who keeps no copy.',
  ]);
  assert.deepEqual(paragraphs(startOverWarningHTML(await sharedListsAtStake(sam.client))), [
    'You will be taken out of the category someone else shares with you.',
  ]);
  assert.deepEqual(paragraphs(startOverWarningHTML({ owned: 0, people: 0, joined: 0, categories: 3, categoryPeople: 0, joinedCategories: 2 })), [
    'The 3 categories you share will be deleted with their lists.',
    'You will be taken out of the 2 categories other people share with you.',
  ]);
});

test('the Delete account screen counts a shared category once, not each of its lists as a shared list', async t => {
  const { pat, sam, hers, his, categoryId } = await shared(t);
  // One of its lists is deleted, and waits on the server as the owner's.
  hers.act({ type: 'list.delete', categoryId: 'home', listId: hers.list('Chores').id });
  for (let turn = 0; turn < 2; turn++) { await hers.round(); await his.round(); }
  const stake = accountSharedLists(hers.board, pat.id);
  assert.deepEqual(stake, { owned: [], joined: [] });
  assert.deepEqual(accountSharedLists(his.board, sam.id), { owned: [], joined: [] });
  const mine = accountSharedCategories(hers.board, pat.id);
  assert.deepEqual([mine.owned.map(category => category.sharedCategoryId), mine.joined], [[categoryId], []]);
  const theirs = accountSharedCategories(his.board, sam.id);
  assert.deepEqual([theirs.owned, theirs.joined.map(category => category.name)], [[], ['Home']]);
  // The lists of a category, deleted ones included, are not lists the screen missed.
  assert.deepEqual(await ownedUnseen({ shared: hers.shared, stake, board: hers.board }), { handed: [], offBoard: [] });
  assert.deepEqual(paragraphs(accountDeleteSharedHTML({ stake, categories: mine, heirs: new Map(), requests: new Map() })), [
    'The category “Home” that you share with others will be deleted for everyone in it, with its lists. A category can’t be handed over.',
  ]);
  assert.deepEqual(paragraphs(accountDeleteSharedHTML({ stake, categories: theirs, heirs: new Map(), requests: new Map() })), [
    'You will be taken out of the category someone else shares with you. Everyone else in it keeps it.',
  ]);
});

// ---- S38: Delete for me waits until what the device changed has been sent ----

const inCategory = (server, categoryId) => server.tables.noticas_category_members.filter(row => row.category_id === categoryId).length;

test('Delete for me waits for the device’s unsent changes, and leaves once they have reached the category', async t => {
  let connected = true;
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat@example.com', 'sam@example.com'].map(address => server.account(address)));
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam, { online: () => connected })]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  await his.shared.acceptCategory((await his.shared.categoryOffers())[0]);
  for (let turn = 0; turn < 2; turn++) await his.round();
  // Offline, Sam adds a task to a list and a list of his own to the category.
  connected = false;
  server.failure = () => ({ message: 'Failed to fetch' });
  const home = his.category('Home').id;
  his.act({ type: 'task.add', categoryId: home, listId: his.list('Groceries').id, id: 'bread', title: 'Bread' });
  his.act({ type: 'list.add', categoryId: home, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: home, listId: 'sams', id: 'important', title: 'Important' });
  await rejectsWith(his.shared.leaveCategory(categoryId), 'category-unsent');
  assert.ok(his.category('Home'), 'he stays in the category');
  assert.equal(inCategory(server, categoryId), 2);
  connected = true;
  server.failure = null;
  await his.shared.leaveCategory(categoryId);
  assert.equal(his.category('Home'), undefined);
  assert.equal(inCategory(server, categoryId), 1);
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Sams']);
  assert.deepEqual(hers.titles('Groceries'), ['Bread']);
  assert.deepEqual(hers.titles('Sams'), ['Important'], 'what he changed reached the category before he left');
});

test('someone whose change the server keeps refusing is told so, and can then leave the category without it', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  his.act({ type: 'task.add', categoryId: his.category('Home').id, listId: his.list('Groceries').id, id: 'bread', title: 'Bread' });
  // A list of his own that the category never takes in is unsent too.
  his.act({ type: 'list.add', categoryId: his.category('Home').id, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: his.category('Home').id, listId: 'sams', id: 'important', title: 'Important' });
  server.failure = call => ['noticas_save_shared_list', 'noticas_save_shared_category'].includes(call.rpc) ? { message: 'refused', code: 'P0001' } : null;
  await rejectsWith(his.shared.leaveCategory(categoryId), 'category-unsent-stuck');
  assert.ok(his.category('Home'));
  assert.equal(inCategory(server, categoryId), 2);
  await his.shared.leaveCategory(categoryId, { dropUnsent: true });
  assert.equal(his.category('Home'), undefined);
  assert.equal(inCategory(server, categoryId), 1);
  // The list that never became the category's is his still, in a category of his own, and he is told.
  const kept = his.board.categories.find(category => category.lists.some(list => list.id === 'sams'));
  assert.ok(kept && !kept.sharedCategoryId);
  assert.deepEqual(his.titles('Sams'), ['Important']);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'category-list-aside').map(({ list, to, left }) => [list, to, left]), [['Sams', kept.name, true]]);
  assert.equal(validateState(his.sync.workspace), true);
  server.failure = null;
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores']);
});

// ---- S37: accepting a category with no room for another category ----

test('with 25 categories on the board an invite is not accepted, the reason is the right one, and it can be accepted once there is room', async t => {
  const { server, sam, hers, his } = await people(t);
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  for (let index = his.board.categories.length; index < 25; index++) his.act({ type: 'category.add', name: `Category ${index}`, id: `category-${index}` });
  await his.round();
  const [offer] = await his.shared.categoryOffers();
  await rejectsWith(his.shared.acceptCategory(offer), 'categories-full');
  const row = () => server.tables.noticas_category_members.find(each => each.category_id === categoryId && each.user_id === sam.id);
  assert.equal(row().accepted_at ?? null, null, 'the server was not told yes');
  assert.equal((await his.shared.categoryOffers()).length, 1, 'the invite still waits');
  assert.match(sharingError({ code: 'categories-full' }), /25 categories/);
  his.act({ type: 'category.delete', categoryId: 'category-24' });
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  assert.ok(row().accepted_at);
  await his.round();
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
});

// ---- S41: the order in which the server locks a list and its category ----

test('saving, deleting and restoring a list in a category lock the category’s row before the list’s', async () => {
  const folder = new URL('../../../supabase/migrations/', import.meta.url);
  const files = (await readdir(folder)).filter(name => name.endsWith('.sql')).sort();
  const sql = (await Promise.all(files.map(name => readFile(new URL(name, folder), 'utf8')))).join('\n');
  // The body of a function as the last migration that defines it leaves it.
  const body = name => {
    const start = Math.max(sql.lastIndexOf(`create function public.${name}(`), sql.lastIndexOf(`create or replace function public.${name}(`));
    assert.ok(start >= 0, name);
    return sql.slice(start, sql.indexOf('end $$;', start));
  };
  for (const name of ['noticas_save_shared_list', 'noticas_delete_category_list', 'noticas_restore_category_list']) {
    const text = body(name);
    const category = text.search(/from public\.noticas_shared_categories c where c\.id = \w+(\.\w+)? for (share|update)/);
    const list = text.search(/from public\.noticas_shared_lists l where l\.id = \w+ for update|update public\.noticas_shared_lists/);
    assert.ok(category >= 0 && list >= 0, `${name} locks both`);
    assert.ok(category < list, `${name} locks the category first`);
  }
});

// ---- S42: what the Share category dialog and the invite banner say ----

test('the Share category dialog names a list that is too large and says what sharing changes', async t => {
  const { hers } = await people(t);
  const { shareCategoryDialogHTML } = await import('../src/sharing.js');
  const dialog = () => shareCategoryDialogHTML({ category: hers.category('Home'), shared: false, owner: true, people: null, check: hers.shared.categoryShareCheck('home') });
  assert.deepEqual(hers.shared.categoryShareCheck('home'), { tooLarge: [] });
  assert.doesNotMatch(dialog(), /stop repeating/);
  assert.doesNotMatch(dialog(), /change between tasks and notes/);
  assert.doesNotMatch(dialog(), /share-category-too-large|id="share-submit" disabled/);
  // When an open item in the category has a repeating reminder, the dialog calls it out.
  const firstTask = hers.category('Home').lists[0].tasks[0];
  hers.act({ type: 'task.reminder', categoryId: 'home', listId: hers.category('Home').lists[0].id, taskId: firstTask.id, reminder: { date: '2026-06-01', repeat: { every: 1, unit: 'week' } } });
  assert.match(dialog(), /Repeating reminders in it will stop repeating\./);
  // A list of about 400 KiB is too large for a shared list.
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Huge <1>', id: 'huge' });
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace, categories: workspace.categories.map(category => category.id !== 'home' ? category : {
      ...category, lists: category.lists.map(list => list.id !== 'huge' ? list
        : { ...list, tasks: Array.from({ length: 40 }, (_, index) => ({ id: `huge-${index}`, title: `Task ${index}`, details: 'x'.repeat(10_000), done: false })) }),
    }),
  })));
  assert.deepEqual(hers.shared.categoryShareCheck('home'), { tooLarge: ['Huge <1>'] });
  assert.match(dialog(), /id="share-category-too-large">“Huge &lt;1&gt;” is too large to share\. Move some of its items to another list first\./);
  assert.match(dialog(), /id="share-submit" disabled/);
  await rejectsWith(hers.shared.shareCategory('home', { email: 'sam@example.com' }), 'too-large');
  // Once shared, the page no longer says it.
  assert.doesNotMatch(shareCategoryDialogHTML({ category: hers.category('Home'), shared: true, owner: true, people: [] }), /stop repeating|too large/);
});

test('the invite banner names the category and counts its lists', async t => {
  const { hers, his } = await people(t);
  await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.deepEqual([offer.name, offer.lists, offer.from], ['Home', 2, 'pat@example.com']);
  const { phrases } = await import('../src/text.js');
  assert.equal(phrases.invitedCategory('Pat', offer.name, offer.lists), 'Pat shared the category “Home” with you, with 2 lists.');
  assert.equal(phrases.invitedCategory('Pat', 'Home', 1), 'Pat shared the category “Home” with you, with 1 list.');
  assert.equal(phrases.invitedCategory('', undefined, undefined), 'Someone shared a category with you.');
  // Looking at it accepted nothing.
  assert.equal(his.sync.workspace.categories.some(category => category.sharedCategoryId), false);
  assert.equal((await his.shared.categoryOffers()).length, 1);
});

// ---- S36: what a device that leaves these to the apps, as the command line is, does not do ----

test('a device that can show no notice and holds no pictures leaves a gone category, and a list on its way in, to the apps', async t => {
  const { server, sam, hers, his, categoryId } = await shared(t);
  const line = await device(t, server, sam, { lists: { leaves: false, finishesSharing: false, rotates: false } });
  for (let turn = 0; turn < 2; turn++) await line.round();
  assert.deepEqual(names(line.category('Home')), ['Groceries', 'Chores']);
  // A list of Sam's own put into the category there is not brought in without its pictures: an app does that.
  line.act({ type: 'list.add', categoryId: line.category('Home').id, name: 'Sams', id: 'sams' });
  for (let turn = 0; turn < 2; turn++) await line.round();
  assert.equal(line.list('Sams').sharedId, undefined, 'still his own on the command line');
  assert.equal(server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId).length, 2);
  for (let turn = 0; turn < 3; turn++) await his.round();
  assert.ok(his.list('Sams').sharedId, 'the app brought it in');
  // Pat removes Sam. The command line neither takes the category off the board nor clears the server's note of
  // why, so the app is the one that tells him.
  await hers.shared.removeFromCategory(categoryId, sam.id);
  for (let turn = 0; turn < 2; turn++) await line.round();
  assert.ok(line.sync.workspace.categories.some(category => category.sharedCategoryId === categoryId), 'still in the workspace');
  assert.equal(server.tables.noticas_category_notices.filter(row => row.user_id === sam.id).length, 1, 'the note of why is still on the server');
  assert.deepEqual(line.notices.filter(notice => notice.kind === 'category-gone'), []);
  for (let turn = 0; turn < 2; turn++) await his.round();
  assert.equal(his.category('Home'), undefined);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'category-gone').map(notice => notice.reason), ['removed']);
});

// ---- S32: keys are other people's input too ----

// The category as the server holds it, opened with an account's grant: its content, and what a save of it needs.
async function onServer(server, categoryId, owner, account) {
  const row = server.tables.noticas_shared_categories.find(each => each.id === categoryId);
  const grant = server.tables.noticas_category_members.find(each => each.category_id === categoryId && each.user_id === account.id);
  const opened = await openCategoryGrant({
    privateKey: account.keys.privateKey, categoryId, ownerId: owner.id, ownerSigningKey: owner.keys.signingPublicKey, recipientId: account.id,
    recipientPublicKey: account.keys.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
  });
  const { content, generation } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
  return { content, generation, row, key: opened.key };
}
// Someone in the category saves its content with another key for every list.
async function saveOtherKeys(server, categoryId, owner, account) {
  const { content, generation, row, key } = await onServer(server, categoryId, owner, account);
  const other = await exportListKey((await newListKey()).key);
  const bad = { ...content, lists: content.lists.map(each => ({ ...each, keys: Object.fromEntries(Object.keys(each.keys).map(epoch => [epoch, other])) })) };
  const revision = uid();
  const { error } = await account.client.rpc('noticas_save_shared_category', {
    p_id: categoryId, p_expected_revision: row.revision, p_new_revision: revision, p_epoch: row.epoch,
    p_ciphertext: await encryptSharedCategory(key, { categoryId, revision, generation: generation + 1, epoch: row.epoch }, bad),
  });
  assert.equal(error, null);
  return content;
}
const keysOf = content => content.lists.map(each => each.keys);
const shown = device => sharedCategory(device).lists.map(list => [list.name, list.unavailable ?? 'ok', list.tasks.length]);

test('a save of the category with other keys for its lists is put right by a device that had opened them', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  const good = await saveOtherKeys(server, categoryId, pat, sam);
  for (let turn = 0; turn < 3; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(keysOf((await onServer(server, categoryId, pat, pat)).content), keysOf(good), 'the keys that open the lists are back');
  // So a device that opens the category for the first time afterwards reads every list.
  const second = await device(t, server, pat);
  for (let turn = 0; turn < 3; turn++) await second.round();
  assert.deepEqual(shown(second), [['Groceries', 'ok', 1], ['Chores', 'ok', 1]]);
});

test('a device that had opened the lists reads them after a restart though the category gives other keys, and puts its own back', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  for (const each of [hers, his]) { each.sync.stop(); each.shared.stop(); }
  const good = await saveOtherKeys(server, categoryId, pat, sam);
  // The same device, started again with what it stored.
  const again = await device(t, server, pat, { store: hers.store, storage: hers.storage });
  for (let turn = 0; turn < 3; turn++) await again.round();
  assert.deepEqual(shown(again), [['Groceries', 'ok', 1], ['Chores', 'ok', 1]]);
  again.act({ type: 'task.add', categoryId: 'home', listId: again.list('Groceries').id, id: 'eggs', title: 'Eggs' });
  for (let turn = 0; turn < 3; turn++) await again.round();
  assert.deepEqual(keysOf((await onServer(server, categoryId, pat, pat)).content), keysOf(good));
  const second = await device(t, server, sam);
  for (let turn = 0; turn < 3; turn++) await second.round();
  assert.deepEqual(shown(second), [['Groceries', 'ok', 2], ['Chores', 'ok', 1]]);
});

test('once a list has been saved again under the new key, its earlier key is taken out of the category', async t => {
  const setup = await shared(t, { extra: ['tom@example.com'] });
  const { server, pat, hers, his, categoryId, accounts } = setup;
  const tom = accounts[2];
  await join(t, setup, tom);
  await hers.shared.removeFromCategory(categoryId, tom.id);
  for (let turn = 0; turn < 4; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId).map(row => row.epoch), [2, 2]);
  assert.deepEqual(keysOf((await onServer(server, categoryId, pat, pat)).content).map(keys => Object.keys(keys)), [['2'], ['2']]);
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
  assert.deepEqual(his.titles('Groceries'), ['Milk']);
});

// ---- S40: what a list that was being added leaves behind ----

const FIVE_MINUTES = 5 * 60_000 + 1000;
// Saves the category's content from an account, changed by `change`.
async function saveContent(server, categoryId, owner, account, change) {
  const { content, generation, row, key } = await onServer(server, categoryId, owner, account);
  const revision = uid();
  const { error } = await account.client.rpc('noticas_save_shared_category', {
    p_id: categoryId, p_expected_revision: row.revision, p_new_revision: revision, p_epoch: row.epoch,
    p_ciphertext: await encryptSharedCategory(key, { categoryId, revision, generation: generation + 1, epoch: row.epoch }, change(content)),
  });
  assert.equal(error, null);
}
const entryIds = async (server, categoryId, pat) => (await onServer(server, categoryId, pat, pat)).content.lists.map(each => each.id);
const rowIds = (server, categoryId) => server.tables.noticas_shared_lists.filter(row => row.category_id === categoryId).map(row => row.id);

test('an entry the server has no list for is taken out once a device has watched it for five minutes, and the list still comes in later', async t => {
  let clock = Date.now();
  const { server, pat, sam, hers, his, categoryId } = await shared(t, { now: () => clock });
  // Sam's device notes a new list in the category and stops before the list is on the server.
  const rpc = sam.client.rpc.bind(sam.client);
  sam.client.rpc = (name, args) => name === 'noticas_create_category_list' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(name, args);
  his.act({ type: 'list.add', categoryId: his.category('Home').id, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: his.category('Home').id, listId: 'sams', id: 'important', title: 'Important' });
  await his.round();
  his.sync.stop(); his.shared.stop();
  assert.equal((await entryIds(server, categoryId, pat)).length, 3, 'the entry is in the content');
  assert.equal(rowIds(server, categoryId).length, 2, 'and the server has no list for it');
  // Pat's device sees it, and leaves it for now: the device adding it may be about to finish.
  for (let turn = 0; turn < 2; turn++) await hers.round();
  clock += 60_000;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal((await entryIds(server, categoryId, pat)).length, 3);
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal((await entryIds(server, categoryId, pat)).length, 2, 'taken out, so it no longer counts toward the 30');
  // Sam's device starts again and finishes: the list is noted again and comes in.
  sam.client.rpc = rpc;
  const again = await device(t, server, sam, { store: his.store, storage: his.storage });
  for (let turn = 0; turn < 3; turn++) { await again.round(); await hers.round(); }
  assert.deepEqual(names(hers.category('Home')), ['Groceries', 'Chores', 'Sams']);
  assert.deepEqual(hers.titles('Sams'), ['Important']);
  assert.deepEqual((await entryIds(server, categoryId, pat)).toSorted(), rowIds(server, categoryId).toSorted());
});

test('a list whose entry was taken out while it was being put on the server is noted again by the device that adds it', async t => {
  const { server, pat, sam, hers, his, categoryId } = await shared(t);
  const rpc = sam.client.rpc.bind(sam.client);
  let once = true;
  sam.client.rpc = async (name, args) => {
    if (name === 'noticas_create_category_list' && once) {
      once = false;
      // Another device takes the entry out just before the list reaches the server.
      await saveContent(server, categoryId, pat, pat, content => ({ ...content, lists: content.lists.filter(each => each.id !== args.p_list_id) }));
    }
    return rpc(name, args);
  };
  his.act({ type: 'list.add', categoryId: his.category('Home').id, name: 'Sams', id: 'sams' });
  his.act({ type: 'task.add', categoryId: his.category('Home').id, listId: 'sams', id: 'important', title: 'Important' });
  for (let turn = 0; turn < 3; turn++) { await his.round(); await hers.round(); }
  assert.deepEqual(await entryIds(server, categoryId, pat), rowIds(server, categoryId), 'the content names the list');
  assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores', 'Sams']);
  assert.deepEqual(hers.titles('Sams'), ['Important']);
});

test('a list on the server that the content doesn’t name is deleted by the owner’s device after five minutes, and by nobody else’s', async t => {
  let clock = Date.now();
  let his_clock = Date.now();
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat@example.com', 'sam@example.com'].map(address => server.account(address)));
  const [hers, his] = await Promise.all([device(t, server, pat, { now: () => clock }), device(t, server, sam, { now: () => his_clock })]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  await his.shared.acceptCategory((await his.shared.categoryOffers())[0]);
  for (let turn = 0; turn < 2; turn++) await his.round();
  // A list in the category that nothing names.
  const stray = uid();
  server.tables.noticas_shared_lists.push({ ...server.tables.noticas_shared_lists.find(row => row.category_id === categoryId), id: stray, revision: uid() });
  his_clock += FIVE_MINUTES;
  for (let turn = 0; turn < 2; turn++) await his.round();
  his_clock += FIVE_MINUTES;
  for (let turn = 0; turn < 2; turn++) await his.round();
  assert.ok(rowIds(server, categoryId).includes(stray), 'someone who doesn’t own the category leaves it');
  for (let turn = 0; turn < 2; turn++) await hers.round();
  clock += 60_000;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.ok(rowIds(server, categoryId).includes(stray), 'the owner’s device waits five minutes');
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 3; turn++) await hers.round();
  assert.deepEqual(rowIds(server, categoryId), await entryIds(server, categoryId, pat), 'then it is gone');
  assert.deepEqual(names(hers.category('Home')), ['Groceries']);
});

test('a deleted list the server no longer keeps is taken out of the category’s deleted lists', async t => {
  let clock = Date.now();
  const { server, pat, hers, his, categoryId } = await shared(t, { now: () => clock });
  const chores = hers.list('Chores');
  hers.act({ type: 'list.delete', categoryId: 'home', listId: chores.id });
  for (let turn = 0; turn < 2; turn++) { await hers.round(); await his.round(); }
  assert.equal((await onServer(server, categoryId, pat, pat)).content.deleted.length, 1);
  // The daily job removes it after 30 days.
  server.tables.noticas_shared_lists.splice(server.tables.noticas_shared_lists.findIndex(row => row.id === chores.sharedId), 1);
  for (let turn = 0; turn < 2; turn++) await hers.round();
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal((await onServer(server, categoryId, pat, pat)).content.deleted.length, 0);
});

// ---- S39: sharing a category is noted before it is made, and the person is offered it whole ----

// A device that stops for good at one of its calls to the server: `at` says at which, and `after` whether the
// server still got that call. `restart` gives what the device had stored by then, for it to start again with.
function stopsAt(server, account, target, at, { after = false } = {}) {
  const rpc = account.client.rpc.bind(account.client);
  /** @type {any} */
  let storage = null;
  account.client.rpc = async (name, args) => {
    if (storage) throw new TypeError('Failed to fetch');
    if (!at(name, args)) return rpc(name, args);
    if (after) await rpc(name, args);
    storage = Object.assign(memoryStorage(), JSON.parse(JSON.stringify(target.storage)));
    target.sync.stop(); target.shared.stop();
    server.failure = () => ({ message: 'Failed to fetch' });
    throw new TypeError('Failed to fetch');
  };
  return {
    get stopped() { return Boolean(storage); },
    restart() { account.client.rpc = rpc; server.failure = null; return { storage, store: target.store }; },
  };
}
const grantOf = (server, account) => server.tables.noticas_category_members.find(row => row.user_id === account.id) ?? null;

test('the person invited gets the category’s key only after its last list is in, and the invite is taken before the first', async t => {
  const { server, pat, sam, hers, his } = await people(t);
  const rpc = pat.client.rpc.bind(pat.client);
  const seen = [];
  pat.client.rpc = (name, args) => {
    if (name === 'noticas_create_category_list') seen.push({ invited: server.tables.noticas_category_invites.some(row => row.email === 'sam@example.com'), granted: Boolean(grantOf(server, sam)) });
    return rpc(name, args);
  };
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  assert.deepEqual(seen, [{ invited: true, granted: false }, { invited: true, granted: false }]);
  assert.ok(grantOf(server, sam), 'the key is stored once the lists are in');
  assert.equal(hers.category('Home').sharing, undefined, 'and the note that it was being shared is gone');
  assert.ok(validateState(hers.sync.workspace));
  const [offer] = await his.shared.categoryOffers();
  assert.deepEqual([offer.categoryId, offer.granted, offer.name, offer.lists], [categoryId, true, 'Home', 2]);
});

test('a share that stops once the server has the category, before the workspace points to it, is undone at the next start', async t => {
  let clock = Date.now();
  const { server, pat, sam, hers } = await people(t, { now: () => clock });
  const stop = stopsAt(server, pat, hers, name => name === 'noticas_create_shared_category', { after: true });
  await assert.rejects(hers.shared.shareCategory('home', { email: 'sam@example.com' }));
  assert.equal(server.tables.noticas_shared_categories.length, 1, 'the server has a category nothing points to');
  const again = await device(t, server, pat, { ...stop.restart(), now: () => clock });
  assert.ok(again.category('Home').sharing, 'the workspace noted the sharing before the server was asked');
  for (let turn = 0; turn < 2; turn++) await again.round();
  assert.equal(server.tables.noticas_shared_categories.length, 1, 'a note this young may be another device still at it');
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 3; turn++) await again.round();
  assert.equal(server.tables.noticas_shared_categories.length, 0, 'it no longer counts toward the 5 she may own');
  const home = again.category('Home');
  assert.deepEqual([home.sharedCategoryId, home.sharing], [undefined, undefined]);
  assert.deepEqual(names(home), ['Groceries', 'Chores']);
  assert.deepEqual(again.titles('Groceries'), ['Milk']);
  assert.equal(grantOf(server, sam), null);
  // And it can be shared afresh.
  await again.shared.shareCategory('home', { email: 'sam@example.com' });
  assert.equal(server.tables.noticas_shared_lists.length, 2);
});

test('a share that stops before the invite is taken is undone, and one that stops while its lists come in is finished', async t => {
  let clock = Date.now();
  {
    const { server, pat, sam, hers } = await people(t, { now: () => clock });
    const stop = stopsAt(server, pat, hers, name => name === 'noticas_invite_to_category');
    await assert.rejects(hers.shared.shareCategory('home', { email: 'sam@example.com' }));
    const again = await device(t, server, pat, { ...stop.restart(), now: () => clock });
    assert.ok(again.category('Home').sharedCategoryId, 'it stopped with the category shared with nobody');
    clock += FIVE_MINUTES;
    for (let turn = 0; turn < 4; turn++) await again.round();
    assert.equal(server.tables.noticas_shared_categories.length, 0);
    assert.deepEqual([again.category('Home').sharedCategoryId, again.category('Home').sharing], [undefined, undefined]);
    assert.deepEqual(names(again.category('Home')), ['Groceries', 'Chores']);
    assert.equal(grantOf(server, sam), null);
  }
  {
    const { server, pat, sam, hers, his } = await people(t, { now: () => clock });
    let lists = 0;
    const stop = stopsAt(server, pat, hers, name => name === 'noticas_create_category_list' && ++lists === 2);
    await assert.rejects(hers.shared.shareCategory('home', { email: 'sam@example.com' }));
    assert.equal(server.tables.noticas_shared_lists.length, 1, 'one list is in');
    assert.equal(grantOf(server, sam), null, 'and the person has no key yet');
    const again = await device(t, server, pat, { ...stop.restart(), now: () => clock });
    for (let turn = 0; turn < 4; turn++) await again.round();
    assert.equal(server.tables.noticas_shared_lists.length, 2);
    assert.ok(grantOf(server, sam), 'the key is stored after the last list');
    assert.equal(again.category('Home').sharing, undefined);
    const [offer] = await his.shared.categoryOffers();
    assert.equal(await his.shared.acceptCategory(offer), 'added');
    for (let turn = 0; turn < 2; turn++) await his.round();
    assert.deepEqual(names(his.category('Home')), ['Groceries', 'Chores']);
    assert.deepEqual(his.titles('Chores'), ['Dishes']);
  }
});

test('an invite that fails leaves every list where it was and no shared category behind', async t => {
  const { server, pat, hers } = await people(t);
  const rpc = pat.client.rpc.bind(pat.client);
  const calls = [];
  pat.client.rpc = (name, args) => { calls.push(name); return rpc(name, args); };
  await rejectsWith(hers.shared.shareCategory('home', { email: 'not an address' }), 'failed');
  assert.ok(!calls.includes('noticas_create_category_list'), 'no list was brought in');
  assert.equal(server.tables.noticas_shared_categories.length, 0);
  const home = hers.category('Home');
  assert.deepEqual([home.sharedCategoryId, home.sharing], [undefined, undefined]);
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
});

// ---- An owner's lost pointer to a shared category ----

// The owner's workspace loses its pointer to the category, as a workspace that went wrong would.
function losePointer(target) {
  assert.ok(target.shared.edit(workspace => ({ ...workspace, categories: workspace.categories.filter(category => !category.sharedCategoryId) })));
  target.board = target.shared.board();
}

test('a shared category whose pointer the owner’s workspace lost comes back to the board with its lists and people, and can be managed again', async t => {
  let clock = Date.now();
  const setup = await shared(t, { now: () => clock, extra: ['tom@example.com'] });
  const { server, pat, sam, hers, his, categoryId, accounts } = setup;
  // An invite to an address that has no account waits too.
  assert.equal(await hers.shared.inviteToCategory(categoryId, 'lee@example.com'), 'pending');
  await hers.round();
  losePointer(hers);
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal(sharedCategory(hers), undefined);
  assert.equal(server.tables.noticas_shared_categories.length, 1, 'the category is still on the server, for Sam');

  // A category made a moment ago may be one that another of her devices is still sharing: it is left alone.
  clock += 61_000;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal(sharedCategory(hers), undefined);

  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  const back = sharedCategory(hers);
  assert.ok(back, 'the category is back on her board');
  assert.deepEqual([back.name, back.sharedCategoryId], ['Home', categoryId]);
  assert.deepEqual(names(back), ['Groceries', 'Chores']);
  assert.deepEqual(hers.titles('Groceries'), ['Milk']);
  const pin = hers.sync.workspace.categories.find(category => category.sharedCategoryId === categoryId).sharedCategory;
  assert.deepEqual([pin.owner, pin.signingKey, pin.epoch], [pat.id, pat.keys.signingPublicKey, 1]);
  // The people are the ones whose grants she signed, with the keys those grants were made for.
  assert.deepEqual(pin.members.map(member => [member.id, member.email, member.publicKey]), [[sam.id, 'sam@example.com', sam.keys.publicKey]]);
  // The waiting invite is named by nothing she signed, so it is cancelled rather than trusted, and she is told.
  assert.deepEqual(server.tables.noticas_category_invites.filter(row => row.category_id === categoryId), []);
  assert.deepEqual(hers.notices.filter(notice => notice.kind === 'category-restored').map(notice => [notice.name, notice.cancelled]), [['Home', ['lee@example.com']]]);
  const { phrases } = await import('../src/text.js');
  assert.match(phrases.sharedCategoryRestored('Home', ['lee@example.com']), /Home.*had gone missing.*lee@example\.com/);
  assert.ok(validateState(hers.sync.workspace));
  assert.equal(server.tables.noticas_shared_categories.length, 1);
  assert.equal(server.tables.noticas_shared_lists.length, 2);

  // She owns it as before: a change of hers reaches Sam, she can invite someone, and remove someone.
  hers.act({ type: 'task.add', categoryId: back.id, listId: hers.list('Chores').id, id: 'bins', title: 'Bins' });
  for (let turn = 0; turn < 2; turn++) { await hers.round(); await his.round(); }
  assert.deepEqual(his.titles('Chores'), ['Bins', 'Dishes']);
  const toms = await join(t, setup, accounts[2]);
  assert.deepEqual(names(toms.category('Home')), ['Groceries', 'Chores']);
  await hers.shared.removeFromCategory(categoryId, sam.id);
  for (let turn = 0; turn < 3; turn++) { await hers.round(); await his.round(); }
  assert.equal(server.tables.noticas_shared_categories[0].epoch, 2);
  assert.equal(sharedCategory(his), undefined);
});

test('a shared category that is being deleted on the server, or made by another device, is not put back on the board', async t => {
  let clock = Date.now();
  const { server, pat, hers, categoryId } = await shared(t, { now: () => clock });
  // Her workspace holds the category as her own, with the note that the shared one is still to be deleted.
  const rpc = pat.client.rpc.bind(pat.client);
  pat.client.rpc = (name, args) => name === 'noticas_delete_shared_category' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(name, args);
  assert.ok(hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(({ sharedCategoryId, sharedCategory, ...category }) => sharedCategoryId
      ? { ...category, lists: [], sharing: { id: sharedCategoryId, hold: true, at: clock } } : category),
  })));
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  assert.equal(hers.sync.workspace.categories.some(category => category.sharedCategoryId), false);
  assert.equal(server.tables.noticas_shared_categories.length, 1);
  pat.client.rpc = rpc;
  clock += 61_000;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  assert.equal(server.tables.noticas_shared_categories.length, 0, 'it is deleted once the server is reached');
  assert.equal(hers.sync.workspace.categories.some(category => category.sharedCategoryId === categoryId), false);
});

test('a device that leaves the owner’s duties to the apps does not put a lost category back', async t => {
  let clock = Date.now();
  const server = sharedListsServer();
  const [pat] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const hers = await device(t, server, pat, { now: () => clock, lists: { rotates: false } });
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
  await hers.round();
  await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  losePointer(hers);
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  assert.equal(sharedCategory(hers), undefined);
});

test('a lost shared category that a full board has no room for is said once, by name, and comes back when there is room', async t => {
  let clock = Date.now();
  const { server, hers, categoryId } = await shared(t, { now: () => clock });
  losePointer(hers);
  for (let index = hers.board.categories.length; index < 25; index++) hers.act({ type: 'category.add', name: `Category ${index}`, id: `category-${index}` });
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.equal(hers.board.categories.length, 25);
  const blocked = () => hers.notices.filter(notice => notice.kind === 'category-restore-blocked');

  // Not while the category may still be one another of her devices is sharing.
  clock += 61_000;
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.deepEqual(blocked(), []);

  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 3; turn++) await hers.round();
  assert.equal(sharedCategory(hers), undefined, 'the board has no room for it');
  assert.deepEqual(blocked().map(notice => [notice.categoryId, notice.name]), [[categoryId, 'Home']]);
  // Said once, however often the device looks again.
  for (let look = 0; look < 3; look++) {
    clock += 61_000;
    for (let turn = 0; turn < 2; turn++) await hers.round();
  }
  assert.equal(blocked().length, 1);
  assert.equal(server.tables.noticas_shared_categories.length, 1, 'nothing on the server changed');
  const { phrases } = await import('../src/text.js');
  assert.match(phrases.sharedCategoryRestoreBlocked('Home'), /“Home”.*gone missing.*25 categories.*Delete/);

  // With room, it comes back as it does otherwise.
  hers.act({ type: 'category.delete', categoryId: 'category-24' });
  clock += 61_000;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  assert.deepEqual(names(sharedCategory(hers)), ['Groceries', 'Chores']);
  assert.equal(hers.notices.filter(notice => notice.kind === 'category-restored').length, 1);
  assert.equal(blocked().length, 1);
});

// ---- Found trying it between two accounts on a local stack, 11 December 2026 ----

test('an invite that is accepted and added at once is answered once: the answer says so, and no notice repeats it', async t => {
  const { his } = await shared(t);
  assert.deepEqual(his.notices.filter(notice => notice.kind === 'category-added'), [], 'the answer to the invite already says the category is on the board');
  const { categoryInviteAnswer } = await import('../src/sharing.js');
  assert.match(categoryInviteAnswer(true, 'added', 'Home'), /“Home” is now on your board/);
  assert.match(categoryInviteAnswer(true, 'waiting', 'Home'), /once the person who invited you next opens Noticas/);
  assert.match(categoryInviteAnswer(false, undefined, 'Home'), /declined/i);
});

test('a shared category that leaves the board while it is open leaves another category open', async t => {
  const { hers, his, sam, categoryId } = await shared(t);
  const open = () => his.board.categories.find(category => category.id === his.board.selectedId);
  his.act({ type: 'category.select', categoryId: sharedCategory(his).id });
  assert.equal(open()?.sharedCategoryId, categoryId);
  await his.shared.leaveCategory(categoryId);
  assert.equal(sharedCategory(his), undefined);
  assert.ok(open(), 'after Delete for me, one of the person’s own categories is open');

  // And when the owner removes them.
  const again = await shared(t);
  again.his.act({ type: 'category.select', categoryId: sharedCategory(again.his).id });
  await again.hers.shared.removeFromCategory(again.categoryId, again.sam.id);
  for (let turn = 0; turn < 3; turn++) await again.his.round();
  assert.equal(sharedCategory(again.his), undefined);
  assert.ok(again.his.board.categories.some(category => category.id === again.his.board.selectedId), 'after being removed, one of their own categories is open');
  void hers; void sam;
});

test('the pages for a shared category speak of the category, and say what will happen before it does', async () => {
  const { categoryDeletedHTML, categoryListDeleteHTML, shareCategoryDialogHTML } = await import('../src/sharing.js');
  const category = { id: 'home', name: 'Home' };
  // A sentence in a row made for a name and a button ran out of the dialog.
  const none = categoryDeletedHTML(category, [], true);
  assert.match(none, /<p class="dialog-description">No lists have been deleted in this category in the last 30 days\.<\/p>/);
  assert.doesNotMatch(none, /share-person/);
  assert.match(categoryDeletedHTML(category, [{ id: 'a', name: 'Chores' }], true), /share-person.*Chores/s);

  const ask = categoryListDeleteHTML({ name: 'Chores' }, category);
  assert.match(ask, /“Chores” will be deleted for everyone in “Home”/);
  assert.doesNotMatch(ask, /was deleted/);

  const page = shareCategoryDialogHTML({ category, shared: true, owner: true, people: [{ id: 'sam', email: 'sam@example.com', state: 'accepted' }, { id: 'tom', email: 'tom@example.com', state: 'missing' }] });
  assert.match(page, /aria-label="People in this category"/);
  assert.match(page, /In the category/);
  assert.match(page, /Not in the category/);
  assert.doesNotMatch(page, /on the list|on this list/i);
});

// ---- A new list waits for its name before it goes into a shared category ----

test('a new list that is being named stays out of a shared category, and one left without a name leaves nothing behind', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  const before = rowIds(server, categoryId).length;
  // On a board, Add list makes the list at once and names it in place.
  hers.shared.holdNewList('l9');
  hers.act({ type: 'list.add', categoryId: 'home', name: 'New list', id: 'l9' });
  for (let turn = 0; turn < 3; turn++) await hers.round();
  for (let turn = 0; turn < 2; turn++) await his.round();
  assert.equal(rowIds(server, categoryId).length, before, 'the server hears nothing of a list that has no name yet');
  assert.deepEqual(names(sharedCategory(his)), ['Groceries', 'Chores']);
  assert.deepEqual(names(sharedCategory(hers)), ['Groceries', 'Chores', 'New list'], 'it is on her own board meanwhile');

  // Left without a name, it is discarded as in a category that is not shared.
  hers.act({ type: 'list.discard', categoryId: 'home', listId: 'l9' });
  hers.shared.releaseNewList('l9');
  for (let turn = 0; turn < 3; turn++) await hers.round();
  for (let turn = 0; turn < 2; turn++) await his.round();
  assert.equal(rowIds(server, categoryId).length, before);
  assert.deepEqual(await deletedNames(his, categoryId), [], 'nothing waits in Recently deleted lists');
  assert.deepEqual(names(sharedCategory(hers)), ['Groceries', 'Chores']);
});

test('a new list goes into a shared category once it is named, with the note added to it while naming it', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  const before = rowIds(server, categoryId).length;
  hers.shared.holdNewList('l9');
  hers.act({ type: 'list.add', categoryId: 'home', name: 'New list', id: 'l9' });
  for (let turn = 0; turn < 2; turn++) await hers.round();
  hers.act({ type: 'list.rename', categoryId: 'home', listId: 'l9', name: 'Ideas' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: 'l9', id: 'idea', kind: 'note', title: '', details: 'Paint the fence' });
  hers.shared.releaseNewList('l9');
  for (let turn = 0; turn < 4; turn++) await hers.round();
  for (let turn = 0; turn < 3; turn++) await his.round();
  assert.equal(rowIds(server, categoryId).length, before + 1);
  const arrived = sharedCategory(his).lists.find(list => list.name === 'Ideas');
  assert.ok(arrived?.sharedId, 'the others get it under its name, never as New list');
  assert.equal(arrived.kind, undefined);
  assert.deepEqual(arrived.tasks.map(item => [item.id, item.kind, item.details]), [['idea', 'note', 'Paint the fence']]);
});

test('a new list that nobody finished naming goes into the shared category after five minutes', async t => {
  let clock = Date.now();
  const { server, hers, categoryId } = await shared(t, { now: () => clock });
  const before = rowIds(server, categoryId).length;
  hers.shared.holdNewList('l9');
  hers.act({ type: 'list.add', categoryId: 'home', name: 'New list', id: 'l9' });
  clock += 61_000;
  for (let turn = 0; turn < 3; turn++) await hers.round();
  assert.equal(rowIds(server, categoryId).length, before);
  clock += FIVE_MINUTES;
  for (let turn = 0; turn < 4; turn++) await hers.round();
  assert.equal(rowIds(server, categoryId).length, before + 1, 'a hold that is never let go does not keep a list out for good');
});

test('a list added directly to a shared category is sent at once, and a note added to it is a note on every board', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  const before = rowIds(server, categoryId).length;
  hers.act({ type: 'list.add', categoryId: 'home', id: 'l9', name: 'Recipes' });
  // Sent straight from save(), without waiting for another check round.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(rowIds(server, categoryId).length, before + 1);
  const hersList = sharedCategory(hers).lists.find(list => list.name === 'Recipes');
  assert.ok(hersList?.sharedId);
  assert.equal(hersList.kind, undefined);
  hers.act({ type: 'task.add', categoryId: 'home', listId: hersList.id, id: 'soup', kind: 'note', title: 'Soup', details: 'Leeks' });
  for (let turn = 0; turn < 2; turn++) await hers.round();
  for (let turn = 0; turn < 3; turn++) await his.round();
  const hisList = sharedCategory(his).lists.find(list => list.name === 'Recipes');
  assert.ok(hisList?.sharedId);
  assert.deepEqual(hisList.tasks.map(item => [item.id, item.kind]), [['soup', 'note']]);
});

test('a list added to an empty shared category is sent at once, and a note added to it is a note on every board', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat@example.com', 'sam@example.com'].map(address => server.account(address)));
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  await hers.round();
  const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
  await hers.round();
  const [offer] = await his.shared.categoryOffers();
  assert.equal(await his.shared.acceptCategory(offer), 'added');
  await his.round();
  await his.round();

  hers.act({ type: 'list.add', categoryId: 'home', id: 'l1', name: 'Notes' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(rowIds(server, categoryId).length, 1);
  const hersList = sharedCategory(hers).lists.find(list => list.name === 'Notes');
  assert.ok(hersList?.sharedId);
  hers.act({ type: 'task.add', categoryId: 'home', listId: hersList.id, id: 'gate', kind: 'note', title: '', details: 'Gate code 4821' });
  for (let turn = 0; turn < 2; turn++) await hers.round();
  for (let turn = 0; turn < 3; turn++) await his.round();
  const hisList = sharedCategory(his).lists.find(list => list.name === 'Notes');
  assert.ok(hisList?.sharedId);
  assert.deepEqual(hisList.tasks.map(item => [item.id, item.kind, item.title]), [['gate', 'note', '']]);
});

test('anyone in a shared category can turn an item of its lists into a note and back', async t => {
  const { hers, his } = await shared(t);
  const groceries = who => sharedCategory(who).lists.find(list => list.name === 'Groceries');
  const milkId = groceries(his).tasks.find(item => item.title === 'Milk').id;
  const milk = who => groceries(who).tasks.find(item => item.id === milkId);
  his.act({ type: 'task.kind', categoryId: sharedCategory(his).id, listId: groceries(his).id, taskId: milkId, kind: 'note' });
  await his.round();
  await hers.round();
  assert.equal(milk(hers).kind, 'note');
  assert.equal(milk(hers).title, '');
  assert.equal(milk(hers).details, 'Milk');
  assert.equal(groceries(hers).kind, undefined);

  hers.act({ type: 'task.kind', categoryId: sharedCategory(hers).id, listId: groceries(hers).id, taskId: milkId, kind: 'task' });
  await hers.round();
  await his.round();
  assert.equal(milk(his).kind, undefined);
  assert.equal(milk(his).title, 'Milk');
  assert.equal(milk(his).details, '');
});

test('moving a list out of a shared category, editing it, and moving it back in within 30 days keeps the list and its edits', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  hers.act({ type: 'category.add', name: 'Own', id: 'own' });
  const chores = sharedCategory(hers).lists.find(list => list.name === 'Chores');
  const oldSharedId = chores.sharedId;

  // Move Chores out into a personal category, edit it, and move it right back into Home.
  const ownListId = await hers.shared.moveOutOfCategory(categoryId, oldSharedId, 'own');
  await hers.round();
  hers.act({ type: 'task.add', categoryId: 'own', listId: ownListId, id: 'sweep', title: 'Sweep floor' });
  const home = sharedCategory(hers);
  hers.act({ type: 'list.move', categoryId: 'own', listId: ownListId, toCategoryId: home.id, index: home.lists.length });
  for (let turn = 0; turn < 3; turn++) await hers.round();

  const back = sharedCategory(hers).lists.find(list => list.name === 'Chores');
  assert.ok(back?.sharedId, 'Chores stays on the board as a shared list');
  assert.notEqual(back.sharedId, oldSharedId, 're-added list gets a fresh shared ID distinct from the soft-deleted row');
  assert.deepEqual(hers.titles('Chores'), ['Sweep floor', 'Dishes']);

  for (let turn = 0; turn < 3; turn++) await his.round();
  assert.deepEqual(his.titles('Chores'), ['Sweep floor', 'Dishes']);
  const deletedRow = server.tables.noticas_shared_lists.find(row => row.id === oldSharedId);
  assert.ok(deletedRow?.deleted_at, 'the previous soft-deleted row remains intact');
});

test('re-adding a personal list whose deterministic categoryListId collides with a soft-deleted row keeps its edits', async t => {
  const { server, hers, his } = await shared(t);
  const chores = sharedCategory(hers).lists.find(list => list.name === 'Chores');
  const oldSharedId = chores.sharedId;
  const oldLocalId = chores.id;

  // Delete Chores in the shared category (leaves a soft-deleted row for oldSharedId = categoryListId(categoryId, oldLocalId)).
  hers.act({ type: 'list.delete', categoryId: 'home', listId: oldLocalId });
  for (let turn = 0; turn < 2; turn++) await hers.round();
  assert.ok(server.tables.noticas_shared_lists.find(row => row.id === oldSharedId)?.deleted_at);

  // Add a personal list carrying the exact same local workspace ID (as from an older client's moveOut or trash restore).
  hers.act({ type: 'list.add', categoryId: 'home', id: oldLocalId, name: 'Chores v2' });
  hers.act({ type: 'task.add', categoryId: 'home', listId: oldLocalId, id: 'mop', title: 'Mop kitchen' });
  for (let turn = 0; turn < 3; turn++) await hers.round();

  const added = sharedCategory(hers).lists.find(list => list.name === 'Chores v2');
  assert.ok(added?.sharedId, 'list is promoted instead of disappearing into the soft-deleted row');
  assert.notEqual(added.sharedId, oldSharedId);
  assert.deepEqual(hers.titles('Chores v2'), ['Mop kitchen']);
  for (let turn = 0; turn < 3; turn++) await his.round();
  assert.deepEqual(his.titles('Chores v2'), ['Mop kitchen']);
});

test('noticas_create_category_list only treats a matching live revision as an idempotent retry', async t => {
  const { server, pat, hers, categoryId } = await shared(t);
  const chores = sharedCategory(hers).lists.find(list => list.name === 'Chores');
  const existing = server.tables.noticas_shared_lists.find(row => row.id === chores.sharedId);
  assert.ok(existing);

  // Same category + same revision + live row => idempotent retry succeeds.
  const retry = await pat.client.rpc('noticas_create_category_list', {
    p_category_id: categoryId, p_list_id: existing.id, p_revision: existing.revision,
    p_epoch: existing.epoch, p_ciphertext: existing.ciphertext,
  });
  assert.equal(retry.error, null);

  // Same category + different revision => rejected with 23505.
  const diffRev = await pat.client.rpc('noticas_create_category_list', {
    p_category_id: categoryId, p_list_id: existing.id, p_revision: crypto.randomUUID(),
    p_epoch: existing.epoch, p_ciphertext: existing.ciphertext,
  });
  assert.equal(diffRev.error?.code, '23505');

  // Soft-deleted row (even with same revision) => rejected with 23505.
  await pat.client.rpc('noticas_delete_category_list', { p_list_id: existing.id });
  const deletedRetry = await pat.client.rpc('noticas_create_category_list', {
    p_category_id: categoryId, p_list_id: existing.id, p_revision: existing.revision,
    p_epoch: existing.epoch, p_ciphertext: existing.ciphertext,
  });
  assert.equal(deletedRetry.error?.code, '23505');
});

test('failed category delete or purge RPC never empties shared list image folders', async t => {
  const emptied = [];
  const images = {
    copy: async () => {},
    take: async () => {},
    empty: async sharedId => { emptied.push(sharedId); },
    ready: () => true,
  };
  const { pat, hers, categoryId } = await shared(t, { images: () => images });
  const target = sharedCategory(hers).lists.find(list => list.name === 'Chores');
  hers.act({ type: 'list.delete', categoryId: 'home', listId: target.id });
  for (let turn = 0; turn < 2; turn++) await hers.round();

  const origRpc = pat.client.rpc.bind(pat.client);
  pat.client.rpc = (name, args) => name === 'noticas_purge_category_list'
    ? Promise.reject(new TypeError('Failed to fetch'))
    : origRpc(name, args);
  await assert.rejects(hers.shared.purgeCategoryList(categoryId, target.sharedId));
  assert.deepEqual(emptied, [], 'purgeList must not empty images when DB purge fails');

  pat.client.rpc = (name, args) => name === 'noticas_delete_shared_category'
    ? Promise.reject(new TypeError('Failed to fetch'))
    : origRpc(name, args);
  await assert.rejects(hers.shared.deleteCategoryForEveryone(categoryId));
  assert.deepEqual(emptied, [], 'deleteCategoryForEveryone must not empty images when DB delete fails');
  pat.client.rpc = origRpc;
});

test('deleteCategoryForEveryone and takeBackCategory gather collaborator lists not yet on the board', async t => {
  await t.test('takeBackCategory includes collaborator list added just before they left', async t => {
    const { hers, his, categoryId } = await shared(t);
    const hisHome = his.category('Home').id;
    his.act({ type: 'list.add', categoryId: hisHome, id: 'sam-gift', name: 'Sam Gift' });
    his.act({ type: 'task.add', categoryId: hisHome, listId: 'sam-gift', id: 'keep-me', title: 'Keep me' });
    for (let turn = 0; turn < 3; turn++) await his.round();
    await his.shared.leaveCategory(categoryId);

    // Without polling a round first, Pat immediately takes the category back.
    const taken = await hers.shared.takeBackCategory(categoryId);
    assert.equal(taken, true);
    assert.ok(hers.category('Home').lists.some(l => l.name === 'Sam Gift'), 'newly arrived collaborator list must be preserved');
    assert.deepEqual(hers.titles('Sam Gift'), ['Keep me']);
  });

  await t.test('deleteCategoryForEveryone includes newly arrived collaborator lists instead of dropping them', async t => {
    const { hers, his, categoryId } = await shared(t);
    const hisHome = his.category('Home').id;
    his.act({ type: 'list.add', categoryId: hisHome, id: 'sam-new', name: 'Sam New' });
    his.act({ type: 'task.add', categoryId: hisHome, listId: 'sam-new', id: 'dont-drop', title: 'Do not drop' });
    for (let turn = 0; turn < 3; turn++) await his.round();

    // Without running hers.round() first, Pat deletes the category for everyone.
    await hers.shared.deleteCategoryForEveryone(categoryId);
    const deletedCategory = hers.board.trash.find(entry => entry.kind === 'category')?.entity;
    assert.ok(deletedCategory, 'category is in Recently deleted');
    const rescued = deletedCategory.lists.find(l => l.name === 'Sam New');
    assert.ok(rescued, 'newly arrived collaborator list must be included in deleted category backup');
    assert.deepEqual(rescued.tasks.map(t => t.title), ['Do not drop']);
  });
});

test('lost() and leaveCategory() rescue unsent personal lists into a personal category even when no other category exists', async t => {
  await t.test('lost() creates a personal category when member is removed with an unsent personal list', async t => {
    let connected = true;
    const server = sharedListsServer();
    const [pat, sam] = await Promise.all(['pat@example.com', 'sam@example.com'].map(address => server.account(address)));
    const samFrom = sam.client.from.bind(sam.client);
    const samRpc = sam.client.rpc.bind(sam.client);
    const offline = () => Promise.resolve({ data: null, error: { message: 'Failed to fetch' } });
    const offlineQuery = new Proxy({}, { get: (_, prop) => prop === 'then' ? (res, rej) => offline().then(res, rej) : () => offlineQuery });
    sam.client.from = table => connected ? samFrom(table) : offlineQuery;
    sam.client.rpc = (fn, args) => connected ? samRpc(fn, args) : offline();
    const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam, { online: () => connected })]);
    hers.act({ type: 'category.add', name: 'Home', id: 'home' });
    hers.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'groceries' });
    await hers.round();
    const categoryId = await hers.shared.shareCategory('home', { email: 'sam@example.com' });
    await hers.round();
    await his.shared.acceptCategory((await his.shared.categoryOffers())[0]);
    for (let turn = 0; turn < 2; turn++) await his.round();

    // Sam deletes his personal categories so Home (shared) is his only category.
    for (const cat of [...his.board.categories]) {
      if (!cat.sharedCategoryId) his.act({ type: 'category.delete', categoryId: cat.id });
    }
    await his.round();
    assert.equal(his.board.categories.length, 1);

    // Offline: Sam adds a personal list inside Home.
    connected = false;
    const hisHome = his.category('Home').id;
    his.act({ type: 'list.add', categoryId: hisHome, id: 'sams-unsent', name: 'Sams Unsent' });
    his.act({ type: 'task.add', categoryId: hisHome, listId: 'sams-unsent', id: 'note-1', title: 'Must survive removal' });

    await hers.shared.removeFromCategory(categoryId, sam.id);
    connected = true;
    for (let turn = 0; turn < 2; turn++) await his.round();

    assert.equal(sharedCategory(his), undefined, 'removed shared category leaves board');
    const rescued = his.board.categories.find(cat => !cat.sharedCategoryId && cat.lists.some(l => l.name === 'Sams Unsent'));
    assert.ok(rescued, 'lost() must rescue !isSharedList lists into a created personal category');
    assert.deepEqual(his.titles('Sams Unsent'), ['Must survive removal']);
    assert.equal(validateState(his.sync.workspace), true);
  });

  await t.test('leaveCategory({ dropUnsent: true }) creates a personal category when none exists', async t => {
    const { server, his, categoryId } = await shared(t);
    for (const cat of [...his.board.categories]) {
      if (!cat.sharedCategoryId) his.act({ type: 'category.delete', categoryId: cat.id });
    }
    await his.round();
    assert.equal(his.board.categories.length, 1);

    const hisHome = his.category('Home').id;
    his.act({ type: 'list.add', categoryId: hisHome, id: 'sams-stuck', name: 'Sams Stuck' });
    his.act({ type: 'task.add', categoryId: hisHome, listId: 'sams-stuck', id: 's1', title: 'Kept on leave' });
    server.failure = call => call.rpc === 'noticas_save_shared_category' ? { message: 'refused', code: 'P0001' } : null;
    await his.shared.leaveCategory(categoryId, { dropUnsent: true });
    server.failure = null;

    const rescued = his.board.categories.find(cat => !cat.sharedCategoryId && cat.lists.some(l => l.name === 'Sams Stuck'));
    assert.ok(rescued, 'leaveCategory must create a personal category to rescue personal lists when none exist');
    assert.deepEqual(his.titles('Sams Stuck'), ['Kept on leave']);
    assert.equal(validateState(his.sync.workspace), true);
  });
});

test('moveOutOfCategory fetches collaborator edits, deduplicates task IDs, and leaves server untouched if workspace commit fails', async t => {
  const { server, hers, his, categoryId } = await shared(t);
  const chores = sharedCategory(hers).lists.find(l => l.name === 'Chores');

  // Sam adds a task whose ID collides with one in Pat's own list, and Pat hasn't polled Sam's round yet.
  const hisHome = his.category('Home').id;
  his.act({ type: 'task.add', categoryId: hisHome, listId: his.list('Chores').id, id: 'shared-collide', title: 'From Sam' });
  await his.round();

  hers.act({ type: 'category.add', id: 'own', name: 'Own' });
  hers.act({ type: 'list.add', categoryId: 'own', id: 'own-list', name: 'Mine' });
  hers.act({ type: 'task.add', categoryId: 'own', listId: 'own-list', id: 'shared-collide', title: 'From Pat' });
  await hers.round();

  // Pat moves Chores out without polling a round first: must fetch 'From Sam' AND deduplicate IDs.
  const movedId = await hers.shared.moveOutOfCategory(categoryId, chores.sharedId, 'own');
  assert.ok(movedId);
  assert.equal(validateState(hers.sync.workspace), true, 'colliding task IDs must be deduplicated');
  assert.deepEqual(hers.titles('Chores'), ['From Sam', 'Dishes']);

  // Now test failure: when workspace save hits STORAGE_CONFLICT, moveOutOfCategory aborts WITHOUT soft-deleting on server.
  const groceries = sharedCategory(hers).lists.find(l => l.name === 'Groceries');
  const syncKey = Object.keys(hers.storage).find(k => k.includes('.sync.v1'));
  hers.storage.setItem(syncKey, hers.storage.getItem(syncKey) + ' ');
  await rejectsWith(hers.shared.moveOutOfCategory(categoryId, groceries.sharedId, 'own'), 'not-saved');
  const row = server.tables.noticas_shared_lists.find(r => r.id === groceries.sharedId);
  assert.equal(row?.deleted_at ?? null, null, 'server shared list must NOT be deleted when workspace commit fails');
});

test('beforeMerge carry opens category lists with category key and queues image copies', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const pat1 = await device(t, server, pat);
  pat1.act({ type: 'category.add', id: 'home', name: 'Home' });
  pat1.act({ type: 'list.add', categoryId: 'home', id: 'groceries', name: 'Groceries' });
  pat1.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', id: 'milk', title: 'Milk' });
  await pat1.round();

  // Device 2 syncs before Home is shared, so it has Groceries as a personal list, then goes offline.
  let online2 = true;
  const queued = [];
  const copied = [];
  const pat2Images = {
    copy: async (items, sharedId) => { copied.push({ sharedId, ids: items.flatMap(i => (i.images ?? []).map(img => img.id)) }); },
    queue: (items, sharedId) => { queued.push({ sharedId, ids: items.flatMap(i => (i.images ?? []).map(img => img.id)) }); },
    take: async () => {},
    empty: async () => {},
    ready: () => true,
  };
  const pat2 = await device(t, server, pat, { online: () => online2, images: pat2Images });
  await pat2.round();

  // Meanwhile pat1 shares Home (including Groceries) with Sam!
  const categoryId = await pat1.shared.shareCategory('home', { email: sam.email });
  await pat1.round();

  // Offline, pat2 edits 'milk' and adds a new task with an image to its personal copy of Groceries.
  online2 = false;
  const pic = newImage(800, 600);
  pat2.act({ type: 'task.edit', categoryId: 'home', listId: 'groceries', taskId: 'milk', title: 'Organic Milk', details: '' });
  pat2.act({ type: 'task.add', categoryId: 'home', listId: 'groceries', id: 'oatmeal', title: 'Oatmeal', images: [pic] });

  // pat2 comes back online and syncs: carry() must open Groceries WITH categoryId and queue image copy.
  online2 = true;
  await pat2.round(6);

  const sharedGroceries = pat2.list('Groceries');
  assert.ok(sharedGroceries?.sharedId);
  assert.equal(sharedGroceries.shared?.category, categoryId);
  assert.equal(sharedGroceries.unavailable, undefined, 'category list container must open with category key, not fail with category: null');
  assert.deepEqual(pat2.titles('Groceries').sort(), ['Oatmeal', 'Organic Milk']);
  const totalImageOps = [...queued, ...copied];
  assert.ok(totalImageOps.some(op => op.sharedId === sharedGroceries.sharedId && op.ids.includes(pic.id)),
    'carry() must queue/copy carried item images into the shared list folder');

  // Pat1 receives carried edits & images on server cleanly.
  await pat1.round(4);
  assert.deepEqual(pat1.titles('Groceries').sort(), ['Oatmeal', 'Organic Milk']);
});

test('noticas_create_category_list bounds initial generation and delete/restore lock category before editor check', async t => {
  const folder = new URL('../../../supabase/migrations/', import.meta.url);
  const files = (await readdir(folder)).filter(name => name.endsWith('.sql')).sort();
  const sql = (await Promise.all(files.map(name => readFile(new URL(name, folder), 'utf8')))).join('\n');
  const body = name => {
    const start = Math.max(sql.lastIndexOf(`create function public.${name}(`), sql.lastIndexOf(`create or replace function public.${name}(`));
    assert.ok(start >= 0, name);
    return sql.slice(start, sql.indexOf('end $$;', start));
  };
  const createSql = body('noticas_create_category_list');
  assert.match(createSql, /public\.noticas_max_list_generation_step\(\)/);
  for (const name of ['noticas_delete_category_list', 'noticas_restore_category_list']) {
    const text = body(name);
    const lock = text.search(/from public\.noticas_shared_categories c where c\.id = \w+ for update/);
    const editor = text.search(/public\.noticas_is_category_editor\(/);
    assert.ok(lock >= 0 && editor >= 0, `${name} locks category and checks editor`);
    assert.ok(lock < editor, `${name} locks category before checking editor`);
  }

  const { server, sam, categoryId } = await shared(t);
  const row = server.tables.noticas_shared_categories.find(entry => entry.id === categoryId);
  for (const generation of [server.limits.generationStep + 1, 999999999999999]) {
    const badId = crypto.randomUUID();
    const { error } = await sam.client.rpc('noticas_create_category_list', {
      p_category_id: categoryId, p_list_id: badId, p_revision: crypto.randomUUID(),
      p_epoch: row.epoch, p_ciphertext: `v2.${generation}.AAAAAAAAAAAAAAAA.AAAA`,
    });
    assert.equal(error?.code, '22023', `generation ${generation} must be rejected`);
    assert.equal(server.tables.noticas_shared_lists.some(entry => entry.id === badId), false);
  }
});

test('takeBack and deleteForEveryone preserve per-list content.trash and copy images from trashed items', async t => {
  const { newImage } = await import('../src/core.js');
  const trashedImg = newImage(120, 90);
  const takenItems = [];
  const makeImages = () => ({
    copy: async () => {},
    take: async (items, sharedId) => { takenItems.push({ sharedId, ids: items.flatMap(i => (i.images ?? []).map(img => img.id)) }); },
    empty: async () => {},
    ready: () => true,
  });

  // 1. takeBack (last other member leaves -> owner takes category back)
  const setup1 = await shared(t, { images: makeImages });
  const g1 = setup1.hers.category('Home').lists.find(l => l.name === 'Groceries');
  setup1.hers.act({ type: 'task.add', categoryId: 'home', listId: g1.id, id: 'trashed-with-pic', title: 'Trash me', images: [trashedImg] });
  await setup1.hers.round();
  setup1.hers.act({ type: 'task.delete', categoryId: 'home', listId: g1.id, taskId: 'trashed-with-pic' });
  await setup1.hers.round();

  await setup1.his.shared.leaveCategory(setup1.categoryId);
  for (let i = 0; i < 4; i++) await setup1.hers.round();
  assert.ok(setup1.hers.sync.workspace.trash.some(e => e.entity.id === 'trashed-with-pic'), 'per-list trash preserved on takeBack');
  assert.ok(takenItems.some(op => op.sharedId === g1.sharedId && op.ids.includes(trashedImg.id)), 'takeBack copies trashed task images');
  setup1.hers.act({ type: 'undo', deletedId: 'trashed-with-pic' });
  assert.ok(setup1.hers.titles('Groceries').includes('Trash me'), 'undo restores task carried from content.trash');

  // 2. deleteForEveryone
  takenItems.length = 0;
  const setup2 = await shared(t, { images: makeImages });
  const g2 = setup2.hers.category('Home').lists.find(l => l.name === 'Groceries');
  const pic2 = newImage(100, 100);
  setup2.hers.act({ type: 'task.add', categoryId: 'home', listId: g2.id, id: 'del-pic', title: 'Deleted photo task', images: [pic2] });
  await setup2.hers.round();
  setup2.hers.act({ type: 'task.delete', categoryId: 'home', listId: g2.id, taskId: 'del-pic' });
  await setup2.hers.round();

  await setup2.hers.shared.deleteCategoryForEveryone(setup2.categoryId);
  assert.ok(takenItems.some(op => op.sharedId === g2.sharedId && op.ids.includes(pic2.id)), 'deleteForEveryone copies trashed task images');
  assert.ok(setup2.hers.sync.workspace.trash.some(e => e.entity.id === 'del-pic'), 'per-list trash preserved on deleteForEveryone');
  setup2.hers.act({ type: 'undo', deletedId: 'home' });
  setup2.hers.act({ type: 'undo', deletedId: 'del-pic' });
  assert.ok(setup2.hers.titles('Groceries').includes('Deleted photo task'));
});

test('an unchanged sync round with a shared category and shared lists finishes in a single noticas_sync_heads RPC', async t => {
  const { server, his } = await shared(t);
  await his.round();
  server.calls.length = 0;
  await his.round(1);
  assert.equal(server.calls.length, 1);
  assert.equal(server.calls[0].rpc, 'noticas_sync_heads');
});

test('an offline failure after noticas_add_category_member landed keeps the member in the owner’s pinned record', async t => {
  const { server, pat, hers, sam } = await people(t);
  const categoryId = await hers.shared.shareCategory('home');
  let dropOnce = true;
  const originalRpc = pat.client.rpc.bind(pat.client);
  pat.client.rpc = async (name, params) => {
    const result = await originalRpc(name, params);
    if (name === 'noticas_add_category_member' && dropOnce) {
      dropOnce = false;
      return { data: null, error: { message: 'Failed to fetch' } };
    }
    return result;
  };
  await hers.shared.inviteToCategory(categoryId, 'sam@example.com');
  const pins = hers.category('Home').sharedCategory;
  assert.ok(pins.members.some(m => m.id === sam.id && !m.pending), 'member stays pinned when server confirms the grant');
  assert.equal(server.calls.some(call => call.rpc === 'noticas_add_category_member'), true);
});

test('a new device does not re-offer an already-accepted shared category before its initial workspace sync finishes', async t => {
  const { server, sam } = await shared(t);
  let synced = false;
  const fresh = await device(t, server, sam, { online: () => synced });
  assert.equal(fresh.sync.inStep, false);
  assert.deepEqual(await fresh.shared.categoryOffers(), []);
  synced = true;
  await fresh.round();
  assert.equal(fresh.sync.inStep, true);
  assert.ok(fresh.category('Home'), 'the accepted shared category arrives with the workspace');
  assert.deepEqual(await fresh.shared.categoryOffers(), []);
});

test('deletedLists, gather, and purgeList handle soft-deleted lists still in content.lists', async t => {
  const { pat, hers, categoryId } = await shared(t);
  const groceries = hers.category('Home').lists.find(l => l.name === 'Groceries');
  assert.ok(groceries?.sharedId);

  // Soft-delete the list on the server without running agree() so content.lists still holds it.
  const { error: delErr } = await pat.client.rpc('noticas_delete_category_list', { p_list_id: groceries.sharedId });
  assert.equal(delErr, null);

  // deletedLists must still find and decrypt the soft-deleted list even before agree() moves it to content.deleted.
  const deleted = await hers.shared.deletedCategoryLists(categoryId);
  assert.deepEqual(deleted.map(d => [d.id, d.name]), [[groceries.sharedId, 'Groceries']]);

  // deleteCategoryForEveryone must preserve it in the owner's Recently deleted instead of dropping it.
  await hers.shared.deleteCategoryForEveryone(categoryId);
  const trashedList = hers.sync.workspace.trash.find(e => e.kind === 'list' && e.entity.name === 'Groceries');
  assert.ok(trashedList, 'soft-deleted list still in content.lists is preserved in trash on teardown');

  // Verify purgeList cleans up an entry still in content.lists as well as content.deleted.
  const setup2 = await shared(t);
  const g2 = setup2.hers.category('Home').lists.find(l => l.name === 'Groceries');
  const { error: delErr2 } = await setup2.pat.client.rpc('noticas_delete_category_list', { p_list_id: g2.sharedId });
  assert.equal(delErr2, null);
  await setup2.hers.shared.purgeCategoryList(setup2.categoryId, g2.sharedId);
  const catRecord = await setup2.hers.store.get(`category.${setup2.categoryId}`);
  assert.equal(catRecord.record.content.lists.some(l => l.id === g2.sharedId), false, 'purgeList removes entry from content.lists');
  assert.equal(catRecord.record.content.deleted.some(l => l.id === g2.sharedId), false, 'purgeList removes entry from content.deleted');
});

test('a stale in-flight shared category fetchRow cannot overwrite a newer local commit', async t => {
  const { pat, hers, categoryId } = await shared(t);
  await hers.round();

  // Force the next background sync round to fall through to fetchRow and pause that stale read.
  const origFrom = pat.client.from.bind(pat.client);
  let releaseStaleRead = null;
  let staleReadStarted = null;
  const staleStarted = new Promise(resolve => { staleReadStarted = resolve; });
  let interceptOnce = true;
  pat.client.from = table => {
    const builder = origFrom(table);
    if (table !== 'noticas_shared_categories' || !interceptOnce) return builder;
    const origMaybeSingle = builder.maybeSingle?.bind(builder);
    if (!origMaybeSingle) return builder;
    builder.maybeSingle = async () => {
      if (!interceptOnce) return origMaybeSingle();
      interceptOnce = false;
      const staleResult = await origMaybeSingle();
      staleReadStarted();
      await new Promise(resolve => { releaseStaleRead = resolve; });
      return staleResult;
    };
    return builder;
  };
  // Force full-fetch path by reporting a differing revision from noticas_sync_heads once.
  const origRpc = pat.client.rpc.bind(pat.client);
  let forceMissOnce = true;
  pat.client.rpc = async (name, args) => {
    const res = await origRpc(name, args);
    if (name === 'noticas_sync_heads' && forceMissOnce && res.data?.shared_categories) {
      forceMissOnce = false;
      return {
        ...res,
        data: {
          ...res.data,
          shared_categories: res.data.shared_categories.map(c => c.id === categoryId ? { ...c, revision: crypto.randomUUID() } : c),
        },
      };
    }
    return res;
  };

  const staleRound = hers.sync.refresh();
  await staleStarted;

  // While the stale fetchRow is paused, rename the category so generation advances on the server and locally.
  hers.act({ type: 'category.rename', categoryId: 'home', name: 'Renamed Home' });
  for (let i = 0; i < 4 && hers.category('Renamed Home') == null; i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 30));

  // Release the stale fetchRow; it must NOT overwrite 'Renamed Home' back to 'Home'.
  releaseStaleRead();
  await staleRound;
  pat.client.from = origFrom;
  pat.client.rpc = origRpc;

  assert.equal(hers.category('Renamed Home')?.name, 'Renamed Home', 'newer local commit must not be reverted by stale fetchRow');
});

test('corrupted shared category ciphertext transitions status to unavailable and notifies UI', async t => {
  const { server, hers, categoryId } = await shared(t);
  await hers.round();
  assert.equal(hers.shared.categoryStatus(categoryId), 'ready');

  // Corrupt the category row's ciphertext with a new revision so decryptSharedCategory throws InvalidSharedListError.
  const row = server.tables.noticas_shared_categories.find(r => r.id === categoryId);
  row.revision = crypto.randomUUID();
  row.ciphertext = 'not-a-valid-ciphertext';

  await hers.round(1);
  assert.equal(hers.shared.categoryStatus(categoryId), 'unavailable', 'permanent crypto error marks category unavailable');
  const { NewerWorkspaceError, readSharedCategory } = await import('../src/core.js');
  assert.throws(() => readSharedCategory({ version: 99 }), NewerWorkspaceError);
});
