// The keys of a shared list. A list shared between accounts is encrypted with a random key of its own, the list
// key, and each person on the list holds a grant: the list key wrapped for their account's public key and signed
// by the list's owner. Removing someone means a new list key under the next epoch, granted to those who stay.
//
// The server stores the ciphertext and the grants and can read neither. What it could still do is hand out a grant
// of its own, or serve an old ciphertext or grant whose key a removed person holds. So a device checks every grant
// against the owner and signing key it pinned when it accepted the list, and refuses anything below the highest
// epoch it has accepted, its epoch floor.
import { isNewerVersion, NewerWorkspaceError, WorkspaceLimitError } from './workspace-backup.js';
import {
  base64url, fromBase64url, GZIP_DECOMPRESS_HEADROOM, importAccountPublicKey, importSigningPublicKey,
  isAccountPublicKey, MAX_WORKSPACE_GENERATION, maybeGunzip, maybeGzip,
} from './workspace-crypto.js';

/** @import { Untrusted } from './model.js' */

/**
 * @typedef {{ listId: string, epoch: number, ownerId: string, recipientId: string, recipientPublicKey: string, role: string }} GrantSubject
 * @typedef {{ listId: string, epoch: number, fromOwner: string, toOwner: string, toPublicKey: string }} HandoverSubject
 */

// The owner holds a grant too, signed by itself, so each of its devices gets the list key the way a member's does.
const LIST_ROLES = Object.freeze(['owner', 'editor', 'viewer']);
// Everyone the owner invites to a shared category can edit it.
const CATEGORY_ROLES = Object.freeze(['owner', 'editor']);
/** @param {string} kind */
const rolesOf = kind => kind === 'category' ? CATEGORY_ROLES : LIST_ROLES;
// The database keeps the epoch as an integer.
export const MAX_LIST_EPOCH = 2_147_483_647;

// A shared list's envelope is the workspace's, `v2.<generation>.<iv>.<ciphertext>`.
const ENVELOPE_VERSION = 2;
// TODO: the size of a shared list is still undecided. The database constraint uses the same number.
export const MAX_SHARED_LIST_CIPHERTEXT_BYTES = 512 * 1024;
// What fits in that envelope: the list's JSON, before the 16-byte GCM tag and the base64url encoding, with the
// longest generation. About 384 KiB.
export const MAX_SHARED_LIST_BYTES = Math.floor(
  (MAX_SHARED_LIST_CIPHERTEXT_BYTES - ('v2.'.length + String(MAX_WORKSPACE_GENERATION).length + 1 + 16 + 1)) * 3 / 4,
) - 16;
export const SHARED_LIST_SIZE_ERROR = 'This shared list is full. Delete some of its tasks, completed ones included, to make room.';
const sharedListSizeError = () => new WorkspaceLimitError(SHARED_LIST_SIZE_ERROR, { code: 'shared-size' });

/** A grant or ciphertext from an epoch below the one this device has already accepted for the list. */
export class StaleListEpochError extends Error {
  constructor() { super('This shared list key is older than the one already in use.'); }
}

/**
 * A shared list whose contents opened with its key and can't be read: someone who holds the key saved them, so
 * the key is right and the list is not. Anyone who can edit a list can save such contents for everyone on it, so
 * a device shows that one list as unavailable and carries on with the rest. It is not NewerWorkspaceError, which
 * asks for an update of Noticas: here another person's device is the likelier cause.
 */
export class InvalidSharedListError extends Error {
  constructor(message = 'This shared list’s contents can’t be read.') { super(message); }
}

/** A grant that the pinned owner didn't sign as it stands, or that isn't a grant at all. */
export class ListGrantError extends Error {
  constructor(message = 'This shared list key was not issued by the list’s owner.') { super(message); }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
// Every part of a context string below has a fixed alphabet without `:` or a line break, so no two sets of values
// give the same string.
/** @param {unknown} value */
const isId = value => typeof value === 'string' && idPattern.test(value);
/** @param {Untrusted} value */
const isEpoch = value => Number.isSafeInteger(value) && value >= 1 && value <= MAX_LIST_EPOCH;
/** @param {Untrusted} value */
const isGeneration = value => Number.isSafeInteger(value) && value >= 1 && value <= MAX_WORKSPACE_GENERATION;

/** @type {KeyUsage[]} */
const listKeyUsages = ['encrypt', 'decrypt'];

/**
 * A new list key. A list starts at epoch 1, and each change of key takes the next one.
 * @returns {Promise<{ key: CryptoKey, epoch: number }>}
 */
export async function newListKey(epoch = 1) {
  if (!isEpoch(epoch)) throw new Error('Invalid shared list epoch.');
  return { key: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, listKeyUsages), epoch };
}

/** @param {BufferSource} iv @param {{ listId: string, revision: string, generation: number, epoch: number }} version */
function listParameters(iv, { listId, revision, generation, epoch }, kind = 'list') {
  if (!isId(listId) || !isId(revision) || !isGeneration(generation) || !isEpoch(epoch)) throw new Error('Invalid shared list.');
  return {
    name: 'AES-GCM', iv,
    additionalData: encoder.encode(`noticas.shared-${kind}.v1:${listId}:${revision}:${generation}:${epoch}`),
  };
}

/**
 * Encrypts a shared list's contents. Its ID, revision, generation and epoch are authenticated with it, so the
 * server can't pass one list or version off as another.
 * @param {CryptoKey} key the list key
 * @param {{ listId: string, revision: string, generation: number, epoch: number }} version
 * @param {unknown} list anything JSON holds
 */
export async function encryptSharedList(key, version, list) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const parameters = listParameters(iv, version);
  const text = JSON.stringify(list);
  if (text === undefined) throw new Error('Invalid shared list.');
  if (text.length > MAX_SHARED_LIST_BYTES) throw sharedListSizeError();
  const raw = encoder.encode(text);
  if (raw.byteLength > MAX_SHARED_LIST_BYTES) throw sharedListSizeError();
  const plaintext = await maybeGzip(raw);
  const ciphertext = await crypto.subtle.encrypt(parameters, key, /** @type {Uint8Array<ArrayBuffer>} */ (plaintext));
  return `v2.${version.generation}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

/**
 * Opens a shared list's row. Returns its contents, which the caller still has to check as it checks any data
 * written by someone else, and its generation. Contents that are not JSON at all throw InvalidSharedListError.
 * @param {CryptoKey} key the list key of the row's epoch
 * @param {{ listId: string, revision: string, epoch: number, ciphertext: string }} row
 * @param {number} epochFloor the highest epoch this device has accepted for the list
 */
export async function decryptSharedList(key, { listId, revision, epoch, ciphertext }, epochFloor = 1) {
  if (!isEpoch(epoch) || !isEpoch(epochFloor)) throw new Error('Invalid shared list epoch.');
  if (epoch < epochFloor) throw new StaleListEpochError();
  if (typeof ciphertext !== 'string') throw new Error('Unrecognized encrypted shared list.');
  if (ciphertext.length > MAX_SHARED_LIST_CIPHERTEXT_BYTES) throw sharedListSizeError();
  const [version, generationText, iv, payload, extra] = ciphertext.split('.');
  // A later envelope comes from a newer Noticas. It is told apart before decrypting, which would fail on it the
  // way a wrong key does.
  const envelope = /^v([1-9]\d{0,8})$/.exec(version);
  if (envelope && isNewerVersion(Number(envelope[1]), ENVELOPE_VERSION)) throw new NewerWorkspaceError();
  if (version !== 'v2' || !/^[1-9]\d{0,14}$/.test(generationText ?? '') || !/^[\w-]{16}$/.test(iv ?? '') || !/^[\w-]+$/.test(payload ?? '') || extra !== undefined) {
    throw new Error('Unrecognized encrypted shared list.');
  }
  const generation = Number(generationText);
  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt(
      listParameters(fromBase64url(iv), { listId, revision, generation, epoch }), key, fromBase64url(payload)),
  );
  let plaintext;
  try {
    plaintext = await maybeGunzip(decrypted, MAX_SHARED_LIST_BYTES + GZIP_DECOMPRESS_HEADROOM, sharedListSizeError);
  } catch (error) {
    if (error instanceof WorkspaceLimitError) throw error;
    throw new InvalidSharedListError();
  }
  let list;
  try { list = JSON.parse(decoder.decode(plaintext)); }
  catch { throw new InvalidSharedListError(); }
  return { list, generation };
}

// A grant's wrapped key carries the one-time public key it was wrapped with: `v1.<ephemeral key>.<iv>.<key>`.
const wrappedKeyPattern = /^v1\.([\w-]{87})\.([\w-]{16})\.([\w-]{64})$/;
const signaturePattern = /^v1\.([\w-]{86})$/;
const signing = { name: 'ECDSA', hash: 'SHA-256' };

// What a grant says. A role of owner belongs to the owner's own grant and to no other.
/** @param {GrantSubject} grant */
function isGrantSubject({ listId, epoch, ownerId, recipientId, recipientPublicKey, role }, kind = 'list') {
  return isId(listId) && isEpoch(epoch) && isId(ownerId) && isId(recipientId) && isAccountPublicKey(recipientPublicKey)
    && rolesOf(kind).includes(role) && (role === 'owner') === (recipientId === ownerId);
}

// The key that wraps the list key for one person: the secret the one-time key and theirs agree on, bound to the
// list, the epoch and the person, so a wrapped key opens only as the grant it was made for.
/** @param {Omit<GrantSubject, 'ownerId' | 'role'>} grant @param {string} ephemeralKey */
const wrappingContext = ({ listId, epoch, recipientId, recipientPublicKey }, ephemeralKey, kind = 'list') =>
  `noticas.${kind}-grant.v1:${listId}:${epoch}:${recipientId}:${recipientPublicKey}:v1.${ephemeralKey}`;

/** @param {CryptoKey} privateKey @param {CryptoKey} publicKey @param {string} context @param {KeyUsage} usage */
async function wrappingKey(privateKey, publicKey, context, usage) {
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  try {
    const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(context) },
      material, { name: 'AES-GCM', length: 256 }, false, [usage]);
  } finally {
    new Uint8Array(secret).fill(0);
  }
}

// What the owner signs: everything the grant says and the wrapped key itself, which holds the one-time public key.
// The first line names the format and its version, so the signature can't be taken for one over anything else.
/** @param {GrantSubject} grant @param {string} wrappedKey */
const signedGrant = ({ listId, epoch, ownerId, recipientId, recipientPublicKey, role }, wrappedKey, kind = 'list') => encoder.encode([
  `noticas.${kind}-grant.signature.v1`, listId, epoch, ownerId, recipientId, recipientPublicKey, role, wrappedKey,
].join('\n'));

/**
 * Gives someone a list's key: wraps it for their public key and signs the grant as the list's owner.
 * @param {{
 *   listKey: CryptoKey, listId: string, epoch: number, ownerId: string, signingKey: CryptoKey,
 *   recipientId: string, recipientPublicKey: string, role: string, kind?: string,
 * }} grant `signingKey` is the owner's private signing key, and `recipientPublicKey` the public key as the
 *   recipient's account stores it
 * @returns {Promise<{ wrappedKey: string, signature: string }>}
 */
export async function makeListGrant({ listKey, signingKey, kind = 'list', ...subject }) {
  if (!isGrantSubject(subject, kind)) throw new Error('Invalid shared list grant.');
  const recipientKey = await importAccountPublicKey(subject.recipientPublicKey);
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const ephemeralKey = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey)));
  const context = wrappingContext(subject, ephemeralKey, kind);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey('raw', listKey, await wrappingKey(ephemeral.privateKey, recipientKey, context, 'wrapKey'),
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) });
  const wrappedKey = `v1.${ephemeralKey}.${base64url(iv)}.${base64url(new Uint8Array(wrapped))}`;
  const signature = await crypto.subtle.sign(signing, signingKey, signedGrant(subject, wrappedKey, kind));
  return { wrappedKey, signature: `v1.${base64url(new Uint8Array(signature))}` };
}

/**
 * Checks that the pinned owner signed a grant exactly as it stands: this list, epoch, recipient and role, and this
 * wrapped key. Throws ListGrantError for a grant the owner didn't sign, and StaleListEpochError for one the owner
 * did sign for an epoch below the floor. The signature is checked first, so a row the server made up is never
 * reported as an old key of the owner's.
 * @param {{
 *   listId: string, ownerId: string, ownerSigningKey: string, recipientId: string, recipientPublicKey: string,
 *   epoch: number, role: string, wrappedKey: string, signature: string, epochFloor?: number, kind?: string,
 * }} grant `ownerId` and `ownerSigningKey` are the ones pinned for the list, not ones the server names now
 */
export async function verifyListGrant({ ownerSigningKey, wrappedKey, signature, epochFloor = 1, kind = 'list', ...subject }) {
  if (!isEpoch(epochFloor)) throw new Error('Invalid shared list epoch.');
  const signed = typeof signature === 'string' && signaturePattern.exec(signature);
  if (!isGrantSubject(subject, kind) || !signed || typeof wrappedKey !== 'string' || !wrappedKeyPattern.test(wrappedKey)) {
    throw new ListGrantError();
  }
  const key = await importSigningPublicKey(ownerSigningKey);
  if (!await crypto.subtle.verify(signing, key, fromBase64url(signed[1]), signedGrant(subject, wrappedKey, kind))) {
    throw new ListGrantError();
  }
  if (subject.epoch < epochFloor) throw new StaleListEpochError();
}

/**
 * Checks a grant as verifyListGrant does, then opens it with the recipient's private key. Only the owner's copy of
 * the list key can be exported, which wrapping it for someone else needs.
 * @param {{
 *   listId: string, ownerId: string, ownerSigningKey: string, recipientId: string, recipientPublicKey: string,
 *   epoch: number, role: string, wrappedKey: string, signature: string, epochFloor?: number, privateKey: CryptoKey, kind?: string,
 * }} grant
 * @returns {Promise<{ key: CryptoKey, epoch: number, role: string }>}
 */
export async function openListGrant({ privateKey, ...grant }) {
  await verifyListGrant(grant);
  const [, ephemeralKey, iv, wrapped] = /** @type {RegExpExecArray} */ (wrappedKeyPattern.exec(grant.wrappedKey));
  const context = wrappingContext(grant, ephemeralKey, grant.kind ?? 'list');
  let key;
  try {
    const ephemeral = await crypto.subtle.importKey('raw', fromBase64url(ephemeralKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    key = await crypto.subtle.unwrapKey('raw', fromBase64url(wrapped), await wrappingKey(privateKey, ephemeral, context, 'unwrapKey'),
      { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: encoder.encode(context) },
      'AES-GCM', grant.role === 'owner' || grant.kind === 'category', listKeyUsages);
  } catch {
    // The owner signed it, but it doesn't open: it was wrapped for another key than this account's.
    throw new ListGrantError('This shared list key could not be opened.');
  }
  return { key, epoch: grant.epoch, role: grant.role };
}

// A handover is what a list's owner signs when the list passes to someone else. It can hold ten people's
// addresses and keys many times over; the database keeps the same limit.
const MAX_HANDOVER_BYTES = 32768;
const MAX_HANDOVER_MEMBERS = 20;
const HANDOVER_LIFETIME_MS = 7 * 86_400_000;
const challengePattern = /^[\w-]{43}$/;
// The first line names the format and its version, as a grant's does.
/** @param {string} payload */
const signedHandover = payload => encoder.encode(`noticas.list-handover.signature.v1\n${payload}`);
/** @param {string} payload @param {string} challenge */
const signedHandoverAcceptance = (payload, challenge) => encoder.encode(`noticas.list-handover.accept.v1\n${payload}\n${challenge}`);
/** @param {HandoverSubject} handover @param {string} ephemeralKey */
const handoverChallengeContext = ({ listId, epoch, fromOwner, toOwner, toPublicKey }, ephemeralKey) =>
  `noticas.handover-challenge.v1:${listId}:${epoch}:${fromOwner}:${toOwner}:${toPublicKey}:v1.${ephemeralKey}`;
/** @param {import('./model.js').Untrusted} member */
const isHandoverMember = member => !!member && typeof member === 'object' && typeof member.id === 'string' && member.id.length <= 400
  && typeof member.email === 'string' && member.email.length <= 320 && ['editor', 'viewer'].includes(member.role)
  && (member.pending === undefined ? isId(member.id) && isAccountPublicKey(member.publicKey) : Number.isFinite(member.pending));
/** @param {import('./model.js').Untrusted} handover */
function isHandover(handover) {
  const version = handover?.v;
  const v2Ok = version === 1 || (version === 2 && Number.isSafeInteger(handover.expiresAt) && handover.expiresAt > 0
    && typeof handover.challengeHash === 'string' && challengePattern.test(handover.challengeHash));
  return !!handover && typeof handover === 'object' && v2Ok && isId(handover.list) && isEpoch(handover.epoch)
    && isId(handover.from) && isId(handover.to) && handover.from !== handover.to && isAccountPublicKey(handover.signingKey)
    && Array.isArray(handover.members) && handover.members.length <= MAX_HANDOVER_MEMBERS && handover.members.every(isHandoverMember)
    // The new owner is one of the people the list was shared with, and can edit it.
    && handover.members.some((/** @type {import('./model.js').PinnedMember} */ member) => member.id === handover.to && member.pending === undefined && member.role === 'editor');
}

/** @param {BufferSource} challengeBytes @param {HandoverSubject} subject */
async function wrapHandoverChallenge(challengeBytes, subject) {
  const recipientKey = await importAccountPublicKey(subject.toPublicKey);
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const ephemeralKey = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey)));
  const context = handoverChallengeContext(subject, ephemeralKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await wrappingKey(ephemeral.privateKey, recipientKey, context, 'encrypt');
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, challengeBytes);
  return `v1.${ephemeralKey}.${base64url(iv)}.${base64url(new Uint8Array(encrypted))}`;
}

/** @param {unknown} wrappedChallenge @param {CryptoKey} privateKey @param {HandoverSubject} subject */
async function unwrapHandoverChallenge(wrappedChallenge, privateKey, subject) {
  const parts = typeof wrappedChallenge === 'string' && wrappedKeyPattern.exec(wrappedChallenge);
  if (!parts) throw new ListGrantError();
  const [, ephemeralKey, iv, encrypted] = parts;
  const context = handoverChallengeContext(subject, ephemeralKey);
  try {
    const ephemeral = await crypto.subtle.importKey('raw', fromBase64url(ephemeralKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const key = await wrappingKey(privateKey, ephemeral, context, 'decrypt');
    const plain = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: encoder.encode(context) }, key, fromBase64url(encrypted)));
    if (plain.byteLength !== 32) throw new ListGrantError();
    return plain;
  } catch {
    throw new ListGrantError();
  }
}

/**
 * Passes a list on: its owner signs who owns it from now on, the key that person signs with, an expiry,
 * a challenge hash (wrapped to the heir's pinned ECDH public key), and the people on the list as the owner's
 * record has them. The heir must decrypt the challenge and co-sign before any device accepts the handover.
 * @param {{
 *   signingKey: CryptoKey, listId: string, epoch: number, fromOwner: string, toOwner: string, toSigningKey: string,
 *   toPublicKey?: string, expiresAt?: number,
 *   members: import('./model.js').PinnedMember[],
 * }} handover
 * @returns {Promise<{ payload: string, signature: string, wrappedChallenge: string }>}
 */
export async function makeListHandover({
  signingKey, listId, epoch, fromOwner, toOwner, toSigningKey, toPublicKey, expiresAt = Date.now() + HANDOVER_LIFETIME_MS, members,
}) {
  const normalizedMembers = members.map(({ id, email, role, publicKey, pending, emailed }) => pending === undefined
    ? { id, email, role, publicKey } : { id, email, role, pending, ...(emailed === undefined ? {} : { emailed }) });
  const recipientPublicKey = toPublicKey ?? members.find(member => member.id === toOwner && member.pending === undefined)?.publicKey;
  if (!isAccountPublicKey(recipientPublicKey)) throw new Error('Invalid shared list handover.');
  const challengeBytes = crypto.getRandomValues(new Uint8Array(32));
  const challengeHash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', challengeBytes)));
  const handover = {
    v: 2, list: listId, epoch, from: fromOwner, to: toOwner, signingKey: toSigningKey,
    expiresAt: Math.floor(expiresAt), challengeHash, members: normalizedMembers,
  };
  const payload = JSON.stringify(handover);
  if (!isHandover(handover) || encoder.encode(payload).byteLength > MAX_HANDOVER_BYTES) throw new Error('Invalid shared list handover.');
  const wrappedChallenge = await wrapHandoverChallenge(challengeBytes, { listId, epoch, fromOwner, toOwner, toPublicKey: recipientPublicKey });
  challengeBytes.fill(0);
  const signature = await crypto.subtle.sign(signing, signingKey, signedHandover(payload));
  return { payload, signature: `v1.${base64url(new Uint8Array(signature))}`, wrappedChallenge };
}

/**
 * Verifies a handover request and produces the heir's co-signature and decrypted challenge.
 * @param {{
 *   payload: string, signature: string, wrappedChallenge?: string | null,
 *   listId: string, fromOwner: string, fromSigningKey: string,
 *   toOwner: string, toPublicKey: string, toSigningPublicKey: string,
 *   privateKey: CryptoKey, signingKey: CryptoKey, now?: number,
 * }} request
 * @returns {Promise<{ handover: Awaited<ReturnType<typeof openListHandover>>, toSignature: string | null, challenge: string | null }>}
 */
export async function acceptListHandover({
  payload, signature, wrappedChallenge, listId, fromOwner, fromSigningKey,
  toOwner, toPublicKey, toSigningPublicKey, privateKey, signingKey, now = Date.now(),
}) {
  const handover = await openListHandover({
    payload, signature, listId, fromOwner, fromSigningKey, requireAcceptance: false,
  });
  if (handover.to !== toOwner || handover.signingKey !== toSigningPublicKey) throw new ListGrantError();
  if (handover.v !== 2) return { handover, toSignature: null, challenge: null };
  if ((handover.expiresAt ?? 0) <= now) throw new ListGrantError();
  const challengeBytes = await unwrapHandoverChallenge(wrappedChallenge, privateKey, {
    listId, epoch: handover.epoch, fromOwner, toOwner, toPublicKey,
  });
  const hash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', challengeBytes)));
  if (hash !== handover.challengeHash) {
    challengeBytes.fill(0);
    throw new ListGrantError();
  }
  const challenge = base64url(challengeBytes);
  challengeBytes.fill(0);
  const rawSig = await crypto.subtle.sign(signing, signingKey, signedHandoverAcceptance(payload, challenge));
  return { handover, toSignature: `v1.${base64url(new Uint8Array(rawSig))}`, challenge };
}

/**
 * Checks that the owner pinned for a list signed a handover exactly as it stands, for this list and from
 * themself, and for v2 handovers that the heir decrypted the pinned-key challenge and co-signed it.
 * @param {{
 *   payload: string, signature: string, toSignature?: string | null, challenge?: string | null,
 *   listId: string, fromOwner: string, fromSigningKey: string, requireAcceptance?: boolean,
 * }} handover
 * @returns {Promise<{ v: number, epoch: number, to: string, signingKey: string, members: import('./model.js').PinnedMember[], expiresAt?: number, challengeHash?: string }>}
 */
export async function openListHandover({
  payload, signature, toSignature = null, challenge = null, listId, fromOwner, fromSigningKey, requireAcceptance = true,
}) {
  const signed = typeof signature === 'string' && signaturePattern.exec(signature);
  if (!signed || typeof payload !== 'string' || payload.length > MAX_HANDOVER_BYTES) throw new ListGrantError();
  const key = await importSigningPublicKey(fromSigningKey);
  if (!await crypto.subtle.verify(signing, key, fromBase64url(signed[1]), signedHandover(payload))) throw new ListGrantError();
  let handover;
  try { handover = JSON.parse(payload); } catch { throw new ListGrantError(); }
  if (!isHandover(handover) || handover.list !== listId || handover.from !== fromOwner) throw new ListGrantError();
  if (handover.v === 2 && requireAcceptance) {
    const accepted = typeof toSignature === 'string' && signaturePattern.exec(toSignature);
    if (!accepted || typeof challenge !== 'string' || !challengePattern.test(challenge)) throw new ListGrantError();
    const challengeBytes = fromBase64url(challenge);
    if (challengeBytes.byteLength !== 32) throw new ListGrantError();
    const hash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', challengeBytes)));
    if (hash !== handover.challengeHash) throw new ListGrantError();
    const heirKey = await importSigningPublicKey(handover.signingKey);
    if (!await crypto.subtle.verify(signing, heirKey, fromBase64url(accepted[1]), signedHandoverAcceptance(payload, challenge))) {
      throw new ListGrantError();
    }
  }
  return {
    v: handover.v, epoch: handover.epoch, to: handover.to, signingKey: handover.signingKey, members: handover.members,
    ...(handover.v === 2 ? { expiresAt: handover.expiresAt, challengeHash: handover.challengeHash } : {}),
  };
}

// A shared category's content is small: its name, icon, the order of its lists and their keys.
export const MAX_SHARED_CATEGORY_BYTES = 64 * 1024;
export const SHARED_CATEGORY_SIZE_ERROR = 'This shared category is full.';

/**
 * A category's grant: its key wrapped for one person and signed by its owner, as a list's grant, under context
 * words of its own, so a category's grant can never be taken for a list's or the other way round. Everyone in a
 * category can edit it, and every editor can export the category key: adding a list writes its key into the
 * category's content, which anyone who can edit does.
 * @param {{ categoryKey: CryptoKey, categoryId: string, epoch: number, ownerId: string, signingKey: CryptoKey,
 *   recipientId: string, recipientPublicKey: string, role: string }} grant
 */
export function makeCategoryGrant({ categoryKey, categoryId, ...grant }) {
  return makeListGrant({ ...grant, listKey: categoryKey, listId: categoryId, kind: 'category' });
}

/**
 * @param {{ categoryId: string, ownerId: string, ownerSigningKey: string, recipientId: string, recipientPublicKey: string,
 *   epoch: number, role: string, wrappedKey: string, signature: string, epochFloor?: number, privateKey: CryptoKey }} grant
 */
export function openCategoryGrant({ categoryId, ...grant }) {
  return openListGrant({ ...grant, listId: categoryId, kind: 'category' });
}

/**
 * Checks that the pinned owner signed a category's grant exactly as it stands, as verifyListGrant does for a list's.
 * @param {{ categoryId: string, ownerId: string, ownerSigningKey: string, recipientId: string, recipientPublicKey: string,
 *   epoch: number, role: string, wrappedKey: string, signature: string, epochFloor?: number }} grant
 */
export function verifyCategoryGrant({ categoryId, ...grant }) {
  return verifyListGrant({ ...grant, listId: categoryId, kind: 'category' });
}

/**
 * Encrypts a shared category's content, bound to its ID, revision, generation and epoch.
 * @param {CryptoKey} key @param {{ categoryId: string, revision: string, generation: number, epoch: number }} version @param {unknown} content
 */
export async function encryptSharedCategory(key, { categoryId, revision, generation, epoch }, content) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const parameters = listParameters(iv, { listId: categoryId, revision, generation, epoch }, 'category');
  const text = JSON.stringify(content);
  if (text === undefined) throw new Error('Invalid shared category.');
  const raw = encoder.encode(text);
  if (raw.byteLength > MAX_SHARED_CATEGORY_BYTES) throw new WorkspaceLimitError(SHARED_CATEGORY_SIZE_ERROR, { code: 'shared-size' });
  const plaintext = await maybeGzip(raw);
  const ciphertext = await crypto.subtle.encrypt(parameters, key, /** @type {Uint8Array<ArrayBuffer>} */ (plaintext));
  return `v2.${generation}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

/**
 * Opens a shared category's row, as decryptSharedList opens a list's.
 * @param {CryptoKey} key
 * @param {{ categoryId: string, revision: string, epoch: number, ciphertext: string }} row
 */
export async function decryptSharedCategory(key, { categoryId, revision, epoch, ciphertext }, epochFloor = 1) {
  if (!isEpoch(epoch) || !isEpoch(epochFloor)) throw new Error('Invalid shared category epoch.');
  if (epoch < epochFloor) throw new StaleListEpochError();
  if (typeof ciphertext !== 'string' || ciphertext.length > 2 * MAX_SHARED_CATEGORY_BYTES) throw new InvalidSharedListError('Unrecognized encrypted shared category.');
  const [version, generationText, iv, payload, extra] = ciphertext.split('.');
  const envelope = /^v([1-9]\d{0,8})$/.exec(version);
  if (envelope && isNewerVersion(Number(envelope[1]), ENVELOPE_VERSION)) throw new NewerWorkspaceError();
  if (version !== 'v2' || !/^[1-9]\d{0,14}$/.test(generationText ?? '') || !/^[\w-]{16}$/.test(iv ?? '') || !/^[\w-]+$/.test(payload ?? '') || extra !== undefined) {
    throw new InvalidSharedListError('Unrecognized encrypted shared category.');
  }
  const generation = Number(generationText);
  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt(
      listParameters(fromBase64url(iv), { listId: categoryId, revision, generation, epoch }, 'category'), key, fromBase64url(payload)),
  );
  let plaintext;
  try {
    plaintext = await maybeGunzip(
      decrypted,
      MAX_SHARED_CATEGORY_BYTES + GZIP_DECOMPRESS_HEADROOM,
      () => new InvalidSharedListError(),
    );
  } catch {
    throw new InvalidSharedListError();
  }
  let content;
  try { content = JSON.parse(decoder.decode(plaintext)); }
  catch { throw new InvalidSharedListError(); }
  return { content, generation };
}

/** A list key as a shared category's content keeps it. @param {CryptoKey} key */
export async function exportListKey(key) {
  return base64url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

/** A list key from a shared category's content. Null for anything that isn't one. @param {unknown} text */
export async function importListKey(text) {
  if (typeof text !== 'string' || !/^[\w-]{43}$/.test(text)) return null;
  try {
    return await crypto.subtle.importKey('raw', fromBase64url(text), 'AES-GCM', true, listKeyUsages);
  } catch {
    return null;
  }
}
