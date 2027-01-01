import { DEFAULT_REMINDER_TIME, localDate, pendingReminders, reminderMoment } from './core.js';

export { pendingReminders };

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').PendingReminder} PendingReminder
 * @typedef {import('./core.js').Untrusted} Untrusted
 */

// Upcoming reminders for open tasks. Android schedules them with the system so they arrive
// while the app is closed. A browser without web push shows them from an open tab. With web push
// (reminder-push.js) only the service worker shows them, even with a tab open, because some
// desktops show a second popup when a tab and a push both show the same reminder.
const MAX_TIMER = 24 * 60 * 60 * 1000;
const shownKey = 'noticas.reminders.shown';
let pushDelivers = () => false;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
let checkedAt = Date.now();
let lastOffset = new Date(checkedAt).getTimezoneOffset();
/** @type {PendingReminder[]} */
let latest = [];
/** @type {((reminders: { id: string, title: string, details: string, date: string, time: string }[]) => void) | null} */
let nativeSchedule = null;
let onDue = () => {};
/** @type {(taskId: string) => void} */
let onOpen = () => {};

/** @param {Pick<PendingReminder, 'id' | 'date' | 'time'>} reminder */
const keyOf = reminder => `${reminder.id}@${reminder.date}T${reminder.time}`;

/** @returns {Set<string>} */
function readShown() {
  try { return new Set(JSON.parse(localStorage.getItem(shownKey) || '[]')); } catch { return new Set(); }
}
/** @param {string[]} keys @param {Set<string>} [existing] */
function remember(keys, existing = readShown()) {
  if (!keys.length) return;
  try {
    const shown = [...existing, ...keys].slice(-200);
    localStorage.setItem(shownKey, JSON.stringify(shown));
  } catch { /* A repeated notification is better than none. */ }
}

/** @param {PendingReminder} reminder */
async function notify(reminder) {
  const options = {
    body: reminder.details.slice(0, 200), tag: keyOf(reminder), icon: './icon-192.png', badge: './icon-192.png',
    data: { taskId: reminder.id },
  };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    // Done and Later work only from the service worker, which handles their presses (sw.js), as on pushed reminders.
    if (registration) {
      const shownAt = new Date();
      const hour = shownAt.getHours() + 3;
      /** @param {number} n */
      const pad = n => String(n).padStart(2, '0');
      const day = hour <= 21 ? shownAt : new Date(shownAt.getFullYear(), shownAt.getMonth(), shownAt.getDate() + 1);
      const laterDate = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
      const laterTime = hour <= 21 ? `${pad(hour)}:00` : DEFAULT_REMINDER_TIME;
      /** @type {NotificationOptions & { actions: { action: string, title: string }[] }} */
      const withActions = {
        ...options, data: { ...options.data, date: reminder.date, time: reminder.time, laterDate, laterTime },
        actions: [{ action: 'done', title: 'Done' }, { action: 'later', title: hour <= 21 ? 'Later today' : 'Tomorrow' }],
      };
      return await registration.showNotification(reminder.title, withActions);
    }
  } catch { /* Fall back to a page notification. */ }
  try {
    const notification = new Notification(reminder.title, options);
    notification.onclick = () => { window.focus(); notification.close(); onOpen(reminder.id); };
  } catch { /* Some browsers only allow notifications from a service worker. */ }
}

/** @param {number} now */
function nextMidnightMs(now) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 50).getTime();
}

function check() {
  clearTimeout(timer);
  const now = Date.now();
  const offset = new Date(now).getTimezoneOffset();
  const tzChanged = offset !== lastOffset;
  if (tzChanged) {
    lastOffset = offset;
    for (const reminder of latest) {
      reminder.at = reminderMoment(reminder.time ? { date: reminder.date, time: reminder.time } : { date: reminder.date }).getTime();
    }
    latest.sort((a, b) => a.at - b.at);
  }
  const dayChanged = localDate(new Date(now)) !== localDate(new Date(checkedAt));
  if (!latest.length) {
    checkedAt = now;
    if (dayChanged || tzChanged) onDue();
    return;
  }
  const due = latest.filter(reminder => reminder.at <= now && reminder.at > checkedAt);
  checkedAt = now;
  if (due.length || dayChanged || tzChanged) {
    onDue();
    if (due.length) {
      const shown = readShown();
      const fresh = due.filter(reminder => !shown.has(keyOf(reminder)));
      remember(fresh.map(keyOf), shown);
      if (globalThis.Notification?.permission === 'granted' && !pushDelivers()) fresh.forEach(notify);
    }
  }
  const next = latest.find(reminder => reminder.at > now);
  const wakeAt = next ? Math.min(next.at, nextMidnightMs(now)) : nextMidnightMs(now);
  timer = setTimeout(check, Math.max(1000, Math.min(wakeAt - now, MAX_TIMER)));
}

/**
 * `schedule` hands the list to the native app instead of using browser notifications.
 * `pushDelivers` says whether web push shows reminders on this browser.
 * `open` shows a task whose notification this page showed and the person clicked.
 * @param {{ schedule?: typeof nativeSchedule, due?: () => void, pushDelivers?: () => boolean, open?: (taskId: string) => void }} [options]
 */
export function startReminderAlerts({ schedule, due, pushDelivers: delivers, open } = {}) {
  if (open) onOpen = open;
  if (delivers) pushDelivers = delivers;
  nativeSchedule = schedule ?? null;
  if (due) onDue = due;
  if (nativeSchedule) return;
  // Timers pause while a computer sleeps, so check again when the page wakes up.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('focus', check);
}

let lastSent = '';
/** @param {Workspace} state */
export function updateReminderAlerts(state) {
  latest = pendingReminders(state);
  lastOffset = new Date().getTimezoneOffset();
  if (nativeSchedule) {
    const reminders = latest.map(({ id, title, details, date, time }) => ({ id, title, details: details.slice(0, 200), date, time }));
    const payload = JSON.stringify(reminders);
    if (payload !== lastSent) {
      lastSent = payload;
      nativeSchedule(reminders);
    }
    return;
  }
  check();
}

export const notificationsBlocked = () => !nativeSchedule && globalThis.Notification?.permission === 'denied';
export const notificationsUnsupported = () => !nativeSchedule && !('Notification' in globalThis);

// A browser signed in to a workspace that already has reminders gets one prompt to turn on
// notifications, since otherwise it only asks when a reminder is saved there.
/** @param {string} owner */
const promptDismissedKey = owner => `noticas.account.${owner}.notification-prompt-dismissed`;

/** @param {{ state: Workspace, owner: string | null | undefined, now?: number }} options */
export function notificationPromptDue({ state, owner, now = Date.now() }) {
  if (nativeSchedule || !owner || globalThis.Notification?.permission !== 'default') return false;
  try { if (localStorage.getItem(promptDismissedKey(owner)) !== null) return false; }
  catch { return false; } // Without storage the prompt couldn’t stay dismissed, so don’t show it.
  return pendingReminders(state).some(reminder => reminder.at > now);
}

/** @param {string} owner */
export function dismissNotificationPrompt(owner) {
  try { localStorage.setItem(promptDismissedKey(owner), new Date().toISOString()); }
  catch { /* It stays hidden until the app reloads. */ }
}

/** Asks for notification permission after the person sets their first reminder. */
export async function requestReminderPermission() {
  if (nativeSchedule || globalThis.Notification?.permission !== 'default') return globalThis.Notification?.permission ?? 'unsupported';
  try { return await Notification.requestPermission(); } catch { return 'default'; }
}

// Done and Later pressed on reminders' notifications in a browser wait in this cache until a tab takes them (sw.js).
// A tab takes each one by deleting it, so two open tabs never both apply it. `apply` returns the keys of those it dealt
// with, and the rest go back to wait, for example while an edit can't be closed.
const reminderActionsCacheName = 'noticas-reminder-actions';
let taking = Promise.resolve();
/** @param {(actions: Untrusted[]) => string[]} apply */
export function takeReminderActions(apply) {
  taking = taking.then(async () => {
    if (!globalThis.caches || !await caches.has(reminderActionsCacheName)) return;
    const cache = await caches.open(reminderActionsCacheName);
    /** @type {{ request: Request, action: Untrusted }[]} */
    const taken = [];
    for (const request of await cache.keys()) {
      const action = await (await cache.match(request))?.json().catch(() => null);
      if (await cache.delete(request) && action) taken.push({ request, action });
    }
    if (!taken.length) return;
    const handled = new Set(apply(taken.map(({ action }) => action)));
    await Promise.all(taken.filter(({ action }) => !handled.has(action.key))
      .map(({ request, action }) => cache.put(request, new Response(JSON.stringify(action)))));
  }).catch(() => { /* They wait for the next try. */ });
  return taking;
}
