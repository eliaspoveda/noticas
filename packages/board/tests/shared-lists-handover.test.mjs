// A shared list's owner deletes it for themself alone: they ask someone on it to take it over, and the list passes
// to that person once they say yes, by a handover the owner's device signs and everyone's devices check against
// the owner they have pinned. The new owner's device then changes the key, so the old owner no longer holds it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptListHandover, assertWorkspaceLimits, ListGrantError, makeListHandover, openListHandover, SharedListError, transition, validateState } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);
const rejectsWith = (promise, code) => assert.rejects(promise, error => error instanceof SharedListError && error.code === code);

// Pat's Groceries, shared with the people named, in that order, who all have it on their boards. `options` are
// each person's device's, by name.
async function shared(t, names = ['sam', 'kim'], options = {}) {
  // Each person accepts at a later moment, as the order of who is longest on the list goes by.
  const time = { now: Date.now() };
  const now = () => time.now;
  const server = sharedListsServer({ now });
  const [pat, ...others] = await Promise.all(['pat', ...names].map(name => server.account(`${name}@example.com`)));
  const [hers, ...theirs] = await Promise.all([pat, ...others].map((account, index) => device(t, server, account, { now, ...options[['pat', ...names][index]] })));
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();
  const id = await hers.shared.share('groceries');
  for (const [index, account] of others.entries()) {
    await hers.shared.invite(id, account.email);
    time.now += 1000;
    const [offer] = await theirs[index].shared.invites();
    await theirs[index].shared.accept(offer, theirs[index].board.categories[0].id);
    await theirs[index].round();
  }
  await hers.round();
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === id);
  const onList = () => server.tables.noticas_list_members.filter(entry => entry.list_id === id).map(entry => entry.user_id);
  const add = (target, title) => target.act({ type: 'task.add', categoryId: target.board.categories.find(each => each.lists.some(list => list.sharedId === id)).id, listId: target.list('Groceries').id, title, id: title.toLowerCase() });
  const until = async (target, done) => { for (let count = 0; count < 10 && !done(); count++) await target.round(1); };
  return { server, pat, others, hers, theirs, id, row, onList, add, until, time, now };
}

// A device signs a request's handover again after its look at the server, without the look waiting for it, so a
// round can end while the signature is still being made. This lets that work finish, with no further look at the
// server: a device that never started on it fails here.
async function signedAgain(server, epoch = 2) {
  const [request] = server.tables.noticas_list_handover_requests;
  const deadline = performance.now() + 5000;
  while (request.epoch !== epoch && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(request.epoch, epoch, 'the owner’s device signed the handover again');
}

// The offer to take over a list, as the banner shows it to the person asked.
const offerOf = async (target, id) => (await target.shared.invites()).find(offer => offer.handover && offer.sharedId === id);
// The owner asks someone to take a list over, who says yes from the banner; then the owner's device looks.
async function handOver(owner, taker, id, toId) {
  await owner.shared.askToTakeOver(id, toId);
  const offer = await offerOf(taker, id);
  assert.ok(offer, 'the person asked is offered the list');
  await taker.shared.accept(offer);
  await owner.round();
}

test('the owner asks the person longest on the list to take it over; once they say yes it is theirs, and they give it a new key', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims], id, row, onList, add, until } = await shared(t);
  assert.deepEqual((await hers.shared.heirs(id)).map(each => each.email), ['sam@example.com', 'kim@example.com']);
  const heir = await hers.shared.heir(id);
  assert.deepEqual([heir.id, heir.email], [sam.id, 'sam@example.com']);
  // What her device had not sent goes to the list before it is asked about.
  add(hers, 'Bread');
  await hers.shared.askToTakeOver(id, heir.id);
  // Until he says yes the list is hers, on her board, and nobody else is asked.
  await hers.round();
  assert.deepEqual([hers.titles('Groceries'), row().owner_id], [['Bread', 'milk'], pat.id]);
  const asked = await hers.shared.handoverRequest(id);
  assert.deepEqual([asked.to, asked.email, asked.accepted, asked.declined, asked.expired], [sam.id, 'sam@example.com', false, false, false]);
  assert.equal(asked.expires, Date.now() + 7 * 24 * 60 * 60 * 1000 > asked.expires - 60_000 ? asked.expires : NaN);
  assert.equal(await offerOf(kims, id), undefined, 'only the person asked is offered it');
  const offer = await offerOf(his, id);
  assert.deepEqual([offer.name, offer.from], ['Groceries', 'pat@example.com']);
  await his.shared.accept(offer);
  assert.deepEqual([row().owner_id, row().epoch, row().rotation_due], [sam.id, 1, true]);
  assert.deepEqual(onList().sort(), [sam.id, kim.id].sort());
  assert.deepEqual(server.tables.noticas_list_handover_requests, []);

  // Her device finds the list gone, takes it off the board and says who took it.
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);
  assert.equal(pointer(hers.sync.workspace, id), undefined);
  assert.deepEqual(hers.notices.map(({ kind, name, to, kept }) => [kind, name, to, kept]), [['taken', 'Groceries', 'sam@example.com', false]]);
  assert.deepEqual([hers.sync.recoveries(), hers.shared.recoveries(), await hers.store.ids()], [[], [], []]);
  await hers.round();
  assert.deepEqual(server.tables.noticas_list_notices, []);

  // Kim's device follows the handover before the new owner has done anything, and goes on editing.
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Bread', 'milk']);
  const kimsPin = pointer(kims.sync.workspace, id).shared;
  assert.deepEqual([kimsPin.owner, kimsPin.signingKey, kimsPin.email, kimsPin.handedOver.owner, kimsPin.members], [sam.id, sam.keys.signingPublicKey, 'sam@example.com', pat.id, undefined]);
  add(kims, 'Eggs');
  await kims.round();
  assert.deepEqual(kims.notices, []);

  // Sam's device finds the list its own and changes the key for the two of them. He said yes on it, so it
  // doesn't tell him again; another device of his would.
  await until(his, () => row().epoch === 2);
  await his.round();
  assert.deepEqual(his.notices, []);
  assert.deepEqual([row().epoch, row().rotation_due], [2, false]);
  const samsPin = pointer(his.sync.workspace, id).shared;
  assert.deepEqual([samsPin.owner, samsPin.epoch, samsPin.members.map(member => member.email)], [sam.id, 2, ['kim@example.com']]);
  assert.equal(validateState(his.sync.workspace), true);
  assert.deepEqual(his.titles('Groceries'), ['Eggs', 'Bread', 'milk']);
  assert.equal(his.shared.role(id), 'owner');
  await kims.round();
  assert.equal(pointer(kims.sync.workspace, id).shared.epoch, 2);
  // It still says the list changed hands, which the Share page goes by.
  assert.equal(pointer(kims.sync.workspace, id).shared.handedOver.owner, pat.id);
  add(kims, 'Rice');
  await kims.round();
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Rice', 'Eggs', 'Bread', 'milk']);
  // The list is Sam's to share from here on.
  assert.deepEqual((await his.shared.people(id)).map(person => [person.email, person.state]), [['kim@example.com', 'accepted']]);
});

test('a list shared with one person becomes that person’s own list when its owner deletes it for themself', async t => {
  const { server, others: [sam], hers, theirs: [his], id, row, until } = await shared(t, ['sam']);
  await handOver(hers, his, id, sam.id);
  assert.equal(hers.list('Groceries'), undefined);
  await until(his, () => !row());
  await his.round();
  // Nobody else is on it, so it needs no new key: his device takes it as a list of his own, where it was.
  assert.equal(pointer(his.sync.workspace, id), undefined);
  assert.deepEqual([his.titles('Groceries'), his.list('Groceries').sharedId], [['milk'], undefined]);
  assert.deepEqual(his.notices, []);
  assert.deepEqual([server.tables.noticas_shared_lists, server.tables.noticas_list_members, server.tables.noticas_list_handovers], [[], [], []]);
  assert.equal(validateState(his.sync.workspace), true);
});

test('the new owner’s other device keeps what it had not sent when a list shared with only them becomes their own', async t => {
  const { server, others: [sam], hers, theirs: [his], id, row, add, until, now } = await shared(t, ['sam']);
  const laptop = await device(t, server, sam, { now });
  assert.deepEqual(laptop.titles('Groceries'), ['milk']);
  // His laptop, which still has Pat pinned as the owner, holds an edit it has not sent.
  add(laptop, 'Unsent');
  await handOver(hers, his, id, sam.id);
  await until(his, () => !row());
  await his.round();
  await laptop.round();
  // The list is his own on the laptop too, and what it had not sent is kept, as on any owner's other device.
  assert.deepEqual([laptop.titles('Groceries'), laptop.list('Groceries').sharedId], [['milk'], undefined]);
  assert.deepEqual(laptop.notices.map(({ kind, name, kept, unsent }) => [kind, name, kept, unsent]), [['gone', 'Groceries', true, true]]);
  const copies = [...laptop.sync.recoveries(), ...laptop.shared.recoveries()];
  assert.equal(copies.length, 1);
});

// Fills a device's workspace to within a few bytes of its size limit with deleted notes in its trash, or with
// `live` notes in a list of its own.
function fill(target, live = false) {
  const categoryId = target.board.categories[0].id;
  const once = transition(transition(transition(target.board, { type: 'list.add', categoryId, name: 'Old', id: 'old' }),
    { type: 'task.add', categoryId, listId: 'old', id: 'old-0', title: 'old' }), { type: 'task.delete', categoryId, listId: 'old', taskId: 'old-0' });
  const [template] = once.trash;
  // `count` deletions of 9,000 characters, and one more of `last`.
  const notes = (count, last) => [...Array(count + 1).keys()].map(index => ({ ...template.entity, id: `old-${index}`, details: 'x'.repeat(index === count ? last : 9000) }));
  const filled = (count, last) => live
    ? { ...once, trash: once.trash.slice(1), categories: once.categories.map(category => ({ ...category, lists: category.lists.map(list => list.id === 'old' ? { ...list, tasks: notes(count, last) } : list) })) }
    : { ...once, trash: [...once.trash.slice(1), ...notes(count, last).map((entity, index) => ({ ...template, deleted: template.deleted + index, entity }))] };
  const fits = state => { try { assertWorkspaceLimits(state); return true; } catch { return false; } };
  let count = 0;
  while (fits(filled(count + 1, 0))) count++;
  let [low, high] = [0, 9000];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(filled(count, middle))) low = middle; else high = middle - 1;
  }
  const board = filled(count, low);
  target.board = board;
  if (!target.shared.save(board)) throw new Error('not saved');
  return board.trash.length;
}

test('a new owner whose workspace is full makes room in its trash for the record of the people, and changes the key', async t => {
  const { others: [sam, kim], hers, theirs: [his, kims], id, row, until } = await shared(t, ['sam', 'kim']);
  const deletions = fill(his);
  await his.round();
  await handOver(hers, his, id, sam.id);
  await until(his, () => row().epoch === 2);
  await his.round();
  assert.equal(row().epoch, 2, 'his device changed the key');
  assert.deepEqual(pointer(his.sync.workspace, id).shared.members.map(member => member.id), [kim.id]);
  assert.ok(his.sync.workspace.trash.length < deletions, 'the oldest deletions gave way, as for any change');
  await kims.round();
  assert.deepEqual([kims.titles('Groceries'), pointer(kims.sync.workspace, id).shared.epoch], [['milk'], 2]);
});

test('a new owner whose workspace has no room at all is told once, and the key changes once there is room', async t => {
  const { others: [sam, kim], hers, theirs: [his], id, row, until } = await shared(t, ['sam', 'kim']);
  fill(his, true);
  await his.round();
  await handOver(hers, his, id, sam.id);
  await until(his, () => row().epoch === 2);
  await his.round();
  assert.equal(row().epoch, 1, 'the key waits for the record of the people');
  assert.deepEqual(his.notices.map(({ kind, name }) => [kind, name]), [['owned-no-room', 'Groceries']]);
  // He makes room.
  his.shared.edit(workspace => ({ ...workspace, categories: workspace.categories.map(category => ({ ...category, lists: category.lists.filter(list => list.id !== 'old') })) }));
  await until(his, () => row().epoch === 2);
  assert.equal(row().epoch, 2);
  assert.deepEqual(pointer(his.sync.workspace, id).shared.members.map(member => member.id), [kim.id]);
  assert.equal(his.notices.length, 1);
});

test('a yes that doesn’t fit the person’s limits is refused with the reason, and the list stays its owner’s', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims], id, row } = await shared(t);
  const file = bytes => ({ bytes: new Uint8Array(bytes), created_at: new Date().toISOString() });
  // Sam's own pictures and the list's together are more than an account may keep. The owner isn't told that.
  server.files.set(`${sam.id}/own`, file(10));
  server.files.set(`${id}/picture`, file(5));
  server.limits.imageBytes = 12;
  assert.deepEqual((await hers.shared.heirs(id)).map(each => each.id), [sam.id, kim.id]);
  await hers.shared.askToTakeOver(id, sam.id);
  const offer = await offerOf(his, id);
  await rejectsWith(his.shared.accept(offer), 'no-room');
  // Nor when the list's files would take him past the number an account may keep, however small.
  server.limits.imageBytes = 104857600;
  server.limits.imageFiles = 1;
  await rejectsWith(his.shared.accept(offer), 'no-room');
  // Someone at the limit on shared lists can't take another.
  server.limits.imageFiles = 2000;
  server.limits.owned = 0;
  await rejectsWith(his.shared.accept(offer), 'list-limit');
  assert.deepEqual([row().owner_id, server.tables.noticas_list_handovers.length, hers.titles('Groceries')], [pat.id, 0, ['milk']]);
  // He makes room, and the request is still open.
  server.limits.owned = 20;
  await his.shared.accept(await offerOf(his, id));
  assert.equal(row().owner_id, sam.id);
  // Asking someone who can't be asked changes nothing.
  await rejectsWith(kims.shared.askToTakeOver(id, sam.id), 'not-owner');
});

test('the owner can ask only someone who has accepted the list and can edit it', async t => {
  const { server, others: [sam, kim], hers, id } = await shared(t);
  const lee = await server.account('lee@example.com');
  await hers.shared.invite(id, 'lee@example.com');
  server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.user_id === kim.id).role = 'viewer';
  assert.deepEqual((await hers.shared.heirs(id)).map(each => each.id), [sam.id]);
  await rejectsWith(hers.shared.askToTakeOver(id, kim.id), 'heir-changed');
  await rejectsWith(hers.shared.askToTakeOver(id, lee.id), 'heir-changed');
  assert.deepEqual(server.tables.noticas_list_handover_requests, []);
  server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.user_id === sam.id).role = 'viewer';
  await rejectsWith(hers.shared.askToTakeOver(id, sam.id), 'no-heir');
});

test('someone who has not accepted the list yet can’t take it, and is offered it by its new owner once the key has changed', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row, until, now } = await shared(t, ['sam']);
  const lee = await server.account('lee@example.com');
  const lees = await device(t, server, lee, { now });
  await hers.shared.invite(id, 'lee@example.com');
  assert.deepEqual((await lees.shared.invites()).map(offer => [offer.name, offer.from]), [['Groceries', 'pat@example.com']]);
  // Lee was invited first in this test's eyes only: Sam is the one who has accepted.
  assert.equal((await hers.shared.heir(id)).id, sam.id);
  await handOver(hers, his, id, sam.id);
  await until(his, () => row().epoch === 2);
  assert.deepEqual(server.tables.noticas_list_members.filter(entry => entry.list_id === id).map(entry => entry.user_id).sort(), [sam.id, lee.id].sort());
  const [offer] = await lees.shared.invites();
  assert.deepEqual([offer.name, offer.from, offer.shared.owner], ['Groceries', 'sam@example.com', sam.id]);
  await lees.shared.accept(offer, lees.board.categories[0].id);
  await lees.round();
  assert.deepEqual(lees.titles('Groceries'), ['milk']);
  assert.equal(server.tables.noticas_list_members.some(entry => entry.user_id === pat.id), false);
});

test('a list with a change of key due gets it before it changes hands, and with it the people who left are let go of', async t => {
  const { server, others: [sam, kim], hers, theirs: [his, kims, lees], id, row, until } = await shared(t, ['sam', 'kim', 'lee']);
  void sam;
  await his.shared.leave(id);
  assert.deepEqual([row().epoch, row().rotation_due], [1, true]);
  // Sam was longest on the list and has left: Kim is next.
  await rejectsWith(hers.shared.askToTakeOver(id, sam.id), 'heir-changed');
  const heir = await hers.shared.heir(id);
  assert.equal(heir.id, kim.id);
  await handOver(hers, kims, id, heir.id);
  const [handover] = server.tables.noticas_list_handovers;
  // The list changed hands at the key it had after the change that was due; Kim's device may change it again at once.
  assert.deepEqual([handover.epoch, handover.to_owner, row().owner_id], [2, kim.id, kim.id]);
  assert.deepEqual(JSON.parse(handover.payload).members.map(member => member.email), ['kim@example.com', 'lee@example.com']);
  await until(kims, () => row().epoch === 3);
  await kims.round();
  assert.deepEqual(pointer(kims.sync.workspace, id).shared.members.map(member => member.email), ['lee@example.com']);
  await lees.round();
  assert.deepEqual([lees.titles('Groceries'), pointer(lees.sync.workspace, id).shared.owner, pointer(lees.sync.workspace, id).shared.epoch], [['milk'], kim.id, 3]);
});

test('a device that was away while a list changed hands twice follows both handovers', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims, lees], id, row, add, until } = await shared(t, ['sam', 'kim', 'lee']);
  await handOver(hers, his, id, sam.id);
  await until(his, () => row().epoch === 2);
  await his.round();
  // The list is Sam's now, and he deletes it for himself in turn: Kim has been on it longest of those left.
  add(his, 'Bread');
  assert.equal((await his.shared.heir(id)).id, kim.id);
  // Kim's device checks the request against the owner it has pinned, so it follows Pat's handover first.
  await kims.round();
  await handOver(his, kims, id, kim.id);
  assert.equal(his.list('Groceries'), undefined);
  await until(kims, () => row().epoch === 3);
  await kims.round();
  assert.deepEqual(server.tables.noticas_list_handovers.map(entry => [entry.from_owner, entry.to_owner, entry.epoch]), [[pat.id, sam.id, 1], [sam.id, kim.id, 2]]);
  // Lee's device still has Pat pinned, at the first key.
  assert.deepEqual([pointer(lees.sync.workspace, id).shared.owner, pointer(lees.sync.workspace, id).shared.epoch], [pat.id, 1]);
  await lees.round();
  const pinned = pointer(lees.sync.workspace, id).shared;
  assert.deepEqual([pinned.owner, pinned.signingKey, pinned.epoch, pinned.email, pinned.handedOver], [kim.id, kim.keys.signingPublicKey, 3, 'kim@example.com', { owner: sam.id, signingKey: sam.keys.signingPublicKey, epoch: 2 }]);
  assert.deepEqual([lees.titles('Groceries'), lees.notices], [['Bread', 'milk'], []]);
  add(lees, 'Eggs');
  await lees.round();
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Eggs', 'Bread', 'milk']);
});

test('a server can’t give a list a new owner: without a handover the pinned owner signed, the list is refused', async t => {
  const { server, pat, others: [, kim], hers, theirs: [his, , lees], id, row, until } = await shared(t, ['sam', 'kim', 'lee']);
  const members = pointer(hers.sync.workspace, id).shared.members;
  const refused = async target => {
    await target.round();
    assert.equal(target.list('Groceries').unavailable, 'error');
    assert.deepEqual([pointer(target.sync.workspace, id).shared.owner, pointer(target.sync.workspace, id).shared.handedOver], [pat.id, undefined]);
  };
  // The server names Kim as the owner, with nothing to show for it.
  row().owner_id = kim.id;
  await refused(his);
  // With a handover that someone other than the pinned owner signed.
  const forged = await makeListHandover({
    signingKey: kim.keys.signingKey, listId: id, epoch: 1, fromOwner: pat.id, toOwner: kim.id, toSigningKey: kim.keys.signingPublicKey, members,
  });
  server.tables.noticas_list_handovers.push({ list_id: id, epoch: 1, from_owner: pat.id, to_owner: kim.id, ...forged });
  await refused(his);
  // With one the owner did sign, for another list.
  const other = await makeListHandover({
    signingKey: pat.keys.signingKey, listId: crypto.randomUUID(), epoch: 1, fromOwner: pat.id, toOwner: kim.id, toSigningKey: kim.keys.signingPublicKey, members,
  });
  server.tables.noticas_list_handovers = [{ list_id: id, epoch: 1, from_owner: pat.id, to_owner: kim.id, ...other }];
  await refused(his);

  // A handover from before the key this device last accepted is not followed again. Lee leaves, the key changes,
  // and the server then serves a handover the owner signed under the first key.
  server.tables.noticas_list_handovers = [];
  row().owner_id = pat.id;
  await his.round();
  assert.equal(his.list('Groceries').unavailable, undefined);
  await lees.shared.leave(id);
  await until(hers, () => row().epoch === 2);
  await hers.round();
  await his.round();
  assert.equal(pointer(his.sync.workspace, id).shared.epoch, 2);
  const old = await makeListHandover({
    signingKey: pat.keys.signingKey, listId: id, epoch: 1, fromOwner: pat.id, toOwner: kim.id, toSigningKey: kim.keys.signingPublicKey, members,
  });
  server.tables.noticas_list_handovers = [{ list_id: id, epoch: 1, from_owner: pat.id, to_owner: kim.id, ...old }];
  row().owner_id = kim.id;
  await refused(his);
});

test('a handover says only what its signer signed', async () => {
  const server = sharedListsServer();
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const listId = crypto.randomUUID();
  const members = [
    { id: sam.id, email: 'sam@example.com', role: 'editor', publicKey: sam.keys.publicKey, removing: 5 },
    { id: 'invite:lee@example.com', email: 'lee@example.com', role: 'editor', pending: 7, emailed: true },
  ];
  const made = await makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 4, fromOwner: pat.id, toOwner: sam.id, toSigningKey: sam.keys.signingPublicKey, members,
  });
  const accepted = await acceptListHandover({
    ...made, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
    toOwner: sam.id, toPublicKey: sam.keys.publicKey, toSigningPublicKey: sam.keys.signingPublicKey,
    privateKey: sam.keys.privateKey, signingKey: sam.keys.signingKey,
  });
  const check = { ...made, toSignature: accepted.toSignature, challenge: accepted.challenge, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey };
  const opened = await openListHandover(check);
  assert.deepEqual({ epoch: opened.epoch, to: opened.to, signingKey: opened.signingKey, members: opened.members }, {
    epoch: 4, to: sam.id, signingKey: sam.keys.signingPublicKey,
    members: [{ id: sam.id, email: 'sam@example.com', role: 'editor', publicKey: sam.keys.publicKey }, members[1]],
  });
  const refused = change => assert.rejects(openListHandover({ ...check, ...change }), ListGrantError);
  await refused({ toSignature: null });
  await refused({ challenge: null });
  await refused({ toSignature: 'v1.' + 'A'.repeat(86) });
  await refused({ challenge: 'A'.repeat(43) });
  await refused({ payload: made.payload.replace(sam.id, kim.id) });
  await refused({ payload: made.payload.replace('"epoch":4', '"epoch":5') });
  await refused({ listId: crypto.randomUUID() });
  await refused({ fromOwner: kim.id });
  await refused({ fromSigningKey: kim.keys.signingPublicKey });
  await refused({ signature: 'v1.' + 'A'.repeat(86) });
  await refused({ signature: null });
  // An expired handover cannot be accepted, and a substituted signing key cannot unwrap the pinned-key challenge.
  await assert.rejects(acceptListHandover({
    ...made, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
    toOwner: sam.id, toPublicKey: sam.keys.publicKey, toSigningPublicKey: sam.keys.signingPublicKey,
    privateKey: sam.keys.privateKey, signingKey: sam.keys.signingKey, now: opened.expiresAt + 1,
  }), ListGrantError);
  const substituted = await makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 4, fromOwner: pat.id, toOwner: sam.id, toSigningKey: kim.keys.signingPublicKey, members,
  });
  await assert.rejects(acceptListHandover({
    ...substituted, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
    toOwner: sam.id, toPublicKey: kim.keys.publicKey, toSigningPublicKey: kim.keys.signingPublicKey,
    privateKey: kim.keys.privateKey, signingKey: kim.keys.signingKey,
  }), ListGrantError);
  // The new owner is someone on the list who can edit it, and not the owner themself.
  const make = change => makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 4, fromOwner: pat.id, toOwner: sam.id, toSigningKey: sam.keys.signingPublicKey, members, ...change,
  });
  await assert.rejects(make({ toOwner: kim.id }));
  await assert.rejects(make({ toOwner: pat.id }));
  await assert.rejects(make({ members: [{ ...members[0], role: 'viewer' }] }));
  await assert.rejects(make({ epoch: 0 }));
});

test('invites nobody has answered go with the old owner, and one someone said yes to is finished by the new owner', async t => {
  const { server, others: [sam], hers, theirs: [his], id, row, until, time, now } = await shared(t, ['sam', 'kim']);
  assert.equal(await hers.shared.invite(id, 'lee@example.com'), 'pending');
  assert.equal(await hers.shared.invite(id, 'max@example.com'), 'pending');
  await hers.shared.askToTakeOver(id, sam.id);
  // Max signs up from the invite email and says yes before the list changes hands; Lee doesn't answer.
  const max = await server.account('max@example.com');
  const maxs = await device(t, server, max, { now });
  const [invite] = await maxs.shared.invites();
  await maxs.shared.accept(invite, maxs.board.categories[0].id);
  await his.shared.accept(await offerOf(his, id));
  assert.equal(row().owner_id, sam.id);
  // Nobody is named as having sent an invite they never sent: Lee's goes, and Max's stays for Sam's device.
  assert.deepEqual(server.tables.noticas_list_invites.map(entry => [entry.email, entry.accepted_by]), [['max@example.com', max.id]]);
  await until(his, () => row().epoch === 2);
  for (let count = 0; count < 3; count++) {
    time.now += 61_000;
    await his.round();
  }
  assert.deepEqual((await his.shared.people(id)).map(person => person.email).sort(), ['kim@example.com', 'max@example.com']);
  assert.deepEqual(pointer(his.sync.workspace, id).shared.members.map(member => member.email).sort(), ['kim@example.com', 'max@example.com']);
  // Max gets the list he said yes to, from Sam, as the app's next look for invites finds it.
  for (let count = 0; count < 3 && !maxs.list('Groceries'); count++) {
    time.now += 61_000;
    await maxs.shared.invites(maxs.board.categories[0].id);
    await maxs.round();
  }
  assert.deepEqual([maxs.titles('Groceries'), pointer(maxs.sync.workspace, id).shared.owner], [['milk'], sam.id]);
});

test('a device of the old owner opened only after the yes still says who took the list over', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row, now } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  await his.shared.accept(await offerOf(his, id));
  assert.equal(row().owner_id, sam.id);
  const later = await device(t, server, pat, { now });
  await later.round();
  await later.round();
  assert.equal(later.list('Groceries'), undefined);
  assert.deepEqual(later.notices.map(({ kind, to }) => [kind, to]), [['taken', 'sam@example.com']]);
});

test('the list goes from the old owner’s other devices too, with a copy of what one of them had not sent', async t => {
  const { server, pat, others: [sam], hers, theirs, id, add, now } = await shared(t, ['sam', 'kim']);
  const second = await device(t, server, pat, { now });
  const third = await device(t, server, pat, { now });
  assert.deepEqual([second.titles('Groceries'), third.titles('Groceries')], [['milk'], ['milk']]);
  add(third, 'Unsent');
  await handOver(hers, theirs[0], id, sam.id);
  await second.round();
  assert.deepEqual([second.list('Groceries'), second.notices, second.shared.recoveries()], [undefined, [], []]);
  await third.round();
  assert.equal(third.list('Groceries'), undefined);
  assert.deepEqual(third.notices.map(({ kind, name, kept, unsent }) => [kind, name, kept, unsent]), [['gone', 'Groceries', true, true]]);
  assert.equal(third.sync.recoveries().length + third.shared.recoveries().length, 1);
});

test('a workspace that has followed a handover stands against one that has not, whichever way they meet', async t => {
  const { pat, others: [sam], hers, theirs: [his, kims], id, row, until } = await shared(t);
  const before = structuredClone(kims.sync.workspace);
  // Another of Kim's devices only raised the floor meanwhile, and one of Sam's changed nothing.
  const samBefore = structuredClone(his.sync.workspace);
  await handOver(hers, his, id, sam.id);
  await kims.round();
  await his.round(1);
  for (const [device, cloud] of [[before, kims.sync.workspace], [kims.sync.workspace, before]]) {
    const { workspace } = mergeWorkspace(before, structuredClone(device), structuredClone(cloud));
    const pinned = pointer(workspace, id).shared;
    assert.deepEqual([pinned.owner, pinned.signingKey, pinned.email, pinned.handedOver.owner, pinned.members], [sam.id, sam.keys.signingPublicKey, 'sam@example.com', pat.id, undefined]);
    assert.equal(validateState(workspace), true);
  }
  await until(his, () => row().epoch === 2);
  await his.round();
  for (const [device, cloud] of [[samBefore, his.sync.workspace], [his.sync.workspace, samBefore]]) {
    const { workspace } = mergeWorkspace(samBefore, structuredClone(device), structuredClone(cloud));
    const pinned = pointer(workspace, id).shared;
    // The new owner's record of the people comes whole, with no address of who shared the list: it is their own.
    assert.deepEqual([pinned.owner, pinned.epoch, pinned.email, pinned.members.map(member => member.email)], [sam.id, 2, undefined, ['kim@example.com']]);
  }
});

test('the screen for deleting a list you shared asks whom to ask, says whom it waits for, or that nobody can take it', async () => {
  const { listDeleteOwnedHTML, accountDeleteSharedHTML } = await import('../src/sharing.js');
  const list = { name: 'Groceries' };
  const sam = { id: 'a', name: 'Sam <b>', email: 'sam@example.com' };
  const kim = { id: 'b', name: '', email: 'kim@example.com' };
  const picking = listDeleteOwnedHTML(list, { heirs: [sam, kim] });
  const nobody = listDeleteOwnedHTML(list, { heirs: [] });
  const asking = listDeleteOwnedHTML(list);
  const failed = listDeleteOwnedHTML(list, { error: 'Couldn’t reach Noticas.' });
  const expires = new Date(2026, 11, 13, 12).getTime();
  const waiting = listDeleteOwnedHTML(list, { heirs: [sam, kim], request: { to: 'b', email: 'kim@example.com', name: '', expires, accepted: false, declined: false, expired: false } });
  const accepted = listDeleteOwnedHTML(list, { request: { to: 'b', email: 'kim@example.com', name: '', expires, accepted: true, declined: false, expired: false } });
  for (const page of [picking, nobody, asking, failed, waiting, accepted]) {
    assert.ok(!page.includes('undefined'));
    assert.match(page, /Delete “Groceries”\?/);
    assert.match(page, /id="list-delete-everyone">Delete for everyone…</);
  }
  // The one longest on the list is picked to start with; anyone else who can edit can be picked instead.
  assert.match(picking, /value="a" checked>\s*<span class="category-shared-label">Sam &lt;b&gt; \(sam@example\.com\) · on it longest</);
  assert.match(picking, /value="b">\s*<span class="category-shared-label">kim@example\.com</);
  assert.match(picking, /Until then it stays yours/);
  assert.match(picking, /id="confirm-list-hand-over">Ask to take over</);
  for (const page of [nobody, asking, failed, waiting, accepted]) assert.doesNotMatch(page, /confirm-list-hand-over/);
  assert.match(nobody, /Nobody else can take over this list right now/);
  assert.match(asking, /Checking who can take over the list…/);
  assert.match(failed, /<p role="alert" class="danger-text share-error">Couldn’t reach Noticas\.<\/p>/);
  // While a request waits, the screen says whom for and until when, and can cancel it.
  const day = new Date(expires).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  assert.ok(waiting.includes(`Waiting for kim@example.com to answer. If they say yes by ${day}`));
  assert.match(waiting, /id="list-hand-over-cancel">Cancel request</);
  assert.match(accepted, /kim@example\.com said yes/);

  // The account screen asks the one longest on each list, or says whom it waits for.
  const owned = [{ list: { id: 'l1', name: 'One', sharedId: 's1' }, readable: true }, { list: { id: 'l2', name: 'Two', sharedId: 's2' }, readable: true },
    { list: { id: 'l3', name: 'Three', sharedId: 's3' }, readable: true }, { list: { id: 'l4', name: 'Four', sharedId: 's4' }, readable: false }];
  const page = accountDeleteSharedHTML({
    stake: { owned, joined: [] }, heirs: new Map([['s1', sam], ['s2', sam], ['s3', null]]),
    requests: new Map([['s2', { to: 'a', email: 'sam@example.com', name: '', expires, accepted: false }]]), failure: { listId: 'l1', message: 'Nope.' },
  });
  assert.match(page, /data-ask-list="s1" data-heir="a">Ask Sam &lt;b&gt; \(sam@example\.com\) to take it over</);
  assert.ok(page.includes(`Waiting for sam@example.com to say yes, until ${day}`));
  assert.match(page, /Nobody else can take it over, so it is deleted with your account/);
  assert.match(page, /This device can’t open it right now/);
  assert.match(page, /category-shared-error">Nope\.</);
});

// The person asked is told: the owner's device asks the invite-email function right after asking, and the server
// sends one notice, which names the owner and not the list.
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const ask = (account, listId, userId) => account.client.functions.invoke('invite-email', { body: { listId, notice: 'asked', userId } }).then(({ data }) => data);

test('the person asked is told, once, by name, and nobody else is', async t => {
  const { server, pat, others: [sam, kim], hers, id } = await shared(t);
  server.users.get(pat.id).name = 'Pat Smith';
  await hers.shared.askToTakeOver(id, sam.id);
  await tick();
  // The invites that put them on the list were each asked about too.
  assert.deepEqual(server.calls.filter(call => call.invoke && call.body.notice !== 'invited').map(call => [call.caller, call.body]), [[pat.id, { listId: id, notice: 'asked', userId: sam.id }]]);
  assert.deepEqual(server.mail.notices, [{ kind: 'asked', to: 'sam@example.com', from: 'pat@example.com', name: 'Pat Smith' }]);
  // Asked again, it doesn't go again.
  assert.deepEqual(await ask(pat, id, sam.id), { sent: false });
  // Nobody who asked nobody gets one sent, for themself or anyone else, and the owner can't send one to someone they didn't ask.
  assert.deepEqual(await Promise.all([ask(kim, id, sam.id), ask(kim, id, kim.id), ask(sam, id, sam.id), ask(pat, id, kim.id)]), Array(4).fill({ sent: false }));
  assert.equal(server.mail.notices.length, 1);
});

test('withdrawing a request and asking again doesn’t tell the person again within the hour', async t => {
  const { server, pat, others: [sam], hers, id, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  await tick();
  for (let count = 0; count < 3; count++) {
    await hers.shared.withdrawHandover(id);
    await hers.shared.askToTakeOver(id, sam.id);
    assert.deepEqual(await ask(pat, id, sam.id), { sent: false });
  }
  assert.equal(server.mail.notices.length, 1);
  // An hour on, asking again tells them again.
  time.now += 60 * 60 * 1000 + 1;
  await hers.shared.withdrawHandover(id);
  await hers.shared.askToTakeOver(id, sam.id);
  await tick();
  assert.equal(server.mail.notices.length, 2);
});

test('a notice that can’t be sent leaves the request in place', async t => {
  const { server, pat, others: [sam], hers, id, row } = await shared(t);
  server.mail.down = true;
  await hers.shared.askToTakeOver(id, sam.id);
  await tick();
  assert.deepEqual([row().owner_id, server.mail.notices, server.tables.noticas_list_handover_requests.length], [pat.id, [], 1]);
  assert.ok(server.calls.some(call => call.invoke && call.body.notice === 'asked'));
});

test('several lists asked of the same person within an hour are one notice', async t => {
  const { server, others: [sam], hers, theirs: [his], id } = await shared(t, ['sam']);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Books', id: 'books' });
  await hers.round();
  const books = await hers.shared.share('books', { email: sam.email });
  const [offer] = await his.shared.invites();
  await his.shared.accept(offer, his.board.categories[0].id);
  await his.round();
  await hers.round();
  await hers.shared.askToTakeOver(id, sam.id);
  await hers.shared.askToTakeOver(books, sam.id);
  await tick();
  assert.deepEqual(server.mail.notices.map(notice => notice.to), ['sam@example.com']);
  assert.ok(server.tables.noticas_list_handover_requests.every(entry => entry.told_at), 'each request counts as told');
});

test('a no ends the request: the owner is told once, and the list stays theirs to give to someone else', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims], id, row } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  await his.shared.decline(await offerOf(his, id));
  assert.equal(await offerOf(his, id), undefined);
  assert.equal((await hers.shared.handoverRequest(id)).declined, true);
  await hers.round();
  await hers.round();
  assert.deepEqual(hers.notices.map(({ kind, name, to }) => [kind, name, to]), [['handover-declined', 'Groceries', 'sam@example.com']]);
  assert.deepEqual([server.tables.noticas_list_handover_requests, row().owner_id, hers.titles('Groceries')], [[], pat.id, ['milk']]);
  // Asked again, Kim says yes.
  await handOver(hers, kims, id, kim.id);
  assert.equal(row().owner_id, kim.id);
});

test('a request nobody answers runs out after 7 days, and the owner is told', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  time.now += 7 * 24 * 60 * 60 * 1000 + 1;
  assert.equal(await offerOf(his, id), undefined);
  assert.equal((await hers.shared.handoverRequest(id)).expired, true);
  await hers.round();
  await hers.round();
  assert.deepEqual(hers.notices.map(({ kind, to }) => [kind, to]), [['handover-expired', 'sam@example.com']]);
  assert.deepEqual([server.tables.noticas_list_handover_requests, row().owner_id], [[], pat.id]);
});

test('an owner’s device whose clock is ahead doesn’t end a request that is still open, also one with a yes on it', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims], id, row, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  // A yes waits for the owner's device to sign again, since Kim left meanwhile.
  const offer = await offerOf(his, id);
  await kims.shared.leave(id);
  assert.equal(await his.shared.accept(offer), 'waiting');
  const ahead = await device(t, server, pat, { now: () => time.now + 8 * 24 * 60 * 60 * 1000 });
  await ahead.round();
  await ahead.round();
  await ahead.round();
  assert.deepEqual(ahead.notices.filter(notice => notice.kind.startsWith('handover')), []);
  const [left] = server.tables.noticas_list_handover_requests;
  assert.ok(left?.accepted_at, 'the request and its yes are still there');
  // Nor can a device whose clock is behind start a request again by renewing it once it has ended.
  void kim;
  const deadline = left.expires_at;
  time.now += 8 * 24 * 60 * 60 * 1000;
  const behind = await device(t, server, pat, { now: () => time.now - 9 * 24 * 60 * 60 * 1000 });
  for (let count = 0; count < 4; count++) {
    await behind.round();
    time.now += 61_000;
  }
  assert.ok(server.calls.some(call => call.rpc === 'noticas_ask_to_take_list' && call.args.p_renew), 'it tried to renew');
  assert.ok(server.tables.noticas_list_handover_requests.every(entry => entry.expires_at === deadline), 'no new request');
  assert.equal(row().owner_id, pat.id);
  void hers;
});

test('the request ends when the person asked leaves the list, and the list stays its owner’s', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  await his.shared.leave(id);
  assert.deepEqual([server.tables.noticas_list_handover_requests, row().owner_id], [[], pat.id]);
  assert.equal(await hers.shared.handoverRequest(id), null);
});

test('a yes given after the list moved on waits for the owner’s device to sign again, and then finishes by itself', async t => {
  const { server, pat, others: [sam], hers, theirs: [his, kims], id, row, until, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  const offer = await offerOf(his, id);
  const first = server.tables.noticas_list_handover_requests[0];
  const deadline = first.expires_at;
  // Kim leaves meanwhile: the handover names her, so it no longer matches the list.
  await kims.shared.leave(id);
  await his.shared.accept(offer);
  assert.deepEqual([row().owner_id, Boolean(server.tables.noticas_list_handover_requests[0].accepted_at)], [pat.id, true]);
  // Her device changes the key and signs the handover again for Sam alone, keeping the deadline.
  await until(hers, () => row().epoch === 2);
  time.now += 61_000;
  await hers.round();
  await signedAgain(server);
  const renewed = server.tables.noticas_list_handover_requests[0];
  assert.deepEqual([renewed.epoch, renewed.expires_at, JSON.parse(renewed.payload).members.map(member => member.email)], [2, deadline, ['sam@example.com']]);
  // His device checks it and finishes, without asking him again. He is the only one left on it, so it becomes
  // a list of his own.
  const answers = () => server.calls.filter(call => call.rpc === 'noticas_answer_list_handover').length;
  assert.equal(answers(), 1);
  await until(his, () => !row());
  assert.equal(answers(), 2);
  assert.ok(server.tables.noticas_list_members.every(entry => entry.user_id !== pat.id));
  assert.deepEqual([his.titles('Groceries'), his.notices], [['milk'], []]);
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);
});

test('a waiting yes that doesn’t go through is sent again, and the person is told once when their limits stop it', async t => {
  const { server, pat, others: [sam], hers, theirs: [his, kims], id, row, until, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  const offer = await offerOf(his, id);
  await kims.shared.leave(id);
  assert.equal(await his.shared.accept(offer), 'waiting');
  // The owner's device signs again for Sam alone; meanwhile his pictures fill his storage, and the first try is lost.
  await until(hers, () => row().epoch === 2);
  time.now += 61_000;
  await hers.round();
  await signedAgain(server);
  server.files.set(`${sam.id}/own`, { bytes: new Uint8Array(10), created_at: new Date().toISOString() });
  server.limits.imageBytes = 5;
  let lost = 1;
  server.failure = call => call.rpc === 'noticas_answer_list_handover' && lost-- > 0 ? { message: 'Failed to fetch' } : null;
  await his.round();
  await his.round();
  assert.deepEqual(his.notices, []);
  // A minute on it is sent again, and his limits stop it: he is told once.
  for (let count = 0; count < 3; count++) {
    time.now += 61_000;
    await his.round();
    await his.round();
  }
  assert.deepEqual(his.notices.map(({ kind, name, reason }) => [kind, name, reason]), [['take-over-blocked', 'Groceries', 'no-room']]);
  assert.equal(row().owner_id, pat.id);
  // He makes room, and it goes through by itself.
  server.limits.imageBytes = 104857600;
  time.now += 61_000;
  await his.round();
  await his.round();
  await until(his, () => !row());
  assert.ok(server.tables.noticas_list_members.every(entry => entry.user_id !== pat.id));
});

test('a request whose handover the owner didn’t sign is never offered or answered', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his], id, row, time } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  const request = server.tables.noticas_list_handover_requests[0];
  const forged = await makeListHandover({
    signingKey: kim.keys.signingKey, listId: id, epoch: 1, fromOwner: pat.id, toOwner: sam.id, toSigningKey: sam.keys.signingPublicKey,
    members: JSON.parse(request.payload).members,
  });
  Object.assign(request, forged);
  assert.equal(await offerOf(his, id), undefined);
  // A yes given before is not sent again for it.
  request.accepted_at = time.now;
  await his.round();
  await his.round();
  assert.equal(row().owner_id, pat.id);
  assert.equal(server.calls.some(call => call.rpc === 'noticas_answer_list_handover'), false);
});

test('a yes counts only for the handover the person’s device checked, not for another one under the same signature', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  const offer = await offerOf(his, id);
  // The owner asks again with the same signature over a handover that says something else, which no device can check.
  const { epoch, payload, signature } = server.tables.noticas_list_handover_requests[0];
  const other = JSON.stringify({ ...JSON.parse(payload), extra: 'unchecked' });
  const { error } = await pat.client.rpc('noticas_ask_to_take_list', { p_list_id: id, p_to: sam.id, p_epoch: epoch, p_payload: other, p_signature: signature });
  assert.equal(error, null);
  // His yes names what his device checked, which is not what is stored now: it is kept, and nothing changes hands.
  assert.equal(await his.shared.accept(offer), 'waiting');
  assert.deepEqual([row().owner_id, server.tables.noticas_list_handovers.length], [pat.id, 0]);
  // His device doesn't send it again for a handover it can't check.
  await his.round();
  await his.round();
  assert.equal(row().owner_id, pat.id);
});

test('the list changes hands only by the yes of the person asked', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his], id, row } = await shared(t);
  await hers.shared.askToTakeOver(id, sam.id);
  const { signature, payload } = server.tables.noticas_list_handover_requests[0];
  const answer = account => account.client.rpc('noticas_answer_list_handover', { p_list_id: id, p_accept: true, p_signature: signature, p_payload: payload }).then(({ error }) => error?.code);
  assert.deepEqual(await Promise.all([answer(kim), answer(pat)]), ['NS005', 'NS005']);
  assert.equal(row().owner_id, pat.id);
  await his.shared.withdrawHandover?.(id).catch(() => {});
  await hers.shared.withdrawHandover(id);
  assert.equal(await answer(sam), 'NS005');
  assert.equal(row().owner_id, pat.id);
});

// S18: a handover names everyone who was on the list then, and those waiting for an account.
test('someone who joins a list after it changed hands can’t read that handover, and the people who were on it still can', async t => {
  const { server, pat, others: [sam], hers, theirs: [his, kims], id, row, until, time } = await shared(t);
  await hers.shared.invite(id, 'ana@example.com');
  await handOver(hers, his, id, sam.id);
  await until(his, () => row().epoch === 2);
  await his.round();
  const handovers = account => account.client.from('noticas_list_handovers').select('from_owner,payload').eq('list_id', id).then(({ data }) => data);
  // Lee is invited by the new owner, a moment later.
  time.now += 1000;
  const lee = await server.account('lee@example.com');
  const lees = await device(t, server, lee, { now: () => time.now });
  await his.shared.invite(id, lee.email);
  const [offer] = await lees.shared.invites();
  await lees.shared.accept(offer, lees.board.categories[0].id);
  await lees.round();
  assert.deepEqual(lees.titles('Groceries'), ['milk'], 'the list is on their board, with the owner it has now pinned');
  assert.equal(pointer(lees.sync.workspace, id).shared.owner, sam.id);
  assert.deepEqual(await handovers(lee), [], 'what the old owner signed names people from before their time');
  // Kim was on the list when it changed hands, and her device follows the handover.
  const seen = await handovers(kims.account);
  assert.deepEqual(seen.map(each => each.from_owner), [pat.id]);
  assert.ok(seen[0].payload.includes('ana@example.com'));
  await kims.round();
  assert.equal(pointer(kims.sync.workspace, id).shared.owner, sam.id);
});
