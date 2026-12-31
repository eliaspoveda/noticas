// Inviting an address nobody uses Noticas with yet. The invite waits on the server and in the owner's record; the
// grant is made by the owner's device once someone has signed up with the address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateState } from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, memoryStorage } from './shared-lists-devices.mjs';

const saved = (target, id = 'groceries') => target.sync.workspace.categories.flatMap(category => category.lists).find(list => list.id === id);
const states = async (target, id) => (await target.shared.people(id)).map(person => [person.email, person.state]);

// Pat with Groceries, which she shares with an address that has no account.
async function invited(t, { now } = {}) {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  const hers = await device(t, server, pat, { now });
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();
  const id = await hers.shared.share('groceries', { email: 'Sam@Example.com ' });
  await hers.round();
  return { server, pat, hers, id };
}

test('a list can be shared with an address that has no account: the invite waits, and the list is shared', async t => {
  const { server, hers, id } = await invited(t);
  assert.equal(saved(hers).sharedId, id);
  assert.deepEqual(saved(hers).shared.members.map(member => [member.id, member.email, member.role, typeof member.pending, member.publicKey]), [['invite:sam@example.com', 'sam@example.com', 'editor', 'number', undefined]]);
  assert.deepEqual(server.tables.noticas_list_invites.map(row => [row.email, row.accepted_by]), [['sam@example.com', null]]);
  assert.deepEqual(server.tables.noticas_list_members.map(row => row.role), ['owner'], 'nobody holds a key yet');
  assert.deepEqual(await states(hers, id), [['sam@example.com', 'pending']]);
  assert.ok(validateState(hers.sync.workspace));
  // Asking again changes nothing, and the list is not taken back while the invite is open.
  assert.equal(await hers.shared.invite(id, 'sam@example.com'), 'pending');
  await hers.round();
  await hers.round();
  assert.equal(saved(hers).shared.members.length, 1);
  assert.equal(server.tables.noticas_shared_lists.length, 1);
});

test('someone who signs up with the invited address and says yes gets the list once the owner’s device has made the grant', async t => {
  let clock = Date.now();
  const { server, hers, id } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  // His app can't name the list yet: it says who invited him.
  const [offer] = await his.shared.invites();
  assert.deepEqual([offer.sharedId, offer.unnamed, offer.waiting, offer.from, offer.name], [id, true, false, 'pat@example.com', undefined]);
  assert.equal(await his.shared.accept(offer, his.board.categories[0].id), null);
  assert.deepEqual(server.tables.noticas_list_invites.map(row => row.accepted_by), [sam.id]);
  assert.deepEqual((await his.shared.invites()).map(each => [each.unnamed, each.waiting]), [[true, true]]);
  assert.equal(his.list('Groceries'), undefined);
  // Only her device can hand the list over, so she is told that he said yes: once, however often his app looks.
  assert.deepEqual(server.mail.notices, [{ kind: 'accepted', to: 'pat@example.com', from: 'sam@example.com' }]);

  // Her device finds the account behind the address at its next look, and makes the grant. The grant, and the
  // notice that follows it, finish in the background of a check.
  clock += 61_000;
  for (let count = 0; count < 10 && server.mail.notices.length < 2; count++) await hers.round(1);
  assert.deepEqual(saved(hers).shared.members.map(member => [member.id, member.email, member.pending, typeof member.publicKey]), [[sam.id, 'sam@example.com', undefined, 'string']]);
  assert.deepEqual(server.tables.noticas_list_invites, []);
  assert.deepEqual(await states(hers, id), [['sam@example.com', 'accepted']]);
  // He is told that the list he said yes to is there.
  assert.deepEqual(server.mail.notices.slice(1), [{ kind: 'ready', to: 'sam@example.com', from: 'pat@example.com' }]);

  // He already said yes, so the list comes to his board by itself, in the category that is open, and he is told.
  clock += 61_000;
  await his.round();
  assert.deepEqual(await his.shared.invites(his.board.categories[0].id), []);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk']);
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.name, notice.from]), [['joined', 'Groceries', 'pat@example.com']]);
  // Asking again adds no second list.
  assert.deepEqual(await his.shared.invites(his.board.categories[0].id), []);
  assert.equal(his.sync.workspace.categories.flatMap(category => category.lists).filter(list => list.sharedId === id).length, 1);
  // The list works both ways.
  his.act({ type: 'task.add', categoryId: his.board.categories[0].id, listId: his.list('Groceries').id, id: 'bread', title: 'bread' });
  await his.round();
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['bread', 'milk']);
});

test('a list said yes to before it could be named comes to the category chosen for it, not the open one', async t => {
  let clock = Date.now();
  const { server, hers, id } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  his.act({ type: 'category.add', name: 'Home' });
  await his.round();
  const open = his.board.categories[0].id;
  const chosen = his.sync.workspace.categories.find(category => category.name === 'Home')?.id;
  assert.ok(chosen && chosen !== open);
  await his.shared.accept((await his.shared.invites())[0], chosen);
  clock += 61_000;
  for (let count = 0; count < 10 && server.mail.notices.length < 2; count++) await hers.round(1);
  clock += 61_000;
  await his.round();
  await his.shared.invites(open, sharedId => sharedId === id ? chosen : undefined);
  await his.round();
  const where = his.sync.workspace.categories.find(category => category.lists.some(list => list.sharedId === id));
  assert.equal(where?.id, chosen);
});

test('someone who says yes and then changes their address still gets the list', async t => {
  let clock = Date.now();
  const { server, hers } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  const [offer] = await his.shared.invites();
  assert.equal(await his.shared.accept(offer, his.board.categories[0].id), null);
  // Before her device looks, he changes the address on his account.
  server.users.get(sam.id).email = 'sam@elsewhere.example';
  clock += 61_000;
  await hers.round();
  await hers.round();
  assert.deepEqual(saved(hers).shared.members.map(member => [member.id, member.pending]), [[sam.id, undefined]]);
  assert.deepEqual(server.tables.noticas_list_invites, []);
  clock += 61_000;
  await his.round();
  await his.shared.invites(his.board.categories[0].id);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk']);
});

test('when the owner’s device makes the grant before the new person answers, they are offered the list by name', async t => {
  let clock = Date.now();
  const { server, hers, id } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  clock += 61_000;
  await hers.round();
  await hers.round();
  const [offer] = await his.shared.invites();
  assert.deepEqual([offer.sharedId, offer.unnamed, offer.name, offer.from], [id, undefined, 'Groceries', 'pat@example.com']);
  await his.shared.accept(offer, his.board.categories[0].id);
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['milk']);
  assert.deepEqual(his.notices, []);
  // Nobody waited for anybody, so nobody is told anything.
  assert.deepEqual(server.mail.notices, []);
});

test('an invite that is declined, or cancelled by the owner, leaves the list its owner’s own again', async t => {
  let clock = Date.now();
  const { server, hers } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  await his.shared.decline((await his.shared.invites())[0]);
  assert.deepEqual(server.tables.noticas_list_invites, []);
  assert.deepEqual(await his.shared.invites(), []);
  clock += 61_000;
  for (let count = 0; count < 6 && server.tables.noticas_shared_lists.length; count++) await hers.round(1);
  await hers.round();
  assert.deepEqual([server.tables.noticas_shared_lists, saved(hers).sharedId, saved(hers).sharing, hers.titles('Groceries')], [[], undefined, undefined, ['milk']]);

  // Shared again with an address that has no account, and cancelled from the share screen.
  const again = await hers.shared.share('groceries', { email: 'kim@example.com' });
  assert.deepEqual(await states(hers, again), [['kim@example.com', 'pending']]);
  assert.equal(await hers.shared.remove(again, 'invite:kim@example.com'), true);
  assert.deepEqual([server.tables.noticas_list_invites, server.tables.noticas_shared_lists, saved(hers).sharedId], [[], [], undefined]);
});

test('a second person on the list keeps it shared when an invite to an address without an account is cancelled', async t => {
  const { server, hers, id } = await invited(t);
  const kim = await server.account('kim@example.com');
  const kims = await device(t, server, kim);
  await hers.shared.invite(id, 'kim@example.com');
  await kims.shared.accept((await kims.shared.invites())[0], kims.board.categories[0].id);
  await kims.round();
  assert.equal(await hers.shared.remove(id, 'invite:sam@example.com'), true);
  assert.deepEqual(await states(hers, id), [['kim@example.com', 'accepted']]);
  assert.equal(server.tables.noticas_shared_lists[0].epoch, 1, 'no key changes when nobody who held it has gone');
  assert.deepEqual(kims.titles('Groceries'), ['milk']);
});

test('the command line leaves invites that wait for an account to the apps', async t => {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  let clock = Date.now();
  const hers = await device(t, server, pat, { now: () => clock, lists: { rotates: false } });
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  await hers.round();
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await server.account('sam@example.com');
  clock += 61_000;
  await hers.round();
  await hers.round();
  assert.deepEqual(await states(hers, id), [['sam@example.com', 'pending']]);
});

test('the invited address is emailed once, and a second list from the same person within days sends no second email', async t => {
  const { server, hers, id } = await invited(t);
  assert.deepEqual(server.mail.sent.map(mail => [mail.to, mail.from]), [['sam@example.com', 'pat@example.com']]);
  assert.equal(saved(hers).shared.members[0].emailed, true);
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.state, person.emailed]), [['pending', true]]);
  assert.ok(validateState(hers.sync.workspace));
  // Asking again, and every later look at the server, sends nothing more.
  assert.equal(await hers.shared.invite(id, 'sam@example.com'), 'pending');
  await hers.round();
  assert.equal(server.mail.sent.length, 1);
  assert.equal(server.calls.filter(call => call.invoke).length, 1, 'the server is asked once');

  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Chores', id: 'chores' });
  await hers.round();
  const second = await hers.shared.share('chores', { email: 'sam@example.com' });
  assert.equal(server.mail.sent.length, 1, 'the first email stands for both lists');
  assert.deepEqual((await hers.shared.people(second)).map(person => [person.state, person.emailed]), [['pending', false]]);
});

test('an address that asked for no invite emails gets none, and the invite stands', async t => {
  const server = sharedListsServer();
  server.mail.stopped.add('sam@example.com');
  const hers = await device(t, server, await server.account('pat@example.com'));
  hers.act({ type: 'list.add', categoryId: hers.board.categories[0].id, name: 'Groceries', id: 'groceries' });
  await hers.round();
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  assert.deepEqual(server.mail.sent, []);
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.state, person.emailed]), [['pending', false]]);
  assert.equal(server.tables.noticas_list_invites.length, 1);
});

test('an email that couldn’t be asked for is asked for again the next time Noticas is opened', async t => {
  let clock = Date.now();
  const server = sharedListsServer({ now: () => clock });
  const pat = await server.account('pat@example.com');
  const storage = memoryStorage();
  const hers = await device(t, server, pat, { now: () => clock, storage });
  hers.act({ type: 'list.add', categoryId: hers.board.categories[0].id, name: 'Groceries', id: 'groceries' });
  await hers.round();
  server.mail.down = true;
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await hers.round();
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.state, person.emailed]), [['pending', false]], 'the invite is made all the same');
  assert.equal(saved(hers).shared.members[0].emailed, undefined);
  // Not again while this app stays open, however often it looks at the server.
  server.mail.down = false;
  clock += 61_000;
  await hers.round();
  await hers.round();
  assert.deepEqual(server.mail.sent, []);

  const reopened = await device(t, server, pat, { now: () => clock });
  await reopened.round();
  clock += 61_000;
  await reopened.round();
  await reopened.round();
  assert.deepEqual(server.mail.sent.map(mail => mail.to), ['sam@example.com']);
  assert.equal(saved(reopened).shared.members[0].emailed, true);
});

test('the share screen and the invite banner say what an invite without an account means', async () => {
  const { shareDialogHTML, shareRemoveHTML } = await import('../src/sharing.js');
  const { phrases: p } = await import('../src/text.js');
  const person = { id: 'invite:sam@example.com', email: 'sam@example.com', role: 'editor', state: 'pending' };
  const share = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people: [person], from: '' });
  const cancel = shareRemoveHTML({ name: 'Groceries' }, person);
  for (const page of [share, cancel]) assert.ok(!page.includes('undefined'));
  assert.match(share, /Not on Noticas yet/);
  assert.match(share, /data-remove-person="invite:sam@example\.com"/);
  assert.match(cancel, /The invite to “Groceries” for sam@example\.com will be cancelled/);
  assert.equal(p.invitedUnnamed('pat@example.com'), 'pat@example.com invited you to a shared list.');
  assert.equal(p.invitedUnnamed(''), 'Someone invited you to a shared list.');
  assert.match(p.inviteAcceptedEarly('pat@example.com'), /once pat@example\.com next opens Noticas/);
  assert.equal(p.inviteArrived('pat@example.com', 'Groceries'), '“Groceries” from pat@example.com is now on your board.');
});

test('an invite that waited for an account goes on waiting when finishing it fails on the owner’s device, and finishes later', async t => {
  let clock = Date.now();
  const { server, hers, id } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const his = await device(t, server, sam, { now: () => clock });
  await his.shared.accept((await his.shared.invites())[0], his.board.categories[0].id);
  const accepted = () => server.tables.noticas_list_invites.map(row => [row.email, row.accepted_by]);
  // Each way finishing can fail on her device: the record can't be saved, the grant can't be made, or the key
  // the server names for him differs from one she pinned.
  const saveWorkspace = hers.sync.saveWorkspace;
  const failures = [
    () => { hers.sync.saveWorkspace = () => false; return () => { hers.sync.saveWorkspace = saveWorkspace; }; },
    () => { const grant = hers.shared.list(id).grant; hers.shared.list(id).grant = async () => { throw new TypeError('Failed to fetch'); }; return () => { hers.shared.list(id).grant = grant; }; },
  ];
  for (const fail of failures) {
    const undo = fail();
    clock += 61_000;
    await hers.round();
    await hers.round();
    undo();
    assert.deepEqual(accepted(), [['sam@example.com', sam.id]], 'his yes still waits on the server');
    assert.deepEqual(saved(hers).shared.members.map(member => [member.id, Boolean(member.pending)]), [['invite:sam@example.com', true]]);
    assert.equal(server.tables.noticas_shared_lists.length, 1, 'the list is still shared');
  }
  // The next look finishes it. The grant finishes in the background of a check.
  clock += 61_000;
  const finished = () => server.tables.noticas_list_invites.length === 0;
  for (let count = 0; count < 10 && !finished(); count++) await hers.round(1);
  assert.deepEqual(saved(hers).shared.members.map(member => [member.id, member.pending]), [[sam.id, undefined]]);
  assert.deepEqual(server.tables.noticas_list_invites, []);
});

// S17: the limits and the stop list count a mailbox, not the address as typed.
async function sharing(t, server, email) {
  const target = await device(t, server, await server.account(email));
  let count = 0;
  target.invite = async address => {
    const id = `list-${++count}`;
    target.act({ type: 'list.add', categoryId: target.board.categories[0].id, name: `List ${count}`, id });
    await target.round();
    return target.shared.share(id, { email: address });
  };
  return target;
}

test('addresses that reach one mailbox share its invite emails: a +tag, and dots at Gmail', async t => {
  const server = sharedListsServer();
  const hers = await sharing(t, server, 'pat@example.com');
  await hers.invite('sam+one@example.com');
  await hers.invite('sam+two@example.com');
  await hers.invite('sam@example.com');
  assert.deepEqual(server.mail.sent.map(mail => mail.to), ['sam+one@example.com'], 'one email for the three ways to write the address');
  await hers.invite('lee.smith@gmail.com');
  await hers.invite('leesmith@gmail.com');
  await hers.invite('l.e.e.smith+lists@googlemail.com');
  assert.deepEqual(server.mail.sent.map(mail => mail.to).slice(1), ['lee.smith@gmail.com']);
  // Dots count everywhere else.
  await hers.invite('kim.lee@example.com');
  await hers.invite('kimlee@example.com');
  assert.deepEqual(server.mail.sent.map(mail => mail.to).slice(2), ['kim.lee@example.com', 'kimlee@example.com']);
});

test('stopping invite emails from one way of writing an address stops them for the mailbox', async t => {
  const server = sharedListsServer();
  const hers = await sharing(t, server, 'pat@example.com');
  server.mail.stop('sam+one@example.com');
  await hers.invite('sam@example.com');
  await hers.invite('sam+two@example.com');
  assert.deepEqual(server.mail.sent, []);
});

test('a mailbox gets three invite emails a day from everyone together, however it is written, and a deleted sender still counts', async t => {
  const server = sharedListsServer();
  for (const [index, name] of ['pat', 'kim', 'lee'].entries()) {
    const sender = await sharing(t, server, `${name}@example.com`);
    await sender.invite(`sam+${index}@example.com`);
    if (name === 'pat') server.deleteAccount(sender.account.id);
  }
  assert.equal(server.mail.sent.length, 3);
  const fourth = await sharing(t, server, 'ana@example.com');
  const id = await fourth.invite('sam+4@example.com');
  assert.equal(server.mail.sent.length, 3, 'the fourth of the day is not sent');
  assert.deepEqual((await fourth.shared.people(id)).map(person => person.state), ['pending'], 'the invite stands');
});

// S20: once an hour between two people, for the yes and for the list being ready as for the other notices. That
// two calls started together can't both be the first is the database's lock, checked against a real database.
test('a yes to two lists of one person within the hour tells them once, and so does the two lists being ready', async t => {
  let clock = Date.now();
  const { server, hers } = await invited(t, { now: () => clock });
  hers.act({ type: 'list.add', categoryId: hers.board.categories[0].id, name: 'Chores', id: 'chores' });
  await hers.round();
  await hers.shared.share('chores', { email: 'sam@example.com' });
  const his = await device(t, server, await server.account('sam@example.com'), { now: () => clock });
  for (const offer of await his.shared.invites()) await his.shared.accept(offer, his.board.categories[0].id);
  assert.deepEqual(server.tables.noticas_list_invites.map(row => Boolean(row.accepted_by && row.owner_told_at)), [true, true]);
  assert.deepEqual(server.mail.notices.map(notice => notice.kind), ['accepted']);
  clock += 61_000;
  const told = () => server.tables.noticas_list_members.filter(row => row.role !== 'owner' && row.ready_told_at).length;
  for (let count = 0; count < 10 && told() < 2; count++) await hers.round(1);
  assert.equal(told(), 2);
  assert.deepEqual(server.mail.notices.map(notice => notice.kind), ['accepted', 'ready']);
});

test('blocking an invite sender sweeps their open invites, refuses new ones, and unblocking restores inviting', async t => {
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  const sam = await server.account('sam@example.com');
  const hers = await device(t, server, pat);
  const his = await device(t, server, sam);

  // Pat shares a list and a category with Sam.
  const cat = hers.board.categories[0];
  hers.act({ type: 'list.add', categoryId: cat.id, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'category.add', name: 'Home', id: 'home' });
  await hers.round();
  await hers.shared.share('groceries', { email: sam.email });
  await hers.shared.shareCategory('home', { email: sam.email });

  const listOffers = await his.shared.invites();
  const catOffers = await his.shared.categoryOffers();
  assert.equal(listOffers.length, 1);
  assert.equal(listOffers[0].fromId, pat.id);
  assert.equal(catOffers.length, 1);
  assert.equal(catOffers[0].fromId, pat.id);

  // Sam blocks Pat: both pending invites vanish at once.
  await his.shared.blockSender(pat.id);
  assert.deepEqual(await his.shared.invites(), []);
  assert.deepEqual(await his.shared.categoryOffers(), []);

  // Pat is listed in Sam's blocked senders.
  const blocked = await his.shared.blockedSenders();
  assert.deepEqual(blocked.map(person => ({ id: person.id, email: person.email })), [{ id: pat.id, email: pat.email }]);

  // Pat can no longer invite Sam to lists or categories.
  const groceriesSharedId = hers.board.categories[0].lists.find(l => l.id === 'groceries').sharedId;
  const homeSharedId = hers.board.categories.find(c => c.id === 'home').sharedCategoryId;
  await assert.rejects(() => hers.shared.invite(groceriesSharedId, sam.email), err => err.code === 'blocked');
  await assert.rejects(() => hers.shared.inviteToCategory(homeSharedId, sam.email), err => err.code === 'blocked');

  // After Sam unblocks Pat, Pat can invite Sam again.
  await his.shared.unblockSender(pat.id);
  assert.deepEqual(await his.shared.blockedSenders(), []);
  await hers.shared.invite(groceriesSharedId, sam.email);
  assert.equal((await his.shared.invites()).length, 1);
});

test('local consent records for pending invites survive a restart and auto-join once granted', async t => {
  let clock = Date.now();
  const { server, hers, id } = await invited(t, { now: () => clock });
  const sam = await server.account('sam@example.com');
  const storage = memoryStorage();
  const his1 = await device(t, server, sam, { now: () => clock, storage });
  const [offer] = await his1.shared.invites();
  assert.equal(await his1.shared.accept(offer, his1.board.categories[0].id), null);
  assert.ok(await his1.store.get(`accepted-list:${id}`), 'consent record written on accept');

  // Sam restarts his app before Pat's device issues the grant. sweep() must not wipe accepted-list:*!
  his1.sync.stop();
  his1.shared.stop();
  const his2 = await device(t, server, sam, { now: () => clock, storage, store: his1.store });
  await his2.round();
  assert.ok(await his2.store.get(`accepted-list:${id}`), 'consent record survives startup sweep');

  // Pat comes online and issues the grant.
  clock += 61_000;
  for (let count = 0; count < 10 && server.tables.noticas_list_invites.length > 0; count++) await hers.round(1);
  assert.deepEqual(server.tables.noticas_list_invites, [], 'Pat issued the grant');

  // Sam's restarted device auto-joins the list without re-prompting.
  clock += 61_000;
  await his2.round();
  assert.deepEqual(await his2.shared.invites(his2.board.categories[0].id), []);
  await his2.round();
  assert.deepEqual(his2.titles('Groceries'), ['milk']);
});
