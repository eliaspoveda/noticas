// Task reminders. Dates and times are local wall-clock values ("2026-11-20", "09:00"), so a
// reminder set for 09:00 stays at 09:00 when the device changes time zone.

/**
 * @typedef {{ every: number, unit: 'day' | 'week' | 'month' | 'year', weekdays?: number[], start?: string,
 *   until?: string, count?: number }} ReminderRepeat
 * @typedef {{ date: string, time?: string }} ReminderOccurrence
 * @typedef {{ date: string, time?: string, repeat?: ReminderRepeat, next?: string, occurrence?: ReminderOccurrence }} Reminder
 *
 * `occurrence` is where a repeating reminder put off with Later belongs in its series: the day and time it was due
 * before it was moved. The series carries on from there, at its own time, once the task is completed.
 */

const REPEAT_UNITS = ['day', 'week', 'month', 'year'];
export const MAX_REPEAT_EVERY = 999;
export const MAX_REPEAT_COUNT = 999;
// Reminders without a time arrive at the start of the working day.
export const DEFAULT_REMINDER_TIME = '09:00';
const DAY = 86400000;

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** @param {unknown} value */
export function isReminderDate(value) {
  const match = typeof value === 'string' ? datePattern.exec(value) : null;
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1970 && year <= 9999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** @param {unknown} value */
export const isReminderTime = value => typeof value === 'string' && timePattern.test(value);

/** @param {string} date */
const dayNumber = date => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY;
};
/** @param {number} days */
const dateOf = days => new Date(days * DAY).toISOString().slice(0, 10);
/** @param {string} date */
export const weekdayOf = date => new Date(dayNumber(date) * DAY).getUTCDay();

/** @param {Date} [now] */
export function localDate(now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The moment a reminder is due on this device, as a local Date. @param {{ date: string, time?: string }} reminder */
export function reminderMoment({ date, time = DEFAULT_REMINDER_TIME }) {
  const [year, month, day] = date.split('-').map(Number);
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(year, month - 1, day, hours, minutes);
}

// What a reminder's notification says. A note without a title goes by the first line of its text, as it does elsewhere
// (itemName), with the rest under it.
/** @param {{ title: string, details: string }} item */
function reminderText({ title, details }) {
  if (title) return { title, details };
  const [first, ...rest] = details.trim().split('\n');
  return { title: first.trim() || 'Image', details: rest.join('\n').trim() };
}

/**
 * Upcoming reminders for open tasks and for notes, soonest first, leaving out archived categories' and archived lists'.
 * @param {{ categories: { archivedAt?: number, lists: { archivedAt?: number, tasks: import('./model.js').Item[] }[] }[] }} state
 * @returns {{ id: string, title: string, details: string, date: string, time: string, at: number }[]}
 */
export function pendingReminders(state) {
  const reminders = [];
  for (const category of state.categories) {
    // An archived category's reminders wait until it is unarchived.
    if (Number.isSafeInteger(category.archivedAt)) continue;
    for (const list of category.lists) {
      // An archived list's reminders wait until it is unarchived.
      if (Number.isSafeInteger(list.archivedAt)) continue;
      for (const task of list.tasks) {
        if (task.done || !task.reminder) continue;
        const { date, time } = task.reminder;
        reminders.push({ id: task.id, ...reminderText(task), date, time: time ?? '', at: reminderMoment(task.reminder).getTime() });
      }
    }
  }
  return reminders.sort((a, b) => a.at - b.at);
}

/** Adds months, keeping the start's day where the month has it. @param {string} start @param {number} months */
function addMonths(start, months) {
  const [year, month, day] = start.split('-').map(Number);
  const index = year * 12 + month - 1 + months;
  const last = new Date(Date.UTC(Math.floor(index / 12), index % 12 + 1, 0)).getUTCDate();
  return dateOf(Date.UTC(Math.floor(index / 12), index % 12, Math.min(day, last)) / DAY);
}

/**
 * The first occurrence after `after` (a date) whose moment is later than `now`.
 * @param {ReminderRepeat} repeat @param {string} start @param {string} after @param {string | undefined} time @param {Date} now
 */
function followingDate(repeat, start, after, time, now) {
  const from = Math.max(dayNumber(after) + 1, dayNumber(localDate(now)));
  const due = (/** @type {string} */ date) => dayNumber(date) > dayNumber(after) && reminderMoment({ date, time }) > now;
  const { every, unit } = repeat;
  if (unit === 'week') {
    const weekdays = repeat.weekdays?.length ? repeat.weekdays : [weekdayOf(start)];
    // Weeks start on Monday for counting the interval.
    const firstWeek = dayNumber(start) - (weekdayOf(start) + 6) % 7;
    const scanStart = Math.max(from, dayNumber(start));
    for (let day = scanStart; day < scanStart + 7 * (every + 1) + 1; day++) {
      const date = dateOf(day);
      const week = Math.floor((day - firstWeek) / 7);
      if (week % every === 0 && weekdays.includes(weekdayOf(date)) && due(date)) return date;
    }
    return null;
  }
  const startDay = dayNumber(start);
  let step;
  if (unit === 'day') step = Math.floor((from - startDay) / every);
  else {
    const [startYear, startMonth] = start.split('-').map(Number);
    const [fromYear, fromMonth] = dateOf(from).split('-').map(Number);
    const months = (fromYear - startYear) * 12 + fromMonth - startMonth;
    step = Math.floor(months / (unit === 'year' ? 12 : 1) / every);
  }
  for (let k = Math.max(0, step - 1); k < step + 3; k++) {
    const date = unit === 'day' ? dateOf(startDay + k * every) : addMonths(start, k * every * (unit === 'year' ? 12 : 1));
    if (due(date)) return date;
  }
  return null;
}

/**
 * The reminder for the next occurrence after completing this one, or null when the series ends.
 * @param {Reminder} reminder @param {Date} [now]
 * @returns {Reminder | null}
 */
export function nextReminder(reminder, now = new Date()) {
  const { repeat } = reminder;
  if (!repeat || (repeat.count !== undefined && repeat.count <= 1)) return null;
  const due = reminder.occurrence ?? reminder;
  const start = repeat.start ?? due.date;
  const date = followingDate(repeat, start, due.date, due.time, now);
  if (!date || (repeat.until && date > repeat.until)) return null;
  const next = { ...repeat, start };
  if (repeat.count !== undefined) next.count = repeat.count - 1;
  return { date, ...(due.time ? { time: due.time } : {}), repeat: next };
}

/**
 * A reminder put off until another day and time, as Later on a reminder's notification does. A repeating one
 * remembers where it was in its series, so neither its day nor its time moves the rest of the series.
 * @param {Reminder} reminder @param {string} date @param {string} time
 * @returns {Reminder}
 */
export function laterReminder(reminder, date, time) {
  const { next: _, occurrence, ...rest } = reminder;
  const later = { ...rest, date, time };
  if (!reminder.repeat) return later;
  return { ...later, occurrence: occurrence ?? (reminder.time ? { date: reminder.date, time: reminder.time } : { date: reminder.date }) };
}

/**
 * The reminder a completed task keeps: one put off with Later goes back to where it was in its series, so reopening
 * the task puts the series back as it was.
 * @param {Reminder} reminder @returns {Reminder}
 */
export function seriesReminder(reminder) {
  const { occurrence, ...rest } = reminder;
  if (!occurrence) return reminder;
  const { time: _, ...withoutTime } = rest;
  return { ...withoutTime, date: occurrence.date, ...(occurrence.time ? { time: occurrence.time } : {}) };
}

/** @param {unknown} value */
export function isReminder(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const reminder = /** @type {Record<string, import('./model.js').Untrusted>} */ (value);
  if (!isReminderDate(reminder.date) || (reminder.time !== undefined && !isReminderTime(reminder.time))) return false;
  if (reminder.next !== undefined && (typeof reminder.next !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(reminder.next))) return false;
  if (reminder.repeat === undefined) return reminder.occurrence === undefined;
  const occurrence = reminder.occurrence;
  if (occurrence !== undefined && (!occurrence || typeof occurrence !== 'object' || Array.isArray(occurrence)
    || !isReminderDate(occurrence.date) || (occurrence.time !== undefined && !isReminderTime(occurrence.time))
    || Object.keys(occurrence).some(key => key !== 'date' && key !== 'time'))) return false;
  const repeat = reminder.repeat;
  if (!repeat || typeof repeat !== 'object' || Array.isArray(repeat)) return false;
  const count = (/** @type {unknown} */ n, /** @type {number} */ max) => Number.isSafeInteger(n) && Number(n) >= 1 && Number(n) <= max;
  if (!count(repeat.every, MAX_REPEAT_EVERY) || !REPEAT_UNITS.includes(repeat.unit)) return false;
  if (repeat.weekdays !== undefined && (repeat.unit !== 'week' || !Array.isArray(repeat.weekdays) || !repeat.weekdays.length
    || repeat.weekdays.length > 7 || new Set(repeat.weekdays).size !== repeat.weekdays.length
    || !repeat.weekdays.every((/** @type {unknown} */ day) => Number.isInteger(day) && Number(day) >= 0 && Number(day) <= 6))) return false;
  if (repeat.start !== undefined && !isReminderDate(repeat.start)) return false;
  if (repeat.until !== undefined && !isReminderDate(repeat.until)) return false;
  return repeat.count === undefined || count(repeat.count, MAX_REPEAT_COUNT);
}

/** A clean copy of a reminder from the interface, or an error. @param {unknown} value @returns {Reminder} */
export function reminderValue(value) {
  if (!isReminder(value)) throw new Error('Choose a valid reminder date, time and repeat.');
  const { date, time, repeat } = /** @type {Reminder} */ (value);
  /** @type {Reminder} */
  const reminder = { date };
  if (time) reminder.time = time;
  if (repeat) {
    const { every, unit, weekdays, until, count } = repeat;
    reminder.repeat = { every, unit, start: repeat.start ?? date };
    if (weekdays) reminder.repeat.weekdays = [...weekdays].sort((a, b) => a - b);
    if (until) reminder.repeat.until = until;
    else if (count) reminder.repeat.count = count;
  }
  return reminder;
}
