import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encryptWorkspace, decryptWorkspace, initialState, MAX_QR_SIGN_IN_ENVELOPE, MAX_QR_SIGN_IN_REQUEST, newQrSignIn,
  newQrSignInKeys, newQrSignInOffer, newWorkspaceKey, openQrSignIn, openQrSignInRequest, readQrSignInCode, sealQrSignIn,
  sealQrSignInRequest,
} from '../src/core.js';

const user = crypto.randomUUID();
const answer = async key => ({ user, email: 'test@noticas.invalid', token: 'a'.repeat(56), key });

async function opensWorkspace(sentKey, openedKey) {
  const owner = crypto.randomUUID();
  const workspace = initialState();
  const ciphertext = await encryptWorkspace(sentKey, owner, 'revision', workspace);
  assert.equal((await decryptWorkspace(openedKey, owner, { revision: 'revision', ciphertext })).selectedId, workspace.selectedId);
}

test('a code shown by the device signing in passes it the sign-in token and the workspace key', async () => {
  const request = await newQrSignIn();
  const scanned = readQrSignInCode(` ${request.code}\n`);
  assert.deepEqual(scanned, { kind: 'request', id: request.id, publicKey: request.code.split('.').at(-1) });
  assert.equal(request.privateKey.extractable, false);

  const key = await newWorkspaceKey();
  const envelope = await sealQrSignIn(scanned, await answer(key));
  assert.ok(envelope.length <= MAX_QR_SIGN_IN_ENVELOPE);
  assert.ok(!envelope.includes(request.id), 'the envelope does not name the code it answers');

  const opened = await openQrSignIn(request, envelope);
  assert.equal(opened.user, user);
  assert.equal(opened.email, 'test@noticas.invalid');
  assert.equal(opened.token, 'a'.repeat(56));
  await opensWorkspace(key, opened.key);
});

test('a code shown by the signed-in device lets the device that scans it ask, and be answered', async () => {
  const offer = newQrSignInOffer();
  const scanned = readQrSignInCode(offer.code);
  assert.deepEqual(scanned, { kind: 'offer', id: offer.id, secret: offer.secret });

  // The device signing in makes a key pair for the offer's ID and sends its public key, sealed with the secret.
  const keys = await newQrSignInKeys(scanned.id);
  const sealed = await sealQrSignInRequest(scanned, { publicKey: keys.publicKey, device: 'Chrome on Android' });
  assert.ok(sealed.length <= MAX_QR_SIGN_IN_REQUEST);
  assert.ok(!sealed.includes(keys.publicKey), 'the public key travels sealed');

  const request = await openQrSignInRequest(offer, sealed);
  assert.deepEqual(request, { kind: 'request', id: offer.id, publicKey: keys.publicKey, device: 'Chrome on Android' });
  const key = await newWorkspaceKey();
  const opened = await openQrSignIn(keys, await sealQrSignIn(request, await answer(key)));
  assert.equal(opened.user, user);
  await opensWorkspace(key, opened.key);
});

test('a request sealed for another offer, or by someone without the secret, is refused', async () => {
  const offer = newQrSignInOffer();
  const keys = await newQrSignInKeys(offer.id);
  const sealed = await sealQrSignInRequest(offer, { publicKey: keys.publicKey, device: 'x' });
  // The server knows the ID but not the secret, so it can't put its own key in a request.
  const forged = await sealQrSignInRequest({ id: offer.id, secret: newQrSignInOffer().secret }, { publicKey: keys.publicKey, device: 'x' });
  await assert.rejects(openQrSignInRequest(offer, forged));
  await assert.rejects(openQrSignInRequest({ ...offer, id: newQrSignInOffer().id }, sealed));
  await assert.rejects(openQrSignInRequest(offer, `${sealed}.extra`));
  const long = await sealQrSignInRequest(offer, { publicKey: keys.publicKey, device: 'd'.repeat(500) });
  assert.equal((await openQrSignInRequest(offer, long)).device.length, 80);
});

test('only the device signing in can open the answer', async () => {
  const request = await newQrSignIn();
  const envelope = await sealQrSignIn(readQrSignInCode(request.code), await answer(await newWorkspaceKey()));

  // Someone who photographed the code has its ID and public key, but not the private key.
  const other = await newQrSignIn();
  await assert.rejects(openQrSignIn({ id: request.id, privateKey: other.privateKey }, envelope));
  // An answer kept for another ID is refused, so the server can't hand one code's answer to another.
  await assert.rejects(openQrSignIn({ id: other.id, privateKey: request.privateKey }, envelope));
  const [version, key, iv, ciphertext] = envelope.split('.');
  const altered = `${version}.${key}.${iv}.${ciphertext.slice(0, -2)}${ciphertext.endsWith('AA') ? 'BA' : 'AA'}`;
  await assert.rejects(openQrSignIn(request, altered));
  await assert.rejects(openQrSignIn(request, `${envelope}.extra`));
});

test('scanners ignore codes that are not Noticas sign-in codes', async () => {
  const { code } = await newQrSignIn();
  const offer = newQrSignInOffer().code;
  for (const text of [
    '', 'https://noticas.grupico.com', code.replace('noticas-sign-in-v1', 'noticas-sign-in-v2'), `${code}x`, code.slice(0, -1),
    `${code}.more`, code.replace(/\.[\w-]{22}\./, '.too-short.'), `noticas-recovery-v1.${'A'.repeat(43)}`,
    // A request needs a public key and an offer a secret, not the other's length.
    `noticas-sign-in-v1.${offer.split('.')[1]}.${offer.split('.')[2]}`, `noticas-sign-in-offer-v1.${code.split('.')[1]}.${code.split('.')[2]}`,
  ]) {
    assert.equal(readQrSignInCode(text), null, text);
  }
});

test('a device asking to sign in names its browser and system', async () => {
  const { deviceName } = await import('../src/qr-camera.js');
  const cases = [
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', false, 'Chrome on Android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', true, 'Safari on iPhone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', true, 'Safari on iPad'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', false, 'Safari on Mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0', false, 'Edge on Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', false, 'Firefox on Linux'],
    ['Something else entirely', false, 'a browser'],
  ];
  for (const [agent, touch, name] of cases) assert.equal(deviceName(agent, touch), name, agent);
});
