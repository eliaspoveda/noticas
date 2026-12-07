import { parseBackup } from './storage.js';
import {
  encodeWorkspaceData, isNewerVersion, MAX_WORKSPACE_BYTES, NewerWorkspaceError, serializeBackup, WORKSPACE_SIZE_ERROR, WorkspaceLimitError,
} from './workspace-backup.js';

// The version of the encrypted snapshot's envelope, written as its `v2.` prefix. See NewerWorkspaceError for when
// it has to rise.
const ENVELOPE_VERSION = 2;

// Each upload carries a generation one higher than any this device has seen. It is part of the
// authenticated data, so the server cannot change it, and a lower one means an older snapshot.
export const MAX_WORKSPACE_GENERATION = 999_999_999_999_999;

// The database constraint uses the same envelope size, including the GCM tag and the longest generation.
export const MAX_WORKSPACE_CIPHERTEXT_BYTES = 'v2.'.length + String(MAX_WORKSPACE_GENERATION).length + 1 + 16 + 1
  + Math.ceil((MAX_WORKSPACE_BYTES + 16) * 4 / 3);

/** Unpadded base64url, as used in stored ciphertexts, recovery codes and push keys. @param {Uint8Array} bytes */
export function base64url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
/** @param {string} value */
export const fromBase64url = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function parameters(iv, context) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(context) };
}

const workspaceContext = (owner, revision, generation) => generation
  ? `noticas.v2:${owner}:${revision}:${generation}` : `noticas.v1:${owner}:${revision}`;

export async function encryptWorkspace(key, owner, revision, workspace, generation = 1) {
  if (!Number.isSafeInteger(generation) || generation < 1 || generation > MAX_WORKSPACE_GENERATION) {
    throw new Error('Invalid workspace generation.');
  }
  const plaintext = encodeWorkspaceData(serializeBackup(workspace));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(parameters(iv, workspaceContext(owner, revision, generation)), key, plaintext);
  return `v2.${generation}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

// Returns the workspace and its generation. Snapshots from before generations existed report 0.
export async function decryptWorkspaceSnapshot(key, owner, { revision, ciphertext }) {
  if (ciphertext.length > MAX_WORKSPACE_CIPHERTEXT_BYTES) throw new WorkspaceLimitError(WORKSPACE_SIZE_ERROR);
  const parts = ciphertext.split('.');
  // A later envelope than the ones below comes from a newer Noticas. It is told apart before decrypting, which
  // would fail on it the way a wrong key does.
  const envelope = /^v([1-9]\d{0,8})$/.exec(parts[0]);
  if (envelope && isNewerVersion(Number(envelope[1]), ENVELOPE_VERSION)) throw new NewerWorkspaceError();
  let generation = 0;
  if (parts[0] === 'v2') {
    if (!/^[1-9]\d{0,14}$/.test(parts[1] ?? '')) throw new Error('Unrecognized encrypted workspace.');
    generation = Number(parts.splice(1, 1)[0]);
  } else if (parts[0] !== 'v1') throw new Error('Unrecognized encrypted workspace.');
  const [, iv, payload, extra] = parts;
  if (iv?.length !== 16 || !payload || extra !== undefined) throw new Error('Unrecognized encrypted workspace.');
  const plaintext = await crypto.subtle.decrypt(parameters(fromBase64url(iv), workspaceContext(owner, revision, generation)), key, fromBase64url(payload));
  // Once the key has opened the snapshot, a Noticas holding that key saved it. A workspace that fails this version's
  // checks then comes from a later one, as when a limit was raised without a new format version: it is reported as
  // newer, so the device asks for an update and leaves it alone, rather than taking the key for the wrong one.
  try {
    return { workspace: parseBackup(decoder.decode(plaintext)), generation };
  } catch (error) {
    if (error instanceof WorkspaceLimitError) throw error;
    throw new NewerWorkspaceError();
  }
}

export async function decryptWorkspace(key, owner, row) {
  return (await decryptWorkspaceSnapshot(key, owner, row)).workspace;
}

/** @type {KeyUsage[]} */
const workspaceKeyUsages = ['encrypt', 'decrypt'];

export function normalizeAccountEmail(email) {
  return email.trim().toLowerCase();
}

/** The longest name an account can have, in characters. The database holds the same number. */
export const ACCOUNT_NAME_LIMIT = 50;
// A name may hold a few digits, as “Pat 2” does, and not a phone number.
const ACCOUNT_NAME_DIGITS = 4;

/**
 * An account's name as it is saved and shown: trimmed, with each run of spaces made one. Returns '' for no name,
 * and null for one that can't be used: too long, or holding an address, what a mail program would turn into a
 * link, or more digits than a name has, as a phone number does, because names appear in emails to other people. The database applies the same rule before it hands a
 * name to anyone (noticas_account_name), so a name saved around this one reaches nobody.
 */
export function accountName(value) {
  if (typeof value !== 'string') return '';
  const name = value.replace(/\s+/gu, ' ').trim();
  if (!name) return '';
  if ([...name].length > ACCOUNT_NAME_LIMIT || /[\p{Cc}@/\\:<>]/u.test(name) || /\.[\p{L}\p{N}]{2,}/u.test(name)
    || (name.match(/\p{Nd}/gu)?.length ?? 0) > ACCOUNT_NAME_DIGITS) return null;
  return name;
}

export async function deriveAccountKeys(email, password) {
  const address = normalizeAccountEmail(email);
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const root = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: encoder.encode(`noticas.account.v1:${address}`),
  }, material, 256);
  try {
    const key = await crypto.subtle.importKey('raw', root, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const parameters = purpose => ({
      name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(`noticas.account.v1:${purpose}`),
    });
    const [signIn, wrappingKey] = await Promise.all([
      crypto.subtle.deriveBits(parameters('sign-in'), key, 256),
      crypto.subtle.deriveKey(parameters('workspace-key'), key, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']),
    ]);
    return { credential: `N1!${base64url(new Uint8Array(signIn))}`, wrappingKey };
  } finally {
    new Uint8Array(root).fill(0);
  }
}

export function newWorkspaceKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, workspaceKeyUsages);
}

// Every account has a key pair, so that someone else can encrypt something for it, such as the key of a list they
// share: the public key is for anyone, and the private key is sealed with the workspace key, so whatever opens the
// workspace opens it, and a new password or a recovery code needs no change to it. The public key is authenticated
// with the private one, so a sealed private key can't be paired with another public key.
//
// A second pair signs what the account hands out, such as the grant that gives someone a list's key, so the server
// can't hand out one of its own. It is stored the same way under a context of its own, so neither sealed private
// key opens as the other.
const exchangeKeys = {
  algorithm: { name: 'ECDH', namedCurve: 'P-256' },
  context: publicKey => `noticas.account-key.v1:${publicKey}`,
  /** @type {KeyUsage[]} */ privateUsages: ['deriveBits'],
  /** @type {KeyUsage[]} */ publicUsages: [],
};
const signingKeys = {
  algorithm: { name: 'ECDSA', namedCurve: 'P-256' },
  context: publicKey => `noticas.signing-key.v1:${publicKey}`,
  /** @type {KeyUsage[]} */ privateUsages: ['sign'],
  /** @type {KeyUsage[]} */ publicUsages: ['verify'],
};
// Both public keys are an uncompressed P-256 point.
const publicKeyPattern = /^v1\.([\w-]{87})$/;

/** @param {unknown} value */
export const isAccountPublicKey = value => typeof value === 'string' && publicKeyPattern.test(value);

// The device's workspace key only encrypts and decrypts, so the private key is made exportable, its bytes are
// sealed, and it is imported again for use as a key that can't be exported.
async function newKeyPair(kind, key) {
  const pair = await crypto.subtle.generateKey(kind.algorithm, true, [...kind.privateUsages, ...kind.publicUsages]);
  const publicKey = `v1.${base64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))}`;
  const secret = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(parameters(iv, kind.context(publicKey)), key, secret);
    return { publicKey, privateKey: `v1.${base64url(iv)}.${base64url(new Uint8Array(sealed))}` };
  } finally {
    secret.fill(0);
  }
}

function importPublicKey(kind, publicKey) {
  const match = typeof publicKey === 'string' && publicKeyPattern.exec(publicKey);
  if (!match) throw new Error('Invalid account public key.');
  return crypto.subtle.importKey('raw', fromBase64url(match[1]), kind.algorithm, true, kind.publicUsages);
}

async function openPrivateKey(kind, key, publicKey, privateKey) {
  const match = typeof privateKey === 'string' && /^v1\.([\w-]{16})\.([\w-]+)$/.exec(privateKey);
  if (!match || !isAccountPublicKey(publicKey)) throw new Error('Invalid account key pair.');
  const secret = new Uint8Array(await crypto.subtle.decrypt(parameters(fromBase64url(match[1]), kind.context(publicKey)), key, fromBase64url(match[2])));
  try {
    return await crypto.subtle.importKey('pkcs8', secret, kind.algorithm, false, kind.privateUsages);
  } finally {
    secret.fill(0);
  }
}

/** A new key pair as it is stored with the account. @param {CryptoKey} key the workspace key */
export const newAccountKeyPair = key => newKeyPair(exchangeKeys, key);

/** @param {string} publicKey */
export const importAccountPublicKey = publicKey => importPublicKey(exchangeKeys, publicKey);

/** @param {CryptoKey} key the workspace key @param {string} publicKey @param {string} privateKey as stored */
export const openAccountPrivateKey = (key, publicKey, privateKey) => openPrivateKey(exchangeKeys, key, publicKey, privateKey);

/** A new signing key pair as it is stored with the account. @param {CryptoKey} key the workspace key */
export const newSigningKeyPair = key => newKeyPair(signingKeys, key);

/** The key that checks an account's signatures. @param {string} publicKey */
export const importSigningPublicKey = publicKey => importPublicKey(signingKeys, publicKey);

/** @param {CryptoKey} key the workspace key @param {string} publicKey @param {string} privateKey as stored */
export const openSigningPrivateKey = (key, publicKey, privateKey) => openPrivateKey(signingKeys, key, publicKey, privateKey);

export function newRecoveryCode() {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return `noticas-recovery-v1.${base64url(secret)}`;
}

export async function importRecoveryCode(code) {
  const match = /^noticas-recovery-v1\.([\w-]{43})$/.exec(code.trim());
  if (!match) throw new Error('Enter the full Noticas recovery code.');
  const bytes = fromBase64url(match[1]);
  if (base64url(bytes) !== match[1]) throw new Error('Enter the full Noticas recovery code.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
}

export async function sealWorkspaceKey(key, wrappingKey, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, parameters(iv, context));
  return `v1.${base64url(iv)}.${base64url(new Uint8Array(wrapped))}`;
}

export async function openWorkspaceKey(envelope, wrappingKey, context) {
  const match = /^v1\.([\w-]{16})\.([\w-]{64})$/.exec(envelope);
  if (!match) throw new Error('Invalid encrypted workspace key.');
  const [, iv, wrapped] = match;
  return crypto.subtle.unwrapKey('raw', fromBase64url(wrapped), wrappingKey,
    parameters(fromBase64url(iv), context), 'AES-GCM', true, workspaceKeyUsages);
}

export async function prepareDeviceKey(key) {
  const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey']);
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, 'AES-KW');
  const localKey = await crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', false, workspaceKeyUsages);
  return { localKey, wrappedKey: { wrappingKey, wrapped } };
}

export function unwrapDeviceKey({ wrappingKey, wrapped }) {
  return crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', true, workspaceKeyUsages);
}

function keyTransaction(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('noticas-keys', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Key storage is busy.'));
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('keys', mode);
      const request = run(transaction.objectStore('keys'));
      transaction.onabort = () => { db.close(); reject(transaction.error); };
      transaction.oncomplete = () => { db.close(); resolve(request.result); };
    };
  });
}

// Keep the stored ID used by password reset and recovery codes.
const wrappedDeviceKeyId = owner => `${owner}.pairing`;

export function deviceKey(owner) {
  return keyTransaction('readonly', store => store.get(owner));
}

export async function rememberDeviceKey(owner, key) {
  const { localKey, wrappedKey } = await prepareDeviceKey(key);
  return keyTransaction('readwrite', store => {
    const request = store.put(localKey, owner);
    store.put(wrappedKey, wrappedDeviceKeyId(owner));
    return request;
  });
}

export async function trustedDeviceKey(owner) {
  const saved = await keyTransaction('readonly', store => store.get(wrappedDeviceKeyId(owner)));
  return saved ? unwrapDeviceKey(saved) : null;
}

export function removeDeviceKey(owner) {
  return keyTransaction('readwrite', store => {
    store.delete(wrappedDeviceKeyId(owner));
    return store.delete(owner);
  });
}
