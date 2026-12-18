import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountPublicKey, accountSigningPublicKey, claimAccountCredentials, hasPasswordKey, holdsCredentials, newAccountCredentials,
  unlockAccountSigningKey, unlockPasswordKey,
} from '../src/account-keys.js';
import { newSigningKeyPair, newWorkspaceKey } from '../src/core.js';
import { claimAccount } from '../src/sign-up-claim.js';

const email = 'owner@example.com';
const theirs = 'the password of whoever came first';
const mine = 'the password of the address owner';

// Auth as the app meets it after a code: the account, the merge of saved details, and the rules that matter here.
// `clearing` is the server once it removes what an earlier sign-up left; `dataFirst` saves the details before the
// password, which loses them on such a server.
function authServer(user, { clearing = false, dataFirst = false, failing = null } = {}) {
  const account = { id: 'u1', email, password: user.password ?? null, user_metadata: { ...user.data } };
  const calls = [];
  const noticas = key => key.startsWith('noticas_');
  const strip = () => {
    if (clearing && !account.password) {
      account.user_metadata = Object.fromEntries(Object.entries(account.user_metadata).filter(([key]) => !noticas(key)));
    }
  };
  const merge = data => {
    for (const [key, value] of Object.entries(data ?? {})) {
      if (value === null) delete account.user_metadata[key];
      else account.user_metadata[key] = value;
    }
    strip();
  };
  if (clearing) { account.password = null; strip(); }
  const shown = () => ({ id: account.id, email, user_metadata: structuredClone(account.user_metadata) });
  return {
    account, calls,
    async getUser() { return { data: { user: shown() }, error: null }; },
    async updateUser(attributes) {
      calls.push(attributes);
      if (failing?.(attributes, calls.length)) return { data: { user: null }, error: failing(attributes, calls.length) };
      if ('password' in attributes && attributes.password === account.password) {
        return { data: { user: null }, error: { status: 422, code: 'same_password' } };
      }
      if (dataFirst) merge(attributes.data);
      if ('password' in attributes) account.password = attributes.password;
      if (!dataFirst) merge(attributes.data);
      return { data: { user: shown() }, error: null };
    },
  };
}

async function planted() {
  const first = await newAccountCredentials(email, theirs);
  const signing = await newSigningKeyPair(await newWorkspaceKey());
  return {
    password: first.credentials.password,
    data: {
      ...first.credentials.data, noticas_name: 'Not the owner',
      noticas_signing_public_key: signing.publicKey, noticas_signing_private_key: signing.privateKey, email_verified: true,
    },
  };
}

for (const clearing of [true, false]) {
  test(`the one who proves the address replaces an earlier sign-up's password and keys (server ${clearing ? 'clears' : 'does not clear'})`, async () => {
    const first = await planted();
    const auth = authServer(first, { clearing });
    const { user, wrappingKey } = await claimAccount(auth, { email, password: mine });
    assert.notEqual(auth.account.password, first.password);
    const workspaceKey = await unlockPasswordKey(user, wrappingKey);
    assert.ok(workspaceKey);
    assert.ok(accountPublicKey(user));
    assert.notEqual(accountPublicKey(user), first.data.noticas_public_key);
    assert.notEqual(user.user_metadata.noticas_private_key, first.data.noticas_private_key);
    assert.ok(accountSigningPublicKey(user));
    assert.notEqual(accountSigningPublicKey(user), first.data.noticas_signing_public_key);
    assert.notEqual(user.user_metadata.noticas_signing_private_key, first.data.noticas_signing_private_key);
    assert.equal((await unlockAccountSigningKey(user, workspaceKey)).type, 'private');
    assert.equal('noticas_name' in auth.account.user_metadata, false, 'noticas_name');
    // What isn't Noticas's stays.
    assert.equal(auth.account.user_metadata.email_verified, true);
    // The earlier wrapping key opens nothing on the account any more.
    const { wrappingKey: earlier } = await claimAccountCredentials(email, theirs, { user_metadata: first.data });
    await assert.rejects(unlockPasswordKey(user, earlier));
  });
}

test('a sign-up nobody got ahead of keeps what it sent when the server kept it', async () => {
  const own = await newAccountCredentials(email, mine);
  const auth = authServer({ password: own.credentials.password, data: own.credentials.data });
  const { user, wrappingKey } = await claimAccount(auth, { email, password: mine });
  assert.deepEqual(auth.calls, []);
  assert.equal(accountPublicKey(user), own.credentials.data.noticas_public_key);
  assert.ok(await unlockPasswordKey(user, wrappingKey));
});

test('a sign-up nobody got ahead of sets its password and keys again once the server cleared them', async () => {
  const own = await newAccountCredentials(email, mine);
  const auth = authServer({ password: own.credentials.password, data: own.credentials.data }, { clearing: true });
  const { user, wrappingKey } = await claimAccount(auth, { email, password: mine });
  assert.equal(auth.calls.length, 1);
  assert.equal(auth.account.password, own.credentials.password);
  assert.ok(await unlockPasswordKey(user, wrappingKey));
});

test('an envelope that only looks like the owner\'s is replaced', async () => {
  // Someone signed up first with the owner's address and copied nothing they could not know: the envelope is
  // theirs, so it does not open with the owner's password.
  const first = await planted();
  const auth = authServer(first);
  const { credentials } = await claimAccountCredentials(email, mine, { user_metadata: first.data });
  assert.ok(credentials);
  assert.equal(holdsCredentials({ user_metadata: first.data }, credentials), false);
  assert.equal(auth.calls.length, 0);
});

test('keys that were saved before the password, and so dropped by the server, are saved again', async () => {
  const auth = authServer(await planted(), { clearing: true, dataFirst: true });
  const { user, wrappingKey } = await claimAccount(auth, { email, password: mine });
  assert.equal(auth.calls.length, 2);
  assert.deepEqual(Object.keys(auth.calls[1]), ['data']);
  assert.ok(await unlockPasswordKey(user, wrappingKey));
});

test('when the password is already the owner\'s, only the keys are saved', async () => {
  const own = await newAccountCredentials(email, mine);
  const auth = authServer({ password: own.credentials.password, data: { email_verified: true } });
  const { user, wrappingKey } = await claimAccount(auth, { email, password: mine });
  assert.deepEqual(auth.calls.map(call => Object.keys(call).sort()), [['data', 'password'], ['data']]);
  assert.ok(await unlockPasswordKey(user, wrappingKey));
});

test('a failed save is reported and leaves the earlier sign-up\'s password unable to become the owner\'s', async () => {
  const first = await planted();
  const auth = authServer(first, { clearing: true, failing: () => ({ status: 500 }) });
  await assert.rejects(claimAccount(auth, { email, password: mine }));
  assert.equal(auth.account.password, null);
  assert.equal(hasPasswordKey({ user_metadata: auth.account.user_metadata }), false);
  // Trying again, as the choose-password form does, finishes it.
  const retry = authServer(first, { clearing: true });
  assert.ok((await claimAccount(retry, { email, password: mine })).user);
});

test('keys the server never kept are an error, not an account that looks finished', async () => {
  const auth = authServer(await planted(), { clearing: true });
  const save = auth.updateUser;
  auth.updateUser = async attributes => save({ password: attributes.password });
  await assert.rejects(claimAccount(auth, { email, password: mine }), /keys could not be saved/);
});

test('an account this device already holds the key of keeps that key and its key pair', async () => {
  const key = await newWorkspaceKey();
  const old = await newAccountCredentials(email, theirs);
  const data = { noticas_public_key: old.credentials.data.noticas_public_key, noticas_private_key: old.credentials.data.noticas_private_key };
  const auth = authServer({ password: 'x', data });
  const { user, wrappingKey } = await claimAccount(auth, { email, password: mine, trusted: key });
  assert.equal(accountPublicKey(user), data.noticas_public_key);
  const opened = await unlockPasswordKey(user, wrappingKey);
  const raw = async value => Buffer.from(await crypto.subtle.exportKey('raw', value)).toString('hex');
  assert.equal(await raw(opened), await raw(key));
});
