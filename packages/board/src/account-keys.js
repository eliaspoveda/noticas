import {
  accountName, deriveAccountKeys, importRecoveryCode, isAccountPublicKey, newAccountKeyPair, newSigningKeyPair, newWorkspaceKey,
  normalizeAccountEmail, openAccountPrivateKey, openSigningPrivateKey, openWorkspaceKey, sealWorkspaceKey, trustedDeviceKey,
} from './auth-core.js';

const passwordEnvelopeField = 'noticas_password_key';
// The address the password envelope and sign-in credential were derived from. It differs from the
// account email only when an email change was confirmed but its new credentials weren’t saved.
const passwordEmailField = 'noticas_password_email';
// The account's key pair, made once with the account. Later changes to the password or email leave it as it is.
const publicKeyField = 'noticas_public_key';
const privateKeyField = 'noticas_private_key';
// The pair the account signs with, such as the grants that hand out the key of a list it shares. New accounts
// get both pairs at sign-up; ensureAccountKeyPairs adds whichever pair an older account lacks.
const signingPublicKeyField = 'noticas_signing_public_key';
const signingPrivateKeyField = 'noticas_signing_private_key';
// What the person chose to be called, shown to the people they share lists with. Unlike the account's lists it
// is readable by the server, which puts it in the emails it sends for them.
/**
 * @typedef {import('./supabase.js').SupabaseClient} SupabaseClient
 * @typedef {import('./supabase.js').User} User
 * @typedef {{ email?: string, user_metadata?: User['user_metadata'] }} AccountUser
 * @typedef {{ password: string, data?: Record<string, string | null> }} AccountCredentials
 */

const nameField = 'noticas_name';
/** @param {string} email */
const passwordContext = email => `noticas.password.v1:${normalizeAccountEmail(email)}`;
/** @param {string} owner */
const recoveryContext = owner => `noticas.recovery.v1:${owner}`;

export const minimumPasswordLength = 12;

/** The account's name, or '' when it has none or one that can't be used. @param {AccountUser | null | undefined} user */
export const accountNameOf = user => accountName(user?.user_metadata?.[nameField]) || '';
/** What saving `name` as the account's name sends to auth. '' takes the name away. @param {string} name */
export const accountNameUpdate = name => ({ data: { [nameField]: name } });

/** @param {AccountUser | null | undefined} user */
export function hasPasswordKey(user) {
  return typeof user?.user_metadata?.[passwordEnvelopeField] === 'string';
}

/** @param {string} email @param {string} password */
export async function createAccountCredentials(email, password) {
  return (await newAccountCredentials(email, password)).credentials;
}

// Sign-up keeps the wrapping key in memory so the account opens as soon as its email is verified.
// Only `credentials` is sent to auth. The account gets both its exchange and signing key pairs here, in the same
// request that creates it, so every new account has both from its first moment without an extra RPC on first open.
/** @param {string} email @param {string} password */
export async function newAccountCredentials(email, password) {
  const key = await newWorkspaceKey();
  return accountCredentials(email, password, key, await newBothKeyPairFields(key));
}

/** @param {CryptoKey} key */
async function newKeyPairFields(key) {
  const pair = await newAccountKeyPair(key);
  return { [publicKeyField]: pair.publicKey, [privateKeyField]: pair.privateKey };
}

/** @param {CryptoKey} key */
async function newBothKeyPairFields(key) {
  const [exchange, signing] = await Promise.all([newAccountKeyPair(key), newSigningKeyPair(key)]);
  return {
    [publicKeyField]: exchange.publicKey, [privateKeyField]: exchange.privateKey,
    [signingPublicKeyField]: signing.publicKey, [signingPrivateKeyField]: signing.privateKey,
  };
}

/** The key others encrypt with for this account, or null for an account without a key pair. @param {AccountUser | null | undefined} user */
export function accountPublicKey(user) {
  const key = user?.user_metadata?.[publicKeyField];
  return isAccountPublicKey(key) ? key : null;
}

/** Opens the account's private key with its workspace key. @param {User} user @param {CryptoKey} key */
export function unlockAccountPrivateKey(user, key) {
  return openAccountPrivateKey(key, user.user_metadata[publicKeyField], user.user_metadata[privateKeyField]);
}

/** The key others check this account's signatures with, or null for an account without a signing pair. @param {AccountUser | null | undefined} user */
export function accountSigningPublicKey(user) {
  const key = user?.user_metadata?.[signingPublicKeyField];
  return isAccountPublicKey(key) ? key : null;
}

/** Opens the account's signing key with its workspace key. @param {User} user @param {CryptoKey} key */
export function unlockAccountSigningKey(user, key) {
  return openSigningPrivateKey(key, user.user_metadata[signingPublicKeyField], user.user_metadata[signingPrivateKeyField]);
}

// A pair is there when both halves are: a public key alone can't be used by anyone.
const sealedKeyPattern = /^v1\.[\w-]{16}\.[\w-]+$/;
/** @param {AccountUser | null | undefined} user @param {string} publicField @param {string} privateField */
const hasKeyPair = (user, publicField, privateField) => isAccountPublicKey(user?.user_metadata?.[publicField])
  && sealedKeyPattern.test(user?.user_metadata?.[privateField] ?? '');
/** @param {AccountUser | null | undefined} user */
const hasKeyPairs = user => hasKeyPair(user, publicKeyField, privateKeyField)
  && hasKeyPair(user, signingPublicKeyField, signingPrivateKeyField);

/**
 * Gives an unlocked account whichever of its two key pairs it lacks, and opens both. An account that has both, as
 * `user` shows it, is opened without asking the server anything.
 *
 * Others pin an account's public keys the first time they see them, so a pair is never replaced, and every device
 * of the account has to end up with the same one. Saving through auth can't promise that: `user` can be older than
 * the account, as a saved session is, and of two devices saving at the same moment auth keeps the later, after the
 * first has begun using its own. So the device offers new pairs to the server, which keeps them only where the
 * account has none and answers with the pairs the account holds. Those are the ones used.
 * @param {{ rpc: (name: string, args: Record<string, string>) => PromiseLike<import('../../core/src/loose-types.js').Answer> }} client the signed-in client
 * @param {User} user the account as this device last saw it
 * @param {CryptoKey} key the workspace key
 */
export async function ensureAccountKeyPairs(client, user, key) {
  if (!hasKeyPairs(user)) {
    const [exchange, signing] = await Promise.all([newAccountKeyPair(key), newSigningKeyPair(key)]);
    const { data, error } = await client.rpc('noticas_save_account_key_pairs', {
      p_public_key: exchange.publicKey, p_private_key: exchange.privateKey,
      p_signing_public_key: signing.publicKey, p_signing_private_key: signing.privateKey,
    });
    if (error) throw error;
    const stored = Object.fromEntries([publicKeyField, privateKeyField, signingPublicKeyField, signingPrivateKeyField]
      .map(field => [field, data?.[field]]));
    user = { ...user, user_metadata: { ...user?.user_metadata, ...stored } };
    if (!hasKeyPairs(user)) throw new Error('The account key pairs could not be saved.');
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
/** @param {string} email @param {string} password @param {CryptoKey | null} key @param {AccountUser | null} [user] */
export async function changeAccountCredentials(email, password, key, user) {
  const keyPair = user && key && !accountPublicKey(user) ? await newKeyPairFields(key) : {};
  return (await accountCredentials(email, password, key, keyPair)).credentials;
}

/**
 * What the device that just proved an address by its code saves, so the account is its own: a password, a workspace
 * key under it and a key pair. `credentials` is null when the account already opens with this password, as it does
 * when nobody else signed up with the address first and the server kept what this sign-up sent.
 *
 * Otherwise whatever an earlier sign-up left is replaced, and the name and the signing pair it could have left
 * are taken away. `trusted` is the workspace key this device already holds for the account, if any; an account
 * that has one is an older account of the person's, so its key and key pairs stay.
 * @param {string} email the address that was proved
 * @param {string} password
 * @param {User} user the account as the server has it now, not as the answer to the code showed it
 * @param {CryptoKey | null} [trusted]
 */
export async function claimAccountCredentials(email, password, user, trusted = null) {
  const derived = await deriveAccountKeys(email, password);
  if (hasPasswordKey(user) && await unlockPasswordKey(user, derived.wrappingKey, email).then(Boolean, () => false)) {
    return { credentials: null, wrappingKey: derived.wrappingKey };
  }
  if (trusted) {
    const keyPair = accountPublicKey(user) ? {} : await newKeyPairFields(trusted);
    return accountCredentials(email, password, trusted, keyPair, derived);
  }
  const key = await newWorkspaceKey();
  const { credentials, wrappingKey } = await accountCredentials(email, password, key, await newBothKeyPairFields(key), derived);
  // Auth merges what it is sent into what the account holds, and null removes a field.
  const data = { [nameField]: null, ...credentials.data };
  return { credentials: { ...credentials, data }, wrappingKey };
}

/** Whether the account, as the server shows it, holds the password envelope these credentials carry. @param {User} user @param {AccountCredentials} credentials */
export function holdsCredentials(user, credentials) {
  return hasPasswordKey(user) && user.user_metadata[passwordEnvelopeField] === credentials.data?.[passwordEnvelopeField];
}

/**
 * @param {string} email @param {string} password @param {CryptoKey | null} key
 * @param {Record<string, string>} [keyPair]
 * @param {{ credential: string, wrappingKey: CryptoKey } | null} [derived] the keys from this email and password, when already worked out
 */
async function accountCredentials(email, password, key, keyPair = {}, derived = null) {
  const { credential, wrappingKey } = derived ?? await deriveAccountKeys(email, password);
  // Auth updates the password and its encrypted envelope in the same transaction.
  const data = key ? {
    [passwordEnvelopeField]: await sealWorkspaceKey(key, wrappingKey, passwordContext(email)),
    [passwordEmailField]: normalizeAccountEmail(email),
    ...keyPair,
  } : undefined;
  return { credentials: { password: credential, data }, wrappingKey };
}

/** @param {AccountUser | null | undefined} user */
export function passwordKeyEmail(user) {
  const email = user?.user_metadata?.[passwordEmailField];
  return normalizeAccountEmail(typeof email === 'string' && email ? email : user?.email || '');
}

/** @param {AccountUser} user */
export function emailChangeUnfinished(user) {
  return hasPasswordKey(user) && passwordKeyEmail(user) !== normalizeAccountEmail(user.email || '');
}

// Records the address the current credentials use before an email change is requested, so an
// interrupted change can be finished later with the password.
/** @param {AccountUser} user @param {string} email */
export function emailChangeRequest(user, email) {
  return { email: normalizeAccountEmail(email), data: { [passwordEmailField]: passwordKeyEmail(user) } };
}

/** @param {User} user @param {CryptoKey} wrappingKey @param {string} [email] */
export function unlockPasswordKey(user, wrappingKey, email = user.email ?? '') {
  return openWorkspaceKey(user.user_metadata[passwordEnvelopeField], wrappingKey, passwordContext(email));
}

/** @param {SupabaseClient} client @param {string} owner */
function recoveryRow(client, owner) {
  return client.from('noticas_recovery_codes').select('wrapped_key').eq('user_id', owner).maybeSingle();
}

/** @param {SupabaseClient} client @param {string} owner @returns {Promise<string | null>} */
export async function readRecoveryEnvelope(client, owner) {
  const { data, error } = await recoveryRow(client, owner);
  if (error) throw error;
  return data?.wrapped_key ?? null;
}

/** @param {SupabaseClient} client @param {string} owner @param {string} code */
export async function openRecoveryCode(client, owner, code) {
  const wrappingKey = await importRecoveryCode(code).catch(() => null);
  if (!wrappingKey) return null;
  const envelope = await readRecoveryEnvelope(client, owner);
  if (!envelope) return null;
  try { return await openWorkspaceKey(envelope, wrappingKey, recoveryContext(owner)); }
  catch { return null; }
}

/** @param {string} owner @param {string} code */
export async function prepareRecoveryCode(owner, code) {
  const key = await trustedDeviceKey(owner);
  if (!key) throw new Error('Sign in again on this device before creating a recovery code.');
  return sealWorkspaceKey(key, await importRecoveryCode(code), recoveryContext(owner));
}

/** @param {SupabaseClient} client @param {string} owner @param {string} envelope @param {string | null} previous */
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
