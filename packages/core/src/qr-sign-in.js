import { base64url, fromBase64url } from './workspace-crypto.js';

// Signing in by QR code, whichever device has the camera.
//
// One device shows a code and the other scans it. Either can be the one signing in: the device signing in shows a
// code for a signed-in device to scan, or a signed-in device shows a code for the device signing in to scan.
//
// A code holds a random ID, a secret, and a commitment to a public key made for this one sign-in: its hash, not the
// key. The device that scans it makes its own key pair and sends its public key (the hello); the device showing the
// code then sends the key it committed to (the reveal). Both are sealed with the code's secret, so the server can't
// read or swap them. From the ID and the two public keys each device works out the same six digits and shows them,
// and the person on the signed-in device says whether the two screens match before anything else is sent.
//
// The digits can't be steered. Whoever shows a code fixed its key before the scanner's key existed, and whoever scans
// one chose its key before seeing the key behind the code. So someone who photographed a code and answers it first,
// or who stands between two devices with a code of their own on each side, ends up with digits they could not pick:
// the two honest screens match one time in a million.
//
// After the person confirms, the signed-in device seals a one-time sign-in token and the workspace key with the two
// keys the digits came from, and the device signing in refuses an answer sealed with any other. Private keys never
// leave their devices.

const REQUEST_PREFIX = 'noticas-sign-in-v2';
const OFFER_PREFIX = 'noticas-sign-in-offer-v2';
// Codes from before the two screens compared digits. Nothing answers them now.
const OLD_PREFIX = /^noticas-sign-in(-offer)?-v1\.[\w-]{22}\.[\w-]+$/;
const ENVELOPE_PREFIX = 'v1';
const INFO = 'noticas.qr-sign-in.v2';
const HELLO_INFO = 'noticas.qr-sign-in.hello.v2';
const REVEAL_INFO = 'noticas.qr-sign-in.reveal.v2';
const COMMIT_INFO = 'noticas.qr-sign-in.key.v2';
const CHECK_INFO = 'noticas.qr-sign-in.check.v2';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const idPattern = /^[\w-]{22}$/;
// An uncompressed P-256 point is 65 bytes, 87 characters in unpadded base64url; a 32-byte secret or hash is 43.
const keyPattern = /^[\w-]{87}$/;
const codePattern = new RegExp(`^(${REQUEST_PREFIX}|${OFFER_PREFIX})\\.([\\w-]{22})\\.([\\w-]{43})\\.([\\w-]{43})$`);
const userIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
// The address in an answer is shown to the person before they are signed in, and the other device wrote it.
const addressPattern = /^[^\s@]+@[^\s@]+$/;
const MAX_ADDRESS_LENGTH = 254;

// How long a code stays on screen before the device showing it makes a new one. The server keeps what was left for
// it a little longer, for someone who scanned it just before it changed.
export const QR_SIGN_IN_LIFETIME_MS = 2 * 60 * 1000;
// The longest sealed answer and sealed hello or reveal, which the database also enforces.
export const MAX_QR_SIGN_IN_ENVELOPE = 2048;
export const MAX_QR_SIGN_IN_REQUEST = 1024;

/**
 * A code on screen, with what only the device showing it holds.
 * @typedef {{ kind: 'request' | 'offer', id: string, secret: string, privateKey: CryptoKey, publicKey: string, code: string }} ShownQrSignIn
 * A code as a camera read it.
 * @typedef {{ kind: 'request' | 'offer', id: string, secret: string, commitment: string }} ScannedQrSignIn
 * What a device holds once both keys are known: its own key pair, the other device's key, and the digits to compare.
 * @typedef {{ id: string, privateKey: CryptoKey, publicKey: string, peer: string, check: string }} QrSignInExchange
 */

/** @param {string} value */
const canonical = value => {
  try { return base64url(fromBase64url(value)) === value; } catch { return false; }
};
const random = bytes => base64url(crypto.getRandomValues(new Uint8Array(bytes)));
const hash = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));

async function newKeys() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  return { privateKey, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))) };
}

const commitmentTo = async (kind, id, publicKey) => base64url(await hash(`${COMMIT_INFO}:${kind}:${id}:${publicKey}`));

/** The six digits both screens show, from the code's ID, the key behind the code and the key of the device that scanned it. */
async function checkDigits(kind, id, shown, scanned) {
  const digest = await hash(`${CHECK_INFO}:${kind}:${id}:${shown}:${scanned}`);
  const digits = String(new DataView(digest.buffer).getUint32(0) % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** @param {'request' | 'offer'} kind @returns {Promise<ShownQrSignIn>} */
async function newCode(kind) {
  const id = random(16);
  const secret = random(32);
  const keys = await newKeys();
  const prefix = kind === 'request' ? REQUEST_PREFIX : OFFER_PREFIX;
  return { kind, id, secret, ...keys, code: `${prefix}.${id}.${secret}.${await commitmentTo(kind, id, keys.publicKey)}` };
}

/** The code a device signing in shows, for a signed-in device to scan. */
export const newQrSignIn = () => newCode('request');

/** The code a signed-in device shows, for a device signing in to scan. */
export const newQrSignInOffer = () => newCode('offer');

/**
 * Reads a scanned code. Returns null for any other text, so a scanner can keep looking, and `{ kind: 'old' }` for a
 * code from a version of Noticas that didn't compare digits.
 * @param {string} text
 * @returns {ScannedQrSignIn | { kind: 'old' } | null}
 */
export function readQrSignInCode(text) {
  const trimmed = String(text).trim();
  const match = codePattern.exec(trimmed);
  if (!match) return OLD_PREFIX.test(trimmed) ? { kind: 'old' } : null;
  if (!canonical(match[2]) || !canonical(match[3]) || !canonical(match[4])) return null;
  return { kind: match[1] === REQUEST_PREFIX ? 'request' : 'offer', id: match[2], secret: match[3], commitment: match[4] };
}

async function sealingKey(privateKey, publicKey, id, usage) {
  const peer = await crypto.subtle.importKey('raw', fromBase64url(publicKey), curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(id), info: encoder.encode(INFO) },
    material, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
}

const additionalData = (info, id) => encoder.encode(`${info}:${id}`);

// The hello and the reveal: one public key, sealed with the code's secret under a label of its own, so neither can
// be passed off as the other or moved to another code.
async function messageKey(secret, id, info, usage) {
  const material = await crypto.subtle.importKey('raw', fromBase64url(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(id), info: encoder.encode(info) },
    material, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
}

async function sealKey({ kind, id, secret }, info, publicKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(`${info}:${kind}`, id) }, await messageKey(secret, id, info, 'encrypt'),
    encoder.encode(JSON.stringify({ publicKey })));
  return `${ENVELOPE_PREFIX}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}

async function openKey({ kind, id, secret }, info, sealed) {
  const [version, iv, ciphertext, extra] = String(sealed).split('.');
  if (version !== ENVELOPE_PREFIX || iv?.length !== 16 || !ciphertext || extra !== undefined || sealed.length > MAX_QR_SIGN_IN_REQUEST) {
    throw new Error('Unrecognized sign-in message.');
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: additionalData(`${info}:${kind}`, id) },
    await messageKey(secret, id, info, 'decrypt'), fromBase64url(ciphertext));
  const { publicKey } = JSON.parse(decoder.decode(plaintext));
  if (typeof publicKey !== 'string' || !keyPattern.test(publicKey) || !canonical(publicKey)) throw new Error('Unrecognized sign-in message.');
  // Importing checks that the key is a point on the curve.
  await crypto.subtle.importKey('raw', fromBase64url(publicKey), curve, false, []);
  return publicKey;
}

/**
 * The device that scanned a code makes its key pair and the hello that carries its public key.
 * @param {ScannedQrSignIn} code
 */
export async function sayQrSignInHello(code) {
  const keys = await newKeys();
  return { hello: await sealKey(code, HELLO_INFO, keys.publicKey), keys: { ...code, ...keys } };
}

/**
 * The device showing a code opens the hello that came for it and answers with the key it committed to. Throws if the
 * hello was not sealed with this code's secret.
 * @param {ShownQrSignIn} shown
 * @param {string} hello
 * @returns {Promise<{ reveal: string, exchange: QrSignInExchange }>}
 */
export async function acceptQrSignInHello(shown, hello) {
  const peer = await openKey(shown, HELLO_INFO, hello);
  return {
    reveal: await sealKey(shown, REVEAL_INFO, shown.publicKey),
    exchange: {
      id: shown.id, privateKey: shown.privateKey, publicKey: shown.publicKey, peer,
      check: await checkDigits(shown.kind, shown.id, shown.publicKey, peer),
    },
  };
}

/**
 * The reveal that came for a code was not made by the device that showed it: it wasn't sealed with the code's secret,
 * or it holds another key than the one the code committed to. Someone else who saw the code answered first. The
 * sign-in ends there, and the code is no use any more.
 */
export class QrSignInAnsweredError extends Error {
  constructor() {
    super('The sign-in code was answered by another device than the one that showed it.');
    this.name = 'QrSignInAnsweredError';
  }
}

/**
 * The device that scanned a code opens the reveal. Throws QrSignInAnsweredError unless it holds the very key the
 * code committed to, so the device showing the code could not choose its key after seeing the hello.
 * @param {Awaited<ReturnType<typeof sayQrSignInHello>>['keys']} keys
 * @param {string} reveal
 * @returns {Promise<QrSignInExchange>}
 */
export async function finishQrSignInHello(keys, reveal) {
  let peer;
  try { peer = await openKey(keys, REVEAL_INFO, reveal); }
  catch { throw new QrSignInAnsweredError(); }
  if (await commitmentTo(keys.kind, keys.id, peer) !== keys.commitment) throw new QrSignInAnsweredError();
  return {
    id: keys.id, privateKey: keys.privateKey, publicKey: keys.publicKey, peer,
    check: await checkDigits(keys.kind, keys.id, peer, keys.publicKey),
  };
}

/**
 * The signed-in device seals what the device signing in needs, with the two keys the digits came from.
 * @param {QrSignInExchange} exchange
 * @param {{ user: string, email: string, token: string, key: CryptoKey }} answer
 */
export async function sealQrSignIn(exchange, { user, email, token, key }) {
  const sealing = await sealingKey(exchange.privateKey, exchange.peer, exchange.id, 'encrypt');
  const rawKey = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
  const plaintext = encoder.encode(JSON.stringify({ user, email, token, key: rawKey }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(INFO, exchange.id) }, sealing, plaintext);
  const envelope = `${ENVELOPE_PREFIX}.${exchange.publicKey}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
  if (envelope.length > MAX_QR_SIGN_IN_ENVELOPE) throw new Error('The sign-in is too large to send.');
  return envelope;
}

/**
 * Opens the answer on the device signing in. Throws if it was not sealed by the device whose digits this one showed,
 * was sealed for another sign-in, or was altered.
 * @param {QrSignInExchange} exchange
 * @param {string} envelope
 */
export async function openQrSignIn({ id, privateKey, peer }, envelope) {
  const [version, publicKey, iv, ciphertext, extra] = String(envelope).split('.');
  if (version !== ENVELOPE_PREFIX || !keyPattern.test(peer ?? '') || publicKey !== peer || iv?.length !== 16 || !ciphertext
      || extra !== undefined || !idPattern.test(id)) {
    throw new Error('Unrecognized sign-in.');
  }
  const sealing = await sealingKey(privateKey, peer, id, 'decrypt');
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: additionalData(INFO, id) }, sealing, fromBase64url(ciphertext));
  const { user, email, token, key } = JSON.parse(decoder.decode(plaintext));
  if (!userIdPattern.test(user) || typeof email !== 'string' || email.length > MAX_ADDRESS_LENGTH || !addressPattern.test(email)
      || typeof token !== 'string' || !token || typeof key !== 'string') {
    throw new Error('Unrecognized sign-in.');
  }
  const workspaceKey = await crypto.subtle.importKey('raw', fromBase64url(key), 'AES-GCM', true, ['encrypt', 'decrypt']);
  return { user: user.toLowerCase(), email, token, key: workspaceKey };
}
