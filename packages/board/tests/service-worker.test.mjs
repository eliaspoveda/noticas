import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Runs the hosted service worker against stand-ins for the browser's caches and network.
async function loadWorker({ stored = {}, network = () => new Response('network page'), shell } = {}) {
  const source = await readFile(new URL('../../../apps/web/scripts/sw.js', import.meta.url), 'utf8');
  const version = 'a'.repeat(24);
  const listeners = {};
  const fetches = [];
  const added = [];
  const self = {
    registration: { scope: 'https://noticas.test/' },
    clients: { claim: async () => {}, matchAll: async () => [{}] },
    addEventListener: (type, listener) => { listeners[type] = listener; },
    skipWaiting: () => {},
  };
  const caches = {
    match: async (request) => {
      const url = typeof request === 'string' ? request : request.url;
      return stored[url] ? new Response(stored[url]) : undefined;
    },
    keys: async () => [], has: async () => false,
    open: async () => ({ addAll: async requests => { added.push(...requests); } }),
  };
  const fetch = async (request) => { fetches.push(request.url ?? request); return network(request); };
  new Function('self', 'caches', 'fetch', 'VERSION', 'SHELL', 'SHARE_ERRORS', source)(
    self, caches, fetch, version, shell ?? [`releases/${version}/`], {});
  async function open(path) {
    let response;
    listeners.fetch({
      request: { url: `https://noticas.test/${path}`, method: 'GET', mode: 'navigate' },
      respondWith: promise => { response = promise; },
      waitUntil: () => {},
    });
    return response;
  }
  const text = async path => (await open(path)).text();
  async function install() {
    let done;
    listeners.install({ waitUntil: promise => { done = promise; } });
    await done;
    return added.map(request => [new URL(request.url).pathname, request.cache]);
  }
  const message = (data, ports) => listeners.message({ data, ports });
  return { open, text, install, message, fetches, shell: `https://noticas.test/releases/${version}/` };
}

test('opening Noticas shows the stored release without waiting for the network', async () => {
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => new Promise(() => {}) });
  assert.equal(await worker.text(''), 'stored page');
  assert.equal(await worker.text('index.html'), 'stored page');
  assert.deepEqual(worker.fetches, []);
});

test('the download page opens from the stored release too', async () => {
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => new Promise(() => {}) });
  assert.equal(await worker.text('download'), 'stored page');
  assert.deepEqual(worker.fetches, []);
});

test('the page comes from the network until a release is stored, and fails cleanly offline', async () => {
  assert.equal(await (await loadWorker()).text(''), 'network page');
  const offline = await loadWorker({ network: () => Promise.reject(new TypeError('offline')) });
  assert.equal((await offline.open('')).type, 'error');
});

test('a specific release page opens from the stored copy of that release', async () => {
  const older = `https://noticas.test/releases/${'b'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [older]: 'older release' } });
  assert.equal(await worker.text(`releases/${'b'.repeat(24)}/`), 'older release');
  assert.equal(await worker.text(`releases/${'c'.repeat(24)}/`), 'network page');
});

test('installing reuses the release files the page already downloaded and fetches the rest fresh', async () => {
  const release = `releases/${'a'.repeat(24)}`;
  const worker = await loadWorker({ shell: [`${release}/`, `${release}/src/app.js`, 'favicon.svg', 'manifest.webmanifest'] });
  assert.deepEqual(await worker.install(), [
    [`/${release}/`, 'default'], [`/${release}/src/app.js`, 'default'],
    ['/favicon.svg', 'reload'], ['/manifest.webmanifest', 'reload'],
  ]);
});

test('an open window asking which release the worker serves gets its version, and other messages get nothing', async () => {
  const worker = await loadWorker();
  const answers = [];
  const port = { postMessage: data => answers.push(data) };
  worker.message('release', [port]);
  worker.message('something else', [port]);
  worker.message('release', []);
  assert.deepEqual(answers, ['a'.repeat(24)]);
});
