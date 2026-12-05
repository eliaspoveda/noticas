import {
  deriveAccountKeys, importRecoveryCode, isAccountPublicKey, newAccountKeyPair, newSigningKeyPair, newWorkspaceKey,
  normalizeAccountEmail, openAccountPrivateKey, openSigningPrivateKey, openWorkspaceKey, sealWorkspaceKey, trustedDeviceKey,
} from './core.js';

const passwordEnvelopeField = 'noticas_password_key';
// The address the password envelope and sign-in credential were derived from. It differs from the
// account email only when an email change was confirmed but its new credentials weren’t saved.
const passwordEmailField = 'noticas_password_email';
// The account's key pair, made once with the account. Later changes to the password or email leave it as it is.
const publicKeyField = 'noticas_public_key';
const privateKeyField = 'noticas_private_key';
// The pair the account signs with, such as the grants that hand out the key of a list it shares. Sign-up doesn't
// make it yet: ensureAccountKeyPairs adds it.
const signingPublicKeyField = 'noticas_signing_public_key';
const signingPrivateKeyField = 'noticas_signing_private_key';
const passwordContext = email => `noticas.password.v1:${normalizeAccountEmail(email)}`;
const recoveryContext = owner => `noticas.recovery.v1:${owner}`;

export const minimumPasswordLength = 15;

export function hasPasswordKey(user) {
  return typeof user?.user_metadata?.[passwordEnvelopeField] === 'string';
}

export async function createAccountCredentials(email, password) {
  return (await newAccountCredentials(email, password)).credentials;
}

// Sign-up keeps the wrapping key in memory so the account opens as soon as its email is verified.
// Only `credentials` is sent to auth. The account gets its key pair here, in the same request that creates it,
// so every account has one from its first moment, whichever version of Noticas opens it afterwards.
export async function newAccountCredentials(email, password) {
  const key = await newWorkspaceKey();
  return accountCredentials(email, password, key, await newKeyPairFields(key));
}

async function newKeyPairFields(key) {
  const pair = await newAccountKeyPair(key);
  return { [publicKeyField]: pair.publicKey, [privateKeyField]: pair.privateKey };
}

/** The key others encrypt with for this account, or null for an account without a key pair. */
export function accountPublicKey(user) {
  const key = user?.user_metadata?.[publicKeyField];
  return isAccountPublicKey(key) ? key : null;
}

/** Opens the account's private key with its workspace key. */
export function unlockAccountPrivateKey(user, key) {
  return openAccountPrivateKey(key, user.user_metadata[publicKeyField], user.user_metadata[privateKeyField]);
}

async function newSigningPairFields(key) {
  const pair = await newSigningKeyPair(key);
  return { [signingPublicKeyField]: pair.publicKey, [signingPrivateKeyField]: pair.privateKey };
}

/** The key others check this account's signatures with, or null for an account without a signing pair. */
export function accountSigningPublicKey(user) {
  const key = user?.user_metadata?.[signingPublicKeyField];
  return isAccountPublicKey(key) ? key : null;
}

/** Opens the account's signing key with its workspace key. */
export function unlockAccountSigningKey(user, key) {
  return openSigningPrivateKey(key, user.user_metadata[signingPublicKeyField], user.user_metadata[signingPrivateKeyField]);
}

async function readAccount(auth) {
  const { data, error } = await auth.getUser();
  if (error) throw error;
  if (!data?.user) throw new Error('The account could not be read.');
  return data.user;
}

/**
 * Gives an unlocked account whichever of its two key pairs it lacks, and opens both. An account that has both, as
 * `user` shows it, is opened without asking the server anything.
 *
 * Others pin an account's public keys the first time they see them, so a pair is never replaced. `user` can be
 * older than the account, as a saved session is, and another device may have added a pair since: the account is
 * read again before anything is added. Two devices can still add a pair at the same moment, and auth keeps the
 * one saved last, so the account is read back afterwards and the pairs in use are the ones it holds.
 * @param {{ getUser: () => Promise<any>, updateUser: (changes: { data: Record<string, string> }) => Promise<any> }} auth the signed-in client's `auth`
 * @param {any} user the account as this device last saw it
 * @param {CryptoKey} key the workspace key
 */
export async function ensureAccountKeyPairs(auth, user, key) {
  const complete = account => Boolean(accountPublicKey(account) && accountSigningPublicKey(account));
  if (!complete(user)) {
    user = await readAccount(auth);
    if (!complete(user)) {
      const data = {
        ...accountPublicKey(user) ? {} : await newKeyPairFields(key),
        ...accountSigningPublicKey(user) ? {} : await newSigningPairFields(key),
      };
      const { error } = await auth.updateUser({ data });
      if (error) throw error;
      user = await readAccount(auth);
      if (!complete(user)) throw new Error('The account key pairs could not be saved.');
    }
  }
  const [privateKey, signingKey] = await Promise.all([unlockAccountPrivateKey(user, key), unlockAccountSigningKey(user, key)]);
  return {
    user,
    publicKey: /** @type {string} */ (accountPublicKey(user)),
    privateKey,
    signingPublicKey: /** @type {string} */ (accountSigningPublicKey(user)),
    signingKey,
  };
}

// Given the account, a password change also gives it a key pair if it was created before accounts had one.
export async function changeAccountCredentials(email, password, key, user) {
  const keyPair = user && key && !accountPublicKey(user) ? await newKeyPairFields(key) : {};
  return (await accountCredentials(email, password, key, keyPair)).credentials;
}

async function accountCredentials(email, password, key, keyPair = {}) {
  const { credential, wrappingKey } = await deriveAccountKeys(email, password);
  // Auth updates the password and its encrypted envelope in the same transaction.
  const data = key ? {
    [passwordEnvelopeField]: await sealWorkspaceKey(key, wrappingKey, passwordContext(email)),
    [passwordEmailField]: normalizeAccountEmail(email),
    ...keyPair,
  } : undefined;
  return { credentials: { password: credential, data }, wrappingKey };
}

export function passwordKeyEmail(user) {
  const email = user?.user_metadata?.[passwordEmailField];
  return normalizeAccountEmail(typeof email === 'string' && email ? email : user?.email || '');
}

export function emailChangeUnfinished(user) {
  return hasPasswordKey(user) && passwordKeyEmail(user) !== normalizeAccountEmail(user.email || '');
}

// Records the address the current credentials use before an email change is requested, so an
// interrupted change can be finished later with the password.
export function emailChangeRequest(user, email) {
  return { email: normalizeAccountEmail(email), data: { [passwordEmailField]: passwordKeyEmail(user) } };
}

export function unlockPasswordKey(user, wrappingKey, email = user.email) {
  return openWorkspaceKey(user.user_metadata[passwordEnvelopeField], wrappingKey, passwordContext(email));
}

function recoveryRow(client, owner) {
  return client.from('noticas_recovery_codes').select('wrapped_key').eq('user_id', owner).maybeSingle();
}

export async function readRecoveryEnvelope(client, owner) {
  const { data, error } = await recoveryRow(client, owner);
  if (error) throw error;
  return data?.wrapped_key ?? null;
}

export async function openRecoveryCode(client, owner, code) {
  const wrappingKey = await importRecoveryCode(code).catch(() => null);
  if (!wrappingKey) return null;
  const envelope = await readRecoveryEnvelope(client, owner);
  if (!envelope) return null;
  try { return await openWorkspaceKey(envelope, wrappingKey, recoveryContext(owner)); }
  catch { return null; }
}

export async function prepareRecoveryCode(owner, code) {
  const key = await trustedDeviceKey(owner);
  if (!key) throw new Error('Sign in again on this device before creating a recovery code.');
  return sealWorkspaceKey(key, await importRecoveryCode(code), recoveryContext(owner));
}

export async function saveRecoveryEnvelope(client, owner, envelope, previous) {
  const table = client.from('noticas_recovery_codes');
  const write = previous
    ? table.update({ wrapped_key: envelope }).eq('user_id', owner).eq('wrapped_key', previous)
    : table.insert({ user_id: owner, wrapped_key: envelope });
  const { data, error } = await write.select('wrapped_key').maybeSingle();
  if (data?.wrapped_key === envelope) return true;
  // Confirm an interrupted save without overwriting a code saved on another device.
  const current = await readRecoveryEnvelope(client, owner);
  if (current === envelope) return true;
  if (current !== previous) return false;
  throw error ?? new Error('Recovery code could not be saved.');
}
