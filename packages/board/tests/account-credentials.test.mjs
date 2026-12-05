import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveAccountKeys, importAccountPublicKey, importSigningPublicKey, newWorkspaceKey } from '../src/core.js';
import {
  accountPublicKey, accountSigningPublicKey, changeAccountCredentials, ensureAccountKeyPairs, newAccountCredentials, unlockAccountPrivateKey,
  unlockAccountSigningKey, emailChangeRequest, emailChangeUnfinished, passwordKeyEmail, unlockPasswordKey,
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

// Auth as the app's client reaches it: the account's data is merged field by field, and a read returns the account
// as it is stored at that moment.
function fakeAuth(account) {
  const auth = {
    account,
    calls: [],
    async getUser() {
      auth.calls.push('read');
      return { data: { user: structuredClone(auth.account) }, error: null };
    },
    async updateUser({ data }) {
      auth.calls.push(Object.keys(data).sort());
      auth.account = { ...auth.account, user_metadata: { ...auth.account.user_metadata, ...data } };
      return { data: { user: structuredClone(auth.account) }, error: null };
    },
  };
  return auth;
}
const exchangeFields = ['noticas_private_key', 'noticas_public_key'];
const signingFields = ['noticas_signing_private_key', 'noticas_signing_public_key'];

async function signsAndVerifies(keys) {
  const message = new TextEncoder().encode('a grant');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.signingKey, message);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importSigningPublicKey(keys.signingPublicKey), signature, message);
}

test('an unlocked account gains the signing pair it lacks and keeps the pair it has', async () => {
  const email = 'owner@noticas.test';
  const { credentials, wrappingKey } = await newAccountCredentials(email, 'first password, long enough');
  const account = user(email, credentials.data);
  const key = await unlockPasswordKey(account, wrappingKey);
  assert.equal(accountSigningPublicKey(account), null, 'sign-up makes the exchange pair only');
  const auth = fakeAuth(account);

  const keys = await ensureAccountKeyPairs(auth, account, key);
  assert.deepEqual(auth.calls, ['read', signingFields, 'read']);
  assert.equal(keys.publicKey, credentials.data.noticas_public_key, 'the pair others may have pinned is untouched');
  assert.equal(auth.account.user_metadata.noticas_private_key, credentials.data.noticas_private_key);
  assert.equal(keys.signingPublicKey, accountSigningPublicKey(auth.account));
  assert.match(keys.signingPublicKey, /^v1\.[\w-]{87}$/);
  assert.notEqual(keys.signingPublicKey, keys.publicKey);
  assert.deepEqual(keys.user, auth.account);
  assert.equal(keys.privateKey.extractable, false);
  assert.equal(keys.signingKey.extractable, false);
  assert.equal(await signsAndVerifies(keys), true);
  assert.equal((await unlockAccountSigningKey(auth.account, key)).type, 'private');
  await assert.rejects(unlockAccountSigningKey(auth.account, await newWorkspaceKey()), 'another workspace key does not open it');

  // With both pairs in place the account is opened as it is, without a request.
  auth.calls.length = 0;
  const again = await ensureAccountKeyPairs(auth, auth.account, key);
  assert.deepEqual(auth.calls, []);
  assert.deepEqual([again.publicKey, again.signingPublicKey], [keys.publicKey, keys.signingPublicKey]);
});

test('an account from before key pairs gains both, and a half-read account gains nothing it already has', async () => {
  const email = 'owner@noticas.test', key = await newWorkspaceKey();
  const earlier = user(email, (await changeAccountCredentials(email, 'first password, long enough', key)).data);
  const auth = fakeAuth(earlier);
  const keys = await ensureAccountKeyPairs(auth, earlier, key);
  assert.deepEqual(auth.calls, ['read', [...exchangeFields, ...signingFields].sort(), 'read']);
  assert.equal(await signsAndVerifies(keys), true);
  assert.equal((await unlockAccountPrivateKey(auth.account, key)).type, 'private');

  // A device whose saved session predates the pairs asks before adding, and finds them there.
  auth.calls.length = 0;
  const fromOldSession = await ensureAccountKeyPairs(auth, earlier, key);
  assert.deepEqual(auth.calls, ['read']);
  assert.deepEqual([fromOldSession.publicKey, fromOldSession.signingPublicKey], [keys.publicKey, keys.signingPublicKey]);
});

test('two devices adding a signing pair at the same moment end up using the one the account kept', async () => {
  const email = 'owner@noticas.test';
  const { credentials, wrappingKey } = await newAccountCredentials(email, 'first password, long enough');
  const account = user(email, credentials.data);
  const key = await unlockPasswordKey(account, wrappingKey);
  const auth = fakeAuth(account);

  // Both devices read the account before either has saved a pair, so both save one. Each then waits for the
  // other's save before reading the account back.
  let saves = 0, release;
  const bothSaved = new Promise(resolve => { release = resolve; });
  const device = {
    getUser: async () => {
      if (saves) await bothSaved;
      return auth.getUser();
    },
    updateUser: async changes => {
      const result = await auth.updateUser(changes);
      if (++saves === 2) release();
      return result;
    },
  };
  const [first, second] = await Promise.all([ensureAccountKeyPairs(device, account, key), ensureAccountKeyPairs(device, account, key)]);
  assert.equal(saves, 2);
  assert.equal(first.signingPublicKey, second.signingPublicKey);
  assert.equal(first.signingPublicKey, accountSigningPublicKey(auth.account));
  assert.equal(await signsAndVerifies(first), true);
  assert.equal(await signsAndVerifies(second), true);
});

test('a key pair that could not be saved or read back is reported, not used', async () => {
  const email = 'owner@noticas.test', key = await newWorkspaceKey();
  const earlier = user(email, (await changeAccountCredentials(email, 'first password, long enough', key)).data);

  const offline = fakeAuth(earlier);
  offline.getUser = async () => ({ data: { user: null }, error: new Error('Network request failed') });
  await assert.rejects(ensureAccountKeyPairs(offline, earlier, key), /Network request failed/);
  assert.deepEqual(offline.calls, []);

  const refused = fakeAuth(earlier);
  refused.updateUser = async () => ({ data: { user: null }, error: new Error('Update refused') });
  await assert.rejects(ensureAccountKeyPairs(refused, earlier, key), /Update refused/);

  const dropped = fakeAuth(earlier);
  dropped.updateUser = async () => ({ data: { user: null }, error: null });
  await assert.rejects(ensureAccountKeyPairs(dropped, earlier, key), /could not be saved/);

  // A pair saved under another workspace key is never opened as this account's.
  const foreign = await newAccountCredentials(email, 'second password, long enough');
  await assert.rejects(ensureAccountKeyPairs(fakeAuth(earlier), user(email, { ...foreign.credentials.data, noticas_signing_public_key: foreign.credentials.data.noticas_public_key, noticas_signing_private_key: foreign.credentials.data.noticas_private_key }), key));
});
