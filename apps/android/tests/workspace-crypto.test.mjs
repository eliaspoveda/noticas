import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState } from '../web/src/model.js';
import {
  newRecoveryKey, importRecoveryKey, encryptWorkspace, decryptWorkspace,
  openPairingKey, prepareDeviceKey, sealPairingKey, unwrapDeviceKey,
} from '../web/src/workspace-crypto.js';
import { newPairingRequest } from '../web/src/pairing.js';

test('a recovery key unlocks a full workspace on a new device', async () => {
  const recovery = newRecoveryKey();
  const firstDevice = await importRecoveryKey(recovery);
  const secondDevice = await importRecoveryKey(recovery);
  assert.equal(firstDevice.extractable, false);
  const workspace = initialState();
  workspace.categories[0].columns[0].tasks[0].body = 'Sample notes: café ☕';
  const owner = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const ciphertext = await encryptWorkspace(firstDevice, owner, revision, workspace);
  assert.ok(!ciphertext.includes('Sample notes'));
  assert.notEqual(await encryptWorkspace(firstDevice, owner, revision, workspace), ciphertext);
  assert.deepEqual(await decryptWorkspace(secondDevice, owner, { revision, ciphertext }), workspace);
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
