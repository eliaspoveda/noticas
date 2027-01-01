import test from 'node:test';
import { createECDH } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  base64url, encryptPushMessage, fromBase64url, generateVapidKeys, importVapidKeys, isPushEndpoint, sendPush, vapidAuthorization,
} from '../../../supabase/functions/send-reminders/web-push.ts';

const encoder = new TextEncoder();
const concat = (...parts) => Uint8Array.from(parts.flatMap(part => [...part]));
async function hmac(key, data) {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, data));
}

// A browser's side of RFC 8291, written from the specification.
async function newReceiver() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: base64url(publicKey), auth: base64url(auth) },
    async decrypt(body) {
      const salt = body.slice(0, 16);
      const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
      const idLength = body[20];
      const senderPublic = body.slice(21, 21 + idLength);
      const ciphertext = body.slice(21 + idLength);
      const senderKey = await crypto.subtle.importKey('raw', senderPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: senderKey }, pair.privateKey, 256));
      const info = concat(encoder.encode('WebPush: info\0'), publicKey, senderPublic, [1]);
      const ikm = await hmac(await hmac(auth, shared), info);
      const prk = await hmac(salt, ikm);
      const cek = (await hmac(prk, encoder.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16);
      const nonce = (await hmac(prk, encoder.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12);
      const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
      const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext));
      assert.equal(padded.at(-1), 2, 'a single record ends with the last-record delimiter');
      return { recordSize, idLength, text: new TextDecoder().decode(padded.slice(0, -1)) };
    },
  };
}

test('push messages decrypt with the subscription keys', async () => {
  const receiver = await newReceiver();
  const message = JSON.stringify({ hello: 'Book dentist appointment ✓' });
  const body = await encryptPushMessage(receiver.subscription, encoder.encode(message));
  const { recordSize, idLength, text } = await receiver.decrypt(body);
  assert.equal(recordSize, 4096);
  assert.equal(idLength, 65);
  assert.equal(text, message);
  // Every message uses a fresh salt and sender key.
  const again = await encryptPushMessage(receiver.subscription, encoder.encode(message));
  assert.notDeepEqual(again.slice(0, 86), body.slice(0, 86));
});

test('VAPID tokens are ES256 signed for the push service origin', async () => {
  const stored = await generateVapidKeys();
  const vapid = await importVapidKeys(stored.publicKey, stored.privateKey, 'https://noticas.example');
  const now = 1_800_000_000_000;
  const header = await vapidAuthorization('https://updates.push.services.mozilla.com/wpush/v2/abc', vapid, now);
  const [, token, key] = /^vapid t=([^,]+), k=(\S+)$/.exec(header);
  assert.equal(key, stored.publicKey);
  const [head, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(fromBase64url(head))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(fromBase64url(claims))),
    { aud: 'https://updates.push.services.mozilla.com', exp: now / 1000 + 43200, sub: 'https://noticas.example' });
  const verifier = await crypto.subtle.importKey('raw', fromBase64url(stored.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifier, fromBase64url(signature),
    encoder.encode(`${head}.${claims}`)), true);
});

test('VAPID keys and subjects are checked when imported', async () => {
  const stored = await generateVapidKeys();
  await assert.rejects(importVapidKeys(stored.publicKey.slice(1), stored.privateKey, 'mailto:a@b.example'));
  await assert.rejects(importVapidKeys(stored.publicKey, stored.privateKey, 'noticas'));
});

test('only browser push services are accepted as endpoints', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QGx', 'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ]) assert.equal(isPushEndpoint(endpoint), true, endpoint);
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x',
    'https://evil.example/push.apple.com', 'https://fcm.googleapis.com:8443/x', 'https://user@fcm.googleapis.com/x', 'https://:pass@fcm.googleapis.com/x', 'not a url',
  ]) assert.equal(isPushEndpoint(endpoint), false, endpoint);
});

test('sending posts an encrypted body with the push headers', async () => {
  const receiver = await newReceiver();
  const stored = await generateVapidKeys();
  const vapid = await importVapidKeys(stored.publicKey, stored.privateKey, 'mailto:support@noticas.example');
  let request;
  const status = await sendPush(receiver.subscription, 'hi', vapid, { ttl: 3600, urgency: 'high', topic: 'abc' }, async (url, init) => {
    request = { url, init };
    return new Response(null, { status: 201 });
  });
  assert.equal(status, 201);
  assert.equal(request.url, receiver.subscription.endpoint);
  assert.equal(request.init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(request.init.headers.TTL, '3600');
  assert.equal(request.init.headers.Urgency, 'high');
  assert.equal(request.init.headers.Topic, 'abc');
  assert.equal((await receiver.decrypt(request.init.body)).text, 'hi');
  const refused = await sendPush({ ...receiver.subscription, endpoint: 'https://evil.example/x' }, 'hi', vapid, { ttl: 60 },
    () => assert.fail('must not contact other hosts'));
  assert.equal(refused, 404);
  for (const bad of [
    { ...receiver.subscription, p256dh: 'not-valid!' },
    { ...receiver.subscription, p256dh: base64url(new Uint8Array(65).fill(0xff)) },
    { ...receiver.subscription, auth: base64url(new Uint8Array(4)) },
  ]) {
    const gone = await sendPush(bad, 'hi', vapid, { ttl: 60 }, () => assert.fail('must not contact push service for invalid keys'));
    assert.equal(gone, 410);
  }
  await assert.rejects(encryptPushMessage(receiver.subscription, new Uint8Array(4080)), /too large/i);
});

test('encryption reproduces the example in RFC 8291, Appendix A', async t => {
  const b = value => Buffer.from(value, 'base64url');
  const senderPrivate = b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const salt = b('DGv6ra1nlYgDCS1FRnbzlw');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(senderPrivate);
  const point = ecdh.getPublicKey();
  const jwk = { kty: 'EC', crv: 'P-256', x: base64url(point.subarray(1, 33)), y: base64url(point.subarray(33)) };
  const sender = {
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: base64url(senderPrivate) }, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
  // The example fixes the sender's key pair and the salt, which are random in real use.
  const { generateKey } = crypto.subtle;
  const { getRandomValues } = crypto;
  t.mock.method(crypto.subtle, 'generateKey', (algorithm, ...rest) =>
    algorithm.name === 'ECDH' ? Promise.resolve(sender) : generateKey.call(crypto.subtle, algorithm, ...rest));
  t.mock.method(crypto, 'getRandomValues', array => {
    if (array.length !== 16) return getRandomValues.call(crypto, array);
    array.set(salt);
    return array;
  });
  const body = await encryptPushMessage({
    endpoint: 'https://push.example/x',
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, encoder.encode('When I grow up, I want to be a watermelon'));
  assert.equal(base64url(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
