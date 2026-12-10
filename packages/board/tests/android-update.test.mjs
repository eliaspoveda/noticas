import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  androidUpdate, androidUpdateDismissed, checkAndroidRelease, dismissAndroidUpdate, newerRelease, onAndroidUpdate, resetAndroidUpdate,
} from '../src/android-update.js';

afterEach(() => {
  resetAndroidUpdate();
  delete globalThis.localStorage;
});

const release = version => ({ version, code: Number(version.split('.').reduce((code, part) => code * 1000 + Number(part), 0)), url: 'x' });
const answer = body => async () => ({ ok: true, json: async () => body });

test('a release is newer only when its version and code agree and the code is higher', () => {
  assert.equal(newerRelease(release('1.1.0'), '1.0.0'), '1.1.0');
  assert.equal(newerRelease(release('1.0.10'), '1.0.9'), '1.0.10');
  assert.equal(newerRelease(release('1.0.0'), '1.0.0'), null);
  assert.equal(newerRelease(release('0.9.0'), '1.0.0'), null);
  assert.equal(newerRelease({ version: '2.0.0', code: 5 }, '1.0.0'), null);
  for (const odd of [null, 'text', {}, { version: '<b>', code: 1 }, { version: 2, code: 2 }]) assert.equal(newerRelease(odd, '1.0.0'), null);
  // A build whose own version can't be read offers nothing.
  assert.equal(newerRelease(release('1.1.0'), ''), null);
});

test('the app learns of a newer release from the site and tells the board', async () => {
  let told = 0;
  onAndroidUpdate(() => told++);
  const urls = [];
  const request = async url => { urls.push(url); return { ok: true, json: async () => release('1.2.0') }; };
  assert.equal(await checkAndroidRelease({ version: '1.0.0', request, now: 0 }), '1.2.0');
  assert.deepEqual(urls, ['https://noticas.org/android.json']);
  assert.equal(androidUpdate(), '1.2.0');
  assert.equal(told, 1);
  // It doesn't ask again within a few hours, unless sync paused for a newer Noticas, and then not every moment.
  await checkAndroidRelease({ version: '1.0.0', request, now: 60 * 60 * 1000 });
  assert.equal(urls.length, 1);
  await checkAndroidRelease({ version: '1.0.0', request, now: 60 * 60 * 1000, urgent: true });
  await checkAndroidRelease({ version: '1.0.0', request, now: 60 * 60 * 1000 + 1000, urgent: true });
  assert.equal(urls.length, 2);
  assert.equal(told, 1, 'the same release is not announced twice');
  await checkAndroidRelease({ version: '1.0.0', request, now: 7 * 60 * 60 * 1000 });
  assert.equal(urls.length, 3);
});

test('offline or with a bad answer, what the app knew stays', async () => {
  assert.equal(await checkAndroidRelease({ version: '1.0.0', request: answer(release('1.1.0')), now: 0 }), '1.1.0');
  assert.equal(await checkAndroidRelease({ version: '1.0.0', request: async () => { throw new TypeError('offline'); }, now: 1e9, urgent: true }), '1.1.0');
  assert.equal(await checkAndroidRelease({ version: '1.0.0', request: async () => ({ ok: false }), now: 2e9 }), '1.1.0');
  // Once the installed app is as new as the release, there is nothing to offer.
  assert.equal(await checkAndroidRelease({ version: '1.1.0', request: answer(release('1.1.0')), now: 3e9 }), null);
  assert.equal(androidUpdate(), null);
});

test('a dismissed notice stays hidden until a newer release comes out', async () => {
  const stored = new Map();
  globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  await checkAndroidRelease({ version: '1.0.0', request: answer(release('1.1.0')), now: 0 });
  assert.equal(androidUpdateDismissed(), false);
  dismissAndroidUpdate();
  assert.equal(androidUpdateDismissed(), true);
  await checkAndroidRelease({ version: '1.0.0', request: answer(release('1.2.0')), now: 1e9 });
  assert.equal(androidUpdateDismissed(), false);
  // Without storage the notice just shows again.
  globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  dismissAndroidUpdate();
  assert.equal(androidUpdateDismissed(), false);
});
