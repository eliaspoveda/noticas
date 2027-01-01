import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { exampleWorkspace, sampleBoard } from './fixtures.mjs';
import {
  newWorkspaceKey, encryptWorkspace, decryptWorkspaceSnapshot,
  deriveAccountKeys, importRecoveryCode, newRecoveryCode, openWorkspaceKey, sealWorkspaceKey,
  prepareDeviceKey, unwrapDeviceKey, WorkspaceLimitError, fromBase64url,
  newListKey, encryptSharedList, decryptSharedList, encryptSharedCategory, decryptSharedCategory,
} from '../src/core.js';
import { encodeWorkspaceData, MAX_WORKSPACE_BYTES, serializeBackup } from '../../core/src/workspace-backup.js';
import { GZIP_DECOMPRESS_HEADROOM } from '../../core/src/workspace-crypto.js';
import { changeAccountCredentials, createAccountCredentials, newAccountCredentials, unlockPasswordKey } from '../src/account-keys.js';

const decryptWorkspace = async (key, owner, row) => (await decryptWorkspaceSnapshot(key, owner, row)).workspace;

test('one password signs in and unlocks a workspace without exposing its key in the sign-in credential', async () => {
  const email = 'test@noticas.invalid';
  const password = 'fictional account password';
  const signup = await createAccountCredentials(email, password);
  const login = await deriveAccountKeys(` ${email.toUpperCase()} `, password);
  assert.equal(login.credential, signup.password);
  assert.notEqual(login.credential, password);
  assert.equal(login.wrappingKey.extractable, false);

  const user = { email, user_metadata: signup.data };
  const workspaceKey = await unlockPasswordKey(user, login.wrappingKey);
  const credentialBytes = Uint8Array.from(atob(login.credential.slice(3).replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  const interceptedKey = await crypto.subtle.importKey('raw', credentialBytes, 'AES-GCM', false, ['unwrapKey']);
  await assert.rejects(unlockPasswordKey(user, interceptedKey));
  await assert.rejects(unlockPasswordKey({ ...user, email: 'another@noticas.invalid' }, login.wrappingKey));

  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const workspace = sampleBoard();
  const ciphertext = await encryptWorkspace(workspaceKey, owner, revision, workspace);
  const recoveryContext = `noticas.recovery.v1:${owner}`;
  const recoveryCode = await importRecoveryCode(newRecoveryCode());
  const recoveryEnvelope = await sealWorkspaceKey(workspaceKey, recoveryCode, recoveryContext);
  await assert.rejects(openWorkspaceKey(recoveryEnvelope, recoveryCode, `noticas.recovery.v1:${crypto.randomUUID()}`));
  const recovered = await openWorkspaceKey(recoveryEnvelope, recoveryCode, recoveryContext);

  const newPassword = 'different fictional password';
  const reset = await changeAccountCredentials(email, newPassword, recovered);
  const newLogin = await deriveAccountKeys(email, newPassword);
  assert.equal(newLogin.credential, reset.password);
  const updatedUser = { ...user, user_metadata: reset.data };
  await assert.rejects(unlockPasswordKey(updatedUser, login.wrappingKey));
  const unlocked = await unlockPasswordKey(updatedUser, newLogin.wrappingKey);
  assert.deepEqual(await decryptWorkspace(unlocked, owner, { revision, ciphertext }), workspace);
});

test('a new account opens with the key kept from sign-up, which is never sent to auth', async () => {
  const email = 'new@noticas.invalid';
  const password = 'fictional sign-up password';
  const { credentials, wrappingKey } = await newAccountCredentials(email, password);
  assert.deepEqual(Object.keys(credentials).sort(), ['data', 'password']);
  assert.ok(!JSON.stringify(credentials).includes('wrappingKey'));
  assert.equal(wrappingKey.extractable, false);
  assert.equal((await deriveAccountKeys(email, password)).credential, credentials.password);

  // The key opens what auth stores for this sign-up, but not an envelope from an earlier one.
  await unlockPasswordKey({ email, user_metadata: credentials.data }, wrappingKey);
  const earlier = await createAccountCredentials(email, 'an earlier fictional password');
  await assert.rejects(unlockPasswordKey({ email, user_metadata: earlier.data }, wrappingKey));
});

test('encrypted workspaces reject another key, account, revision, or modified payload', async () => {
  const key = await newWorkspaceKey();
  const wrongKey = await newWorkspaceKey();
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(key, owner, revision, sampleBoard());
  const row = { revision, ciphertext };
  await assert.rejects(decryptWorkspace(wrongKey, owner, row));
  await assert.rejects(decryptWorkspace(key, crypto.randomUUID(), row));
  await assert.rejects(decryptWorkspace(key, owner, { ...row, revision: crypto.randomUUID() }));
  const parts = ciphertext.split('.');
  parts[3] = (parts[3].startsWith('A') ? 'B' : 'A') + parts[3].slice(1);
  await assert.rejects(decryptWorkspace(key, owner, { revision, ciphertext: parts.join('.') }));
});

test('a remembered device can sync and recover the workspace key', async () => {
  const key = await newWorkspaceKey();
  const { localKey, wrappedKey } = await prepareDeviceKey(key);
  assert.equal(localKey.extractable, false);
  assert.equal(wrappedKey.wrappingKey.extractable, false);
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const workspace = exampleWorkspace();
  workspace.categories[0].lists[0].tasks[0].details = 'Sample notes: café ☕';
  const ciphertext = await encryptWorkspace(localKey, owner, revision, workspace);
  assert.ok(!ciphertext.includes('Sample notes'));
  assert.notEqual(await encryptWorkspace(localKey, owner, revision, workspace), ciphertext);
  const trusted = await unwrapDeviceKey(wrappedKey);
  assert.equal(trusted.extractable, true);
  assert.deepEqual(await decryptWorkspace(trusted, owner, { revision, ciphertext }), workspace);
});

test('workspace reader opens gzipped snapshots and rejects zip bombs while writer stays uncompressed', async () => {
  const key = await newWorkspaceKey();
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const workspace = sampleBoard();
  workspace.categories[0].lists[0].tasks[0].details = 'Repeated workspace details. '.repeat(60);

  // Phase B writer gzip-compresses large workspaces.
  const writerCt = await encryptWorkspace(key, owner, revision, workspace, 2);
  const [, genStr, ivB64, payloadB64] = writerCt.split('.');
  const writerPlain = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(ivB64, 'base64url'), additionalData: new TextEncoder().encode(`noticas.v2:${owner}:${revision}:${genStr}`) },
    key,
    Buffer.from(payloadB64, 'base64url'),
  ));
  assert.ok(writerPlain[0] === 0x1f && writerPlain[1] === 0x8b, 'Phase B writer should gzip-compress large workspaces');

  // Reader opens gzipped workspace snapshot.
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`noticas.v2:${owner}:${revision}:3`);
  const gzBytes = gzipSync(encodeWorkspaceData(serializeBackup(workspace)));
  const gzEnc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, gzBytes);
  const gzCt = `v2.3.${Buffer.from(iv).toString('base64url')}.${Buffer.from(gzEnc).toString('base64url')}`;
  const opened = await decryptWorkspace(key, owner, { revision, ciphertext: gzCt });
  assert.deepEqual(opened, workspace);

  // Oversized gzip bomb is rejected as WorkspaceLimitError.
  const bombBytes = gzipSync(Buffer.alloc(MAX_WORKSPACE_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024, 0x61));
  const bombEnc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, bombBytes);
  const bombCt = `v2.3.${Buffer.from(iv).toString('base64url')}.${Buffer.from(bombEnc).toString('base64url')}`;
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, { revision, ciphertext: bombCt }), WorkspaceLimitError);
});

test('fromBase64url rejects whitespace and encrypted envelopes reject padded or non-base64url IVs and payloads', async () => {
  assert.throws(() => fromBase64url('AAAA AAAA'), SyntaxError);
  assert.throws(() => fromBase64url('AAAA\nAAAA'), SyntaxError);

  const key = await newWorkspaceKey();
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const workspace = sampleBoard();
  const wsCt = await encryptWorkspace(key, owner, revision, workspace, 1);
  const [, , wsIv, wsPayload] = wsCt.split('.');
  const paddedWsPayload = wsPayload.length % 4 === 0 ? `${wsPayload}==` : `${wsPayload}${'='.repeat(4 - (wsPayload.length % 4))}`;

  // Even a legitimately encrypted 11-byte IV encoded in 16 chars with `=` padding must be rejected.
  const iv11 = new Uint8Array(11);
  const iv11Padded = `${Buffer.from(iv11).toString('base64url')}=`;
  assert.equal(iv11Padded.length, 16);
  const ct11 = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv11, additionalData: new TextEncoder().encode(`noticas.v2:${owner}:${revision}:1`) },
    key,
    encodeWorkspaceData(serializeBackup(workspace)),
  ));
  const env11 = `v2.1.${iv11Padded}.${Buffer.from(ct11).toString('base64url')}`;
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, { revision, ciphertext: env11 }), /Unrecognized encrypted workspace/);
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, { revision, ciphertext: `v2.1.${wsIv}.${paddedWsPayload}` }), /Unrecognized encrypted workspace/);
  await assert.rejects(decryptWorkspaceSnapshot(key, owner, { revision, ciphertext: `v2.1.${wsIv.slice(0, 15)} .${wsPayload}` }), /Unrecognized encrypted workspace/);

  const { key: listKey } = await newListKey(1);
  const listId = crypto.randomUUID();
  const listCt = await encryptSharedList(listKey, { listId, revision, generation: 1, epoch: 1 }, { version: 1, name: 'L', tasks: [], trash: [] });
  const [, , lIv, lPayload] = listCt.split('.');
  const paddedLPayload = lPayload.length % 4 === 0 ? `${lPayload}==` : `${lPayload}${'='.repeat(4 - (lPayload.length % 4))}`;
  await assert.rejects(decryptSharedList(listKey, { listId, revision, epoch: 1, ciphertext: `v2.1.${iv11Padded}.${lPayload}` }), /Unrecognized encrypted shared list/);
  await assert.rejects(decryptSharedList(listKey, { listId, revision, epoch: 1, ciphertext: `v2.1.${lIv}.${paddedLPayload}` }), /Unrecognized encrypted shared list/);

  const catCt = await encryptSharedCategory(listKey, { categoryId: listId, revision, generation: 1, epoch: 1 }, { version: 1, name: 'C', icon: null, at: { name: 1, icon: 1 }, lists: [], deleted: [] });
  const [, , cIv, cPayload] = catCt.split('.');
  const paddedCPayload = cPayload.length % 4 === 0 ? `${cPayload}==` : `${cPayload}${'='.repeat(4 - (cPayload.length % 4))}`;
  await assert.rejects(decryptSharedCategory(listKey, { categoryId: listId, revision, epoch: 1, ciphertext: `v2.1.${iv11Padded}.${cPayload}` }), /Unrecognized encrypted shared category/);
  await assert.rejects(decryptSharedCategory(listKey, { categoryId: listId, revision, epoch: 1, ciphertext: `v2.1.${cIv}.${paddedCPayload}` }), /Unrecognized encrypted shared category/);
});
