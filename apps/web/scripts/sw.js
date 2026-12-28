// The build supplies a content hash and the complete hosted app shell.
const prefix = 'noticas-shell-';
const cacheName = prefix + VERSION;
const scope = new URL(self.registration.scope);
const releasePath = new URL('releases/', scope).pathname;
const releasePage = /^releases\/[a-f0-9]{24}(?:\/(?:index\.html)?)?$/;
const assets = SHELL.map(path => new URL(path, scope).href);
const shell = new URL(`releases/${VERSION}/`, scope).href;
const staticAssets = new Set(assets.filter(url => !new URL(url).pathname.startsWith(releasePath)));
const shareTarget = new URL('share-target', scope);
const shareCacheName = 'noticas-shares';

// Release files never change, so the copies the page just downloaded are reused. Files outside the release, such as
// the icons, are fetched fresh.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets.map(url => new Request(url, {
    cache: staticAssets.has(url) ? 'reload' : 'default', redirect: 'error',
  })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim().then(() => cleanOldCaches(0)).catch(() => {}));
});

async function cleanOldCaches(maxWindows = 0) {
  // Open tabs may still need to import files from an earlier release.
  if ((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length > maxWindows) return;
  const names = await caches.keys();
  const current = names.indexOf(cacheName);
  if (current < 0) return;
  // A newer worker may already be preparing its cache.
  await Promise.all(names.slice(0, current).filter(name => name.startsWith(prefix))
    .map(name => caches.delete(name)));
}

// Opening Noticas never waits for the network: the page comes from the stored release. The browser checks for a new
// worker on every visit, which stores the next release in the background, and that release opens next time.
// A specific release page opens from whichever stored release has it.
async function navigate(request, page) {
  const stored = await (releasePage.test(page) ? caches.match(request) : caches.match(shell, { cacheName }));
  return stored || await fetch(request, { cache: 'no-cache' }).catch(() => Response.error());
}

// The download page offers the newest apps and names their versions, so it comes from the server whenever it can be
// reached: the stored release can be one behind, and would offer the previous APK or none. Offline, or when the
// server takes longer than DOWNLOAD_WAIT, it opens from the stored release like the app.
const DOWNLOAD_WAIT = 4000;
async function download(request) {
  const stored = () => caches.match(shell, { cacheName });
  const fresh = fetch(request, { cache: 'no-cache' }).then(response => (response.ok ? response : null), () => null);
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve('late'), DOWNLOAD_WAIT); });
  const first = await Promise.race([fresh, late]);
  clearTimeout(timer);
  if (first && first !== 'late') return first;
  // A slow server still answers if nothing was stored.
  return await stored() || (first === 'late' && await fresh) || Response.error();
}

async function cleanExpiredShares() {
  if (!await caches.has(shareCacheName)) return;
  const cache = await caches.open(shareCacheName);
  await Promise.all((await cache.keys()).map(async key => {
    const response = await cache.match(key);
    if (response && Date.parse(response.headers.get('Expires')) <= Date.now()) await cache.delete(key);
  }));
}

const MAX_SHARE_ENTRIES = 20;

function shareError(kind) {
  return new Response(SHARE_ERRORS[kind], {
    status: 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

async function acceptShare(request) {
  try {
    if (request.headers.get('sec-fetch-site') === 'cross-site') return shareError('failedShare');
    const fields = await request.formData();
    const parts = ['title', 'text', 'url'].map(name => fields.get(name))
      .filter(value => typeof value === 'string').map(value => value.trim().slice(0, 10301)).filter(Boolean);
    const text = [...new Set(parts)].join('\n').slice(0, 10301);
    if (!text) return shareError('emptyShare');

    const id = crypto.randomUUID();
    const cache = await caches.open(shareCacheName);
    const existing = await cache.keys();
    if (existing.length >= MAX_SHARE_ENTRIES) {
      await Promise.all(existing.slice(0, existing.length - MAX_SHARE_ENTRIES + 1).map(key => cache.delete(key)));
    }
    await cache.put(`${shareTarget.href}/${id}`, new Response(text, {
      headers: { Expires: new Date(Date.now() + 60 * 60 * 1000).toUTCString() },
    }));
    return Response.redirect(new URL(`#share=${id}`, scope).href, 303);
  } catch {
    return shareError('failedShare');
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode === 'navigate' && request.method === 'POST' && request.url === shareTarget.href) {
    event.respondWith(acceptShare(request));
    event.waitUntil(cleanExpiredShares().catch(() => {}));
    return;
  }
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  const page = url.pathname.slice(scope.pathname.length);
  // The download page is the same shell at another address.
  if (request.mode === 'navigate' && (page === '' || page === 'index.html' || page === 'download' || releasePage.test(page))) {
    event.respondWith(page === 'download' ? download(request) : navigate(request, page));
    event.waitUntil(cleanOldCaches(releasePage.test(page) ? 0 : 1).catch(() => {}));
    event.waitUntil(cleanExpiredShares().catch(() => {}));
  } else if (url.pathname.startsWith(releasePath)) {
    event.respondWith(caches.match(request).then(response => response || fetch(request).catch(() => Response.error())));
  } else if (staticAssets.has(url.href)) {
    event.respondWith(caches.match(request, { cacheName }).then(response => response || fetch(request).catch(() => Response.error())));
  }
});

// Open windows ask which release this worker serves, to offer a reload once it is newer than theirs.
self.addEventListener('message', event => {
  if (event.data === 'release') event.ports[0]?.postMessage(VERSION);
});

// Done and Later on a reminder's notification. The press waits in the cache for Noticas, which applies it to the task
// the next time a tab is open, and a tab that is open now is told at once. Each applies only to the reminder its
// notification showed (applyReminderActions in the board). Later moves the reminder to a new time, which reaches the
// server, and with it the next push, only from an open tab: without one, Noticas opens so the reminder comes back.
const reminderActionsCacheName = 'noticas-reminder-actions';
const reminderActions = new URL('reminder-actions/', scope).href;
const DEFAULT_REMINDER_TIME = '09:00';
// Later today is three hours on, on the hour, while that is no later than 9 pm; after that Later is tomorrow at the
// default time, as on Android (Reminders.later).
function laterReminderTime(now) {
  const hour = now.getHours() + 3;
  const pad = number => String(number).padStart(2, '0');
  const day = hour <= 21 ? now : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return {
    laterDate: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
    laterTime: hour <= 21 ? `${pad(hour)}:00` : DEFAULT_REMINDER_TIME,
  };
}
const laterLabel = now => (now.getHours() + 3 <= 21 ? 'Later today' : 'Tomorrow');

const isAppClient = client => {
  try {
    const url = new URL(client.url);
    return url.origin === scope.origin && (url.pathname === scope.pathname || url.pathname === `${scope.pathname}index.html`);
  } catch { return false; }
};

function resolveLaterTime(now, plannedDate, plannedTime) {
  if (typeof plannedDate === 'string' && typeof plannedTime === 'string') {
    const [y, m, d] = plannedDate.split('-').map(Number);
    const [hh, mm] = plannedTime.split(':').map(Number);
    if (y && m && d && Number.isFinite(hh) && Number.isFinite(mm)) {
      const target = new Date(y, m - 1, d, hh, mm);
      if (target.getTime() > now.getTime()) return { laterDate: plannedDate, laterTime: plannedTime };
    }
  }
  return laterReminderTime(now);
}

async function queueReminderAction(type, task, date, time, plannedDate, plannedTime) {
  const now = new Date();
  const action = {
    key: crypto.randomUUID(), type, task, date, time, at: now.getTime(),
    ...(type === 'later' ? resolveLaterTime(now, plannedDate, plannedTime) : {}),
  };
  const cache = await caches.open(reminderActionsCacheName);
  await cache.put(reminderActions + action.key, new Response(JSON.stringify(action)));
  const windows = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(isAppClient);
  windows.forEach(client => client.postMessage({ type: 'noticas-reminder-actions' }));
  if (!windows.length && type === 'later') await self.clients.openWindow(scope.href);
}

// Notifications open Noticas, reusing an open tab when there is one, and a reminder shows its task there.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data;
  const taskId = data?.taskId;
  const task = typeof taskId === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(taskId) ? taskId : null;
  if (task && ['done', 'later'].includes(event.action) && typeof data.date === 'string' && typeof data.time === 'string') {
    event.waitUntil(queueReminderAction(event.action, task, data.date, data.time, data.laterDate, data.laterTime));
    return;
  }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async windows => {
    const open = windows.find(isAppClient);
    if (!open) return self.clients.openWindow(task ? `${scope.href}#task=${task}` : scope.href);
    await open.focus();
    if (task) open.postMessage({ type: 'noticas-open-task', taskId: task });
  }));
});

// Web push reminders. The message carries the reminder's text encrypted with the workspace key,
// in the format of packages/core/src/reminder-schedule.js, and opens with this device's key.
// Resolves with the account's key, or null when this browser confirmably has none. Rejects when
// the key store couldn't be read, so a passing storage error isn't taken for a signed-out account.
function readDeviceKey(owner) {
  return new Promise((resolve, reject) => {
    let missing = false;
    const open = indexedDB.open('noticas-keys', 1);
    // No key store means no account is signed in on this browser; don't create one.
    open.onupgradeneeded = () => {
      missing = true;
      open.transaction.abort();
    };
    open.onerror = () => (missing ? resolve(null) : reject(open.error));
    open.onblocked = () => reject(new Error('Key storage is busy.'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const request = db.transaction('keys', 'readonly').objectStore('keys').get(owner);
        request.onsuccess = () => { db.close(); resolve(request.result ?? null); };
        request.onerror = () => { db.close(); reject(request.error); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

const fromBase64url = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));

async function openPushedReminder(key, { owner, id, due, payload }) {
  const [, iv, data] = /^v1\.([\w-]{16})\.([\w-]+)$/.exec(payload) ?? [];
  if (!iv) return null;
  // The due time is authenticated, so a reminder the server moved fails to open.
  const additionalData = new TextEncoder().encode(`noticas.reminder.v1:${owner}:${id}:${due}`);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64url(iv), additionalData }, key, fromBase64url(data));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

// A notice about a shared list: someone accepted this account's invite and waits for the list, a list this
// account had accepted is ready, a list's owner asks this account to take it over, or someone invited this account
// to a list. It names the other person only on a browser that holds the account's key.
async function showShareNotice(message) {
  const key = await readDeviceKey(message.owner).catch(() => undefined);
  if (key === null) await self.registration.pushManager.getSubscription().then(subscription => subscription?.unsubscribe()).catch(() => {});
  // Their name when they have one, and their address otherwise.
  const said = typeof message.name === 'string' && message.name ? message.name : message.from;
  const from = key && typeof said === 'string' && said.length <= 320 ? said : '';
  const icon = new URL('icon-192.png', scope).href;
  const [title, body] = !from ? ['Noticas', 'Open Noticas to see what is new in your shared lists.']
    : message.notice === 'accepted' ? ['Invite accepted', `${from} accepted your invite. Open Noticas to finish sharing the list.`]
      : message.notice === 'ready' ? ['Your shared list is ready', `The list from ${from} is ready. Open Noticas to see it.`]
        : message.notice === 'invited' ? ['New shared list', `${from} invited you to a shared list. Open Noticas to accept it.`]
          : ['Will you take over a list?', `${from} asks you to take over a shared list. Open Noticas to answer.`];
  return self.registration.showNotification(title, { body, tag: `share-${message.notice}-${from}`, icon, badge: icon });
}

async function showPushedReminder(data) {
  let message = null;
  try { message = data?.json(); } catch { /* Shown as a general reminder. */ }
  if (message?.v === 1 && message.kind === 'share' && typeof message.owner === 'string' && ['accepted', 'ready', 'asked', 'invited'].includes(message.notice)) {
    return showShareNotice(message);
  }
  const valid = message?.v === 1 && typeof message.owner === 'string' && typeof message.id === 'string'
    && Number.isSafeInteger(message.due) && typeof message.payload === 'string';
  // undefined when the key store couldn't be read.
  const key = valid ? await readDeviceKey(message.owner).catch(() => undefined) : undefined;
  const reminder = key ? await openPushedReminder(key, message).catch(() => null) : null;
  const icon = new URL('icon-192.png', scope).href;
  if (reminder && typeof reminder.title === 'string') {
    const shownAt = new Date();
    const { laterDate, laterTime } = laterReminderTime(shownAt);
    return self.registration.showNotification(reminder.title, {
      body: String(reminder.body ?? ''), tag: `${reminder.task}@${reminder.date}T${reminder.time}`,
      icon, badge: icon, timestamp: message.due, data: { taskId: reminder.task, date: reminder.date, time: reminder.time, laterDate, laterTime },
      actions: [{ action: 'done', title: 'Done' }, { action: 'later', title: laterLabel(shownAt) }],
    });
  }
  // This browser no longer has the account's key, for example after signing out, so it stops
  // getting that account's reminders. Browsers require a notification for every push.
  if (valid && key === null) await self.registration.pushManager.getSubscription().then(subscription => subscription?.unsubscribe()).catch(() => {});
  return self.registration.showNotification('Reminder', {
    body: 'Open Noticas to see it.', tag: valid ? `push-${message.id}` : 'noticas-reminder', icon, badge: icon,
  });
}

self.addEventListener('push', event => {
  event.waitUntil(showPushedReminder(event.data));
});
