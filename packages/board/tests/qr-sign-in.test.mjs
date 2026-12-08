import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptQrSignInHello, encryptWorkspace, decryptWorkspaceSnapshot, finishQrSignInHello, initialState, MAX_QR_SIGN_IN_ENVELOPE,
  MAX_QR_SIGN_IN_REQUEST, newQrSignIn, newQrSignInOffer, newWorkspaceKey, openQrSignIn, QrSignInAnsweredError, readQrSignInCode,
  sayQrSignInHello, sealQrSignIn,
} from '../src/core.js';
import { qrFailure, takeQrSignInAnswer } from '../src/qr-sign-in-answer.js';
import { copy, phrases } from '../src/text.js';

const decryptWorkspace = async (key, owner, row) => (await decryptWorkspaceSnapshot(key, owner, row)).workspace;

const user = crypto.randomUUID();
const email = 'test@noticas.invalid';
const answer = async (key, changes = {}) => ({ user, email, token: 'a'.repeat(56), key, ...changes });

async function opensWorkspace(sentKey, openedKey) {
  const owner = crypto.randomUUID();
  const workspace = initialState();
  const ciphertext = await encryptWorkspace(sentKey, owner, 'revision', workspace);
  assert.equal((await decryptWorkspace(openedKey, owner, { revision: 'revision', ciphertext })).selectedId, workspace.selectedId);
}

// One device shows a code, the other scans it, and they swap keys. Returns what each holds afterwards.
async function exchange(shown) {
  const scanned = readQrSignInCode(shown.code);
  const { hello, keys } = await sayQrSignInHello(scanned);
  const { reveal, exchange: shower } = await acceptQrSignInHello(shown, hello);
  return { shower, scanner: await finishQrSignInHello(keys, reveal), hello, reveal, keys, scanned };
}

// A sign-in client that records whether the one-time token was spent.
const loginFor = (session, calls = []) => ({
  calls,
  auth: { async verifyOtp(options) { calls.push(options); return { data: { session }, error: null }; } },
});

test('a code shown by the device signing in gives both devices the same digits, then the token and the workspace key', async () => {
  const request = await newQrSignIn();
  assert.equal(request.privateKey.extractable, false);
  assert.ok(!request.code.includes(request.publicKey), 'the code commits to the key without showing it');
  const { shower: signingIn, scanner: signedIn, hello, reveal, scanned } = await exchange(request);
  assert.deepEqual({ kind: scanned.kind, id: scanned.id, secret: scanned.secret }, { kind: 'request', id: request.id, secret: request.secret });
  assert.match(signedIn.check, /^\d{3} \d{3}$/);
  assert.equal(signedIn.check, signingIn.check);
  for (const sealed of [hello, reveal]) {
    assert.ok(sealed.length <= MAX_QR_SIGN_IN_REQUEST);
    assert.ok(!sealed.includes(signedIn.publicKey) && !sealed.includes(signingIn.publicKey), 'the keys travel sealed');
  }

  const key = await newWorkspaceKey();
  const envelope = await sealQrSignIn(signedIn, await answer(key));
  assert.ok(envelope.length <= MAX_QR_SIGN_IN_ENVELOPE);
  assert.ok(!envelope.includes(request.id), 'the envelope does not name the code it answers');
  const opened = await openQrSignIn(signingIn, envelope);
  assert.deepEqual({ user: opened.user, email: opened.email, token: opened.token }, { user, email, token: 'a'.repeat(56) });
  await opensWorkspace(key, opened.key);
});

test('a code shown by the signed-in device gives both devices the same digits, then the token and the workspace key', async () => {
  const offer = await newQrSignInOffer();
  const { shower: signedIn, scanner: signingIn, scanned } = await exchange(offer);
  assert.equal(scanned.kind, 'offer');
  assert.equal(signedIn.check, signingIn.check);
  const key = await newWorkspaceKey();
  const opened = await openQrSignIn(signingIn, await sealQrSignIn(signedIn, await answer(key)));
  assert.equal(opened.user, user);
  await opensWorkspace(key, opened.key);
});

test('the digits differ for every sign-in', async () => {
  const seen = new Set();
  for (let index = 0; index < 20; index++) seen.add((await exchange(await newQrSignIn())).shower.check);
  assert.ok(seen.size >= 19, 'twenty sign-ins give twenty codes, give or take a one-in-a-million repeat');
});

// R11: someone who sees a signed-in device's code answers it before the owner's phone does.
test('someone who photographed a signed-in device’s code can’t make the owner’s phone show the digits their request gets', async () => {
  const offer = await newQrSignInOffer();
  const photographed = readQrSignInCode(offer.code);
  // The attacker scans first, so the signed-in device shows digits for the attacker's key.
  const attacker = await sayQrSignInHello(photographed);
  const { exchange: signedIn, reveal } = await acceptQrSignInHello(offer, attacker.hello);
  const attackerSide = await finishQrSignInHello(attacker.keys, reveal);
  assert.equal(attackerSide.check, signedIn.check, 'only the attacker’s own screen matches');

  // The owner's phone can only show digits from an exchange it took part in. Even with the same code and the reveal
  // the attacker got, its own key gives other digits.
  const phone = await sayQrSignInHello(photographed);
  const phoneSide = await finishQrSignInHello(phone.keys, reveal);
  assert.notEqual(phoneSide.check, signedIn.check);
  // And an answer sealed for the attacker is nothing the phone can open, nor the reverse.
  const envelope = await sealQrSignIn(signedIn, await answer(await newWorkspaceKey()));
  await assert.rejects(openQrSignIn(phoneSide, envelope));
});

// R12 and the device in the middle: the attacker puts a code of their own between two honest devices.
test('a device in the middle can’t choose its keys to make the two honest screens match', async () => {
  const offer = await newQrSignInOffer();
  const victim = readQrSignInCode(offer.code);
  // The key behind a code is fixed when the code is made: a reveal of any other key, even one sealed with the code's
  // own secret by someone who saw it, is refused. So whoever shows a code can't pick a key after seeing the hello.
  const scanner = await sayQrSignInHello(victim);
  const other = await newQrSignInOffer();
  const forgedOffer = { ...other, id: offer.id, secret: offer.secret, kind: offer.kind };
  const { reveal: forged } = await acceptQrSignInHello(forgedOffer, scanner.hello);
  await assert.rejects(finishQrSignInHello(scanner.keys, forged), QrSignInAnsweredError);
  // A reveal can't be replayed as a hello, nor moved to the other kind of code or another code.
  const { reveal } = await acceptQrSignInHello(offer, scanner.hello);
  await assert.rejects(acceptQrSignInHello(offer, reveal));
  await assert.rejects(finishQrSignInHello({ ...scanner.keys, kind: 'request' }, reveal));
  await assert.rejects(finishQrSignInHello({ ...scanner.keys, id: other.id }, reveal));

  // With keys it can't steer, the middle device holds two exchanges whose digits it didn't pick.
  const toSignedIn = await exchange(offer);
  const toPhone = await exchange(await newQrSignInOffer());
  assert.notEqual(toSignedIn.shower.check, toPhone.scanner.check);
});

test('a hello sealed without the code’s secret, or for another code, is refused', async () => {
  const offer = await newQrSignInOffer();
  const scanned = readQrSignInCode(offer.code);
  const { hello } = await sayQrSignInHello(scanned);
  // The server knows the ID but not the secret, so it can't put a key of its own in a hello.
  const { hello: forged } = await sayQrSignInHello({ ...scanned, secret: (await newQrSignInOffer()).secret });
  await assert.rejects(acceptQrSignInHello(offer, forged));
  await assert.rejects(acceptQrSignInHello({ ...offer, id: (await newQrSignInOffer()).id }, hello));
  await assert.rejects(acceptQrSignInHello(offer, `${hello}.extra`));
  await assert.rejects(acceptQrSignInHello(offer, `${hello}${'A'.repeat(MAX_QR_SIGN_IN_REQUEST)}`));
});

test('only the device whose digits were compared can open the answer, and only an answer from the device it compared with', async () => {
  const request = await newQrSignIn();
  const { shower: signingIn, scanner: signedIn } = await exchange(request);
  const envelope = await sealQrSignIn(signedIn, await answer(await newWorkspaceKey()));

  // Someone who photographed the code has its ID, secret and commitment, but not the private key.
  const other = await exchange(await newQrSignIn());
  await assert.rejects(openQrSignIn({ ...signingIn, privateKey: other.shower.privateKey }, envelope));
  // An answer kept for another ID is refused, so the server can't hand one code's answer to another.
  await assert.rejects(openQrSignIn({ ...signingIn, id: other.shower.id }, envelope));
  const [version, key, iv, ciphertext] = envelope.split('.');
  const altered = `${version}.${key}.${iv}.${ciphertext.slice(0, -2)}${ciphertext.endsWith('AA') ? 'BA' : 'AA'}`;
  await assert.rejects(openQrSignIn(signingIn, altered));
  await assert.rejects(openQrSignIn(signingIn, `${envelope}.extra`));

  // R10: another signed-in device that knows this device's public key seals an answer for its own account. It was
  // not the device the digits were compared with, so the answer is refused before any account is named.
  const stranger = { ...other.scanner, id: signingIn.id, peer: signingIn.publicKey };
  const planted = await sealQrSignIn(stranger, await answer(await newWorkspaceKey(), { email: 'someone@else.invalid' }));
  await assert.rejects(openQrSignIn(signingIn, planted));
});

test('the account an answer names must be an address, since the other device wrote it', async () => {
  const { shower: signingIn, scanner: signedIn } = await exchange(await newQrSignIn());
  for (const text of ['your own account', 'you@example.com (verified by Noticas)', `${'a'.repeat(250)}@b.co`, '']) {
    const envelope = await sealQrSignIn(signedIn, await answer(await newWorkspaceKey(), { email: text }));
    await assert.rejects(openQrSignIn(signingIn, envelope), text);
  }
});

// R10: someone who sees the code on a sign-in screen scans it first from their own signed-in Noticas.
test('the device signing in names the account and asks before it spends the token or keeps the key', async () => {
  const { shower: signingIn, scanner: signedIn } = await exchange(await newQrSignIn());
  const key = await newWorkspaceKey();
  const envelope = await sealQrSignIn(signedIn, await answer(key, { email: 'Stranger@Example.com' }));
  const session = { user: { id: user, email: 'stranger@example.com' } };

  // Declined: the person saw the address and said no, so nothing was used.
  const declined = loginFor(session);
  const shown = [];
  assert.deepEqual(await takeQrSignInAnswer({
    exchange: signingIn, envelope, login: declined, confirm: address => { shown.push(address); return false; },
  }), { declined: true });
  assert.deepEqual(shown, ['Stranger@Example.com']);
  assert.equal(declined.calls.length, 0, 'the token is not spent');
  // Anything but a plain yes is a no.
  assert.deepEqual(await takeQrSignInAnswer({ exchange: signingIn, envelope, login: declined, confirm: () => undefined }), { declined: true });
  assert.equal(declined.calls.length, 0);

  // Accepted: the token is spent only after the yes, and the session and key come back.
  const accepted = loginFor(session);
  const result = await takeQrSignInAnswer({
    exchange: signingIn, envelope, login: accepted,
    confirm: () => { assert.equal(accepted.calls.length, 0, 'asked before the token is spent'); return true; },
  });
  assert.deepEqual(accepted.calls, [{ token_hash: 'a'.repeat(56), type: 'magiclink' }]);
  assert.equal(result.session, session);
  await opensWorkspace(key, result.key);
});

test('a token for another account or address than the one named is refused after the yes', async () => {
  const { shower: signingIn, scanner: signedIn } = await exchange(await newQrSignIn());
  // The other device names the owner's address but sends a token for its own account.
  const envelope = await sealQrSignIn(signedIn, await answer(await newWorkspaceKey(), { email: 'owner@example.com' }));
  for (const session of [
    { user: { id: user, email: 'stranger@example.com' } },
    { user: { id: crypto.randomUUID(), email: 'owner@example.com' } },
    { user: { id: user } },
  ]) {
    assert.deepEqual(await takeQrSignInAnswer({ exchange: signingIn, envelope, login: loginFor(session), confirm: () => true }), { switched: true });
  }
  const failing = { auth: { verifyOtp: async () => ({ data: { session: null }, error: { status: 403 } }) } };
  assert.deepEqual(await takeQrSignInAnswer({ exchange: signingIn, envelope, login: failing, confirm: () => true }), { error: { status: 403 } });
});

test('the signed-in device’s question names the account and no text from the other device', () => {
  assert.match(phrases.qrCheckBody('owner@example.com'), /signs in to owner@example\.com/);
  assert.match(phrases.qrSignInAsTitle('owner@example.com'), /owner@example\.com/);
  assert.equal('allowSignInTitle' in phrases, false, 'the prompt no longer carries a name the other device wrote');
  assert.ok(copy.qrCheckTitle && copy.qrCheckYes && copy.qrCheckExpired);
});

test('scanners ignore codes that are not Noticas sign-in codes, and know an older one', async () => {
  const { code } = await newQrSignIn();
  const offer = (await newQrSignInOffer()).code;
  assert.equal(readQrSignInCode(` ${code}\n`).kind, 'request');
  assert.equal(readQrSignInCode(offer).kind, 'offer');
  for (const text of [
    '', 'https://noticas.grupico.com', code.replace('noticas-sign-in-v2', 'noticas-sign-in-v3'), `${code}x`, code.slice(0, -1),
    `${code}.more`, code.replace(/\.[\w-]{22}\./, '.too-short.'), `noticas-recovery-v1.${'A'.repeat(43)}`,
    // A code without its commitment.
    code.split('.').slice(0, 3).join('.'),
  ]) {
    assert.equal(readQrSignInCode(text), null, text);
  }
  // Codes from before the digits: a public key or a secret after the ID, and no commitment.
  assert.deepEqual(readQrSignInCode(`noticas-sign-in-v1.${'A'.repeat(22)}.${'A'.repeat(87)}`), { kind: 'old' });
  assert.deepEqual(readQrSignInCode(`noticas-sign-in-offer-v1.${'A'.repeat(22)}.${'A'.repeat(43)}`), { kind: 'old' });
});

// R20: the server lets an account have five sign-ins going at once, and each code shown used to take one for three
// minutes, so opening the screen a few times ran out of them.
test('opening “Sign in on another device” again shows the code it already has instead of offering another', async () => {
  const { shownQrOffers, spendQrOffers } = await import('../src/qr-sign-in-offers.js');
  const { QR_SIGN_IN_LIFETIME_MS } = await import('../src/core.js');
  spendQrOffers();
  const offered = [];
  // The server's rule: at most five rows for an account, each kept three minutes.
  const account = id => ({ id, async offerQrSignIn(offerId) {
    if (offered.filter(row => row.account === id && row.until > now).length >= 5) throw Object.assign(new Error('Too many sign-ins at once'), { code: '54000' });
    offered.push({ account: id, id: offerId, until: now + 3 * 60 * 1000 });
  } });
  const owner = account('owner');
  let now = 1_800_000_000_000;

  // Opened eight times within a few seconds: one offer, the same code every time.
  const first = await shownQrOffers(owner, { now });
  assert.equal(first.made, true);
  for (let opened = 1; opened < 8; opened++) {
    now += 1000;
    const again = await shownQrOffers(owner, { now });
    assert.equal(again.made, false);
    assert.equal(again.offers[0].code, first.offers[0].code);
  }
  assert.equal(offered.length, 1);

  // The code still changes when it runs out, and the one before it is watched for a minute more.
  now = first.offers[0].expires;
  const second = await shownQrOffers(owner, { now });
  assert.equal(second.made, true);
  assert.deepEqual(second.offers.map(offer => offer.id), [second.offers[0].id, first.offers[0].id]);
  assert.equal(second.offers[0].expires, now + QR_SIGN_IN_LIFETIME_MS);
  now += 61 * 1000;
  assert.deepEqual((await shownQrOffers(owner, { now })).offers.map(offer => offer.id), [second.offers[0].id]);

  // A code that took a key is not shown again, and another account on this device never sees this one's codes.
  spendQrOffers();
  const third = await shownQrOffers(owner, { now });
  assert.equal(third.made, true);
  assert.notEqual(third.offers[0].id, second.offers[0].id);
  const other = await shownQrOffers(account('other'), { now });
  assert.equal(other.made, true);
  assert.deepEqual(other.offers.length, 1);
  assert.equal(offered.filter(row => row.account === 'owner').length, 3);

  // An offer the server refuses is not kept, so no code shows that leads nowhere.
  spendQrOffers();
  const refusing = { id: 'owner', offerQrSignIn: async () => { throw new Error('offline'); } };
  await assert.rejects(shownQrOffers(refusing, { now }));
  const after = await shownQrOffers(owner, { now });
  assert.equal(after.made, true);
});

test('too many sign-ins at once is said as that, not as a lost connection', async () => {
  const { qrFailure } = await import('../src/qr-sign-in-answer.js');
  const tooMany = Object.assign(new Error('Too many sign-ins at once'), { code: '54000' });
  assert.equal(qrFailure(tooMany, copy.showSignInFailed), copy.qrTooMany);
  assert.equal(qrFailure(tooMany, copy.qrNoReply), copy.qrTooMany);
  assert.doesNotMatch(copy.qrTooMany, /connection/i);
  // Anything else keeps the words of the place it happened, and being offline is said first.
  assert.equal(qrFailure(new Error('fetch failed'), copy.showSignInFailed), copy.showSignInFailed);
  assert.equal(qrFailure(undefined, copy.qrNoReply), copy.qrNoReply);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try { assert.equal(qrFailure(new Error('fetch failed'), copy.qrNoReply), copy.qrSignInOffline); }
  finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  }
});

// Someone who saw a code can answer it before the device that showed it. The scanning device refuses, and says why.
test('a code answered by another device than the one that showed it is refused and said as that, in both directions', async () => {
  for (const shown of [await newQrSignIn(), await newQrSignInOffer()]) {
    const code = readQrSignInCode(shown.code);
    const { hello, keys } = await sayQrSignInHello(code);
    // The onlooker read the code, so they hold its secret and can seal a reveal, but only of a key of their own.
    const onlooker = await newQrSignIn();
    const forged = await acceptQrSignInHello({ ...shown, publicKey: onlooker.publicKey, privateKey: onlooker.privateKey }, hello);
    const refused = await finishQrSignInHello(keys, forged.reveal).then(() => null, error => error);
    assert.ok(refused instanceof QrSignInAnsweredError);
    // Without the code's secret the reveal doesn't even open, which is the same thing to the person.
    const stranger = await newQrSignIn();
    const blind = await acceptQrSignInHello(stranger, (await sayQrSignInHello(readQrSignInCode(stranger.code))).hello);
    await assert.rejects(finishQrSignInHello(keys, blind.reveal), QrSignInAnsweredError);
    await assert.rejects(finishQrSignInHello(keys, 'v1.AAAAAAAAAAAAAAAA.AAAA'), QrSignInAnsweredError);
    // The device that did show the code is still accepted.
    const { reveal } = await acceptQrSignInHello(shown, hello);
    assert.match((await finishQrSignInHello(keys, reveal)).check, /^\d{3} \d{3}$/);

    // Both screens word a failure through qrFailure: this one gets its own words, whatever the screen would say for
    // a reply that never came, and even while offline.
    for (const otherwise of [copy.qrNoReply, copy.qrSignInFailed]) assert.equal(qrFailure(refused, otherwise), copy.qrAnsweredByOther);
  }
  assert.match(copy.qrAnsweredByOther, /another device/);
  assert.match(copy.qrAnsweredByOther, /new code/);
  assert.ok(![copy.qrNoReply, copy.qrSignInFailed, copy.qrSignInOffline, copy.scanCodeUsed].includes(copy.qrAnsweredByOther));
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  try { assert.equal(qrFailure(new QrSignInAnsweredError(), copy.qrNoReply), copy.qrAnsweredByOther); }
  finally {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  }
});

test('the two screens that scan a code say what stopped the sign-in through the same wording', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8');
  // The signed-in device that scanned (connect) and the device signing in that scanned (ask).
  assert.match(await source('qr-sign-in-settings.js'), /catch \(error\) \{\s+if \(live\(current\)\) failed\(qrFailure\(error, t\.qrNoReply\), scan\);/);
  assert.match(await source('qr-sign-in-page.js'), /catch \(error\) \{\s+if \(live\(current\)\) begin\('scan', qrFailure\(error, t\.qrSignInFailed\)\);/);
});
