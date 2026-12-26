import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  decryptSharedCategory, decryptSharedList, encryptSharedCategory, encryptSharedList, importSigningPublicKey,
  InvalidSharedListError, ListGrantError, makeListGrant, MAX_SHARED_CATEGORY_BYTES, MAX_SHARED_LIST_BYTES,
  MAX_SHARED_LIST_CIPHERTEXT_BYTES, MAX_WORKSPACE_GENERATION, newAccountKeyPair, newListKey, newSigningKeyPair, newWorkspaceKey,
  NewerWorkspaceError, openAccountPrivateKey, openListGrant, openSigningPrivateKey, StaleListEpochError, verifyListGrant,
  WorkspaceLimitError,
} from '../src/core.js';
import { GZIP_DECOMPRESS_HEADROOM } from '../../core/src/workspace-crypto.js';

const exported = key => crypto.subtle.exportKey('raw', key).then(bytes => Buffer.from(bytes).toString('hex'));
// Changes one character of a base64url value, keeping its length and alphabet. The first character is used
// because the last one of a value can hold bits that decoding drops.
const altered = value => (value.startsWith('A') ? 'B' : 'A') + value.slice(1);
const alteredPart = (value, index) => value.split('.').map((part, at) => at === index ? altered(part) : part).join('.');

// An account as another device sees it: its ID, its public keys and, on its own devices, its private ones.
async function account() {
  const workspaceKey = await newWorkspaceKey();
  const exchange = await newAccountKeyPair(workspaceKey);
  const signature = await newSigningKeyPair(workspaceKey);
  return {
    id: crypto.randomUUID(),
    publicKey: exchange.publicKey,
    privateKey: await openAccountPrivateKey(workspaceKey, exchange.publicKey, exchange.privateKey),
    signingPublicKey: signature.publicKey,
    signingKey: await openSigningPrivateKey(workspaceKey, signature.publicKey, signature.privateKey),
  };
}

// A list its owner shares with one editor, and the grant the editor's device reads from the server.
async function sharedList(role = 'editor') {
  const [owner, member] = await Promise.all([account(), account()]);
  const listId = crypto.randomUUID();
  const { key, epoch } = await newListKey();
  const subject = { listId, epoch, ownerId: owner.id, recipientId: member.id, recipientPublicKey: member.publicKey, role };
  const grant = await makeListGrant({ ...subject, listKey: key, signingKey: owner.signingKey });
  // What the member's device checks a grant against: the owner it pinned, and its own account.
  const received = { ...subject, ...grant, ownerSigningKey: owner.signingPublicKey };
  return { owner, member, listId, key, epoch, subject, grant, received };
}

test('an account’s signing key pair is sealed with its workspace key and bound to its public key', async () => {
  const workspaceKey = await newWorkspaceKey();
  const pair = await newSigningKeyPair(workspaceKey);
  assert.match(pair.publicKey, /^v1\.[\w-]{87}$/);
  assert.match(pair.privateKey, /^v1\.[\w-]{16}\.[\w-]+$/);

  const signingKey = await openSigningPrivateKey(workspaceKey, pair.publicKey, pair.privateKey);
  assert.equal(signingKey.extractable, false);
  assert.deepEqual(signingKey.usages, ['sign']);
  const message = new TextEncoder().encode('a message');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, message);
  const verifies = async (publicKey, signed) => crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importSigningPublicKey(publicKey), signature, signed);
  assert.equal(await verifies(pair.publicKey, message), true);
  assert.equal(await verifies(pair.publicKey, new TextEncoder().encode('another message')), false);

  await assert.rejects(openSigningPrivateKey(await newWorkspaceKey(), pair.publicKey, pair.privateKey), 'another workspace key does not open it');
  const another = await newSigningKeyPair(workspaceKey);
  assert.equal(await verifies(another.publicKey, message), false);
  await assert.rejects(openSigningPrivateKey(workspaceKey, another.publicKey, pair.privateKey), 'the private key is bound to its public key');

  // Each pair is sealed under its own context, so one can't be stored in the other's place.
  const exchange = await newAccountKeyPair(workspaceKey);
  await assert.rejects(openSigningPrivateKey(workspaceKey, exchange.publicKey, exchange.privateKey));
  await assert.rejects(openAccountPrivateKey(workspaceKey, pair.publicKey, pair.privateKey));
  await assert.rejects(openSigningPrivateKey(workspaceKey, 'v1.short', pair.privateKey));
  await assert.rejects(async () => importSigningPublicKey('v1.short'));
});

test('a list key starts at epoch 1 and each new one is different', async () => {
  const first = await newListKey();
  assert.equal(first.epoch, 1);
  assert.equal(first.key.algorithm.name, 'AES-GCM');
  assert.equal(first.key.algorithm.length, 256);
  const next = await newListKey(first.epoch + 1);
  assert.equal(next.epoch, 2);
  assert.notEqual(await exported(next.key), await exported(first.key));
  for (const epoch of [0, -1, 1.5, '1', 2 ** 31]) await assert.rejects(newListKey(epoch));
});

test('a shared list opens only with its key, as the list, revision, generation and epoch it was saved as', async () => {
  const { key, epoch } = await newListKey();
  const version = { listId: crypto.randomUUID(), revision: crypto.randomUUID(), generation: 7, epoch };
  const list = { name: 'Groceries: café ☕', tasks: [{ id: 'milk', title: 'Oat milk', done: false }] };
  const ciphertext = await encryptSharedList(key, version, list);
  assert.match(ciphertext, /^v2\.7\.[\w-]{16}\.[\w-]+$/);
  assert.ok(!ciphertext.includes('Groceries'));
  assert.notEqual(await encryptSharedList(key, version, list), ciphertext);

  const row = { listId: version.listId, revision: version.revision, epoch, ciphertext };
  assert.deepEqual(await decryptSharedList(key, row), { list, generation: 7 });

  await assert.rejects(decryptSharedList((await newListKey()).key, row), 'another list key');
  await assert.rejects(decryptSharedList(key, { ...row, listId: crypto.randomUUID() }), 'another list');
  await assert.rejects(decryptSharedList(key, { ...row, revision: crypto.randomUUID() }), 'another revision');
  await assert.rejects(decryptSharedList(key, { ...row, epoch: epoch + 1 }), 'another epoch');
  const [envelope, , iv, payload] = ciphertext.split('.');
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: [envelope, 8, iv, payload].join('.') }), 'another generation');
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: alteredPart(ciphertext, 2) }), 'another IV');
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: alteredPart(ciphertext, 3) }), 'modified contents');

  // The workspace key's envelope looks the same, but a list is not a workspace: the contexts differ.
  const plain = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv: new Uint8Array(12), additionalData: new TextEncoder().encode(`noticas.v2:${version.listId}:${version.revision}:7`),
  }, key, new TextEncoder().encode(JSON.stringify(list)));
  const asWorkspace = `v2.7.${Buffer.alloc(12).toString('base64url')}.${Buffer.from(plain).toString('base64url')}`;
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: asWorkspace }));
});

test('a shared list’s envelope is checked before its key is tried', async () => {
  const { key, epoch } = await newListKey();
  const version = { listId: crypto.randomUUID(), revision: crypto.randomUUID(), generation: 1, epoch };
  const ciphertext = await encryptSharedList(key, version, {});
  const row = { listId: version.listId, revision: version.revision, epoch, ciphertext };
  const [, generation, iv, payload] = ciphertext.split('.');

  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: ['v3', generation, iv, payload].join('.') }), NewerWorkspaceError);
  for (const broken of [
    ['v1', iv, payload], ['v2', '0', iv, payload], ['v2', generation, iv.slice(1), payload], ['v2', generation, iv],
    ['v2', generation, iv, payload, 'more'], ['list'],
  ]) {
    await assert.rejects(decryptSharedList(key, { ...row, ciphertext: broken.join('.') }), /Unrecognized encrypted shared list/);
  }
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: undefined }), /Unrecognized encrypted shared list/);

  for (const invalid of [
    { listId: 'groceries' }, { revision: 'first' }, { generation: 0 }, { generation: MAX_WORKSPACE_GENERATION + 1 }, { epoch: 0 }, { epoch: 1.5 },
  ]) {
    await assert.rejects(encryptSharedList(key, { ...version, ...invalid }, {}));
  }
  await assert.rejects(encryptSharedList(key, version, undefined));
});

test('a shared list is held to its size limit, and the largest one fits the envelope the database accepts', async () => {
  const { key, epoch } = await newListKey();
  const version = { listId: crypto.randomUUID(), revision: crypto.randomUUID(), generation: MAX_WORKSPACE_GENERATION, epoch };
  const largest = 'a'.repeat(MAX_SHARED_LIST_BYTES - 2);
  const ciphertext = await encryptSharedList(key, version, largest);
  assert.ok(ciphertext.length <= MAX_SHARED_LIST_CIPHERTEXT_BYTES);
  assert.ok(ciphertext.length < largest.length / 10, 'compressible list contents shrink substantially with gzip');
  const row = { listId: version.listId, revision: version.revision, epoch, ciphertext };
  assert.equal((await decryptSharedList(key, row)).list, largest);

  await assert.rejects(encryptSharedList(key, version, `${largest}a`), WorkspaceLimitError);
  // Characters that take several bytes count as their bytes.
  await assert.rejects(encryptSharedList(key, version, '☕'.repeat(Math.ceil(MAX_SHARED_LIST_BYTES / 3))), WorkspaceLimitError);
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: `${'A'.repeat(MAX_SHARED_LIST_CIPHERTEXT_BYTES + 1)}` }), WorkspaceLimitError);
});

test('contents that open with the list key and are not readable have an error of their own', async () => {
  const { key, epoch } = await newListKey();
  const listId = crypto.randomUUID(), revision = crypto.randomUUID();
  // What a device holding the key can save without going through encryptSharedList.
  const saved = async bytes => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = new TextEncoder().encode(`noticas.shared-list.v1:${listId}:${revision}:1:${epoch}`);
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, bytes);
    return { listId, revision, epoch, ciphertext: `v2.1.${Buffer.from(iv).toString('base64url')}.${Buffer.from(sealed).toString('base64url')}` };
  };
  const text = value => new TextEncoder().encode(value);
  assert.deepEqual((await decryptSharedList(key, await saved(text('{"name":"Groceries"}')))).list, { name: 'Groceries' });
  await assert.rejects(decryptSharedList(key, await saved(text('not json'))), InvalidSharedListError);
  await assert.rejects(decryptSharedList(key, await saved(text('{"name":'))), InvalidSharedListError);
  await assert.rejects(decryptSharedList(key, await saved(new Uint8Array())), InvalidSharedListError);
  await assert.rejects(decryptSharedList(key, await saved(Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x7d))), InvalidSharedListError, 'text that is not UTF-8');

  // Another key, or contents changed on the way, fail as before: that is not this error.
  const row = await saved(text('not json'));
  await assert.rejects(decryptSharedList((await newListKey()).key, row), error => !(error instanceof InvalidSharedListError));
  await assert.rejects(decryptSharedList(key, { ...row, ciphertext: alteredPart(row.ciphertext, 3) }), error => !(error instanceof InvalidSharedListError));
});

test('a ciphertext from below the epoch floor is refused before it is opened', async () => {
  const { key } = await newListKey(3);
  const version = { listId: crypto.randomUUID(), revision: crypto.randomUUID(), generation: 1, epoch: 3 };
  const row = { listId: version.listId, revision: version.revision, epoch: 3, ciphertext: await encryptSharedList(key, version, { tasks: [] }) };
  assert.deepEqual((await decryptSharedList(key, row, 3)).list, { tasks: [] });
  assert.deepEqual((await decryptSharedList(key, row, 2)).list, { tasks: [] });
  await assert.rejects(decryptSharedList(key, row, 4), StaleListEpochError);
  // A server that claims a newer epoch for an old ciphertext passes the floor and fails to decrypt.
  await assert.rejects(decryptSharedList(key, { ...row, epoch: 4 }, 4), error => !(error instanceof StaleListEpochError));
  await assert.rejects(decryptSharedList(key, row, 0));
});

test('a grant gives the recipient the list key, and nobody else', async () => {
  const { owner, member, listId, key, epoch, grant, received } = await sharedList();
  assert.match(grant.wrappedKey, /^v1\.[\w-]{87}\.[\w-]{16}\.[\w-]{64}$/);
  assert.match(grant.signature, /^v1\.[\w-]{86}$/);
  assert.ok(!grant.wrappedKey.includes(Buffer.from(await exported(key), 'hex').toString('base64url')));

  await verifyListGrant(received);
  const opened = await openListGrant({ ...received, privateKey: member.privateKey });
  assert.equal(await crypto.subtle.exportKey('raw', opened.key).catch(() => 'not exportable'), 'not exportable');
  assert.deepEqual({ epoch: opened.epoch, role: opened.role }, { epoch, role: 'editor' });
  // The member's copy opens what the owner's key encrypted, and the other way round.
  const version = { listId, revision: crypto.randomUUID(), generation: 1, epoch };
  const row = { listId, revision: version.revision, epoch, ciphertext: await encryptSharedList(key, version, { name: 'Groceries' }) };
  assert.deepEqual((await decryptSharedList(opened.key, row)).list, { name: 'Groceries' });
  const saved = { ...row, ciphertext: await encryptSharedList(opened.key, version, { name: 'Shopping' }) };
  assert.deepEqual((await decryptSharedList(key, saved)).list, { name: 'Shopping' });

  // The same key granted twice is wrapped with a new one-time key each time.
  const again = await makeListGrant({ ...received, listKey: key, signingKey: owner.signingKey });
  assert.notEqual(again.wrappedKey, grant.wrappedKey);

  // The signature is the owner's, so anyone can check it, but only the recipient's private key opens the grant.
  const stranger = await account();
  await assert.rejects(openListGrant({ ...received, privateKey: stranger.privateKey }), ListGrantError);
  await assert.rejects(openListGrant({ ...received, privateKey: owner.privateKey }), ListGrantError);
});

test('the owner’s own grant opens as a key it can hand on, and the owner role belongs to the owner alone', async () => {
  const owner = await account();
  const member = await account();
  const listId = crypto.randomUUID();
  const { key, epoch } = await newListKey();
  const own = { listId, epoch, ownerId: owner.id, recipientId: owner.id, recipientPublicKey: owner.publicKey, role: 'owner' };
  const grant = await makeListGrant({ ...own, listKey: key, signingKey: owner.signingKey });
  const opened = await openListGrant({ ...own, ...grant, ownerSigningKey: owner.signingPublicKey, privateKey: owner.privateKey });
  assert.equal(await exported(opened.key), await exported(key));

  // A second device of the owner grants the key it opened to a member.
  const subject = { listId, epoch, ownerId: owner.id, recipientId: member.id, recipientPublicKey: member.publicKey, role: 'viewer' };
  const forMember = await makeListGrant({ ...subject, listKey: opened.key, signingKey: owner.signingKey });
  const membersKey = await openListGrant({ ...subject, ...forMember, ownerSigningKey: owner.signingPublicKey, privateKey: member.privateKey });
  assert.equal(membersKey.role, 'viewer');
  const version = { listId, revision: crypto.randomUUID(), generation: 1, epoch };
  const ciphertext = await encryptSharedList(key, version, { name: 'Groceries' });
  assert.deepEqual((await decryptSharedList(membersKey.key, { listId, revision: version.revision, epoch, ciphertext })).list, { name: 'Groceries' });

  await assert.rejects(makeListGrant({ ...subject, role: 'owner', listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
  await assert.rejects(makeListGrant({ ...own, role: 'editor', listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
  await assert.rejects(makeListGrant({ ...subject, role: 'admin', listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
  await assert.rejects(makeListGrant({ ...subject, epoch: 0, listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
  await assert.rejects(makeListGrant({ ...subject, listId: 'groceries', listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
  await assert.rejects(makeListGrant({ ...subject, recipientPublicKey: 'v1.short', listKey: key, signingKey: owner.signingKey }), /Invalid shared list grant/);
});

test('a grant is refused when any signed field differs from what the owner signed', async () => {
  const { member, received } = await sharedList();
  const other = await account();
  const refused = async (changes, message) => {
    await assert.rejects(verifyListGrant({ ...received, ...changes }), ListGrantError, message);
    await assert.rejects(openListGrant({ ...received, ...changes, privateKey: member.privateKey }), ListGrantError, message);
  };

  await refused({ listId: crypto.randomUUID() }, 'another list');
  await refused({ epoch: received.epoch + 1 }, 'another epoch');
  await refused({ ownerId: other.id }, 'another owner');
  await refused({ recipientId: other.id }, 'another recipient');
  await refused({ recipientPublicKey: other.publicKey }, 'another recipient key');
  await refused({ role: 'viewer' }, 'another role');
  await refused({ role: 'owner' }, 'the owner’s role');
  await refused({ wrappedKey: alteredPart(received.wrappedKey, 0) }, 'another format version');
  await refused({ wrappedKey: alteredPart(received.wrappedKey, 1) }, 'another one-time public key');
  await refused({ wrappedKey: alteredPart(received.wrappedKey, 2) }, 'another IV');
  await refused({ wrappedKey: alteredPart(received.wrappedKey, 3) }, 'another wrapped key');
  await refused({ signature: alteredPart(received.signature, 1) }, 'another signature');
  await refused({ signature: 'v1.short' }, 'a malformed signature');
  await refused({ signature: undefined }, 'no signature');
  await refused({ wrappedKey: 'v1.short' }, 'a malformed wrapped key');

  // Unchanged, it still verifies: each refusal above came from its one change.
  await verifyListGrant(received);
});

test('a grant is checked against the pinned owner and signing key, not ones the server names', async () => {
  const { owner, member, key, subject, received } = await sharedList();
  const intruder = await account();

  // A server that makes a grant of its own can sign it only with a key of its own.
  const forged = await makeListGrant({ ...subject, listKey: (await newListKey()).key, signingKey: intruder.signingKey });
  await assert.rejects(openListGrant({ ...received, ...forged, privateKey: member.privateKey }), ListGrantError);
  // It verifies only for a device that takes the server's word for who the owner is.
  await verifyListGrant({ ...received, ...forged, ownerSigningKey: intruder.signingPublicKey });

  // Pointing the list at another owner fails too, whichever key that owner signs with.
  const moved = { ...subject, ownerId: intruder.id };
  const movedGrant = await makeListGrant({ ...moved, listKey: key, signingKey: intruder.signingKey });
  await assert.rejects(verifyListGrant({ ...received, ...movedGrant }), ListGrantError);
  await assert.rejects(verifyListGrant({ ...received, ...movedGrant, ownerId: intruder.id }), ListGrantError);

  // The owner's exchange key is no signing key, and a signature is the owner's only under the pinned key.
  await assert.rejects(verifyListGrant({ ...received, ownerSigningKey: owner.publicKey }));
  await assert.rejects(verifyListGrant({ ...received, ownerSigningKey: 'v1.short' }));

  // A grant the owner made for someone else can't be handed to this member, even for the same list and epoch.
  const forOther = await makeListGrant({ ...subject, recipientId: intruder.id, recipientPublicKey: intruder.publicKey, listKey: key, signingKey: owner.signingKey });
  await assert.rejects(openListGrant({ ...received, ...forOther, privateKey: member.privateKey }), ListGrantError);
});

test('a grant from below the epoch floor is refused, and a newer one is accepted', async () => {
  const { owner, member, listId, subject, received } = await sharedList();
  assert.equal(received.epoch, 1);
  await verifyListGrant({ ...received, epochFloor: 1 });
  await assert.rejects(verifyListGrant({ ...received, epochFloor: 2 }), StaleListEpochError);
  await assert.rejects(openListGrant({ ...received, epochFloor: 2, privateKey: member.privateKey }), StaleListEpochError);

  // After a change of key, the member's device holds the new epoch as its floor.
  const next = await newListKey(2);
  const rotated = { ...subject, epoch: next.epoch };
  const grant = await makeListGrant({ ...rotated, listKey: next.key, signingKey: owner.signingKey });
  const opened = await openListGrant({ ...rotated, ...grant, ownerSigningKey: owner.signingPublicKey, epochFloor: 1, privateKey: member.privateKey });
  assert.equal(opened.epoch, 2);
  const version = { listId, revision: crypto.randomUUID(), generation: 2, epoch: 2 };
  const ciphertext = await encryptSharedList(next.key, version, { name: 'Groceries' });
  assert.deepEqual((await decryptSharedList(opened.key, { listId, revision: version.revision, epoch: 2, ciphertext }, 2)).list, { name: 'Groceries' });

  // The old grant relabelled as the new epoch is not what the owner signed.
  await assert.rejects(verifyListGrant({ ...received, epoch: 2, epochFloor: 2 }), ListGrantError);
  await assert.rejects(verifyListGrant({ ...received, epochFloor: 0 }));
});

test('a grant nobody signed is refused as that, even from below the epoch floor', async () => {
  const { member, key, subject, received } = await sharedList();
  const intruder = await account();
  const random = bytes => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');

  // A row the server made up, well-formed and at an epoch below the floor: no key of the owner's, old or new.
  const madeUp = { ...received, wrappedKey: `v1.${intruder.publicKey.slice(3)}.${random(12)}.${random(48)}`, signature: `v1.${random(64)}`, epochFloor: 2 };
  await assert.rejects(verifyListGrant(madeUp), ListGrantError);
  await assert.rejects(openListGrant({ ...madeUp, privateKey: member.privateKey }), ListGrantError);
  // The same for one signed with another key, and for the owner's own grant with any signed field changed.
  const forged = await makeListGrant({ ...subject, listKey: key, signingKey: intruder.signingKey });
  await assert.rejects(verifyListGrant({ ...received, ...forged, epochFloor: 2 }), ListGrantError);
  await assert.rejects(verifyListGrant({ ...received, role: 'viewer', epochFloor: 2 }), ListGrantError);
  await assert.rejects(verifyListGrant({ ...received, wrappedKey: alteredPart(received.wrappedKey, 3), epochFloor: 2 }), ListGrantError);

  // Only a grant the owner did sign is called old.
  await assert.rejects(verifyListGrant({ ...received, epochFloor: 2 }), StaleListEpochError);
});

test('shared list and category readers open gzipped payloads and reject zip bombs while writers stay uncompressed', async () => {
  const { key } = await newListKey();
  const listId = crypto.randomUUID();
  const categoryId = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const epoch = 1;
  const iv = crypto.getRandomValues(new Uint8Array(12));

  // Shared list writer stays uncompressed.
  const bigList = { name: 'Shared', tasks: Array.from({ length: 40 }, (_, i) => ({ id: `s-${i}`, title: `Item ${i}`, details: 'repeat '.repeat(10) })) };
  const listCt = await encryptSharedList(key, { listId, revision, generation: 2, epoch }, bigList);
  const [, lGen, lIv, lPayload] = listCt.split('.');
  const lAad = new TextEncoder().encode(`noticas.shared-list.v1:${listId}:${revision}:${lGen}:${epoch}`);
  const lPlain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(lIv, 'base64url'), additionalData: lAad }, key, Buffer.from(lPayload, 'base64url')));
  assert.ok(lPlain[0] === 0x1f && lPlain[1] === 0x8b, 'Phase B shared list writer should gzip-compress large lists');

  // Shared list reader opens gzipped & rejects bomb.
  const listGz = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: lAad }, key, gzipSync(JSON.stringify(bigList)));
  const listGzCt = `v2.2.${Buffer.from(iv).toString('base64url')}.${Buffer.from(listGz).toString('base64url')}`;
  assert.deepEqual((await decryptSharedList(key, { listId, revision, epoch, ciphertext: listGzCt }, 1)).list, bigList);
  const listBomb = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: lAad }, key, gzipSync(Buffer.alloc(MAX_SHARED_LIST_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024, 0x61)));
  await assert.rejects(
    decryptSharedList(key, { listId, revision, epoch, ciphertext: `v2.2.${Buffer.from(iv).toString('base64url')}.${Buffer.from(listBomb).toString('base64url')}` }, 1),
    WorkspaceLimitError,
  );

  // Shared category writer stays uncompressed.
  const bigCat = { name: 'Shared Cat', lists: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`l-${i}`, { key: 'k'.repeat(43) }])) };
  const catCt = await encryptSharedCategory(key, { categoryId, revision, generation: 2, epoch }, bigCat);
  const [, cGen, cIv, cPayload] = catCt.split('.');
  const cAad = new TextEncoder().encode(`noticas.shared-category.v1:${categoryId}:${revision}:${cGen}:${epoch}`);
  const cPlain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(cIv, 'base64url'), additionalData: cAad }, key, Buffer.from(cPayload, 'base64url')));
  assert.ok(cPlain[0] === 0x1f && cPlain[1] === 0x8b, 'Phase B shared category writer should gzip-compress large categories');

  // Shared category reader opens gzipped & rejects bomb.
  const catGz = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: cAad }, key, gzipSync(JSON.stringify(bigCat)));
  const catGzCt = `v2.2.${Buffer.from(iv).toString('base64url')}.${Buffer.from(catGz).toString('base64url')}`;
  assert.deepEqual((await decryptSharedCategory(key, { categoryId, revision, epoch, ciphertext: catGzCt }, 1)).content, bigCat);
  const catBomb = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: cAad }, key, gzipSync(Buffer.alloc(MAX_SHARED_CATEGORY_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024, 0x61)));
  await assert.rejects(
    decryptSharedCategory(key, { categoryId, revision, epoch, ciphertext: `v2.2.${Buffer.from(iv).toString('base64url')}.${Buffer.from(catBomb).toString('base64url')}` }, 1),
    InvalidSharedListError,
  );
});
