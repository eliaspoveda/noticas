import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// Runs the hosted service worker against stand-ins for the browser's caches and network.
// `keys` are the accounts whose key this browser holds, as the worker's key store: null for a browser without one.
function keyStore(keys) {
  return {
    open() {
      const open = { transaction: { abort() {} } };
      queueMicrotask(() => {
        if (!keys) {
          open.onupgradeneeded();
          return open.onerror();
        }
        open.result = {
          close() {},
          transaction: () => ({ objectStore: () => ({ get(owner) {
            const request = { result: keys[owner] };
            queueMicrotask(() => request.onsuccess());
            return request;
          } }) }),
        };
        open.onsuccess();
      });
      return open;
    },
  };
}

async function loadWorker({ stored = {}, network = () => new Response('network page'), shell, keys = null, windows = [{}], cacheNames = [], deletedCaches = [] } = {}) {
  const source = await readFile(new URL('../../../apps/web/scripts/sw.js', import.meta.url), 'utf8');
  const version = 'a'.repeat(24);
  const listeners = {};
  const fetches = [];
  const added = [];
  const shown = [];
  const opened = [];
  const queued = [];
  const subscription = { unsubscribed: false, async unsubscribe() { this.unsubscribed = true; } };
  const self = {
    registration: {
      scope: 'https://noticas.test/',
      showNotification: async (title, options) => { shown.push([title, options.body]); },
      pushManager: { getSubscription: async () => subscription },
    },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async url => { opened.push(url); } },
    addEventListener: (type, listener) => { listeners[type] = listener; },
    skipWaiting: () => {},
  };
  const caches = {
    match: async (request) => {
      const url = typeof request === 'string' ? request : request.url;
      return stored[url] ? new Response(stored[url]) : undefined;
    },
    keys: async () => [...cacheNames], has: async () => false,
    delete: async name => { deletedCaches.push(name); return true; },
    open: async () => ({
      addAll: async requests => { added.push(...requests); },
      put: async (url, response) => { queued.push([url, await response.json()]); },
    }),
  };
  const fetch = async (request) => { fetches.push(request.url ?? request); return network(request); };
  new Function('self', 'caches', 'fetch', 'VERSION', 'SHELL', 'SHARE_ERRORS', 'indexedDB', source)(
    self, caches, fetch, version, shell ?? [`releases/${version}/`], {}, keyStore(keys));
  async function open(path, { waitFor = false } = {}) {
    let response;
    const waited = [];
    listeners.fetch({
      request: { url: `https://noticas.test/${path}`, method: 'GET', mode: 'navigate' },
      respondWith: promise => { response = promise; },
      waitUntil: promise => { waited.push(promise); },
    });
    if (waitFor) await Promise.all(waited);
    return response;
  }
  async function fetchAsset(path) {
    let response;
    listeners.fetch({
      request: { url: `https://noticas.test/${path}`, method: 'GET', mode: 'cors' },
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
  // What the browser shows for a push message, and whether the worker gave up its subscription.
  async function push(data) {
    let done;
    listeners.push({ data: { json: () => data }, waitUntil: promise => { done = promise; } });
    await done;
    return { shown: shown.splice(0), unsubscribed: subscription.unsubscribed };
  }
  // Clicks a notification carrying `data`, as the browser does.
  async function click(data, action = '') {
    let done;
    listeners.notificationclick({ action, notification: { data, close() {} }, waitUntil: promise => { done = promise; } });
    await done;
  }
  return { open, fetchAsset, text, install, message, push, click, opened, queued, fetches, deletedCaches, shell: `https://noticas.test/releases/${version}/` };
}

test('opening Noticas shows the stored release without waiting for the network', async () => {
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => new Promise(() => {}) });
  assert.equal(await worker.text(''), 'stored page');
  assert.equal(await worker.text('index.html'), 'stored page');
  assert.deepEqual(worker.fetches, []);
});

test('the download page comes from the server, so it offers the newest apps', async () => {
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [shell]: 'stored page' } });
  assert.equal(await worker.text('download'), 'network page');
});

test('offline, or with a server error, the download page opens from the stored release', async () => {
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const offline = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => Promise.reject(new TypeError('offline')) });
  assert.equal(await offline.text('download'), 'stored page');
  const failing = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => new Response('down', { status: 503 }) });
  assert.equal(await failing.text('download'), 'stored page');
});

test('a server that does not answer leaves the download page to the stored release', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const shell = `https://noticas.test/releases/${'a'.repeat(24)}/`;
  const worker = await loadWorker({ stored: { [shell]: 'stored page' }, network: () => new Promise(() => {}) });
  const page = worker.open('download');
  await Promise.resolve();
  t.mock.timers.tick(4000);
  assert.equal(await (await page).text(), 'stored page');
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

test('a push about a shared list says who accepted, whose list is ready, who asks or who invited, on a browser signed in to the account', async () => {
  const worker = await loadWorker({ keys: { 'pat-id': {} } });
  const notice = { v: 1, kind: 'share', owner: 'pat-id', from: 'sam@example.com' };
  assert.deepEqual(await worker.push({ ...notice, notice: 'accepted' }), {
    shown: [['Invite accepted', 'sam@example.com accepted your invite. Open Noticas to finish sharing the list.']], unsubscribed: false,
  });
  assert.deepEqual(await worker.push({ ...notice, notice: 'ready' }), {
    shown: [['Your shared list is ready', 'The list from sam@example.com is ready. Open Noticas to see it.']], unsubscribed: false,
  });
  assert.deepEqual(await worker.push({ ...notice, notice: 'asked' }), {
    shown: [['Will you take over a list?', 'sam@example.com asks you to take over a shared list. Open Noticas to answer.']], unsubscribed: false,
  });
  assert.deepEqual(await worker.push({ ...notice, notice: 'invited' }), {
    shown: [['New shared list', 'sam@example.com invited you to a shared list. Open Noticas to accept it.']], unsubscribed: false,
  });
  // Someone with a name is called by it.
  assert.deepEqual((await worker.push({ ...notice, notice: 'accepted', name: 'Sam Lee' })).shown,
    [['Invite accepted', 'Sam Lee accepted your invite. Open Noticas to finish sharing the list.']]);
});

test('a push about a shared list names nobody on a browser that is signed out, which stops getting them', async () => {
  const notice = { v: 1, kind: 'share', notice: 'accepted', owner: 'pat-id', from: 'sam@example.com' };
  const general = [['Noticas', 'Open Noticas to see what is new in your shared lists.']];
  // A browser signed in to another account, or to none, gives up the subscription it was reached through.
  assert.deepEqual(await (await loadWorker({ keys: { 'someone-else': {} } })).push(notice), { shown: general, unsubscribed: true });
  assert.deepEqual(await (await loadWorker()).push(notice), { shown: general, unsubscribed: true });
  // A message that is no notice is shown as the reminder it may be.
  assert.deepEqual((await (await loadWorker()).push({ v: 1, kind: 'share', notice: 'other', owner: 'pat-id' })).shown, [['Reminder', 'Open Noticas to see it.']]);
});

test('a clicked reminder shows its task in the open Noticas window, or opens Noticas at it', async () => {
  const focused = [], told = [];
  const open = { url: 'https://noticas.test/', focus: async () => { focused.push(true); }, postMessage: data => told.push(data) };
  const elsewhere = { url: 'https://example.test/', focus: () => assert.fail('another site was focused'), postMessage: () => assert.fail('another site was told') };
  const withWindow = await loadWorker({ windows: [elsewhere, open] });
  await withWindow.click({ taskId: 'task-1' });
  await withWindow.click(undefined);
  await withWindow.click({ taskId: 'not a task id' });
  assert.equal(focused.length, 3);
  assert.deepEqual(told, [{ type: 'noticas-open-task', taskId: 'task-1' }]);
  assert.deepEqual(withWindow.opened, []);

  const closed = await loadWorker({ windows: [] });
  await closed.click({ taskId: 'task-1' });
  await closed.click({});
  assert.deepEqual(closed.opened, ['https://noticas.test/#task=task-1', 'https://noticas.test/']);
});

test('Done and Later on a reminder wait for Noticas, which an open window is told about and Later opens otherwise', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 8, 17, 20).getTime() });
  const told = [];
  const open = { url: 'https://noticas.test/', focus: () => assert.fail('the window was focused'), postMessage: data => told.push(data) };
  const withWindow = await loadWorker({ windows: [open] });
  await withWindow.click({ taskId: 'task-1', date: '2026-12-08', time: '17:00' }, 'done');
  await withWindow.click({ taskId: 'task-2', date: '2026-12-08', time: '' }, 'later');
  assert.deepEqual(told, [{ type: 'noticas-reminder-actions' }, { type: 'noticas-reminder-actions' }]);
  assert.deepEqual(withWindow.opened, []);
  const [[doneUrl, done], [, later]] = withWindow.queued;
  assert.equal(doneUrl, `https://noticas.test/reminder-actions/${done.key}`);
  assert.deepEqual({ ...done, key: 'k' }, { key: 'k', type: 'done', task: 'task-1', date: '2026-12-08', time: '17:00', at: Date.now() });
  assert.deepEqual([later.type, later.task, later.time, later.laterDate, later.laterTime], ['later', 'task-2', '', '2026-12-08', '20:00']);

  t.mock.timers.setTime(new Date(2026, 11, 8, 19, 5).getTime());
  const closed = await loadWorker({ windows: [] });
  await closed.click({ taskId: 'task-1', date: '2026-12-08', time: '19:00' }, 'done');
  assert.deepEqual(closed.opened, []);
  await closed.click({ taskId: 'task-1', date: '2026-12-08', time: '19:00' }, 'later');
  assert.deepEqual(closed.opened, ['https://noticas.test/']);
  assert.deepEqual([closed.queued[1][1].laterDate, closed.queued[1][1].laterTime], ['2026-12-09', '09:00']);
});

test('single-window navigation cleans older shell caches while preserving newer ones and multi-tab sessions', async () => {
  const current = `noticas-shell-${'a'.repeat(24)}`;
  const older = `noticas-shell-${'0'.repeat(24)}`;
  const newer = `noticas-shell-${'f'.repeat(24)}`;
  const single = await loadWorker({
    stored: { [`https://noticas.test/releases/${'a'.repeat(24)}/`]: 'ok' },
    windows: [{}],
    cacheNames: [older, current, newer],
  });
  await single.open('', { waitFor: true });
  assert.deepEqual(single.deletedCaches, [older]);

  const multi = await loadWorker({
    stored: { [`https://noticas.test/releases/${'a'.repeat(24)}/`]: 'ok' },
    windows: [{}, {}],
    cacheNames: [older, current, newer],
  });
  await multi.open('', { waitFor: true });
  assert.deepEqual(multi.deletedCaches, []);
});

test('offline release and static asset misses return Response.error() instead of rejecting', async () => {
  const worker = await loadWorker({
    shell: [`releases/${'a'.repeat(24)}/`, 'favicon.svg'],
    network: () => Promise.reject(new TypeError('offline')),
  });
  assert.equal((await worker.fetchAsset(`releases/${'a'.repeat(24)}/src/missing.js`)).type, 'error');
  assert.equal((await worker.fetchAsset('favicon.svg')).type, 'error');
});
