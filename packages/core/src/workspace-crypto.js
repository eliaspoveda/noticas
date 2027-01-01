import { parseBackup } from './storage.js';
import {
  encodeWorkspaceData, isNewerVersion, MAX_WORKSPACE_BYTES, NewerWorkspaceError, serializeBackup, WorkspaceLimitError, workspaceSizeError,
} from './workspace-backup.js';
import { aesGcmParameters, base64url, fromBase64url } from './auth-core.js';

export {
  ACCOUNT_NAME_LIMIT, accountName, base64url, deriveAccountKeys, deviceKey, fromBase64url, importAccountPublicKey, importRecoveryCode,
  importSigningPublicKey, isAccountPublicKey, newAccountKeyPair, newRecoveryCode, newSigningKeyPair, newWorkspaceKey, normalizeAccountEmail,
  openAccountPrivateKey, openSigningPrivateKey, openWorkspaceKey, prepareDeviceKey, rememberDeviceKey, removeDeviceKey, sealWorkspaceKey,
  trustedDeviceKey, unwrapDeviceKey,
} from './auth-core.js';

// The version of the encrypted snapshot's envelope, written as its `v2.` prefix. See NewerWorkspaceError for when
// it has to rise.
const ENVELOPE_VERSION = 2;

// Each upload carries a generation one higher than any this device has seen. It is part of the
// authenticated data, so the server cannot change it, and a lower one means an older snapshot.
export const MAX_WORKSPACE_GENERATION = 999_999_999_999_999;

// The database constraint uses the same envelope size, including the GCM tag and the longest generation.
export const MAX_WORKSPACE_CIPHERTEXT_BYTES = 'v2.'.length + String(MAX_WORKSPACE_GENERATION).length + 1 + 16 + 1
  + Math.ceil((MAX_WORKSPACE_BYTES + 16) * 4 / 3);

const decoder = new TextDecoder('utf-8', { fatal: true });

export const GZIP_COMPRESS_THRESHOLD = 512;
export const GZIP_DECOMPRESS_HEADROOM = 1024;

/** @param {Uint8Array} bytes */
const isGzip = bytes => bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

/** @param {Uint8Array} bytes @returns {Promise<Uint8Array>} */
export async function maybeGzip(bytes) {
  if (bytes.byteLength < GZIP_COMPRESS_THRESHOLD || typeof CompressionStream !== 'function') return bytes;
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(/** @type {Uint8Array<ArrayBuffer>} */ (bytes)).then(() => writer.close()).catch(() => {});
  const reader = cs.readable.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total >= bytes.byteLength) {
        writer.abort().catch(() => {});
        await reader.cancel().catch(() => {});
        return bytes;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Gunzips `bytes` if it begins with the gzip magic header (0x1f 0x8b), aborting immediately if output exceeds `maxBytes`.
 * @param {Uint8Array} bytes
 * @param {number} maxBytes
 * @param {() => Error} onLimitError
 * @returns {Promise<Uint8Array>}
 */
export async function maybeGunzip(bytes, maxBytes, onLimitError) {
  if (!isGzip(bytes)) return bytes;
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(/** @type {Uint8Array<ArrayBuffer>} */ (bytes)).then(() => writer.close()).catch(() => {});
  const reader = ds.readable.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        writer.abort().catch(() => {});
        await reader.cancel().catch(() => {});
        throw onLimitError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** @param {string} owner @param {string} revision @param {number} generation */
const workspaceContext = (owner, revision, generation) => `noticas.v2:${owner}:${revision}:${generation}`;

/**
 * @param {CryptoKey} key
 * @param {string} owner
 * @param {string} revision
 * @param {import('./model.js').Workspace} workspace
 * @returns {Promise<string>}
 */
export async function encryptWorkspace(key, owner, revision, workspace, generation = 1) {
  if (!Number.isSafeInteger(generation) || generation < 1 || generation > MAX_WORKSPACE_GENERATION) {
    throw new Error('Invalid workspace generation.');
  }
  const plaintext = await maybeGzip(encodeWorkspaceData(serializeBackup(workspace)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(aesGcmParameters(iv, workspaceContext(owner, revision, generation)), key, /** @type {Uint8Array<ArrayBuffer>} */ (plaintext));
  return `v2.${generation}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

// Returns the workspace and its generation.
/** @param {CryptoKey} key @param {string} owner @param {{ revision: string, ciphertext: string }} snapshot */
export async function decryptWorkspaceSnapshot(key, owner, { revision, ciphertext }) {
  if (ciphertext.length > MAX_WORKSPACE_CIPHERTEXT_BYTES) throw workspaceSizeError();
  const parts = ciphertext.split('.');
  // A later envelope than this one comes from a newer Noticas. It is told apart before decrypting, which
  // would fail on it the way a wrong key does.
  const envelope = /^v([1-9]\d{0,8})$/.exec(parts[0]);
  if (envelope && isNewerVersion(Number(envelope[1]), ENVELOPE_VERSION)) throw new NewerWorkspaceError();
  const [version, generationText, iv, payload, extra] = parts;
  if (version !== 'v2' || !/^[1-9]\d{0,14}$/.test(generationText ?? '') || !/^[\w-]{16}$/.test(iv ?? '') || !/^[\w-]+$/.test(payload ?? '') || extra !== undefined) {
    throw new Error('Unrecognized encrypted workspace.');
  }
  const generation = Number(generationText);
  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt(aesGcmParameters(fromBase64url(iv), workspaceContext(owner, revision, generation)), key, fromBase64url(payload)),
  );
  // Once the key has opened the snapshot, a Noticas holding that key saved it. A workspace that fails this version's
  // checks then comes from a later one, as when a limit was raised without a new format version: it is reported as
  // newer, so the device asks for an update and leaves it alone, rather than taking the key for the wrong one.
  try {
    const plaintext = await maybeGunzip(decrypted, MAX_WORKSPACE_BYTES + GZIP_DECOMPRESS_HEADROOM, workspaceSizeError);
    const workspace = parseBackup(decoder.decode(plaintext));
    const updatedAt = workspace?.updatedAt !== undefined && Number.isSafeInteger(workspace.updatedAt) && workspace.updatedAt > 0 ? workspace.updatedAt : null;
    if (workspace && 'updatedAt' in workspace) delete workspace.updatedAt;
    return updatedAt !== null ? { workspace, generation, updatedAt } : { workspace, generation };
  } catch (error) {
    if (error instanceof WorkspaceLimitError) throw error;
    throw new NewerWorkspaceError();
  }
}
