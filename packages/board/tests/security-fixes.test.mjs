// Security regression tests for shared E2EE protocols and Web hardening.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  acceptListHandover, encryptSharedList, importListKey, ListGrantError, makeListHandover, openListHandover, SharedListError,
} from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

test('compromised server cannot hijack a shared list handover without heir co-signature or with substituted key', async () => {
  const server = sharedListsServer();
  const [pat, sam, eve] = await Promise.all(['pat', 'sam', 'eve'].map(name => server.account(`${name}@example.com`)));
  const listId = crypto.randomUUID();
  const members = [
    { id: sam.id, email: 'sam@example.com', role: 'editor', publicKey: sam.keys.publicKey },
  ];
  const offer = await makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 1, fromOwner: pat.id, toOwner: sam.id,
    toSigningKey: sam.keys.signingPublicKey, members,
  });
  // Unconsented handover (missing toSignature/challenge) is refused by openListHandover.
  await assert.rejects(openListHandover({
    payload: offer.payload, signature: offer.signature, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
  }), ListGrantError);
  // Substituted signingKey (Eve's) cannot unwrap the challenge encrypted to Sam's pinned public key.
  const substituted = await makeListHandover({
    signingKey: pat.keys.signingKey, listId, epoch: 1, fromOwner: pat.id, toOwner: sam.id,
    toSigningKey: eve.keys.signingPublicKey, members,
  });
  await assert.rejects(acceptListHandover({
    ...substituted, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
    toOwner: sam.id, toPublicKey: eve.keys.publicKey, toSigningPublicKey: eve.keys.signingPublicKey,
    privateKey: eve.keys.privateKey, signingKey: eve.keys.signingKey,
  }), ListGrantError);
  // Legacy unsigned v1 handovers are no longer accepted.
  const v1Payload = JSON.stringify({
    v: 1, list: listId, epoch: 1, from: pat.id, to: sam.id, signingKey: sam.keys.signingPublicKey, members,
  });
  const v1RawSig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    pat.keys.signingKey,
    new TextEncoder().encode(`noticas.list-handover.signature.v1\n${v1Payload}`),
  );
  const v1Sig = `v1.${Buffer.from(v1RawSig).toString('base64url')}`;
  await assert.rejects(openListHandover({
    payload: v1Payload, signature: v1Sig, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
  }), ListGrantError);
  await assert.rejects(openListHandover({
    payload: v1Payload, signature: v1Sig, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey, requireAcceptance: false,
  }), ListGrantError);
  await assert.rejects(acceptListHandover({
    payload: v1Payload, signature: v1Sig, listId, fromOwner: pat.id, fromSigningKey: pat.keys.signingPublicKey,
    toOwner: sam.id, toPublicKey: sam.keys.publicKey, toSigningPublicKey: sam.keys.signingPublicKey,
    privateKey: sam.keys.privateKey, signingKey: sam.keys.signingKey,
  }), ListGrantError);
});

test('compromised server cannot silently auto-adopt a fabricated shared list or category via accepted_at', async t => {
  const server = sharedListsServer();
  const [eve, victim] = await Promise.all(['eve', 'victim'].map(name => server.account(`${name}@example.com`)));
  const attackerDev = await device(t, server, eve);
  const victimDev = await device(t, server, victim);

  // Eve shares a list with victim and server maliciously sets accepted_at in the past.
  attackerDev.act({ type: 'list.add', categoryId: attackerDev.board.categories[0].id, name: 'Personal', id: 'l1' });
  const sharedId = await attackerDev.shared.share('l1', { email: 'victim@example.com', role: 'editor' });
  await attackerDev.round();
  const grant = server.tables.noticas_list_members.find(row => row.list_id === sharedId && row.user_id === victim.id);
  grant.accepted_at = new Date(Date.now() - 120_000).toISOString();

  await victimDev.round();
  const offers = await victimDev.shared.invites(victimDev.board.categories[0].id);
  assert.equal(victimDev.sync.workspace.categories.flatMap(c => c.lists).some(l => l.sharedId === sharedId), false,
    'unconsented server-accepted list must not be auto-adopted onto board');
  assert.equal(offers.some(o => o.sharedId === sharedId), true,
    'unconsented server-accepted list should appear as an explicit offer instead');

  // Eve shares a category with victim and server maliciously sets accepted_at in the past.
  attackerDev.act({ type: 'category.add', name: 'Work', id: 'c1' });
  const categoryId = await attackerDev.shared.shareCategory('c1', { email: 'victim@example.com' });
  await attackerDev.round();
  const catGrant = server.tables.noticas_category_members.find(row => row.category_id === categoryId && row.user_id === victim.id);
  catGrant.accepted_at = new Date(Date.now() - 120_000).toISOString();

  await victimDev.round();
  assert.equal(victimDev.sync.workspace.categories.some(c => c.sharedCategoryId === categoryId), false,
    'unconsented server-accepted category must not be auto-adopted onto board');
});

test('cross-record TOFU key pinning blocks substituted public key across shared lists and categories', async t => {
  const server = sharedListsServer();
  const [pat, sam, eve] = await Promise.all(['pat', 'sam', 'eve'].map(name => server.account(`${name}@example.com`)));
  const patDev = await device(t, server, pat);
  patDev.act({ type: 'list.add', categoryId: patDev.board.categories[0].id, name: 'Groceries', id: 'l1' });
  await patDev.shared.share('l1', { email: 'sam@example.com', role: 'editor' });
  await patDev.round();

  // Compromised server swaps Sam's public key to Eve's when Pat invites Sam to a shared category.
  server.users.get(sam.id).publicKey = eve.keys.publicKey;
  patDev.act({ type: 'category.add', name: 'Home', id: 'c1' });
  await assert.rejects(
    patDev.shared.shareCategory('c1', { email: 'sam@example.com' }),
    error => error instanceof SharedListError && error.code === 'key-changed',
  );
});

test('service worker rejects cross-site POSTs to /share-target and adds CSP to share errors', async () => {
  const swSource = await readFile(new URL('../../../apps/web/scripts/sw.js', import.meta.url), 'utf8');
  assert.match(swSource, /sec-fetch-site.*cross-site/);
  assert.match(swSource, /MAX_SHARE_ENTRIES/);
  assert.match(swSource, /'Content-Security-Policy':/);
});

test('shared category list rejects epoch rollback below active category key epoch', async t => {
  const server = sharedListsServer();
  const [pat, sam, eve] = await Promise.all(['pat', 'sam', 'eve'].map(name => server.account(`${name}@example.com`)));
  const patDev = await device(t, server, pat);
  const samDev = await device(t, server, sam);
  const eveDev = await device(t, server, eve);

  patDev.act({ type: 'category.add', name: 'Home', id: 'home' });
  patDev.act({ type: 'list.add', categoryId: 'home', name: 'Groceries', id: 'g1' });
  patDev.act({ type: 'task.add', categoryId: 'home', listId: 'g1', id: 't1', title: 'milk' });
  const categoryId = await patDev.shared.shareCategory('home', { email: 'sam@example.com' });
  await patDev.round();
  await patDev.shared.inviteToCategory(categoryId, 'eve@example.com');
  await patDev.round();

  for (const d of [samDev, eveDev]) {
    const [offer] = await d.shared.categoryOffers();
    await d.shared.acceptCategory(offer);
    await d.round();
  }

  // Capture Eve's epoch-1 list key before removal from her local record store.
  const listRowBefore = server.tables.noticas_shared_lists.find(r => r.category_id === categoryId);
  const catRecord = await eveDev.store.get(`category.${categoryId}`);
  const eveKeyText = catRecord?.record?.content?.lists?.find(l => l.id === listRowBefore.id)?.keys?.[1];
  const eveKey = eveKeyText && await importListKey(eveKeyText);
  assert.ok(eveKey, 'Eve holds epoch-1 list key before removal');

  // Pat removes Eve and rotates category to epoch 2, resaving the list under epoch 2.
  await patDev.shared.removeFromCategory(categoryId, eve.id);
  for (let i = 0; i < 4; i++) {
    await patDev.round();
    await samDev.round();
  }
  const listRowAfter = server.tables.noticas_shared_lists.find(r => r.id === listRowBefore.id);
  assert.equal(listRowAfter.epoch, 2, 'list moved to epoch 2');

  // Compromised server + Eve roll the list row back to epoch 1 encrypted under Eve's revoked key.
  const forgedRev = crypto.randomUUID();
  const forgedCt = await encryptSharedList(eveKey, {
    listId: listRowBefore.id, revision: forgedRev, generation: 9999, epoch: 1,
  }, { version: 3, name: 'Groceries', tasks: [{ id: 'evil', title: 'forged by eve', details: '', done: false }], trash: [] });
  listRowAfter.epoch = 1;
  listRowAfter.revision = forgedRev;
  listRowAfter.generation = 9999;
  listRowAfter.ciphertext = forgedCt;

  await samDev.round();
  await samDev.round();
  const samList = samDev.board.categories.flatMap(c => c.lists).find(l => l.sharedId === listRowBefore.id);
  assert.ok(samList, 'Groceries remains on Sam’s board');
  assert.equal(samList.tasks.some(t => t.title === 'forged by eve'), false, 'Sam must reject epoch-1 forged list content');
  assert.equal(listRowAfter.epoch, 1, 'Sam must not launder forged epoch-1 content into epoch 2');
  const samCatRecord = await samDev.store.get(`category.${categoryId}`);
  const samListKeys = samCatRecord?.record?.content?.lists?.find(l => l.id === listRowBefore.id)?.keys ?? {};
  assert.equal(samListKeys[1], undefined, 'Sam must not re-inject revoked epoch-1 key into category content');
});

test('accepting a shared list offer enforces TOFU owner signing key check against newly pinned key', async t => {
  const server = sharedListsServer();
  const [pat, sam, eve] = await Promise.all(['pat', 'sam', 'eve'].map(name => server.account(`${name}@example.com`)));
  const patDev = await device(t, server, pat);
  const samDev = await device(t, server, sam);

  patDev.act({ type: 'list.add', categoryId: patDev.board.categories[0].id, name: 'Real', id: 'l1' });
  patDev.act({ type: 'list.add', categoryId: patDev.board.categories[0].id, name: 'Second', id: 'l2' });
  const realId = await patDev.shared.share('l1', { email: 'sam@example.com', role: 'editor' });
  const secondId = await patDev.shared.share('l2', { email: 'sam@example.com', role: 'editor' });
  await patDev.round();

  const offers = await samDev.shared.invites(samDev.board.categories[0].id);
  const realOffer = offers.find(o => o.sharedId === realId);
  const secondOffer = offers.find(o => o.sharedId === secondId);
  assert.ok(realOffer && secondOffer);

  // Accept the first offer, pinning Pat's real signing key on Sam's workspace.
  const catId = samDev.board.categories[0].id;
  await samDev.shared.accept(realOffer, catId);

  // Tamper the second already-fetched offer to carry a different signing key for the same owner.
  const spoofedOffer = { ...secondOffer, shared: { ...secondOffer.shared, signingKey: eve.keys.signingPublicKey } };
  await assert.rejects(
    samDev.shared.accept(spoofedOffer, catId),
    error => error instanceof SharedListError && error.code === 'key-changed',
  );
  assert.equal(
    samDev.sync.workspace.categories.flatMap(c => c.lists).some(l => l.sharedId === secondId),
    false,
    'spoofed offer must not be added to the board',
  );
});

test('rotating a shared category key never re-grants a member marked for removal', async t => {
  const server = sharedListsServer();
  const [pat, sam, eve, bob] = await Promise.all(['pat', 'sam', 'eve', 'bob'].map(name => server.account(`${name}@example.com`)));
  const patDev = await device(t, server, pat);
  const samDev = await device(t, server, sam);
  const eveDev = await device(t, server, eve);
  const bobDev = await device(t, server, bob);

  patDev.act({ type: 'category.add', name: 'Team', id: 'team' });
  patDev.act({ type: 'list.add', categoryId: 'team', name: 'Plans', id: 'p1' });
  const categoryId = await patDev.shared.shareCategory('team', { email: 'sam@example.com' });
  await patDev.round();
  await patDev.shared.inviteToCategory(categoryId, 'eve@example.com');
  await patDev.shared.inviteToCategory(categoryId, 'bob@example.com');
  await patDev.round();

  for (const d of [samDev, eveDev, bobDev]) {
    const [offer] = await d.shared.categoryOffers();
    await d.shared.acceptCategory(offer);
    await d.round();
  }

  // Mark Eve for removal while offline so her removing flag is persisted in pin.members
  // while she still has a row in noticas_category_members on the server.
  server.failure = () => ({ message: 'Failed to fetch' });
  await assert.rejects(patDev.shared.removeFromCategory(categoryId, eve.id));
  server.failure = null;

  const pinBefore = patDev.sync.workspace.categories.find(c => c.sharedCategoryId === categoryId)?.sharedCategory;
  assert.ok(pinBefore.members.find(m => m.id === eve.id)?.removing, 'Eve is marked removing in pin.members');

  // Now remove Bob while online: rotation must also revoke Eve and must not grant Eve the epoch-2 key.
  await patDev.shared.removeFromCategory(categoryId, bob.id);
  const memberIds = server.tables.noticas_category_members
    .filter(row => row.category_id === categoryId)
    .map(row => row.user_id);
  assert.equal(memberIds.includes(eve.id), false, 'Eve must be removed from server category members');
  assert.equal(memberIds.includes(bob.id), false, 'Bob must be removed from server category members');
  assert.equal(memberIds.includes(sam.id), true, 'Sam stays a member');
  const pinAfter = patDev.sync.workspace.categories.find(c => c.sharedCategoryId === categoryId)?.sharedCategory;
  assert.equal(pinAfter.epoch, 2);
  assert.deepEqual(pinAfter.members.map(m => m.id), [sam.id]);
});
