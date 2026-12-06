// A shared list's owner deletes it for themself alone: the list passes to the person who has been on it longest
// and can take it, by a handover the owner's device signs and everyone's devices check against the owner they
// have pinned. The new owner's device then changes the key, so the old owner no longer holds it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ListGrantError, makeListHandover, openListHandover, SharedListError, validateState } from '../src/core.js';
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

test('the owner deletes a list for themself: it passes to the person longest on it, who gives it a new key', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims], id, row, onList, add, until } = await shared(t);
  const heir = await hers.shared.heir(id);
  assert.deepEqual([heir.id, heir.email], [sam.id, 'sam@example.com']);
  // What her device had not sent goes to the list before it changes hands.
  add(hers, 'Bread');
  await hers.shared.handOver(id, heir.id);
  assert.equal(hers.list('Groceries'), undefined);
  assert.equal(pointer(hers.sync.workspace, id), undefined);
  await hers.round();
  assert.deepEqual([hers.notices, hers.sync.recoveries(), hers.shared.recoveries(), await hers.store.ids()], [[], [], [], []]);
  assert.deepEqual([row().owner_id, row().epoch, row().rotation_due], [sam.id, 1, true]);
  assert.deepEqual(onList().sort(), [sam.id, kim.id].sort());
  assert.deepEqual(server.tables.noticas_list_notices, []);

  // Kim's device follows the handover before the new owner has done anything, and goes on editing.
  await kims.round();
  assert.deepEqual(kims.titles('Groceries'), ['Bread', 'milk']);
  const kimsPin = pointer(kims.sync.workspace, id).shared;
  assert.deepEqual([kimsPin.owner, kimsPin.signingKey, kimsPin.email, kimsPin.handedOver.owner, kimsPin.members], [sam.id, sam.keys.signingPublicKey, 'sam@example.com', pat.id, undefined]);
  add(kims, 'Eggs');
  await kims.round();
  assert.deepEqual(kims.notices, []);

  // Sam's device finds the list its own, is told, and changes the key for the two of them.
  await until(his, () => row().epoch === 2);
  await his.round();
  assert.deepEqual(his.notices.map(({ kind, name, from }) => [kind, name, from]), [['owned', 'Groceries', 'pat@example.com']]);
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
  await hers.shared.handOver(id, sam.id);
  assert.equal(hers.list('Groceries'), undefined);
  await until(his, () => !row());
  await his.round();
  // Nobody else is on it, so it needs no new key: his device takes it as a list of his own, where it was.
  assert.equal(pointer(his.sync.workspace, id), undefined);
  assert.deepEqual([his.titles('Groceries'), his.list('Groceries').sharedId], [['milk'], undefined]);
  assert.deepEqual(his.notices.map(notice => notice.kind), ['owned']);
  assert.deepEqual([server.tables.noticas_shared_lists, server.tables.noticas_list_members, server.tables.noticas_list_handovers], [[], [], []]);
  assert.equal(validateState(his.sync.workspace), true);
});

test('the list passes to the next person when the one longest on it has no room, and to nobody when no one can take it', async t => {
  const { server, pat, others: [sam, kim], hers, id, row } = await shared(t);
  const file = bytes => ({ bytes: new Uint8Array(bytes), created_at: new Date().toISOString() });
  // Sam's own pictures and the list's together are more than an account may keep; Kim has room for the list's.
  server.files.set(`${sam.id}/own`, file(10));
  server.files.set(`${id}/picture`, file(5));
  server.limits.imageBytes = 12;
  assert.equal((await hers.shared.heir(id)).id, kim.id);
  // Asked for the person the screen named a moment ago: nothing changes hands.
  await rejectsWith(hers.shared.handOver(id, sam.id), 'heir-changed');
  assert.deepEqual([row().owner_id, server.tables.noticas_list_handovers.length, Boolean(pointer(hers.sync.workspace, id))], [pat.id, 0, true]);
  // Someone at the limit on shared lists can't take another.
  server.limits.imageBytes = 104857600;
  // Nor has Sam room when the list's files would take him past the number an account may keep, however small.
  server.limits.imageFiles = 1;
  assert.equal((await hers.shared.heir(id)).id, kim.id);
  server.limits.imageFiles = 2000;
  server.limits.owned = 0;
  assert.equal(await hers.shared.heir(id), null);
  await rejectsWith(hers.shared.handOver(id, sam.id), 'no-heir');
  assert.deepEqual(hers.titles('Groceries'), ['milk']);
  server.limits.owned = 20;
  assert.equal((await hers.shared.heir(id)).id, sam.id);
});

test('someone who has not accepted the list yet can’t take it, and is offered it by its new owner once the key has changed', async t => {
  const { server, pat, others: [sam], hers, theirs: [his], id, row, until, now } = await shared(t, ['sam']);
  const lee = await server.account('lee@example.com');
  const lees = await device(t, server, lee, { now });
  await hers.shared.invite(id, 'lee@example.com');
  assert.deepEqual((await lees.shared.invites()).map(offer => [offer.name, offer.from]), [['Groceries', 'pat@example.com']]);
  // Lee was invited first in this test's eyes only: Sam is the one who has accepted.
  assert.equal((await hers.shared.heir(id)).id, sam.id);
  await hers.shared.handOver(id, sam.id);
  // The grant Lee holds is the old owner's, and nothing vouches for the new one yet: the offer waits.
  assert.deepEqual(await lees.shared.invites(), []);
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
  await his.shared.leave(id);
  assert.deepEqual([row().epoch, row().rotation_due], [1, true]);
  // Sam was longest on the list and has left: Kim is next.
  await rejectsWith(hers.shared.handOver(id, sam.id), 'heir-changed');
  const heir = await hers.shared.heir(id);
  assert.equal(heir.id, kim.id);
  await hers.shared.handOver(id, heir.id);
  const [handover] = server.tables.noticas_list_handovers;
  assert.deepEqual([handover.epoch, handover.to_owner, row().epoch, row().owner_id, row().rotation_due], [2, kim.id, 2, kim.id, true]);
  assert.deepEqual(JSON.parse(handover.payload).members.map(member => member.email), ['kim@example.com', 'lee@example.com']);
  await until(kims, () => row().epoch === 3);
  await kims.round();
  assert.deepEqual(pointer(kims.sync.workspace, id).shared.members.map(member => member.email), ['lee@example.com']);
  await lees.round();
  assert.deepEqual([lees.titles('Groceries'), pointer(lees.sync.workspace, id).shared.owner, pointer(lees.sync.workspace, id).shared.epoch], [['milk'], kim.id, 3]);
});

test('a device that was away while a list changed hands twice follows both handovers', async t => {
  const { server, pat, others: [sam, kim], hers, theirs: [his, kims, lees], id, row, add, until } = await shared(t, ['sam', 'kim', 'lee']);
  await hers.shared.handOver(id, sam.id);
  await until(his, () => row().epoch === 2);
  await his.round();
  // The list is Sam's now, and he deletes it for himself in turn: Kim has been on it longest of those left.
  add(his, 'Bread');
  assert.equal((await his.shared.heir(id)).id, kim.id);
  await his.shared.handOver(id, kim.id);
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
  const check = { ...made, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey };
  assert.deepEqual(await openListHandover(check), {
    epoch: 4, to: sam.id, signingKey: sam.keys.signingPublicKey,
    members: [{ id: sam.id, email: 'sam@example.com', role: 'editor', publicKey: sam.keys.publicKey }, members[1]],
  });
  const refused = change => assert.rejects(openListHandover({ ...check, ...change }), ListGrantError);
  await refused({ payload: made.payload.replace(sam.id, kim.id) });
  await refused({ payload: made.payload.replace('"epoch":4', '"epoch":5') });
  await refused({ listId: crypto.randomUUID() });
  await refused({ fromOwner: kim.id });
  await refused({ fromSigningKey: kim.keys.signingPublicKey });
  await refused({ signature: 'v1.' + 'A'.repeat(86) });
  await refused({ signature: null });
  // The new owner is someone on the list who can edit it, and not the owner themself.
  const make = change => makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 4, fromOwner: pat.id, toOwner: sam.id, toSigningKey: sam.keys.signingPublicKey, members, ...change,
  });
  await assert.rejects(make({ toOwner: kim.id }));
  await assert.rejects(make({ toOwner: pat.id }));
  await assert.rejects(make({ members: [{ ...members[0], role: 'viewer' }] }));
  await assert.rejects(make({ epoch: 0 }));
});

test('invites that were waiting come with the list, and wait for the new owner’s device to change the key', async t => {
  const { server, others: [sam], hers, theirs: [his], id, row, until, time, now } = await shared(t, ['sam'], { sam: { lists: { rotates: false } } });
  assert.equal(await hers.shared.invite(id, 'lee@example.com'), 'pending');
  await hers.shared.handOver(id, sam.id);
  await his.round();
  // This device of Sam's leaves changes of key to another, as the command line does. The list is his already.
  const pinned = () => pointer(his.sync.workspace, id).shared;
  assert.deepEqual([pinned().owner, row().epoch, pinned().members.map(member => [member.email, Boolean(member.pending)])], [sam.id, 1, [['lee@example.com', true]]]);
  assert.deepEqual((await his.shared.people(id)).map(person => [person.email, person.state]), [['lee@example.com', 'pending']]);
  // Nobody is added under the key he was given as someone on the list, and the invite that waits is not lost.
  await rejectsWith(his.shared.invite(id, 'kim@example.com'), 'not-ready');
  await rejectsWith(his.shared.invite(id, 'lee@example.com'), 'not-ready');
  assert.deepEqual(server.tables.noticas_list_invites.map(invite => [invite.email, invite.invited_by]), [['lee@example.com', sam.id]]);

  // His other device changes the key, and once Lee has an account it gives them the list.
  const other = await device(t, server, sam, { now });
  await until(other, () => row().epoch === 2);
  await other.round();
  const lee = await server.account('lee@example.com');
  const lees = await device(t, server, lee, { now });
  time.now += 61_000;
  await other.round();
  const [offer] = await lees.shared.invites();
  assert.deepEqual([offer.name, offer.from], ['Groceries', 'sam@example.com']);
  await lees.shared.accept(offer, lees.board.categories[0].id);
  await lees.round();
  assert.deepEqual(lees.titles('Groceries'), ['milk']);
  // The first device reads the list under the new key, and can invite now.
  await his.round();
  assert.equal(pinned().epoch, 2);
  await his.shared.invite(id, 'kim@example.com');
});

test('the list goes from the old owner’s other devices too, with a copy of what one of them had not sent', async t => {
  const { server, pat, others: [sam], hers, id, add, now } = await shared(t, ['sam', 'kim']);
  const second = await device(t, server, pat, { now });
  const third = await device(t, server, pat, { now });
  assert.deepEqual([second.titles('Groceries'), third.titles('Groceries')], [['milk'], ['milk']]);
  add(third, 'Unsent');
  await hers.shared.handOver(id, sam.id);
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
  await hers.shared.handOver(id, sam.id);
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

test('the screen for deleting a list you shared says who it passes to, or that nobody can take it', async () => {
  const { listDeleteOwnedHTML } = await import('../src/sharing.js');
  const list = { name: 'Groceries' };
  const named = listDeleteOwnedHTML(list, { id: 'a', name: 'Sam <b>', email: 'sam@example.com' });
  const unnamed = listDeleteOwnedHTML(list, { id: 'a', name: '', email: 'sam@example.com' });
  const nobody = listDeleteOwnedHTML(list, null);
  const asking = listDeleteOwnedHTML(list, undefined);
  const failed = listDeleteOwnedHTML(list, undefined, 'Couldn’t reach Noticas.');
  for (const page of [named, unnamed, nobody, asking, failed]) assert.ok(!page.includes('undefined'));
  assert.match(named, /Delete “Groceries”\?/);
  assert.match(named, /the list passes to Sam &lt;b&gt; \(sam@example\.com\), who has been on it longest/);
  assert.match(unnamed, /the list passes to sam@example\.com, who/);
  for (const page of [named, unnamed]) assert.match(page, /id="confirm-list-hand-over">Delete for me</);
  for (const page of [nobody, asking, failed]) assert.doesNotMatch(page, /confirm-list-hand-over/);
  for (const page of [named, nobody, asking, failed]) assert.match(page, /id="list-delete-everyone">Delete for everyone…</);
  assert.match(nobody, /Nobody else can take over this list right now/);
  assert.match(asking, /Checking who the list would pass to…/);
  assert.match(failed, /<p role="alert" class="danger-text share-error">Couldn’t reach Noticas\.<\/p>/);
});

// The new owner is told the list is theirs: the old owner's device asks the invite-email function right after the
// handover, and the server sends one notice, which names the old owner and not the list.
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const ask = (account, listId, userId) => account.client.functions.invoke('invite-email', { body: { listId, notice: 'owned', userId } }).then(({ data }) => data);

test('the new owner is told the list is theirs, once, by name, and nobody else is', async t => {
  const { server, pat, others: [sam, kim], hers, id } = await shared(t);
  server.users.get(pat.id).name = 'Pat Smith';
  await hers.shared.handOver(id, sam.id);
  await tick();
  assert.deepEqual(server.calls.filter(call => call.invoke).map(call => [call.caller, call.body]), [[pat.id, { listId: id, notice: 'owned', userId: sam.id }]]);
  assert.deepEqual(server.mail.notices, [{ kind: 'owned', to: 'sam@example.com', from: 'pat@example.com', name: 'Pat Smith' }]);
  // Asked again, it doesn't go again.
  assert.deepEqual(await ask(pat, id, sam.id), { sent: false });
  // Nobody who made no handover gets one sent, for themself or anyone else, and the old owner can't send one to someone else.
  assert.deepEqual(await Promise.all([ask(kim, id, sam.id), ask(kim, id, kim.id), ask(sam, id, sam.id), ask(pat, id, kim.id)]), Array(4).fill({ sent: false }));
  assert.equal(server.mail.notices.length, 1);
});

test('the one other person on a list is told too, by address when the old owner has no name', async t => {
  const { server, others: [sam], hers, id } = await shared(t, ['sam']);
  await hers.shared.handOver(id, sam.id);
  await tick();
  assert.deepEqual(server.mail.notices, [{ kind: 'owned', to: 'sam@example.com', from: 'pat@example.com' }]);
});

test('a notice that can’t be sent leaves the handover in place', async t => {
  const { server, others: [sam], hers, id, row } = await shared(t);
  server.mail.down = true;
  await hers.shared.handOver(id, sam.id);
  await tick();
  assert.deepEqual([row().owner_id, hers.list('Groceries'), pointer(hers.sync.workspace, id), server.mail.notices], [sam.id, undefined, undefined, []]);
  assert.equal(server.tables.noticas_list_handovers.length, 1);
  assert.ok(server.calls.some(call => call.invoke && call.body.notice === 'owned'));
});

test('several lists passed to the same person within an hour are one notice', async t => {
  const { server, others: [sam], hers, theirs: [his], id } = await shared(t, ['sam']);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Books', id: 'books' });
  await hers.round();
  const books = await hers.shared.share('books', { email: sam.email });
  const [offer] = await his.shared.invites();
  await his.shared.accept(offer, his.board.categories[0].id);
  await his.round();
  await hers.round();
  await hers.shared.handOver(id, sam.id);
  await hers.shared.handOver(books, sam.id);
  await tick();
  assert.deepEqual(server.mail.notices.map(notice => notice.to), ['sam@example.com']);
  assert.ok(server.tables.noticas_list_handovers.every(row => row.told_at), 'each handover counts as told');
});
