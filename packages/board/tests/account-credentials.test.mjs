import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveAccountKeys, newWorkspaceKey } from '../src/core.js';
import {
  changeAccountCredentials, emailChangeRequest, emailChangeUnfinished, passwordKeyEmail, unlockPasswordKey,
} from '../src/account-keys.js';

const exported = key => crypto.subtle.exportKey('raw', key).then(bytes => Buffer.from(bytes).toString('hex'));
const user = (email, data) => ({ email, user_metadata: { email_verified: true, ...data } });

test('a new password keeps the same workspace key and the old password no longer opens it', async () => {
  const key = await newWorkspaceKey();
  const before = await changeAccountCredentials('owner@noticas.test', 'first password, long enough', key);
  const after = await changeAccountCredentials('owner@noticas.test', 'second password, long enough', key);
  assert.notEqual(after.password, before.password);
  const account = user('owner@noticas.test', after.data);

  const { wrappingKey } = await deriveAccountKeys('owner@noticas.test', 'second password, long enough');
  assert.equal(await exported(await unlockPasswordKey(account, wrappingKey)), await exported(key));
  const { wrappingKey: old } = await deriveAccountKeys('owner@noticas.test', 'first password, long enough');
  await assert.rejects(unlockPasswordKey(account, old));
  assert.equal(emailChangeUnfinished(account), false);
});

test('an email change derives new sign-in details and records the address they belong to', async () => {
  const key = await newWorkspaceKey();
  const password = 'the same password, long enough';
  const current = await changeAccountCredentials('Owner@Noticas.test ', password, key);
  const next = await changeAccountCredentials('new@noticas.test', password, key);
  assert.notEqual(next.password, current.password, 'the credential is salted with the email');
  assert.equal(next.data.noticas_password_email, 'new@noticas.test');
  assert.equal(current.data.noticas_password_email, 'owner@noticas.test');

  const { wrappingKey } = await deriveAccountKeys('new@noticas.test', password);
  assert.equal(await exported(await unlockPasswordKey(user('new@noticas.test', next.data), wrappingKey)), await exported(key));
});

test('an email change confirmed without saving its credentials is detected and can still be opened', async () => {
  const key = await newWorkspaceKey();
  const password = 'the same password, long enough';
  const { data } = await changeAccountCredentials('owner@noticas.test', password, key);
  const request = emailChangeRequest(user('owner@noticas.test', data), 'New@Noticas.test');
  assert.deepEqual(request, { email: 'new@noticas.test', data: { noticas_password_email: 'owner@noticas.test' } });

  // Auth applied the new email but the new envelope was never saved.
  const interrupted = user('new@noticas.test', { ...data, ...request.data });
  assert.equal(emailChangeUnfinished(interrupted), true);
  assert.equal(passwordKeyEmail(interrupted), 'owner@noticas.test');
  const { wrappingKey } = await deriveAccountKeys(passwordKeyEmail(interrupted), password);
  assert.equal(await exported(await unlockPasswordKey(interrupted, wrappingKey, passwordKeyEmail(interrupted))), await exported(key));
  await assert.rejects(unlockPasswordKey(interrupted, wrappingKey));
});

test('accounts created before the address was recorded are not treated as unfinished', () => {
  assert.equal(emailChangeUnfinished(user('owner@noticas.test', { noticas_password_key: 'v1.envelope' })), false);
  assert.equal(passwordKeyEmail(user('Owner@noticas.test', {})), 'owner@noticas.test');
  assert.equal(emailChangeUnfinished(user('owner@noticas.test', {})), false, 'no envelope means nothing to finish');
});
