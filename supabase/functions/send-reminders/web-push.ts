// Web Push with only Web Crypto, so it runs the same in Deno and in the Node tests.
// Message encryption follows RFC 8291 (aes128gcm) and server identification RFC 8292 (VAPID).

export type PushSubscriptionKeys = { endpoint: string, p256dh: string, auth: string };
export type VapidKeys = { publicKey: string, privateKey: CryptoKey, subject: string };

const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url value.');
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, ch => ch.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, data));
}

/** The VAPID key pair from its stored form: the raw public point and the private scalar, both base64url. */
export async function importVapidKeys(publicKey: string, privateKey: string, subject: string): Promise<VapidKeys> {
  const point = fromBase64url(publicKey);
  if (point.length !== 65 || point[0] !== 4 || fromBase64url(privateKey).length !== 32) throw new Error('Invalid VAPID keys.');
  const jwk = { kty: 'EC', crv: 'P-256', x: base64url(point.slice(1, 33)), y: base64url(point.slice(33)), d: privateKey, ext: false };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  if (!/^(mailto:|https:\/\/)/.test(subject)) throw new Error('The VAPID subject must be a mailto: or https: URL.');
  return { publicKey, privateKey: key, subject };
}

/** A new VAPID key pair in the stored form. */
export async function generateVapidKeys(): Promise<{ publicKey: string, privateKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: base64url(publicKey), privateKey: d! };
}

/** The Authorization header that identifies this server to the push service. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()): Promise<string> {
  const header = base64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  // Push services accept tokens valid for up to 24 hours.
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: vapid.subject };
  const unsigned = `${header}.${base64url(encoder.encode(JSON.stringify(claims)))}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapid.privateKey, encoder.encode(unsigned));
  return `vapid t=${unsigned}.${base64url(new Uint8Array(signature))}, k=${vapid.publicKey}`;
}

export class InvalidSubscriptionError extends Error {}

/** Encrypts one message for a subscription as a single aes128gcm record. */
export async function encryptPushMessage(subscription: PushSubscriptionKeys, plaintext: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (plaintext.length + 1 + 16 > 4096) throw new Error('Push message is too large.');
  let receiverPublic: Uint8Array<ArrayBuffer>;
  let authSecret: Uint8Array<ArrayBuffer>;
  try {
    receiverPublic = fromBase64url(subscription.p256dh);
    authSecret = fromBase64url(subscription.auth);
  } catch {
    throw new InvalidSubscriptionError('Invalid push subscription keys.');
  }
  if (receiverPublic.length !== 65 || authSecret.length !== 16) throw new InvalidSubscriptionError('Invalid push subscription keys.');
  let receiverKey: CryptoKey;
  try {
    receiverKey = await crypto.subtle.importKey('raw', receiverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    throw new InvalidSubscriptionError('Invalid push subscription keys.');
  }
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const localPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, local.privateKey, 256));

  const keyInfo = concat(encoder.encode('WebPush: info\0'), receiverPublic, localPublic);
  const ikm = await hmac(await hmac(authSecret, shared), concat(keyInfo, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const contentKey = (await hmac(prk, encoder.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
  const nonce = (await hmac(prk, encoder.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  // A single record ends with the 0x02 delimiter.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([localPublic.length]), localPublic, ciphertext);
}

// Only the browsers' own push services are contacted, so a stored endpoint can't aim requests elsewhere.
const pushHosts = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && pushHosts.some(host => host.test(url.hostname));
  } catch { return false; }
}

export type PushOptions = { ttl: number, urgency?: 'very-low' | 'low' | 'normal' | 'high', topic?: string };

/** Sends one message. Resolves with the push service's status code. */
export async function sendPush(subscription: PushSubscriptionKeys, message: string, vapid: VapidKeys,
  { ttl, urgency = 'normal', topic }: PushOptions, fetcher: typeof fetch = fetch): Promise<number> {
  if (!isPushEndpoint(subscription.endpoint)) return 404;
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await encryptPushMessage(subscription, encoder.encode(message));
  } catch (error) {
    if (error instanceof InvalidSubscriptionError) return 410;
    throw error;
  }
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(subscription.endpoint, vapid),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(ttl),
    Urgency: urgency,
  };
  if (topic) headers.Topic = topic;
  const response = await fetcher(subscription.endpoint, {
    method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(10000),
  });
  await response.body?.cancel();
  return response.status;
}
