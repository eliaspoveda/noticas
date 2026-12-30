import { base64url, deviceKey, fromBase64url, reminderSchedule } from './core.js';
import { pendingReminders } from './reminder-alerts.js';

// Web push reminders reach a browser while Noticas is closed.
// Publishing: every signed-in device, Android included, publishes the upcoming reminders after
// each workspace it uploads, so the server's schedule follows the cloud workspace whichever device
// changed it. The server sees due times; titles and details are encrypted with the workspace key.
// It stores them only for accounts with a browser subscribed to push.
// Receiving: a browser with notification permission subscribes to push, publishes right away so
// its reminders start, and its service worker shows them.
const keyCacheName = 'noticas.push.public-key';
const publishedCachePrefix = 'noticas.push.published.';
const KEY_CACHE_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('../../core/src/loose-types.js').Answer} Answer
 * @typedef {{ revision: string, signature: string }} PublishedSchedule
 * @typedef {{
 *   rpc: (fn: string, params?: Record<string, unknown>) => PromiseLike<Answer>,
 *   functions: { invoke: (name: string, options?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' }) => Promise<Answer> },
 * }} ReminderPushClient
 */

export const webPushSupported = () => 'PushManager' in window && 'serviceWorker' in navigator && 'Notification' in window;

/** @param {string} value */
const unpadded = value => value.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/**
 * What a schedule depends on, to skip publishing one the server already has.
 * @param {Workspace} workspace
 */
function scheduleSignature(workspace) {
  return JSON.stringify(pendingReminders(workspace).map(({ id, title, details, date, time, at }) => [id, title, details, date, time, at]));
}

/**
 * Decides when to publish. `publish(revision, workspace)` resolves true when the server took the
 * schedule and false when the revision was no longer current; it rejects when it couldn't tell.
 * @param {{
 *   publish: (revision: string, workspace: Workspace) => Promise<boolean>,
 *   delay?: number,
 *   loadPublished?: (() => PublishedSchedule | null) | null,
 *   savePublished?: ((entry: PublishedSchedule | null) => void) | null,
 * }} options
 */
export function createSchedulePublisher({ publish, delay = 1500, loadPublished = null, savePublished = null }) {
  /** @typedef {{ revision: string, workspace: Workspace }} Job */
  /** @type {PublishedSchedule | null} */
  let published = null;
  let loaded = false;
  /** @type {Job | null} */
  let owed = null;
  /** @type {Job | null} */
  let current = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let reconciled = false, running = false, stopped = false;

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    if (!loadPublished) return;
    try {
      const saved = loadPublished();
      if (saved && typeof saved.revision === 'string' && typeof saved.signature === 'string') {
        published = { revision: saved.revision, signature: saved.signature };
      }
    } catch { /* Ignore unreadable cache entries. */ }
  }

  /** @param {PublishedSchedule | null} entry */
  function rememberPublished(entry) {
    published = entry;
    if (!savePublished) return;
    try { savePublished(entry); } catch { /* Best-effort cache. */ }
  }

  async function run() {
    if (running || !owed || stopped) return;
    running = true;
    const job = owed;
    const { revision, workspace } = job;
    let failed = false;
    try {
      const accepted = await publish(revision, workspace);
      if (accepted) rememberPublished({ revision, signature: scheduleSignature(workspace) });
      // Not accepted: a newer revision was uploaded by another device, which publishes its own schedule.
      if (owed === job) owed = null;
    } catch { failed = true; }
    running = false;
    // A failed publish is tried again on the next sync status while its revision stays current.
    if (owed && !(failed && owed === job)) schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(run, delay);
  }

  return {
    /**
     * After this device uploads a workspace.
     * @param {{ revision: string, previous: string | null, workspace: Workspace }} info
     */
    uploaded({ revision, previous, workspace }) {
      ensureLoaded();
      reconciled = true;
      // Unchanged reminders on top of what this device published need nothing new.
      if (published && published.revision === previous && published.signature === scheduleSignature(workspace)) {
        rememberPublished({ ...published, revision });
        owed = null;
        return;
      }
      owed = { revision, workspace };
      schedule();
    },
    /**
     * Whenever the sync status changes. `revision` is set while the workspace matches the cloud.
     * @param {string | null} revision
     * @param {Workspace} workspace
     */
    synced(revision, workspace) {
      if (!revision) return;
      ensureLoaded();
      current = { revision, workspace };
      if (owed && owed.revision !== revision) owed = null;
      // Once per page load, publish what the cloud has, in case an earlier publish never arrived.
      if (!reconciled) {
        reconciled = true;
        if (published && published.revision === revision && published.signature === scheduleSignature(workspace)) return;
        owed = { revision, workspace };
      }
      if (owed) schedule();
    },
    /**
     * When what the reminders depend on changed without the workspace being uploaded, as when a shared list did.
     * `revision` is set while the workspace matches the cloud; otherwise its upload publishes.
     * @param {string | null} revision
     * @param {Workspace} workspace
     */
    changed(revision, workspace) {
      if (!revision) return;
      ensureLoaded();
      current = { revision, workspace };
      if (published && published.revision === revision && published.signature === scheduleSignature(workspace)) return;
      reconciled = true;
      owed = current;
      schedule();
    },
    /** Publishes what the cloud has now, for example once this browser has subscribed. */
    refresh() {
      loaded = true;
      rememberPublished(null);
      // Before the first sync the page-load publish still comes.
      if (!current) return;
      reconciled = true;
      owed = current;
      schedule();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

function cachedKey() {
  try {
    const { key, at } = JSON.parse(localStorage.getItem(keyCacheName) || 'null') ?? {};
    return typeof key === 'string' && Date.now() - at < KEY_CACHE_MS ? key : null;
  } catch { return null; }
}

/**
 * `receive` is whether this device can get web push; Android shows reminders itself.
 * @param {{ client: ReminderPushClient, owner: string, receive: boolean }} options
 */
export function createReminderPush({ client, owner, receive }) {
  let available = false, receiving = false, stopped = false;
  /** @type {Promise<void> | null} */
  let subscribing = null;
  const registration = () => navigator.serviceWorker.getRegistration().catch(() => null);

  const publishedCacheKey = `${publishedCachePrefix}${owner}`;
  const publisher = createSchedulePublisher({
    loadPublished() {
      try { return JSON.parse(localStorage.getItem(publishedCacheKey) || 'null'); } catch { return null; }
    },
    savePublished(entry) {
      try {
        if (entry) localStorage.setItem(publishedCacheKey, JSON.stringify(entry));
        else localStorage.removeItem(publishedCacheKey);
      } catch { /* Ignore storage quota errors. */ }
    },
    async publish(revision, workspace) {
      const key = await deviceKey(owner);
      if (!key) return false;
      const reminders = pendingReminders(workspace);
      const entries = await reminderSchedule(key, owner, reminders);
      const { data, error } = await client.rpc('noticas_replace_reminder_schedule', { p_revision: revision, p_reminders: entries });
      if (error) throw error;
      return data === true;
    },
  });

  async function publicKey() {
    const cached = cachedKey();
    if (cached) return cached;
    const { data, error } = await client.functions.invoke('send-reminders', { method: 'GET' });
    if (error) throw error;
    const key = typeof data?.publicKey === 'string' ? data.publicKey : null;
    // Only a real key is kept, so push turns on as soon as the server is set up.
    if (key) try { localStorage.setItem(keyCacheName, JSON.stringify({ key, at: Date.now() })); } catch { /* Ask again next time. */ }
    return key;
  }

  async function subscribe() {
    const worker = await registration();
    const key = worker && await publicKey();
    if (!key || stopped) return;
    let subscription = await worker.pushManager.getSubscription();
    // A new server key needs a new subscription.
    const current = subscription?.options.applicationServerKey;
    if (subscription && (!current || base64url(new Uint8Array(current)) !== key)) {
      await subscription.unsubscribe().catch(() => {});
      subscription = null;
    }
    subscription ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64url(key) });
    // A push subscription always has both keys.
    const keys = /** @type {{ p256dh: string, auth: string }} */ (subscription.toJSON().keys);
    const { error } = await client.rpc('noticas_save_push_subscription', {
      p_endpoint: subscription.endpoint, p_p256dh: unpadded(keys.p256dh), p_auth: unpadded(keys.auth),
    });
    if (error) throw error;
    receiving = true;
    // Until now the server may have kept no reminders for this account.
    publisher.refresh();
  }

  /** Subscribes once per page load when notifications are allowed, which also refreshes the server's copy. */
  function receiveReminders() {
    if (!available || stopped || Notification.permission !== 'granted') return;
    subscribing ??= subscribe().catch(() => { subscribing = null; });
  }

  // Push is available on a hosted release with a service worker, once the server is set up.
  if (receive) {
    void registration().then(async worker => {
      available = Boolean(worker && await publicKey().catch(() => null));
      receiveReminders();
    });
  }

  return {
    get available() { return available; },
    /** Whether this browser is subscribed, so its service worker shows the reminders. */
    get receiving() { return receiving && !stopped && Notification.permission === 'granted'; },
    uploaded: publisher.uploaded,
    synced: publisher.synced,
    changed: publisher.changed,
    /** After the person allows notifications. */
    receiveReminders,
    /** Stops push reminders for this account on this browser. */
    async stop() {
      stopped = true;
      publisher.stop();
      if (!receive) return;
      const subscription = await (await registration())?.pushManager.getSubscription().catch(() => null);
      if (!subscription) return;
      await Promise.allSettled([
        client.rpc('noticas_delete_push_subscription', { p_endpoint: subscription.endpoint }),
        subscription.unsubscribe(),
      ]);
    },
  };
}
