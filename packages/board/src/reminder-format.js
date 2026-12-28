import { localDate, reminderMoment } from './core.js';
import { escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { clockTime } from './time-format.js';

/** @typedef {import('../../core/src/reminders.js').Reminder} Reminder */
/** @typedef {import('../../core/src/reminders.js').ReminderRepeat} ReminderRepeat */

/** @param {string} date */
export const asDate = date => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day);
};
/** @param {string} a @param {string} b */
const daysBetween = (a, b) => Math.round((asDate(b).getTime() - asDate(a).getTime()) / 86400000);

/** @param {string} time */
export const formatTime = time => clockTime(time);
/** @param {string} date @param {Intl.DateTimeFormatOptions} options */
export const formatDay = (date, options) => asDate(date).toLocaleDateString(undefined, options);
/** @param {number} day Sunday is 0. @param {'long' | 'short' | 'narrow'} [width] */
export const weekdayName = (day, width = 'long') => new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: width });

/**
 * Date for reminders: Today, Tomorrow, Yesterday, 27 Nov, or 27 Nov 2027 (never a weekday).
 * @param {string} date @param {Date} [now]
 */
function formatReminderDate(date, now = new Date()) {
  const today = localDate(now);
  const offset = daysBetween(today, date);
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  if (offset === -1) return 'Yesterday';
  /** @type {Intl.DateTimeFormatOptions} */
  const options = { day: 'numeric', month: 'short' };
  if (date.slice(0, 4) !== today.slice(0, 4)) options.year = 'numeric';
  return formatDay(date, options);
}

/** @param {Reminder} reminder @param {{ now?: Date }} [options] */
export function formatReminder(reminder, { now = new Date() } = {}) {
  const date = formatReminderDate(reminder.date, now);
  return reminder.time ? `${date}, ${formatTime(reminder.time)}` : date;
}

/** @param {ReminderRepeat} repeat */
export function describeRepeat({ every, unit, weekdays }) {
  const days = unit === 'week' && weekdays?.length
    ? ` on ${weekdays.length === 7 ? 'every day' : weekdays.map(day => weekdayName(day, weekdays.length > 2 ? 'short' : 'long')).join(', ')}`
    : '';
  if (every === 1 && !days) return { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' }[unit];
  return `Every ${every === 1 ? unit : `${every} ${unit}s`}${days}`;
}

/** @param {{ reminder?: Reminder, done?: boolean }} task @param {Date} [now] */
export const isOverdue = (task, now = new Date()) => Boolean(task.reminder && !task.done && reminderMoment(task.reminder) <= now);

/** @param {{ reminder?: Reminder, done?: boolean }} task */
export function reminderChipHTML(task) {
  if (!task.reminder) return '';
  const label = formatReminder(task.reminder);
  const repeat = task.reminder.repeat ? describeRepeat(task.reminder.repeat) : '';
  const at = reminderMoment(task.reminder).getTime();
  const description = `Reminder ${label}${repeat ? `, repeats ${repeat.toLowerCase()}` : ''}. Change reminder`;
  // The chip opens the picker; with a mouse, the X after it removes the reminder in one click, with Undo.
  return `<div class="reminder-chip-row"><button type="button" class="reminder-chip${isOverdue(task) ? ' is-overdue' : ''}" data-action="task.reminder"
    data-reminder-at="${at}" data-reminder-date="${e(task.reminder.date)}"${task.reminder.time ? ` data-reminder-time="${e(task.reminder.time)}"` : ''}${repeat ? ` data-reminder-repeat="${e(repeat)}"` : ''} aria-haspopup="dialog" aria-label="${e(description)}">${icon('bell')}<span>${e(label)}</span>${repeat ? icon('repeat') : ''}</button><button
    type="button" class="icon-button reminder-chip-clear" data-action="task.reminder-clear" aria-label="${e(`Remove reminder ${label}`)}">${icon('close')}</button></div>`;
}

/** Marks chips overdue once their time passes and refreshes relative dates (Today/Tomorrow) after midnight. @param {ParentNode} [root] @param {Date} [nowDate] */
export function refreshReminderChips(root = document, nowDate = new Date()) {
  const now = nowDate.getTime();
  for (const chip of root.querySelectorAll('.reminder-chip[data-reminder-at]')) {
    if (!(chip instanceof HTMLElement)) continue;
    if (!chip.classList.contains('is-overdue') && Number(chip.dataset.reminderAt) <= now && !chip.closest('.completed')) {
      chip.classList.add('is-overdue');
    }
    const date = chip.dataset.reminderDate;
    if (!date) continue;
    const label = formatReminder(chip.dataset.reminderTime ? { date, time: chip.dataset.reminderTime } : { date }, { now: nowDate });
    const span = chip.querySelector('span');
    if (span && span.textContent !== label) {
      span.textContent = label;
      const repeat = chip.dataset.reminderRepeat || '';
      chip.setAttribute('aria-label', `Reminder ${label}${repeat ? `, repeats ${repeat.toLowerCase()}` : ''}. Change reminder`);
      const clear = chip.parentElement?.querySelector('.reminder-chip-clear');
      clear?.setAttribute('aria-label', `Remove reminder ${label}`);
    }
  }
}
