import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createSync } from '../src/core.js';

const owner = 'test-owner';

function memory() {
  const data = new Map();
  return { getItem: name => data.get(name) ?? null, setItem: (name, value) => data.set(name, value) };
}

// A cloud with one workspace row that accepts the first upload.
function cloud() {
  let row = null;
  const select = () => ({ eq: () => ({ maybeSingle: async () => ({ data: row && { revision: row.revision } }), eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) });
  const insert = values => ({ select: () => ({ maybeSingle: async () => { row = { ...values }; return { data: { revision: row.revision } }; } }) });
  return { from: () => ({ select, insert }) };
}

async function setup(t, readKey) {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  t.mock.method(console, 'warn', () => {});
  const sync = createSync({ storage: memory(), owner, client: cloud(), readKey, canApply: () => true, applyWorkspace() {}, changed() {} });
  t.after(() => {
    sync.stop();
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  });
  await sync.start();
  return sync;
}

async function settle(sync, done) {
  for (let i = 0; i < 200 && !done(sync.status); i++) await delay(5);
}

const key = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

test('a key that fails to read once is read again at the next sync check, without asking to sign in', async t => {
  const saved = await key();
  let reads = 0;
  const sync = await setup(t, async () => {
    if (++reads === 1) throw new DOMException('Internal error opening backing store', 'UnknownError');
    return saved;
  });
  await settle(sync, status => status.mode === 'synced');
  assert.equal(reads, 2);
  assert.equal(sync.status.mode, 'synced');
});

test('a key that keeps failing to read asks to start Noticas again only after several reads and a minute', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  let reads = 0;
  const sync = await setup(t, async () => { reads++; throw new DOMException('Internal error opening backing store', 'UnknownError'); });
  const check = async () => {
    const before = reads;
    sync.wake();
    await settle(sync, () => reads > before);
    await delay(10);
  };
  // Opening Noticas reads the key and then checks sync, which reads it again.
  await settle(sync, () => reads >= 2);
  await delay(10);
  assert.equal(sync.status.mode, 'waiting');
  // A third failure soon after is not enough on its own.
  await check();
  assert.equal(sync.status.mode, 'waiting');
  now += 70_000;
  await check();
  assert.equal(sync.status.mode, 'reload');
  assert.equal(sync.status.error, 'UnknownError: Internal error opening backing store');
  assert.doesNotMatch(sync.status.detail, /sign/i);
});

test('a key missing from this device still asks to sign in again', async t => {
  const sync = await setup(t, async () => undefined);
  await settle(sync, status => status.mode === 'password');
  assert.equal(sync.status.mode, 'password');
});

test('reopening with an unchanged cloud revision skips downloading ciphertext once the key is verified', async t => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  const saved = await key();
  const storage = memory();
  let row = null;
  let ciphertextReads = 0;
  const client = {
    from: () => ({
      select: columns => ({
        eq: () => ({
          maybeSingle: async () => ({ data: row && { revision: row.revision } }),
          eq: () => ({
            maybeSingle: async () => {
              if (columns.includes('ciphertext')) ciphertextReads++;
              return { data: row };
            },
          }),
        }),
      }),
      insert: values => ({
        select: () => ({
          maybeSingle: async () => {
            row = { ...values };
            return { data: { revision: row.revision } };
          },
        }),
      }),
    }),
  };
  const first = createSync({ storage, owner, client, readKey: async () => saved, canApply: () => true, applyWorkspace() {}, changed() {} });
  t.after(() => {
    first.stop();
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  });
  await first.start();
  await settle(first, status => status.mode === 'synced');
  first.stop();

  const second = createSync({ storage, owner, client, readKey: async () => saved, canApply: () => true, applyWorkspace() {}, changed() {} });
  t.after(() => second.stop());
  await second.start();
  await settle(second, status => status.mode === 'synced');
  assert.equal(ciphertextReads, 0);
  assert.ok(second.lastCheckedAt > 0);
});
