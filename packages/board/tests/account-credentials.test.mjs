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

const exchangeFields = ['noticas_private_key', 'noticas_public_key'];
const signingFields = ['noticas_signing_private_key', 'noticas_signing_public_key'];
const sealed = /^v1\.[\w-]{16}\.[\w-]+$/;

// The server as the app's client reaches it: it keeps an offered pair only where the account has none, as the
// noticas_save_account_key_pairs function does, and answers with the pairs the account holds.
function fakeServer(account) {
  const server = {
    account,
    saves: [],
    async rpc(name, args) {
      assert.equal(name, 'noticas_save_account_key_pairs');
      const data = { ...server.account.user_metadata };
      const added = [];
      for (const [publicField, privateField, offered] of [
        ['noticas_public_key', 'noticas_private_key', [args.p_public_key, args.p_private_key]],
        ['noticas_signing_public_key', 'noticas_signing_private_key', [args.p_signing_public_key, args.p_signing_private_key]],
      ]) {
        if (/^v1\.[\w-]{87}$/.test(data[publicField] ?? '') && sealed.test(data[privateField] ?? '')) continue;
        [data[publicField], data[privateField]] = offered;
        added.push(privateField, publicField);
      }
      server.saves.push(added.sort());
      server.account = { ...server.account, user_metadata: data };
      return { data: Object.fromEntries([...exchangeFields, ...signingFields].map(field => [field, data[field]])), error: null };
    },
  };
  return server;
}

async function signsAndVerifies(keys) {
  const message = new TextEncoder().encode('a grant');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.signingKey, message);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importSigningPublicKey(keys.signingPublicKey), signature, message);
}

test('a new account already has both key pairs, and an older account gains the signing pair it lacks', async () => {
  const email = 'owner@noticas.test';
  const { credentials, wrappingKey } = await newAccountCredentials(email, 'first password, long enough');
  const fresh = user(email, credentials.data);
  const key = await unlockPasswordKey(fresh, wrappingKey);
  assert.ok(accountSigningPublicKey(fresh), 'sign-up makes both exchange and signing pairs');
  const freshServer = fakeServer(fresh);
  const freshKeys = await ensureAccountKeyPairs(freshServer, fresh, key);
  assert.deepEqual(freshServer.saves, [], 'no RPC needed when sign-up already made both pairs');
  assert.equal(await signsAndVerifies(freshKeys), true);

  // An older account that only has the exchange pair gains a signing pair without touching the exchange pair.
  const { noticas_signing_public_key: _sp, noticas_signing_private_key: _sk, ...exchangeOnly } = credentials.data;
  const account = user(email, exchangeOnly);
  assert.equal(accountSigningPublicKey(account), null);
  const server = fakeServer(account);

  const keys = await ensureAccountKeyPairs(server, account, key);
  assert.deepEqual(server.saves, [signingFields]);
  assert.equal(keys.publicKey, credentials.data.noticas_public_key, 'the pair others may have pinned is untouched');
  assert.equal(server.account.user_metadata.noticas_private_key, credentials.data.noticas_private_key);
  assert.equal(keys.signingPublicKey, accountSigningPublicKey(server.account));
  assert.match(keys.signingPublicKey, /^v1\.[\w-]{87}$/);
  assert.notEqual(keys.signingPublicKey, keys.publicKey);
  assert.deepEqual(keys.user, server.account);
  assert.equal(keys.privateKey.extractable, false);
  assert.equal(keys.signingKey.extractable, false);
  assert.equal(await signsAndVerifies(keys), true);
  assert.equal((await unlockAccountSigningKey(server.account, key)).type, 'private');
  await assert.rejects(unlockAccountSigningKey(server.account, await newWorkspaceKey()), 'another workspace key does not open it');

  // With both pairs in place the account is opened as it is, without a request.
  server.saves.length = 0;
  const again = await ensureAccountKeyPairs(server, server.account, key);
  assert.deepEqual(server.saves, []);
  assert.deepEqual([again.publicKey, again.signingPublicKey], [keys.publicKey, keys.signingPublicKey]);
});

test('an account from before key pairs gains both, and a device with an old copy of the account gains nothing new', async () => {
  const email = 'owner@noticas.test', key = await newWorkspaceKey();
  const earlier = user(email, (await changeAccountCredentials(email, 'first password, long enough', key)).data);
  const server = fakeServer(earlier);
  const keys = await ensureAccountKeyPairs(server, earlier, key);
  assert.deepEqual(server.saves, [[...exchangeFields, ...signingFields].sort()]);
  assert.equal(await signsAndVerifies(keys), true);
  assert.equal((await unlockAccountPrivateKey(server.account, key)).type, 'private');

  // A device whose saved session predates the pairs offers new ones, and is given the ones already there.
  const fromOldSession = await ensureAccountKeyPairs(server, earlier, key);
  assert.deepEqual(server.saves.at(-1), []);
  assert.deepEqual([fromOldSession.publicKey, fromOldSession.signingPublicKey], [keys.publicKey, keys.signingPublicKey]);
  assert.deepEqual(fromOldSession.user.user_metadata, server.account.user_metadata);

  // Half a pair is no pair: a public key whose private key is missing is replaced with one the account can use.
  const half = user(email, { ...earlier.user_metadata, noticas_signing_public_key: keys.signingPublicKey });
  const mended = await ensureAccountKeyPairs(fakeServer(half), half, key);
  assert.notEqual(mended.signingPublicKey, keys.signingPublicKey);
  assert.equal(await signsAndVerifies(mended), true);
});

test('two devices adding a signing pair end up using the same one, in whichever order their saves and answers land', async () => {
  const email = 'owner@noticas.test';
  const { credentials, wrappingKey } = await newAccountCredentials(email, 'first password, long enough');
  const { noticas_signing_public_key: _sp, noticas_signing_private_key: _sk, ...exchangeOnly } = credentials.data;
  const account = user(email, exchangeOnly);
  const key = await unlockPasswordKey(account, wrappingKey);

  // Both devices see an account without a signing pair. The first saves and has its answer, and is already using
  // its pair, before the second saves: the second's pair must not take the first one's place.
  const server = fakeServer(account);
  const first = await ensureAccountKeyPairs(server, account, key);
  const second = await ensureAccountKeyPairs(server, account, key);
  assert.deepEqual(server.saves, [signingFields, []]);
  assert.equal(second.signingPublicKey, first.signingPublicKey);
  assert.equal(first.signingPublicKey, accountSigningPublicKey(server.account));
  assert.equal(await signsAndVerifies(first), true);
  assert.equal(await signsAndVerifies(second), true);

  // Both saves reach the server before either device has its answer.
  const together = fakeServer(account);
  let saves = 0, release;
  const bothSaved = new Promise(resolve => { release = resolve; });
  const device = {
    rpc: async (name, args) => {
      const answer = await together.rpc(name, args);
      if (++saves === 2) release();
      await bothSaved;
      return answer;
    },
  };
  const [one, other] = await Promise.all([ensureAccountKeyPairs(device, account, key), ensureAccountKeyPairs(device, account, key)]);
  assert.equal(saves, 2);
  assert.equal(one.signingPublicKey, other.signingPublicKey);
  assert.equal(one.signingPublicKey, accountSigningPublicKey(together.account));
});

test('a key pair that could not be saved is reported, not used', async () => {
  const email = 'owner@noticas.test', key = await newWorkspaceKey();
  const earlier = user(email, (await changeAccountCredentials(email, 'first password, long enough', key)).data);

  const offline = { rpc: async () => ({ data: null, error: new Error('Network request failed') }) };
  await assert.rejects(ensureAccountKeyPairs(offline, earlier, key), /Network request failed/);
  const empty = { rpc: async () => ({ data: null, error: null }) };
  await assert.rejects(ensureAccountKeyPairs(empty, earlier, key), /could not be saved/);
  const partial = { rpc: async (_name, args) => ({ data: { noticas_public_key: args.p_public_key, noticas_private_key: args.p_private_key }, error: null }) };
  await assert.rejects(ensureAccountKeyPairs(partial, earlier, key), /could not be saved/);

  // A pair saved under another workspace key is never opened as this account's.
  const foreign = await newAccountCredentials(email, 'second password, long enough');
  const mixed = user(email, { ...foreign.credentials.data, noticas_signing_public_key: foreign.credentials.data.noticas_public_key, noticas_signing_private_key: foreign.credentials.data.noticas_private_key });
  await assert.rejects(ensureAccountKeyPairs(fakeServer(mixed), mixed, key));
});
