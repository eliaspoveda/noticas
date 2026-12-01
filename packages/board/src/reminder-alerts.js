import { reminderMoment } from './core.js';

// Upcoming reminders for open tasks. Android schedules them with the system so they arrive
// while the app is closed. A browser without web push shows them from an open tab. With web push
// (reminder-push.js) only the service worker shows them, even with a tab open, because some
// desktops show a second popup when a tab and a push both show the same reminder.
const MAX_TIMER = 24 * 60 * 60 * 1000;
const shownKey = 'noticas.reminders.shown';
let pushDelivers = () => false;
let timer;
let checkedAt = Date.now();
let latest = [];
/** @type {((reminders: { id: string, title: string, details: string, date: string, time: string }[]) => void) | null} */
let nativeSchedule = null;
let onDue = () => {};

export function pendingReminders(state) {
  const reminders = [];
  for (const category of state.categories) {
    for (const list of category.lists) {
      for (const task of list.tasks) {
        if (task.done || !task.reminder) continue;
        const { date, time } = task.reminder;
        reminders.push({ id: task.id, title: task.title, details: task.details, date, time: time ?? '', at: reminderMoment(task.reminder).getTime() });
      }
    }
  }
  return reminders.sort((a, b) => a.at - b.at);
}

const keyOf = reminder => `${reminder.id}@${reminder.date}T${reminder.time}`;

function readShown() {
  try { return new Set(JSON.parse(localStorage.getItem(shownKey) || '[]')); } catch { return new Set(); }
}
function remember(keys) {
  try {
    const shown = [...readShown(), ...keys].slice(-200);
    localStorage.setItem(shownKey, JSON.stringify(shown));
  } catch { /* A repeated notification is better than none. */ }
}

async function notify(reminder) {
  const options = {
    body: reminder.details.slice(0, 200), tag: keyOf(reminder), icon: './icon-192.png', badge: './icon-192.png',
    data: { taskId: reminder.id },
  };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) return await registration.showNotification(reminder.title, options);
  } catch { /* Fall back to a page notification. */ }
  try {
    const notification = new Notification(reminder.title, options);
    notification.onclick = () => { window.focus(); notification.close(); };
  } catch { /* Some browsers only allow notifications from a service worker. */ }
}

function check() {
  clearTimeout(timer);
  const now = Date.now();
  const due = latest.filter(reminder => reminder.at <= now && reminder.at > checkedAt);
  checkedAt = now;
  if (due.length) {
    onDue();
    const shown = readShown();
    const fresh = due.filter(reminder => !shown.has(keyOf(reminder)));
    remember(fresh.map(keyOf));
    if (globalThis.Notification?.permission === 'granted' && !pushDelivers()) fresh.forEach(notify);
  }
  const next = latest.find(reminder => reminder.at > now);
  if (next) timer = setTimeout(check, Math.min(next.at - now, MAX_TIMER));
}

/**
 * `schedule` hands the list to the native app instead of using browser notifications.
 * `pushDelivers` says whether web push shows reminders on this browser.
 * @param {{ schedule?: typeof nativeSchedule, due?: () => void, pushDelivers?: () => boolean }} [options]
 */
export function startReminderAlerts({ schedule, due, pushDelivers: delivers } = {}) {
  if (delivers) pushDelivers = delivers;
  nativeSchedule = schedule ?? null;
  if (due) onDue = due;
  if (nativeSchedule) return;
  // Timers pause while a computer sleeps, so check again when the page wakes up.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  window.addEventListener('focus', check);
}

let lastSent = '';
export function updateReminderAlerts(state) {
  latest = pendingReminders(state);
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
const promptDismissedKey = owner => `noticas.account.${owner}.notification-prompt-dismissed`;

export function notificationPromptDue({ state, owner, now = Date.now() }) {
  if (nativeSchedule || !owner || globalThis.Notification?.permission !== 'default') return false;
  try { if (localStorage.getItem(promptDismissedKey(owner)) !== null) return false; }
  catch { return false; } // Without storage the prompt couldn’t stay dismissed, so don’t show it.
  return pendingReminders(state).some(reminder => reminder.at > now);
}

export function dismissNotificationPrompt(owner) {
  try { localStorage.setItem(promptDismissedKey(owner), new Date().toISOString()); }
  catch { /* It stays hidden until the app reloads. */ }
}

/** Asks for notification permission after the person sets their first reminder. */
export async function requestReminderPermission() {
  if (nativeSchedule || globalThis.Notification?.permission !== 'default') return globalThis.Notification?.permission ?? 'unsupported';
  try { return await Notification.requestPermission(); } catch { return 'default'; }
}
