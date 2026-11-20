// The reminder schedule a device publishes so the server can send web push reminders. The server
// learns only when reminders are due. Each entry's text is encrypted with the workspace key, and
// the account, entry and due time are its authenticated data, so the server can't move an entry
// to another time or account without the device noticing. The service worker opens entries with
// the same format; keep the two in step.

/**
 * @typedef {{ id: string, title: string, details: string, date: string, time: string, at: number }} PendingReminder
 * @typedef {{ title: string, body: string, task: string, date: string, time: string }} ReminderContents
 * @typedef {{ id: string, due: number, payload: string }} ScheduleEntry
 */

// Notifications show a short title and body, which keeps every push message small.
export const REMINDER_TITLE_LENGTH = 120;
export const REMINDER_BODY_LENGTH = 120;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** @param {Uint8Array} bytes */
function encode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
/** @param {string} value */
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0));

/** @param {string} owner @param {string} id @param {number} due */
export const reminderContext = (owner, id, due) => `noticas.reminder.v1:${owner}:${id}:${due}`;

/** A stable entry ID that the server can't link back to a task. @param {PendingReminder} reminder */
export async function reminderEntryId({ id, date, time }) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`noticas.reminder.v1:${id}@${date}T${time}`));
  return encode(new Uint8Array(digest));
}

/** @param {string} text @param {number} length */
const shorten = (text, length) => [...text].length > length ? `${[...text].slice(0, length - 1).join('')}…` : text;

/** @param {CryptoKey} key @param {string} owner @param {string} id @param {number} due @param {ReminderContents} contents */
export async function sealReminder(key, owner, id, due, contents) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(reminderContext(owner, id, due)) },
    key, encoder.encode(JSON.stringify(contents)));
  return `v1.${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

/** @param {CryptoKey} key @param {string} owner @param {ScheduleEntry} entry @returns {Promise<ReminderContents>} */
export async function openReminder(key, owner, { id, due, payload }) {
  const match = /^v1\.([\w-]{16})\.([\w-]+)$/.exec(payload);
  if (!match) throw new Error('Unrecognized reminder.');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(match[1]), additionalData: encoder.encode(reminderContext(owner, id, due)) },
    key, decode(match[2]));
  return JSON.parse(decoder.decode(plaintext));
}

/**
 * The upcoming reminders as schedule entries.
 * @param {CryptoKey} key @param {string} owner @param {PendingReminder[]} reminders @param {number} [now]
 * @returns {Promise<ScheduleEntry[]>}
 */
export async function reminderSchedule(key, owner, reminders, now = Date.now()) {
  return Promise.all(reminders.filter(reminder => reminder.at > now).map(async reminder => {
    const id = await reminderEntryId(reminder);
    const contents = {
      title: shorten(reminder.title, REMINDER_TITLE_LENGTH), body: shorten(reminder.details, REMINDER_BODY_LENGTH),
      task: reminder.id, date: reminder.date, time: reminder.time,
    };
    return { id, due: reminder.at, payload: await sealReminder(key, owner, id, reminder.at, contents) };
  }));
}
