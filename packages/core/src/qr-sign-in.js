import { base64url, fromBase64url } from './workspace-crypto.js';

// Signing in by QR code, whichever device has the camera.
//
// The device signing in can show a code: a random ID and a public key made for this one sign-in. A signed-in device
// scans it and leaves a one-time sign-in token and the workspace key for that ID, sealed to the public key.
//
// Or the signed-in device shows a code: a random ID and a secret. The device signing in scans it, makes its own key
// pair and sends its public key back for that ID, sealed with the secret so the server can't swap in a key of its
// own. Once the person allows it, the signed-in device answers as above.
//
// Either way a code only travels from screen to camera, so the server holds sealed messages without what opens them,
// and the private key never leaves the device signing in.

const REQUEST_PREFIX = 'noticas-sign-in-v1';
const OFFER_PREFIX = 'noticas-sign-in-offer-v1';
const ENVELOPE_PREFIX = 'v1';
const INFO = 'noticas.qr-sign-in.v1';
const REQUEST_INFO = 'noticas.qr-sign-in.request.v1';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const curve = { name: 'ECDH', namedCurve: 'P-256' };
const idPattern = /^[\w-]{22}$/;
// An uncompressed P-256 point is 65 bytes, 87 characters in unpadded base64url; a 32-byte secret is 43.
const keyPattern = /^[\w-]{87}$/;
const codePattern = new RegExp(`^(${REQUEST_PREFIX}|${OFFER_PREFIX})\\.([\\w-]{22})\\.([\\w-]{43}|[\\w-]{87})$`);
const userIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MAX_DEVICE_LENGTH = 80;

// How long a code stays on screen before the device showing it makes a new one. The server keeps what was left for
// it a little longer, for someone who scanned it just before it changed.
export const QR_SIGN_IN_LIFETIME_MS = 2 * 60 * 1000;
// The longest sealed answer and sealed request, which the database also enforces.
export const MAX_QR_SIGN_IN_ENVELOPE = 2048;
export const MAX_QR_SIGN_IN_REQUEST = 1024;

/** @param {string} value */
const canonical = value => {
  try { return base64url(fromBase64url(value)) === value; } catch { return false; }
};
const newId = () => base64url(crypto.getRandomValues(new Uint8Array(16)));

/** A key pair for one sign-in, for the device signing in. @param {string} [id] the ID of a scanned offer */
export async function newQrSignInKeys(id = newId()) {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
  return { id, privateKey, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', publicKey))) };
}

/** The code a device signing in shows, for a signed-in device to scan. */
export async function newQrSignIn() {
  const { id, privateKey, publicKey } = await newQrSignInKeys();
  return { id, privateKey, code: `${REQUEST_PREFIX}.${id}.${publicKey}` };
}

/** The code a signed-in device shows, for a device signing in to scan. */
export function newQrSignInOffer() {
  const id = newId();
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  return { id, secret, code: `${OFFER_PREFIX}.${id}.${secret}` };
}

/**
 * Reads a scanned code. Returns null for any other text, so a scanner can keep looking.
 * @param {string} text
 * @returns {{ kind: 'request', id: string, publicKey: string } | { kind: 'offer', id: string, secret: string } | null}
 */
export function readQrSignInCode(text) {
  const match = codePattern.exec(String(text).trim());
  if (!match || !canonical(match[2]) || !canonical(match[3])) return null;
  if (match[1] === REQUEST_PREFIX) return keyPattern.test(match[3]) ? { kind: 'request', id: match[2], publicKey: match[3] } : null;
  return match[3].length === 43 ? { kind: 'offer', id: match[2], secret: match[3] } : null;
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

async function requestKey(secret, id, usage) {
  const material = await crypto.subtle.importKey('raw', fromBase64url(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(id), info: encoder.encode(REQUEST_INFO) },
    material, { name: 'AES-GCM', length: 256 }, false, [usage],
  );
}

const additionalData = (info, id) => encoder.encode(`${info}:${id}`);

/**
 * The device signing in answers a scanned offer with its public key and a name for itself, sealed with the offer's
 * secret so only the device that showed the offer can read it, and nobody can replace the key on the way.
 * @param {{ id: string, secret: string }} offer
 * @param {{ publicKey: string, device: string }} request
 */
export async function sealQrSignInRequest(offer, { publicKey, device }) {
  const key = await requestKey(offer.secret, offer.id, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify({ publicKey, device: String(device).slice(0, MAX_DEVICE_LENGTH) }));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(REQUEST_INFO, offer.id) }, key, plaintext);
  const sealed = `${ENVELOPE_PREFIX}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
  if (sealed.length > MAX_QR_SIGN_IN_REQUEST) throw new Error('The sign-in request is too large to send.');
  return sealed;
}

/**
 * The signed-in device opens the request that came for its offer. Throws if it was sealed for another offer or altered.
 * @param {{ id: string, secret: string }} offer
 * @param {string} sealed
 * @returns {Promise<{ kind: 'request', id: string, publicKey: string, device: string }>}
 */
export async function openQrSignInRequest(offer, sealed) {
  const [version, iv, ciphertext, extra] = String(sealed).split('.');
  if (version !== ENVELOPE_PREFIX || iv?.length !== 16 || !ciphertext || extra !== undefined) throw new Error('Unrecognized sign-in request.');
  const key = await requestKey(offer.secret, offer.id, 'decrypt');
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: additionalData(REQUEST_INFO, offer.id) }, key, fromBase64url(ciphertext));
  const { publicKey, device } = JSON.parse(decoder.decode(plaintext));
  if (!keyPattern.test(publicKey) || !canonical(publicKey) || typeof device !== 'string') throw new Error('Unrecognized sign-in request.');
  return { kind: 'request', id: offer.id, publicKey, device: device.slice(0, MAX_DEVICE_LENGTH) };
}

/**
 * Seals what the device signing in needs, for a scanned code or an opened request.
 * @param {{ id: string, publicKey: string }} code
 * @param {{ user: string, email: string, token: string, key: CryptoKey }} answer
 */
export async function sealQrSignIn(code, { user, email, token, key }) {
  const own = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const ownPublic = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey)));
  const sealing = await sealingKey(own.privateKey, code.publicKey, code.id, 'encrypt');
  const rawKey = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
  const plaintext = encoder.encode(JSON.stringify({ user, email, token, key: rawKey }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(INFO, code.id) }, sealing, plaintext);
  const envelope = `${ENVELOPE_PREFIX}.${ownPublic}.${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
  if (envelope.length > MAX_QR_SIGN_IN_ENVELOPE) throw new Error('The sign-in is too large to send.');
  return envelope;
}

/**
 * Opens the answer on the device signing in. Throws if it was sealed for another sign-in or altered.
 * @param {{ id: string, privateKey: CryptoKey }} request
 * @param {string} envelope
 */
export async function openQrSignIn({ id, privateKey }, envelope) {
  const [version, publicKey, iv, ciphertext, extra] = String(envelope).split('.');
  if (version !== ENVELOPE_PREFIX || !keyPattern.test(publicKey ?? '') || iv?.length !== 16 || !ciphertext || extra !== undefined
      || !idPattern.test(id)) {
    throw new Error('Unrecognized sign-in.');
  }
  const sealing = await sealingKey(privateKey, publicKey, id, 'decrypt');
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: additionalData(INFO, id) }, sealing, fromBase64url(ciphertext));
  const { user, email, token, key } = JSON.parse(decoder.decode(plaintext));
  if (!userIdPattern.test(user) || typeof email !== 'string' || typeof token !== 'string' || !token || typeof key !== 'string') {
    throw new Error('Unrecognized sign-in.');
  }
  const workspaceKey = await crypto.subtle.importKey('raw', fromBase64url(key), 'AES-GCM', true, ['encrypt', 'decrypt']);
  return { user: user.toLowerCase(), email, token, key: workspaceKey };
}
