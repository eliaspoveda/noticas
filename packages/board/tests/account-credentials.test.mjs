import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveAccountKeys, importAccountPublicKey, newWorkspaceKey } from '../src/core.js';
import {
  accountPublicKey, changeAccountCredentials, newAccountCredentials, unlockAccountPrivateKey, emailChangeRequest, emailChangeUnfinished, passwordKeyEmail, unlockPasswordKey,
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

test('a new account has a key pair that its workspace key opens and a password change leaves alone', async () => {
  const email = 'owner@noticas.test', password = 'first password, long enough';
  const { credentials, wrappingKey } = await newAccountCredentials(email, password);
  const account = user(email, credentials.data);
  const publicKey = accountPublicKey(account);
  assert.match(publicKey, /^v1\.[\w-]{87}$/);
  assert.match(credentials.data.noticas_private_key, /^v1\.[\w-]{16}\.[\w-]+$/);

  // Someone else agrees on a secret with the public key alone; the account reaches the same one with its private key.
  const workspaceKey = await unlockPasswordKey(account, wrappingKey);
  const privateKey = await unlockAccountPrivateKey(account, workspaceKey);
  assert.equal(privateKey.extractable, false);
  const other = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const shared = (ours, theirs) => crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, ours, 256).then(bits => Buffer.from(bits).toString('hex'));
  assert.equal(await shared(privateKey, other.publicKey), await shared(other.privateKey, await importAccountPublicKey(publicKey)));

  await assert.rejects(unlockAccountPrivateKey(account, await newWorkspaceKey()), 'another workspace key does not open it');
  const another = await newAccountCredentials('second@noticas.test', password);
  assert.notEqual(accountPublicKey(user('second@noticas.test', another.credentials.data)), publicKey);
  await assert.rejects(unlockAccountPrivateKey(user(email, { ...credentials.data, noticas_public_key: another.credentials.data.noticas_public_key }), workspaceKey),
    'the private key is bound to its public key');

  // Auth merges changed fields into the account's data, so the pair stays when the password changes.
  const changed = await changeAccountCredentials(email, 'second password, long enough', workspaceKey);
  assert.deepEqual(Object.keys(changed.data).sort(), ['noticas_password_email', 'noticas_password_key']);
  assert.equal(accountPublicKey(user(email, {})), null);
  assert.equal(accountPublicKey(user(email, { noticas_public_key: 'v1.short' })), null);
});

test('a password change gives an account from before key pairs one, and keeps the pair of an account that has one', async () => {
  const email = 'owner@noticas.test', key = await newWorkspaceKey();
  const earlier = user(email, (await changeAccountCredentials(email, 'first password, long enough', key)).data);
  assert.equal(accountPublicKey(earlier), null);

  const changed = await changeAccountCredentials(email, 'second password, long enough', key, earlier);
  const account = user(email, { ...earlier.user_metadata, ...changed.data });
  assert.ok(accountPublicKey(account));
  assert.equal((await unlockAccountPrivateKey(account, key)).type, 'private');

  const again = await changeAccountCredentials(email, 'third password, long enough', key, account);
  assert.deepEqual(Object.keys(again.data).sort(), ['noticas_password_email', 'noticas_password_key']);
});
