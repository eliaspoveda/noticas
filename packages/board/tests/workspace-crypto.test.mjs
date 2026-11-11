import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initialState, newRecoveryKey, importRecoveryKey, encryptWorkspace, decryptWorkspace,
  deriveAccountKeys, importRecoveryCode, newRecoveryCode, openWorkspaceKey, sealWorkspaceKey,
  openPairingKey, prepareDeviceKey, sealPairingKey, unwrapDeviceKey,
} from '../src/core.js';
import { changeAccountCredentials, createAccountCredentials, unlockPasswordKey } from '../src/account-keys.js';
import { newPairingRequest } from '../src/pairing.js';

test('a recovery key unlocks a full workspace on a new device', async () => {
  const recovery = newRecoveryKey();
  const firstDevice = await importRecoveryKey(recovery);
  const secondDevice = await importRecoveryKey(recovery);
  assert.equal(firstDevice.extractable, false);
  const workspace = initialState();
  workspace.categories[0].lists[0].tasks[0].details = 'Sample notes: café ☕';
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(firstDevice, owner, revision, workspace);
  assert.ok(!ciphertext.includes('Sample notes'));
  assert.notEqual(await encryptWorkspace(firstDevice, owner, revision, workspace), ciphertext);
  assert.deepEqual(await decryptWorkspace(secondDevice, owner, { revision, ciphertext }), workspace);
});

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

test('encrypted workspaces reject another key, account, revision, or modified payload', async () => {
  const key = await importRecoveryKey(newRecoveryKey());
  const wrongKey = await importRecoveryKey(newRecoveryKey());
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(key, owner, revision, initialState());
  const row = { revision, ciphertext };
  await assert.rejects(decryptWorkspace(wrongKey, owner, row));
  await assert.rejects(decryptWorkspace(key, crypto.randomUUID(), row));
  await assert.rejects(decryptWorkspace(key, owner, { ...row, revision: crypto.randomUUID() }));
  const [version, iv, payload] = ciphertext.split('.');
  const modified = (payload.startsWith('A') ? 'B' : 'A') + payload.slice(1);
  await assert.rejects(decryptWorkspace(key, owner, { revision, ciphertext: [version, iv, modified].join('.') }));
});

test('a pairing response unlocks the workspace only for its request, secret, and account', async () => {
  const key = await importRecoveryKey(newRecoveryKey(), true);
  const firstDevice = await prepareDeviceKey(key);
  assert.equal(firstDevice.localKey.extractable, false);
  assert.equal(firstDevice.pairing.wrappingKey.extractable, false);
  const owner = crypto.randomUUID();
  const request = newPairingRequest();
  const envelope = await sealPairingKey(await unwrapDeviceKey(firstDevice.pairing), owner, request);
  await assert.rejects(openPairingKey(envelope, owner, { ...request, id: crypto.randomUUID() }));
  await assert.rejects(openPairingKey(envelope, owner, { ...request, secret: newPairingRequest().secret }));
  await assert.rejects(openPairingKey(envelope, crypto.randomUUID(), request));
  const secondDevice = await prepareDeviceKey(await openPairingKey(envelope, owner, request));
  const revision = crypto.randomUUID();
  const workspace = initialState();
  const ciphertext = await encryptWorkspace(firstDevice.localKey, owner, revision, workspace);
  assert.deepEqual(await decryptWorkspace(secondDevice.localKey, owner, { revision, ciphertext }), workspace);
});
