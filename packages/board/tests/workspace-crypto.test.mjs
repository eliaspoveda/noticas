import assert from 'node:assert/strict';
import test from 'node:test';
import { exampleWorkspace } from './fixtures.mjs';
import {
  initialState, newWorkspaceKey, encryptWorkspace, decryptWorkspaceSnapshot,
  deriveAccountKeys, importRecoveryCode, newRecoveryCode, openWorkspaceKey, sealWorkspaceKey,
  prepareDeviceKey, unwrapDeviceKey,
} from '../src/core.js';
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
  const workspace = initialState();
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
  const ciphertext = await encryptWorkspace(key, owner, revision, initialState());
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
