export { followSessionTime, trustSavedSession } from './trusted-time.js';

export const TITLE_LIMIT = 1024;
/** @param {string} text */
export const oneLine = text => text.replace(/\s*[\r\n]+\s*/g, ' ');

/** @param {string} owner */
export function workspaceStorageKey(owner) {
  return `noticas.account.${owner}.sync.v1`;
}

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_TABLE = new Int8Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) B64URL_TABLE[B64URL_ALPHABET.charCodeAt(i)] = i;
/**
 * The platform's own base64, which TypeScript's ES2024 library doesn't have yet.
 * @typedef {{ toBase64: (options: { alphabet: 'base64url', omitPadding: boolean }) => string }} NativeBase64
 * @typedef {{ fromBase64: (value: string, options: { alphabet: 'base64url' }) => Uint8Array<ArrayBuffer> }} NativeFromBase64
 */
const hasNativeToBase64 = typeof /** @type {Partial<NativeBase64>} */ (Uint8Array.prototype).toBase64 === 'function';
const hasNativeFromBase64 = typeof /** @type {Partial<NativeFromBase64>} */ (Uint8Array).fromBase64 === 'function';

/** @param {Uint8Array} bytes */
function encodeBase64urlFallback(bytes) {
  const len = bytes.length;
  const full = len - (len % 3);
  const chunks = [];
  let part = '';
  for (let i = 0; i < full; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    part += B64URL_ALPHABET[(n >>> 18) & 63]
      + B64URL_ALPHABET[(n >>> 12) & 63]
      + B64URL_ALPHABET[(n >>> 6) & 63]
      + B64URL_ALPHABET[n & 63];
    if (part.length >= 16384) { chunks.push(part); part = ''; }
  }
  const rem = len - full;
  if (rem === 1) {
    const n = bytes[full] << 16;
    part += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[full] << 16) | (bytes[full + 1] << 8);
    part += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63] + B64URL_ALPHABET[(n >>> 6) & 63];
  }
  if (part) chunks.push(part);
  return chunks.length === 1 ? chunks[0] : chunks.join('');
}

/** @param {unknown} value */
function decodeBase64urlFallback(value) {
  if (typeof value !== 'string') throw new TypeError('Expected a base64url string.');
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 61) end--;
  const pad = value.length - end;
  if (pad > 2) throw new SyntaxError('Invalid base64url padding.');
  if (end % 4 === 1) throw new SyntaxError('Invalid base64url length.');
  if (pad > 0 && value.length % 4 !== 0) throw new SyntaxError('Invalid base64url padding.');
  const rem = end % 4;
  const outLen = (Math.floor(end / 4) * 3) + (rem === 3 ? 2 : rem === 2 ? 1 : 0);
  const out = new Uint8Array(outLen);
  const full = end - rem;
  let o = 0;
  for (let i = 0; i < full; i += 4) {
    const c0 = value.charCodeAt(i);
    const c1 = value.charCodeAt(i + 1);
    const c2 = value.charCodeAt(i + 2);
    const c3 = value.charCodeAt(i + 3);
    const v0 = c0 < 128 ? B64URL_TABLE[c0] : -1;
    const v1 = c1 < 128 ? B64URL_TABLE[c1] : -1;
    const v2 = c2 < 128 ? B64URL_TABLE[c2] : -1;
    const v3 = c3 < 128 ? B64URL_TABLE[c3] : -1;
    if ((v0 | v1 | v2 | v3) < 0) throw new SyntaxError('Invalid base64url character.');
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[o++] = (n >>> 16) & 255;
    out[o++] = (n >>> 8) & 255;
    out[o++] = n & 255;
  }
  if (rem === 2) {
    const c0 = value.charCodeAt(full);
    const c1 = value.charCodeAt(full + 1);
    const v0 = c0 < 128 ? B64URL_TABLE[c0] : -1;
    const v1 = c1 < 128 ? B64URL_TABLE[c1] : -1;
    if ((v0 | v1) < 0) throw new SyntaxError('Invalid base64url character.');
    out[o] = ((v0 << 2) | (v1 >>> 4)) & 255;
  } else if (rem === 3) {
    const c0 = value.charCodeAt(full);
    const c1 = value.charCodeAt(full + 1);
    const c2 = value.charCodeAt(full + 2);
    const v0 = c0 < 128 ? B64URL_TABLE[c0] : -1;
    const v1 = c1 < 128 ? B64URL_TABLE[c1] : -1;
    const v2 = c2 < 128 ? B64URL_TABLE[c2] : -1;
    if ((v0 | v1 | v2) < 0) throw new SyntaxError('Invalid base64url character.');
    const n = (v0 << 12) | (v1 << 6) | v2;
    out[o++] = (n >>> 10) & 255;
    out[o] = (n >>> 2) & 255;
  }
  return out;
}

/** Unpadded base64url, as used in stored ciphertexts, recovery codes and push keys. @param {Uint8Array} bytes */
export function base64url(bytes) {
  return hasNativeToBase64
    ? /** @type {Uint8Array & NativeBase64} */ (bytes).toBase64({ alphabet: 'base64url', omitPadding: true })
    : encodeBase64urlFallback(bytes);
}
/** @param {string} value */
export function fromBase64url(value) {
  if (hasNativeFromBase64) {
    if (typeof value !== 'string') throw new TypeError('Expected a base64url string.');
    if (/\s/.test(value)) throw new SyntaxError('Invalid base64url character.');
    return /** @type {NativeFromBase64} */ (/** @type {unknown} */ (Uint8Array)).fromBase64(value, { alphabet: 'base64url' });
  }
  return decodeBase64urlFallback(value);
}

const encoder = new TextEncoder();

/** @param {BufferSource} iv @param {string} context */
export function aesGcmParameters(iv, context) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(context) };
}

/** @type {KeyUsage[]} */
const workspaceKeyUsages = ['encrypt', 'decrypt'];

/** @param {string} email */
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
 * @param {unknown} value
 */
export function accountName(value) {
  if (typeof value !== 'string') return '';
  const name = value.replace(/\s+/gu, ' ').trim();
  if (!name) return '';
  if ([...name].length > ACCOUNT_NAME_LIMIT || /[\p{Cc}@/\\:<>]/u.test(name) || /\.[\p{L}\p{N}]{2,}/u.test(name)
    || (name.match(/\p{Nd}/gu)?.length ?? 0) > ACCOUNT_NAME_DIGITS) return null;
  return name;
}

/** @param {string} email @param {string} password */
export async function deriveAccountKeys(email, password) {
  const address = normalizeAccountEmail(email);
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const root = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: encoder.encode(`noticas.account.v1:${address}`),
  }, material, 256);
  try {
    const key = await crypto.subtle.importKey('raw', root, 'HKDF', false, ['deriveKey', 'deriveBits']);
    /** @param {string} purpose */
    const params = purpose => ({
      name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(`noticas.account.v1:${purpose}`),
    });
    const [signIn, wrappingKey] = await Promise.all([
      crypto.subtle.deriveBits(params('sign-in'), key, 256),
      crypto.subtle.deriveKey(params('workspace-key'), key, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']),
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
  /** @param {string} publicKey */
  context: publicKey => `noticas.account-key.v1:${publicKey}`,
  /** @type {KeyUsage[]} */ privateUsages: ['deriveBits'],
  /** @type {KeyUsage[]} */ publicUsages: [],
};
const signingKeys = {
  algorithm: { name: 'ECDSA', namedCurve: 'P-256' },
  /** @param {string} publicKey */
  context: publicKey => `noticas.signing-key.v1:${publicKey}`,
  /** @type {KeyUsage[]} */ privateUsages: ['sign'],
  /** @type {KeyUsage[]} */ publicUsages: ['verify'],
};
// Both public keys are an uncompressed P-256 point.
const publicKeyPattern = /^v1\.([\w-]{87})$/;

/** @param {unknown} value @returns {value is string} */
export const isAccountPublicKey = value => typeof value === 'string' && publicKeyPattern.test(value);

// The device's workspace key only encrypts and decrypts, so the private key is made exportable, its bytes are
// sealed, and it is imported again for use as a key that can't be exported.
/** @param {typeof exchangeKeys | typeof signingKeys} kind @param {CryptoKey} key */
async function newKeyPair(kind, key) {
  const pair = await crypto.subtle.generateKey(kind.algorithm, true, [...kind.privateUsages, ...kind.publicUsages]);
  const publicKey = `v1.${base64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))}`;
  const secret = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(aesGcmParameters(iv, kind.context(publicKey)), key, secret);
    return { publicKey, privateKey: `v1.${base64url(iv)}.${base64url(new Uint8Array(sealed))}` };
  } finally {
    secret.fill(0);
  }
}

/** @param {typeof exchangeKeys | typeof signingKeys} kind @param {string} publicKey */
function importPublicKey(kind, publicKey) {
  const match = typeof publicKey === 'string' && publicKeyPattern.exec(publicKey);
  if (!match) throw new Error('Invalid account public key.');
  return crypto.subtle.importKey('raw', fromBase64url(match[1]), kind.algorithm, true, kind.publicUsages);
}

/**
 * @param {typeof exchangeKeys | typeof signingKeys} kind
 * @param {CryptoKey} key
 * @param {string} publicKey
 * @param {string} privateKey
 */
async function openPrivateKey(kind, key, publicKey, privateKey) {
  const match = typeof privateKey === 'string' && /^v1\.([\w-]{16})\.([\w-]+)$/.exec(privateKey);
  if (!match || !isAccountPublicKey(publicKey)) throw new Error('Invalid account key pair.');
  const secret = new Uint8Array(await crypto.subtle.decrypt(aesGcmParameters(fromBase64url(match[1]), kind.context(publicKey)), key, fromBase64url(match[2])));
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

/** @param {string} code */
export async function importRecoveryCode(code) {
  const match = /^noticas-recovery-v1\.([\w-]{43})$/.exec(code.trim());
  if (!match) throw new Error('Enter the full Noticas recovery code.');
  const bytes = fromBase64url(match[1]);
  if (base64url(bytes) !== match[1]) throw new Error('Enter the full Noticas recovery code.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
}

/** @param {CryptoKey} key @param {CryptoKey} wrappingKey @param {string} context */
export async function sealWorkspaceKey(key, wrappingKey, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, aesGcmParameters(iv, context));
  return `v1.${base64url(iv)}.${base64url(new Uint8Array(wrapped))}`;
}

/** @param {string} envelope @param {CryptoKey} wrappingKey @param {string} context */
export async function openWorkspaceKey(envelope, wrappingKey, context) {
  const match = /^v1\.([\w-]{16})\.([\w-]{64})$/.exec(envelope);
  if (!match) throw new Error('Invalid encrypted workspace key.');
  const [, iv, wrapped] = match;
  return crypto.subtle.unwrapKey('raw', fromBase64url(wrapped), wrappingKey,
    aesGcmParameters(fromBase64url(iv), context), 'AES-GCM', true, workspaceKeyUsages);
}

/** @param {CryptoKey} key */
export async function prepareDeviceKey(key) {
  const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey']);
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, 'AES-KW');
  const localKey = await crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', false, workspaceKeyUsages);
  return { localKey, wrappedKey: { wrappingKey, wrapped } };
}

/** @param {{ wrappingKey: CryptoKey, wrapped: ArrayBuffer }} wrappedKey */
export function unwrapDeviceKey({ wrappingKey, wrapped }) {
  return crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', true, workspaceKeyUsages);
}

import { createIdbStore } from './idb.js';

const keyStore = createIdbStore({ database: 'noticas-keys', storeName: 'keys', busyMessage: 'Key storage is busy.', keepOpen: false });
/** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest | void} run */
const keyTransaction = (mode, run) => keyStore.transaction(mode, run);

// Keep the stored ID used by password reset and recovery codes.
/** @param {string} owner */
const wrappedDeviceKeyId = owner => `${owner}.pairing`;

/** @param {string} owner @returns {Promise<CryptoKey | undefined>} */
export function deviceKey(owner) {
  return keyTransaction('readonly', store => store.get(owner));
}

/** @param {string} owner @param {CryptoKey} key */
export async function rememberDeviceKey(owner, key) {
  const { localKey, wrappedKey } = await prepareDeviceKey(key);
  return keyTransaction('readwrite', store => {
    const request = store.put(localKey, owner);
    store.put(wrappedKey, wrappedDeviceKeyId(owner));
    return request;
  });
}

/** @param {string} owner @returns {Promise<CryptoKey | null>} */
export async function trustedDeviceKey(owner) {
  const saved = await keyTransaction('readonly', store => store.get(wrappedDeviceKeyId(owner)));
  return saved ? unwrapDeviceKey(saved) : null;
}

/** @param {string} owner */
export function removeDeviceKey(owner) {
  return keyTransaction('readwrite', store => {
    store.delete(wrappedDeviceKeyId(owner));
    return store.delete(owner);
  });
}
