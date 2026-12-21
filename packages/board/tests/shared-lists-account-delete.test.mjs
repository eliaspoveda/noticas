// Deleting an account that shares lists: the screen says what goes, and asks someone to take over each list the
// person owns, which they can do before the account goes by saying yes. The deletion itself is the
// delete-account function's, which nothing here calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SharedListError } from '../src/core.js';
import { accountSharedLists, ownedUnseen, takeOverUnderWay } from '../src/category-delete.js';
import { sharedListsAtStake, startOverWarningHTML } from '../src/self-service-auth.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const names = lists => lists.map(each => each.list?.name ?? each.name);
const text = html => [...html.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map(match => match[1]);

// Pat owns Groceries and Books, which Sam and Kim have accepted, and Party, which Kim has not answered; she is on
// Trip, which Sam shares with her.
async function people(t) {
  const server = sharedListsServer();
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const [hers, his, kims] = await Promise.all([pat, sam, kim].map(account => device(t, server, account)));
  const home = hers.board.categories[0].id;
  for (const [name, id] of [['Groceries', 'groceries'], ['Books', 'books'], ['Party', 'party']]) hers.act({ type: 'list.add', categoryId: home, name, id });
  his.act({ type: 'list.add', categoryId: his.board.categories[0].id, name: 'Trip', id: 'trip' });
  await Promise.all([hers.round(), his.round()]);
  const accept = async theirs => {
    for (const offer of await theirs.shared.invites()) await theirs.shared.accept(offer, theirs.board.categories[0].id);
    await theirs.round();
  };
  const groceries = await hers.shared.share('groceries', { email: sam.email });
  const books = await hers.shared.share('books', { email: sam.email });
  await accept(his);
  await hers.shared.invite(groceries, kim.email);
  await hers.shared.invite(books, kim.email);
  await accept(kims);
  const party = await hers.shared.share('party', { email: kim.email });
  const trip = await his.shared.share('trip', { email: pat.email });
  await accept(hers);
  await Promise.all([hers.round(), his.round(), kims.round()]);
  const row = id => server.tables.noticas_shared_lists.find(each => each.id === id);
  return { server, pat, sam, kim, hers, his, kims, ids: { groceries, books, party, trip }, row };
}

test('an account with no shared lists sees nothing new, signed in or starting over', async t => {
  const server = sharedListsServer();
  const lee = await server.account('lee@example.com');
  const lees = await device(t, server, lee);
  lees.act({ type: 'list.add', categoryId: lees.board.categories[0].id, name: 'Mine', id: 'mine' });
  assert.deepEqual(accountSharedLists(lees.board, lee.id), { owned: [], joined: [] });
  assert.deepEqual(await sharedListsAtStake(lee.client), { owned: 0, people: 0, joined: 0, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  assert.equal(startOverWarningHTML({ owned: 0, people: 0, joined: 0 }), '');
});

test('the screen counts the lists an owner shares and the lists of others they are on, signed in and from the server', async t => {
  const { pat, sam, kim, hers, his } = await people(t);
  const mine = accountSharedLists(hers.board, pat.id);
  assert.deepEqual([names(mine.owned), names(mine.joined)], [['Groceries', 'Books', 'Party'], ['Trip']]);
  assert.deepEqual(mine.owned.map(entry => entry.readable), [true, true, true]);
  const his_ = accountSharedLists(his.board, sam.id);
  assert.deepEqual([names(his_.owned), names(his_.joined)], [['Trip'], ['Groceries', 'Books']]);

  // Starting over, with nothing unlocked, the server counts for the signed-in account alone.
  assert.deepEqual(await sharedListsAtStake(pat.client), { owned: 3, people: 2, joined: 1, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  assert.deepEqual(await sharedListsAtStake(sam.client), { owned: 1, people: 1, joined: 2, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  assert.deepEqual(await sharedListsAtStake(kim.client), { owned: 0, people: 0, joined: 2, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  assert.deepEqual(text(startOverWarningHTML(await sharedListsAtStake(pat.client))), [
    'The 3 lists you share will be deleted for everyone on them: 2 people, who keep no copy.',
    'Nobody can be asked to take them over from here. To do that, go back and reset your password with your recovery code, or reset it on a device that can still open your tasks and notes, then ask from Delete account in Settings.',
    'You will be taken off the list someone else shares with you.',
  ]);
  // Someone only on others' lists isn't told about passing anything on.
  assert.deepEqual(text(startOverWarningHTML(await sharedListsAtStake(kim.client))), ['You will be taken off the 2 lists other people share with you.']);
  // When the server can't say, the screen still says what happens to shared lists.
  const broken = { rpc: async () => ({ data: null, error: { code: 'PGRST202' } }) };
  assert.equal(await sharedListsAtStake(broken), null);
  assert.deepEqual(text(startOverWarningHTML(null)), ['Any lists and categories you share with others will be deleted for everyone on them, and you will be taken off those others share with you.']);
});

test('an owner asks someone to take a list over before the account goes; what they took is not deleted with it', async t => {
  const { pat, sam, hers, his, ids, row } = await people(t);
  const heir = await hers.shared.heir(ids.groceries);
  assert.equal(heir.id, sam.id);
  await hers.shared.askToTakeOver(ids.groceries, heir.id);
  await hers.shared.askToTakeOver(ids.books, heir.id);
  // Until he says yes, both are hers and go with her account.
  assert.deepEqual(await sharedListsAtStake(pat.client), { owned: 3, people: 2, joined: 1, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  const offers = (await his.shared.invites()).filter(offer => offer.handover);
  assert.deepEqual(offers.map(offer => offer.name).sort(), ['Books', 'Groceries']);
  await his.shared.accept(offers.find(offer => offer.name === 'Groceries'));
  assert.deepEqual([row(ids.groceries).owner_id, row(ids.books).owner_id, row(ids.party).owner_id], [sam.id, pat.id, pat.id]);
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);
  assert.deepEqual(names(accountSharedLists(hers.board, pat.id).owned), ['Books', 'Party']);
  // What is left for the deletion to take, as the server counts it now: Kim never answered Party.
  assert.deepEqual(await sharedListsAtStake(pat.client), { owned: 2, people: 2, joined: 1, categories: 0, categoryPeople: 0, joinedCategories: 0 });
  await his.round();
  assert.equal(his.list('Groceries').shared.owner, sam.id);
});

test('a list nobody can take can only go with the account', async t => {
  const { pat, hers, ids, row } = await people(t);
  // Kim never accepted Party, so nobody can take it.
  assert.equal(await hers.shared.heir(ids.party), null);
  await assert.rejects(hers.shared.askToTakeOver(ids.party, 'anyone'), error => error instanceof SharedListError && error.code === 'no-heir');
  assert.equal(row(ids.party).owner_id, pat.id);
  // A list this device can't read can't be handed over either: it can only go.
  const party = hers.list('Party');
  const unread = accountSharedLists({ categories: [{ id: 'a', name: 'A', lists: [{ ...party, unavailable: 'error' }] }] }, pat.id);
  assert.equal(unread.owned[0].readable, false);
});

test('the account isn’t deleted while a list someone said yes to taking over is still on its way to them', async t => {
  const { server, pat, sam, hers, his, kims, ids, row } = await people(t);
  const lists = () => accountSharedLists(hers.board, pat.id).owned.map(entry => entry.list);
  await hers.shared.askToTakeOver(ids.groceries, sam.id);
  assert.equal(await takeOverUnderWay({ shared: hers.shared, lists: lists() }), null, 'asked, with no yes yet');
  // Kim leaves, so his yes waits for Pat's device to sign again.
  await kims.shared.leave(ids.groceries);
  const offer = (await his.shared.invites()).find(each => each.handover && each.sharedId === ids.groceries);
  assert.equal(await his.shared.accept(offer), 'waiting');
  const held = await takeOverUnderWay({ shared: hers.shared, lists: lists() });
  assert.deepEqual([held.list.name, held.request.email, held.request.accepted], ['Groceries', 'sam@example.com', true]);
  assert.equal(row(ids.groceries).owner_id, pat.id);
  void server;
});

test('a list handed to the account that this device has not followed yet is caught before the account goes', async t => {
  const { server, pat, sam, hers, his, ids } = await people(t);
  // Sam's laptop holds the board from before he took Groceries over on his phone, and hasn't looked since.
  const laptop = await device(t, server, sam);
  await hers.shared.askToTakeOver(ids.groceries, sam.id);
  const offer = (await his.shared.invites()).find(each => each.handover && each.sharedId === ids.groceries);
  assert.equal(await his.shared.accept(offer), 'taken');
  const stake = accountSharedLists(laptop.board, sam.id);
  assert.deepEqual([names(stake.owned), names(stake.joined)], [['Trip'], ['Groceries', 'Books']]);
  // The server says he owns it, so the screen doesn't let it go for everyone without saying so.
  assert.deepEqual(await ownedUnseen({ shared: laptop.shared, stake, board: laptop.board }), { handed: [ids.groceries], offBoard: [] });
  const both = { owned: [{ list: { sharedId: ids.groceries } }, { list: { sharedId: ids.trip } }] };
  assert.deepEqual(await ownedUnseen({ shared: his.shared, stake: both, board: his.board }), { handed: [], offBoard: [] });
  // A list the board holds as one being shared, or in Recently deleted with its delete for everyone still to be
  // finished, is no surprise; one that isn't on the board at all is told as such, not as handed over.
  const noted = list => ({ id: 'noted', name: 'Noted', tasks: [], sharing: { id: list, shared: { owner: sam.id, signingKey: 'k', epoch: 1 } } });
  const board = {
    categories: [{ id: 'a', name: 'A', lists: [noted(ids.trip)] }],
    trash: [{ kind: 'category', entity: { id: 'b', name: 'B', lists: [noted(ids.groceries)] } }],
  };
  assert.deepEqual(await ownedUnseen({ shared: his.shared, stake: { owned: [] }, board }), { handed: [], offBoard: [] });
  assert.deepEqual(await ownedUnseen({ shared: his.shared, stake: { owned: [] }, board: { ...board, trash: [] } }), { handed: [], offBoard: [ids.groceries] });
  const { phrases } = await import('../src/text.js');
  assert.doesNotMatch(phrases.accountDeleteMoreOwned(0, 1), /handed over/);
  assert.match(phrases.accountDeleteMoreOwned(1, 0), /handed over/);
  const broken = { ownedLists: async () => { throw new SharedListError('offline'); } };
  assert.equal(await ownedUnseen({ shared: broken, stake, board: laptop.board }), null);
  void pat;
});
