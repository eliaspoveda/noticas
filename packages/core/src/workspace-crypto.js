import { parseBackup } from './storage.js';
import { encodeWorkspaceData, MAX_WORKSPACE_BYTES, serializeBackup, WORKSPACE_SIZE_ERROR, WorkspaceLimitError } from './workspace-backup.js';

// The database constraint uses the same envelope size, including the GCM tag.
export const MAX_WORKSPACE_CIPHERTEXT_BYTES = 'v1.'.length + 16 + 1 + Math.ceil((MAX_WORKSPACE_BYTES + 16) * 4 / 3);

function encode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const randomSecret = () => encode(crypto.getRandomValues(new Uint8Array(32)));
export const newRecoveryKey = () => 'noticas-v1.' + randomSecret();

export async function importRecoveryKey(value, extractable = false) {
  const match = /^noticas-v1\.([\w-]{43})$/.exec(value.trim());
  if (!match) throw new Error('Enter the full Noticas recovery key.');
  const bytes = decode(match[1]);
  if (encode(bytes) !== match[1]) throw new Error('Check the recovery key and try again.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', extractable, ['encrypt', 'decrypt']);
}

function parameters(iv, context) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(context) };
}

export async function encryptWorkspace(key, owner, revision, workspace) {
  const plaintext = encodeWorkspaceData(serializeBackup(workspace));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(parameters(iv, `noticas.v1:${owner}:${revision}`), key, plaintext);
  return `v1.${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

export async function decryptWorkspace(key, owner, { revision, ciphertext }) {
  if (ciphertext.length > MAX_WORKSPACE_CIPHERTEXT_BYTES) throw new WorkspaceLimitError(WORKSPACE_SIZE_ERROR);
  const [version, iv, payload, extra] = ciphertext.split('.');
  if (version !== 'v1' || iv?.length !== 16 || !payload || extra !== undefined) throw new Error('Unrecognized encrypted workspace.');
  const plaintext = await crypto.subtle.decrypt(parameters(decode(iv), `noticas.v1:${owner}:${revision}`), key, decode(payload));
  return parseBackup(decoder.decode(plaintext));
}

const workspaceKeyUsages = ['encrypt', 'decrypt'];

export function normalizeAccountEmail(email) {
  return email.trim().toLowerCase();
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
    return { credential: `N1!${encode(new Uint8Array(signIn))}`, wrappingKey };
  } finally {
    new Uint8Array(root).fill(0);
  }
}

export function newWorkspaceKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, workspaceKeyUsages);
}

export const newRecoveryCode = () => `noticas-recovery-v1.${randomSecret()}`;

export async function importRecoveryCode(code) {
  const match = /^noticas-recovery-v1\.([\w-]{43})$/.exec(code.trim());
  if (!match) throw new Error('Enter the full Noticas recovery code.');
  const bytes = decode(match[1]);
  if (encode(bytes) !== match[1]) throw new Error('Enter the full Noticas recovery code.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
}

export async function sealWorkspaceKey(key, wrappingKey, context) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, parameters(iv, context));
  return `v1.${encode(iv)}.${encode(new Uint8Array(wrapped))}`;
}

export async function openWorkspaceKey(envelope, wrappingKey, context) {
  const match = /^v1\.([\w-]{16})\.([\w-]{64})$/.exec(envelope);
  if (!match) throw new Error('Invalid encrypted workspace key.');
  const [, iv, wrapped] = match;
  return crypto.subtle.unwrapKey('raw', decode(wrapped), wrappingKey,
    parameters(decode(iv), context), 'AES-GCM', true, workspaceKeyUsages);
}

export async function prepareDeviceKey(key) {
  const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey']);
  const wrapped = await crypto.subtle.wrapKey('raw', key, wrappingKey, 'AES-KW');
  const pairing = { wrappingKey, wrapped };
  const localKey = await crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', false, workspaceKeyUsages);
  return { localKey, pairing };
}

export function unwrapDeviceKey({ wrappingKey, wrapped }) {
  return crypto.subtle.unwrapKey('raw', wrapped, wrappingKey, 'AES-KW', 'AES-GCM', true, workspaceKeyUsages);
}

export async function sealPairingKey(key, owner, { id, secret }) {
  const transferKey = await crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['wrapKey']);
  return sealWorkspaceKey(key, transferKey, `noticas.pair.v1:${owner}:${id}`);
}

export async function openPairingKey(envelope, owner, { id, secret }) {
  const transferKey = await crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['unwrapKey']);
  return openWorkspaceKey(envelope, transferKey, `noticas.pair.v1:${owner}:${id}`);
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

// IndexedDB can remember a non-extractable CryptoKey across offline reloads.
export function deviceKey(owner, key, pairing) {
  return keyTransaction(key ? 'readwrite' : 'readonly', store => {
    const request = key ? store.put(key, owner) : store.get(owner);
    if (pairing) store.put(pairing, `${owner}.pairing`);
    return request;
  });
}

export function removeDeviceKey(owner) {
  return keyTransaction('readwrite', store => {
    store.delete(`${owner}.pairing`);
    return store.delete(owner);
  });
}
