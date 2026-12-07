// Deleting a category that holds shared lists: the person first says what happens to each shared list in it,
// those answers are carried out, and only then is the category deleted, which Undo brings back with its own lists
// alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedListError, validateState } from '../src/core.js';
import { clearSharedLists, moveWithoutRoom, sharedListChoices } from '../src/category-delete.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const names = category => category?.lists.map(list => list.name);
const clear = (target, categoryId, picks) => clearSharedLists({ board: () => target.board, act: action => { target.act(action); return true; }, shared: target.shared, categoryId, picks });

// Pat's board has Home and Work. In Home: Chores, her own; Groceries, which she shares with Sam and Kim; Party,
// which she has invited Kim to and nobody has accepted; and Trip, which Sam shares with her. Sam keeps Groceries
// in a category of his own, Shop, beside Errands.
async function home(t) {
  const time = { now: Date.now() };
  const now = () => time.now;
  const server = sharedListsServer({ now });
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const [hers, his, kims] = await Promise.all([pat, sam, kim].map(account => device(t, server, account, { now })));
  // Each starts with only the categories named here.
  for (const each of [hers, his, kims]) for (const category of each.board.categories) each.act({ type: 'category.delete', categoryId: category.id });
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  hers.act({ type: 'category.add', name: 'Work', id: 'work' });
  his.act({ type: 'category.add', name: 'Shop', id: 'shop' });
  his.act({ type: 'category.add', name: 'Errands', id: 'errands' });
  kims.act({ type: 'category.add', name: 'Mine', id: 'mine' });
  for (const [name, id] of [['Chores', 'chores'], ['Groceries', 'groceries'], ['Party', 'party']]) {
    hers.act({ type: 'list.add', categoryId: 'home', name, id });
    hers.act({ type: 'task.add', categoryId: 'home', listId: id, id: `${id}-item`, title: `${name} item` });
  }
  his.act({ type: 'list.add', categoryId: 'errands', name: 'Trip', id: 'trip' });
  his.act({ type: 'task.add', categoryId: 'errands', listId: 'trip', id: 'tickets', title: 'tickets' });
  await Promise.all([hers.round(), his.round()]);
  const accept = async (theirs, categoryId) => {
    const [offer] = await theirs.shared.invites();
    await theirs.shared.accept(offer, categoryId);
    await theirs.round();
  };
  const groceries = await hers.shared.share('groceries', { email: sam.email });
  time.now += 1000;
  await accept(his, 'shop');
  await hers.shared.invite(groceries, kim.email);
  time.now += 1000;
  await accept(kims, 'mine');
  const party = await hers.shared.share('party', { email: kim.email });
  const trip = await his.shared.share('trip', { email: pat.email });
  await accept(hers, 'home');
  await Promise.all([hers.round(), his.round(), kims.round()]);
  assert.deepEqual(names(hers.category('Home')), ['Chores', 'Groceries', 'Party', 'Trip']);
  const ids = { groceries, party, trip };
  const listId = name => hers.list(name).id;
  return { server, pat, sam, kim, hers, his, kims, ids, listId, time };
}

test('someone a list was shared with moves it to another category or leaves it, and the category goes', async t => {
  const { server, sam, hers, his, kims, ids } = await home(t);
  const [entry] = sharedListChoices(his.board, 'shop', sam.id);
  assert.deepEqual([entry.list.name, entry.owns, entry.readable, entry.choices, entry.initial], ['Groceries', false, true, ['move', 'leave'], 'move']);
  assert.deepEqual(entry.targets.map(category => category.id), ['errands']);

  // Moved, the list goes on as it was for everyone.
  let result = await clear(his, 'shop', { [entry.list.id]: { choice: 'move', to: 'errands' } });
  assert.deepEqual([result.failed, result.ready, result.done.map(each => each.choice)], [null, true, ['move']]);
  assert.deepEqual(names(his.category('Errands')), ['Trip', 'Groceries']);
  his.act({ type: 'category.delete', categoryId: 'shop' });
  assert.equal(his.category('Shop'), undefined);
  his.act({ type: 'task.add', categoryId: 'errands', listId: entry.list.id, id: 'eggs', title: 'eggs' });
  await his.round();
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['eggs', 'Groceries item']);

  // In the only category there is nowhere to move it, so leaving is where the screen starts.
  assert.deepEqual(his.board.categories.map(category => category.id), ['errands']);
  const [only] = sharedListChoices(his.board, 'errands', sam.id).filter(each => each.list.sharedId === ids.groceries);
  assert.deepEqual([only.choices, only.initial], [['leave'], 'leave']);
  const picks = Object.fromEntries(sharedListChoices(his.board, 'errands', sam.id).map(each => [each.list.id, { choice: each.list.sharedId === ids.groceries ? 'leave' : 'everyone' }]));
  result = await clear(his, 'errands', picks);
  assert.equal(result.failed, null);
  assert.equal(pointer(his.sync.workspace, ids.groceries), undefined);
  assert.equal(server.tables.noticas_list_members.some(row => row.list_id === ids.groceries && row.user_id === sam.id), false);
  // Everyone else keeps it.
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['eggs', 'Groceries item']);
});

test('the owner moves a list, asks someone to take it over, or deletes it for everyone; a list nobody can take only goes for everyone', async t => {
  const { server, pat, sam, hers, his, kims, ids, listId } = await home(t);
  const choices = Object.fromEntries(sharedListChoices(hers.board, 'home', pat.id).map(each => [each.list.name, each]));
  assert.deepEqual(Object.keys(choices), ['Groceries', 'Party', 'Trip']);
  assert.deepEqual([choices.Groceries.owns, choices.Groceries.choices, choices.Groceries.initial], [true, ['move', 'hand-over', 'everyone'], 'move']);
  assert.deepEqual([choices.Trip.owns, choices.Trip.choices], [false, ['move', 'leave']]);
  assert.deepEqual(choices.Groceries.targets.map(category => category.id), ['work']);
  // Who would take each over is the server's to say: Sam has been on Groceries longest, and nobody has accepted Party.
  assert.equal((await hers.shared.heir(ids.groceries)).id, sam.id);
  assert.equal(await hers.shared.heir(ids.party), null);

  const result = await clear(hers, 'home', {
    [listId('Groceries')]: { choice: 'hand-over', to: 'work', heir: sam.id },
    [listId('Party')]: { choice: 'everyone' },
    [listId('Trip')]: { choice: 'move', to: 'work' },
  });
  assert.equal(result.failed, null);
  assert.equal(result.ready, true);
  // Moves go first, with the list to be handed over, then the rest in the order the lists stand.
  assert.deepEqual(result.done.map(each => [each.list.name, each.choice]), [['Trip', 'move'], ['Groceries', 'hand-over'], ['Party', 'everyone']]);
  assert.equal(result.done.at(-1).kept, true);
  assert.deepEqual(names(hers.category('Home')), ['Chores']);
  // Groceries waits in Work, still Pat's, until Sam says yes. Party is gone for Kim, who never took it, and in
  // Pat's Recently deleted.
  assert.deepEqual(names(hers.category('Work')), ['Groceries', 'Trip']);
  const row = () => server.tables.noticas_shared_lists.find(each => each.id === ids.groceries);
  assert.equal(row().owner_id, pat.id);
  assert.equal((await hers.shared.handoverRequest(ids.groceries)).to, sam.id);
  assert.equal(server.tables.noticas_shared_lists.some(each => each.id === ids.party), false);
  assert.ok(hers.board.trash.some(entry => entry.kind === 'list' && entry.entity.name === 'Party'));
  hers.act({ type: 'category.delete', categoryId: 'home' });
  const offer = (await his.shared.invites()).find(each => each.handover);
  await his.shared.accept(offer);
  assert.equal(row().owner_id, sam.id);
  await hers.round();
  assert.deepEqual(names(hers.category('Work')), ['Trip']);
  await his.round();
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Groceries item']);
  assert.equal(pointer(his.sync.workspace, ids.groceries).shared.owner, sam.id);
});

test('a list can only be handed over from a category when there is another for it to wait in', async t => {
  const { pat, hers, listId } = await home(t);
  hers.act({ type: 'list.move', categoryId: 'home', listId: listId('Trip'), toCategoryId: 'work', index: 0 });
  const [groceries] = sharedListChoices(hers.board, 'home', pat.id);
  assert.deepEqual(groceries.choices, ['move', 'hand-over', 'everyone']);
  // A request that can't be sent leaves the list moved, still the owner's, and the category can be deleted.
  const result = await clear(hers, 'home', {
    [listId('Groceries')]: { choice: 'hand-over', to: 'work', heir: 'nobody' },
    [listId('Party')]: { choice: 'everyone' },
  });
  assert.deepEqual([result.failed.list.name, result.failed.choice, result.failed.error.code], ['Groceries', 'hand-over', 'heir-changed']);
  assert.deepEqual(names(hers.category('Work')), ['Trip', 'Groceries']);
  for (const category of hers.board.categories.filter(each => each.id !== 'home')) {
    for (const list of category.lists.filter(each => !each.sharedId)) hers.act({ type: 'list.delete', categoryId: category.id, listId: list.id });
  }
  hers.act({ type: 'list.move', categoryId: 'work', listId: listId('Groceries'), toCategoryId: 'home', index: 0 });
  hers.act({ type: 'list.move', categoryId: 'work', listId: listId('Trip'), toCategoryId: 'home', index: 0 });
  hers.act({ type: 'category.delete', categoryId: 'work' });
  const [alone] = sharedListChoices(hers.board, 'home', pat.id).filter(each => each.list.name === 'Groceries');
  assert.deepEqual(alone.choices, ['everyone']);
});

test('a list this device can’t read is moved, left or deleted for everyone, but not passed on', () => {
  const list = (id, owner, unavailable) => ({ id, name: id, tasks: [], sharedId: `s-${id}`, shared: { owner, signingKey: 'k', epoch: 1 }, ...(unavailable ? { unavailable } : {}) });
  const board = {
    version: 1, selectedId: 'a', haptics: true, trash: [],
    categories: [{ id: 'a', name: 'A', lists: [list('mine', 'me', 'error'), list('theirs', 'them', 'error'), { id: 'own', name: 'Own', tasks: [] }] }],
  };
  // In the only category, the owner's unreadable list has no answer picked for it: each of the ones left changes it
  // for others. A readable one can't be handed over there either, since it would have nowhere to wait.
  const [mine, theirs] = sharedListChoices(board, 'a', 'me');
  assert.deepEqual([mine.readable, mine.choices, mine.initial], [false, ['everyone'], null]);
  assert.deepEqual([theirs.choices, theirs.initial], [['leave'], 'leave']);
  board.categories.push({ id: 'b', name: 'B', lists: [] }, { id: 'c', name: 'C', lists: [] });
  board.categories.unshift({ id: 'z', name: 'Z', lists: [] });
  const [moved] = sharedListChoices(board, 'a', 'me');
  assert.deepEqual([moved.choices, moved.initial, moved.targets.map(category => category.id)], [['move', 'everyone'], 'move', ['b', 'c', 'z']]);
  // A category with no room for every list sent to it is named before anything is done.
  board.categories[2].lists = Array.from({ length: 29 }, (_, index) => ({ id: `b${index}`, name: `${index}`, tasks: [] }));
  assert.equal(moveWithoutRoom(board, 'a', { mine: { choice: 'move', to: 'b' } }), null);
  assert.deepEqual(moveWithoutRoom(board, 'a', { mine: { choice: 'move', to: 'b' }, theirs: { choice: 'move', to: 'b' } }), { to: 'b', category: board.categories[2], count: 2 });
  assert.equal(moveWithoutRoom(board, 'a', { mine: { choice: 'move', to: 'gone' } }).category, null);
});

test('when one answer fails part-way the category stays, what went through stays done, and trying again finishes it', async t => {
  const { server, pat, sam, hers, his, ids, listId } = await home(t);
  const picks = {
    [listId('Groceries')]: { choice: 'move', to: 'work' },
    [listId('Party')]: { choice: 'everyone' },
    [listId('Trip')]: { choice: 'leave' },
  };
  // Not enough room in Work: nothing is done at all.
  const filler = Array.from({ length: 30 }, (_, index) => `filler-${index}`);
  for (const id of filler) hers.act({ type: 'list.add', categoryId: 'work', name: id, id });
  let result = await clear(hers, 'home', picks);
  assert.deepEqual([result.failed.list.name, result.failed.choice, result.failed.error.code, result.done], ['Groceries', 'move', 'category-full', []]);
  assert.deepEqual(names(hers.category('Home')), ['Chores', 'Groceries', 'Party', 'Trip']);
  for (const id of filler) hers.act({ type: 'list.delete', categoryId: 'work', listId: id });

  // Deleting Party for everyone doesn't reach the server: the move before it stays, and Trip after it waits.
  server.failure = call => call.rpc === 'noticas_delete_shared_list' ? { message: 'Failed to fetch' } : null;
  result = await clear(hers, 'home', picks);
  assert.deepEqual([result.failed.list.name, result.failed.choice, result.ready], ['Party', 'everyone', false]);
  assert.ok(result.failed.error instanceof SharedListError);
  assert.equal(result.failed.error.code, 'offline');
  assert.deepEqual(result.done.map(each => each.list.name), ['Groceries']);
  assert.deepEqual(names(hers.category('Home')), ['Chores', 'Party', 'Trip']);
  assert.deepEqual(names(hers.category('Work')), ['Groceries']);
  // The model still refuses to delete the category while it holds a shared list.
  assert.throws(() => hers.act({ type: 'category.delete', categoryId: 'home' }), /shared lists/);
  assert.ok(server.tables.noticas_list_members.some(row => row.list_id === ids.trip && row.user_id === pat.id));

  // Tried again, the screen asks only about what is left.
  server.failure = null;
  const left = sharedListChoices(hers.board, 'home', pat.id).map(each => each.list.name);
  assert.deepEqual(left, ['Party', 'Trip']);
  result = await clear(hers, 'home', picks);
  assert.deepEqual([result.failed, result.ready, result.done.map(each => each.list.name)], [null, true, ['Party', 'Trip']]);
  hers.act({ type: 'category.delete', categoryId: 'home' });
  await hers.round();
  await his.round();
  assert.equal(pointer(hers.sync.workspace, ids.trip), undefined);
  assert.equal(server.tables.noticas_list_members.some(row => row.list_id === ids.trip && row.user_id === pat.id), false);
  assert.deepEqual(his.titles('Trip'), ['tickets']);
  assert.ok(sam);
});

test('Undo brings back the category and its own lists, and none of its shared lists', async t => {
  const { pat, sam, hers, his, ids, listId } = await home(t);
  const result = await clear(hers, 'home', {
    [listId('Groceries')]: { choice: 'move', to: 'work' },
    [listId('Party')]: { choice: 'everyone' },
    [listId('Trip')]: { choice: 'leave' },
  });
  assert.equal(result.ready, true);
  hers.act({ type: 'category.delete', categoryId: 'home' });
  assert.equal(hers.category('Home'), undefined);
  const entry = hers.board.trash.find(each => each.kind === 'category' && each.entity.id === 'home');
  assert.deepEqual(names(entry.entity), ['Chores']);
  await hers.round();

  hers.act({ type: 'undo', deletedId: 'home' });
  assert.deepEqual(names(hers.category('Home')), ['Chores']);
  assert.deepEqual(hers.titles('Chores'), ['Chores item']);
  // Groceries stays where it was moved, still shared; Trip and Party are not back.
  assert.deepEqual(names(hers.category('Work')), ['Groceries']);
  assert.equal(pointer(hers.sync.workspace, ids.groceries).shared.owner, pat.id);
  assert.equal(pointer(hers.sync.workspace, ids.trip), undefined);
  assert.equal(hers.list('Trip'), undefined);
  assert.equal(validateState(hers.sync.workspace), true);
  // Party is still in Recently deleted, as a list of her own, to restore apart from the category.
  assert.ok(hers.board.trash.some(each => each.kind === 'list' && each.entity.name === 'Party'));
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Trip'), ['tickets']);
  assert.ok(sam);
});
