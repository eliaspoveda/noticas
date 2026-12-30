import { DEFAULT_REMINDER_TIME, localDate, reminderMoment, weekdayOf, MAX_REPEAT_COUNT, MAX_REPEAT_EVERY } from './core.js';
import { escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { asDate, describeRepeat, formatDay, formatReminder, formatTime, weekdayName } from './reminder-format.js';
import { weekStart as chosenWeekStart } from './week-start.js';
import { timeFormatChoice } from './time-format.js';
import { dismissOnBackdrop } from './dialogs.js';
import { closestTo, find, findAll, part } from './dom.js';
import { phoneLayout } from './platform.js';

/**
 * @typedef {import('./reminder-format.js').Reminder} Reminder
 * @typedef {import('./reminder-format.js').ReminderRepeat} ReminderRepeat
 * @typedef {ReminderRepeat & { start: string }} StartedRepeat
 * @typedef {HTMLFormElement & { every: HTMLInputElement, unit: HTMLSelectElement, start: HTMLInputElement,
 *   until: HTMLInputElement, count: HTMLInputElement, ends: RadioNodeList }} RepeatForm
 * @typedef {{ close: () => void, dialog: HTMLDialogElement }} ReminderPicker
 */

/** @param {number} n */
const pad = n => String(n).padStart(2, '0');
/** @param {number} year @param {number} month @param {number} day */
const dateFromParts = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
/** @param {string} date */
const partsOf = date => date.split('-').map(Number);
/** @param {string} date @param {number} days */
const addDays = (date, days) => { const d = asDate(date); d.setDate(d.getDate() + days); return localDate(d); };

// The time has a panel of its own, as in Google Tasks: a clock face where a tap on an hour turns the dial to the minutes,
// in fives, and a finger can drag the hand round it. The keyboard button at its bottom left swaps the dial for an hour
// and a minute field, for a minute that isn't a five or for typing.
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);
// Where the numbers sit, as a share of the dial's width from its centre: 24-hour clocks put 12 to 23 on an inner ring.
const OUTER_RING = 40, INNER_RING = 26;
/** @type {ReminderPicker | null} */
let openPicker = null;

// Each tap on an hour, minute or AM/PM is felt as a light tick (the app passes its haptics in).
let tick = () => {};

export const reminderPickerOpen = () => Boolean(openPicker);
/** @param {() => void} handler */
export function setReminderPickerHaptics(handler) {
  tick = handler;
}
export function closeReminderPicker() {
  openPicker?.close();
}

/**
 * Opens the floating reminder panel next to `trigger`.
 * `save(reminder | null)` returns false when the change can't be saved, which keeps the panel open.
 * `repeats` is whether a repeat is offered: not in a shared list, where a reminder is one person's own alert.
 * @param {{ trigger: HTMLElement, title: string, reminder?: Reminder | null, save: (reminder: Reminder | null) => boolean | void,
 *   hint?: string, onClose?: () => void, repeats?: boolean }} options
 * @returns {ReminderPicker}
 */
export function showReminderPicker({ trigger, title, reminder, save, hint = '', onClose, repeats = !trigger?.closest?.('[data-shared]') }) {
  openPicker?.close();
  const todayDate = () => localDate();
  /** @param {string} date @param {string} [time] */
  const isPastReminder = (date, time = '') => reminderMoment(time ? { date, time } : { date }) <= new Date();
  const today = todayDate();
  const initialDate = reminder?.date ?? today;
  /** @type {{ date: string, time: string, repeat: ReminderRepeat | null }} */
  const draft = {
    date: initialDate,
    time: reminder?.time ?? '',
    repeat: repeats && reminder?.repeat ? { ...reminder.repeat } : null,
  };
  const initialDraft = {
    date: draft.date,
    time: draft.time,
    repeat: draft.repeat ? JSON.stringify(draft.repeat) : '',
  };
  const draftChanged = () =>
    draft.date !== initialDraft.date
    || draft.time !== initialDraft.time
    || (draft.repeat ? JSON.stringify(draft.repeat) : '') !== initialDraft.repeat;
  let timeDirty = false;
  let repeatDirty = false;
  let month = (initialDate < today ? today : initialDate).slice(0, 7);
  let focusDate = initialDate < today ? today : initialDate;
  const weekStart = chosenWeekStart();
  const ids = `reminder-${crypto.randomUUID().slice(0, 8)}`;

  const dialog = document.createElement('dialog');
  dialog.className = 'reminder-picker';
  dialog.setAttribute('aria-label', `Reminder for ${title}`);
  dialog.innerHTML = `
    <div class="reminder-view" data-view="date">
      <div class="reminder-month">
        <h2 id="${ids}-month" aria-live="polite"></h2>
        <button type="button" class="icon-button" data-reminder="month" data-step="-1" aria-label="Previous month">${icon('chevron-left')}</button>
        <button type="button" class="icon-button" data-reminder="month" data-step="1" aria-label="Next month">${icon('chevron-right')}</button>
      </div>
      <table class="reminder-calendar" role="grid" aria-labelledby="${ids}-month">
        <thead><tr>${Array.from({ length: 7 }, (_, i) => {
          const day = (weekStart + i) % 7;
          return `<th scope="col" abbr="${e(weekdayName(day))}">${e(weekdayName(day, 'narrow'))}</th>`;
        }).join('')}</tr></thead>
        <tbody></tbody>
      </table>
      <div class="reminder-row reminder-time-row">
        ${icon('clock')}
        <button type="button" class="reminder-row-button" data-reminder="time" aria-haspopup="dialog"></button>
        <button type="button" class="icon-button reminder-field-clear" data-reminder="clear-time" aria-label="Remove time" hidden>${icon('close')}</button>
      </div>
      <div class="reminder-row reminder-repeat-row"${repeats ? '' : ' hidden'}>
        ${icon('repeat')}
        <button type="button" class="reminder-row-button" data-reminder="repeat"></button>
        <button type="button" class="icon-button reminder-field-clear" data-reminder="clear-repeat" aria-label="Don’t repeat" hidden>${icon('close')}</button>
      </div>
      ${hint ? `<p class="reminder-hint">${e(hint)}</p>` : ''}
      <p class="reminder-error danger-text" role="alert" hidden></p>
      <div class="dialog-actions">
        ${reminder ? '<button type="button" class="reminder-remove" data-reminder="remove">Remove</button>' : ''}
        <button type="button" data-reminder="cancel">Cancel</button>
        <button type="button" class="primary-button" data-reminder="done">Done</button>
      </div>
    </div>
    <form class="reminder-view reminder-repeat-view" data-view="repeat" hidden>
      <h2 class="reminder-section-label" id="${ids}-every">Repeats every</h2>
      <div class="reminder-every" role="group" aria-labelledby="${ids}-every">
        <input name="every" type="number" min="1" max="${MAX_REPEAT_EVERY}" inputmode="numeric" aria-label="Interval" required>
        <select name="unit" aria-label="Unit">
          <option value="day">day</option><option value="week">week</option>
          <option value="month">month</option><option value="year">year</option>
        </select>
      </div>
      <div class="reminder-weekdays" role="group" aria-label="On these days">${Array.from({ length: 7 }, (_, i) => {
        const day = (weekStart + i) % 7;
        return `<button type="button" data-reminder="weekday" data-day="${day}" aria-pressed="false"
          aria-label="${e(weekdayName(day))}">${e(weekdayName(day, 'narrow'))}</button>`;
      }).join('')}</div>
      <label class="reminder-section-label" for="${ids}-start">Starts</label>
      <input id="${ids}-start" name="start" type="date" required>
      <fieldset class="reminder-ends">
        <legend class="reminder-section-label">Ends</legend>
        <label><input type="radio" name="ends" value="never"><span>Never</span></label>
        <label><input type="radio" name="ends" value="until"><span>On</span>
          <input name="until" type="date" aria-label="End date"></label>
        <label><input type="radio" name="ends" value="count"><span>After</span>
          <span class="reminder-count"><input name="count" type="number" min="1" max="${MAX_REPEAT_COUNT}" inputmode="numeric"
            aria-label="Number of occurrences"><span aria-hidden="true">occurrences</span></span></label>
      </fieldset>
      <p class="reminder-error danger-text" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" data-reminder="repeat-cancel">Cancel</button>
        <button type="submit" class="primary-button">Done</button>
      </div>
    </form>
    <form class="reminder-view reminder-time-view" data-view="time" novalidate hidden>
      <h2 class="reminder-section-label" id="${ids}-time">Select time</h2>
      <div class="reminder-clock" role="group" aria-labelledby="${ids}-time"></div>
      <p class="reminder-error danger-text" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="icon-button reminder-time-mode" data-reminder="time-mode"></button>
        <button type="button" data-reminder="time-cancel">Cancel</button>
        <button type="submit" class="primary-button">OK</button>
      </div>
    </form>`;

  const dateView = part(dialog, '[data-view="date"]');
  /** @type {RepeatForm} */
  const repeatView = part(dialog, '[data-view="repeat"]');
  const monthTitle = part(dialog, `#${ids}-month`);
  const calendar = part(dialog, '.reminder-calendar');
  const days = part(dialog, 'tbody');
  const timeView = part(dialog, '[data-view="time"]');
  const timeTitle = part(dialog, `#${ids}-time`);
  const timeButton = part(dialog, '[data-reminder="time"]');
  const clock = part(timeView, '.reminder-clock');
  const timeMode = part(timeView, '[data-reminder="time-mode"]');
  const clearTime = part(dialog, '[data-reminder="clear-time"]');
  const repeatButton = part(dialog, '[data-reminder="repeat"]');
  const clearRepeat = part(dialog, '[data-reminder="clear-repeat"]');
  /** @type {HTMLButtonElement} */
  const prevMonthButton = part(dialog, '[data-reminder="month"][data-step="-1"]');
  const form = repeatView;
  const events = new AbortController();
  const { signal } = events;

  function renderCalendar() {
    const currentToday = todayDate();
    const currentMonth = currentToday.slice(0, 7);
    if (month < currentMonth) month = currentMonth;
    prevMonthButton.disabled = month <= currentMonth;
    const [year, monthNumber] = partsOf(`${month}-01`);
    monthTitle.textContent = new Date(year, monthNumber - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const first = dateFromParts(year, monthNumber, 1);
    const start = addDays(first, -((weekdayOf(first) - weekStart + 7) % 7));
    if (focusDate < currentToday) focusDate = currentToday;
    if (focusDate.slice(0, 7) !== month) {
      focusDate = draft.date >= currentToday && draft.date.slice(0, 7) === month ? draft.date : first < currentToday ? currentToday : first;
    }
    let rows = '';
    for (let week = 0; week < 6; week++) {
      rows += '<tr>';
      for (let i = 0; i < 7; i++) {
        const date = addDays(start, week * 7 + i);
        const outside = date.slice(0, 7) !== month;
        const past = date < currentToday;
        const selected = date === draft.date;
        rows += `<td role="gridcell" aria-selected="${selected}"><button type="button" data-reminder="day" data-date="${date}"
          class="${outside ? 'is-outside' : ''}${date === currentToday ? ' is-today' : ''}${past ? ' is-past' : ''}" tabindex="${!past && date === focusDate ? 0 : -1}"
          aria-label="${e(formatDay(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}${date === currentToday ? ', today' : ''}"
          ${selected ? 'aria-current="date"' : ''}${past ? ' disabled' : ''}>${Number(date.slice(8))}</button></td>`;
      }
      rows += '</tr>';
      // Skip a sixth row that only holds the next month.
      if (week === 4 && addDays(start, 35).slice(0, 7) !== month) break;
    }
    days.innerHTML = rows;
  }

  function renderTime() {
    timeButton.textContent = draft.time ? formatTime(draft.time) : 'Set time';
    timeButton.classList.toggle('has-value', Boolean(draft.time));
    clearTime.hidden = !draft.time;
  }

  function renderRepeat() {
    repeatButton.textContent = draft.repeat ? describeRepeat(draft.repeat) : 'Repeat';
    repeatButton.classList.toggle('has-value', Boolean(draft.repeat));
    clearRepeat.hidden = !draft.repeat;
  }

  /** @param {HTMLElement} view @param {string} message */
  function showError(view, message) {
    const error = part(view, '.reminder-error');
    error.hidden = !message;
    error.textContent = message;
  }

  /** @param {string} date @param {string} time @param {'date' | 'time' | 'repeat'} [view] */
  function pastTimeError(date, time, view = 'date') {
    const today = todayDate();
    if (date < today) {
      return view === 'time'
        ? 'This date is in the past. Cancel and choose a future date.'
        : 'That date is in the past. Choose today or a future date.';
    }
    if (date === today) {
      if (!time) {
        const defaultLabel = formatTime(DEFAULT_REMINDER_TIME);
        return view === 'repeat'
          ? `Today’s default time (${defaultLabel}) has passed. Start tomorrow or set a later time.`
          : `Today’s default time (${defaultLabel}) has passed. Set a later time or pick another day.`;
      }
      if (view === 'time') return 'That time has passed today. Choose a later time or change the date.';
      if (view === 'repeat') return 'That time has passed today. Choose a later time or a future start date.';
      return 'That time has passed today. Choose a later time or pick another day.';
    }
    return 'Choose a later time or a future date.';
  }

  // The time panel opens on the chosen time, or a suggestion: the next hour today, the usual reminder time on other days.
  const twelveHour = () => timeFormatChoice() === '12h';
  // Earliest selectable minute of the chosen day: 0 for future days, 1440 for past days, next minute for today.
  function minMinute(now = new Date()) {
    const today = localDate(now);
    if (draft.date > today) return 0;
    if (draft.date < today) return 1440;
    return now.getHours() * 60 + now.getMinutes() + 1;
  }
  /** @param {number} min */
  const nextDialSlot = min => Math.ceil(min / 5) * 5;
  /** @param {number} hour @param {number} min */
  const isPastDialHour = (hour, min) => hour * 60 + 55 < min;
  /** @param {number} hour @param {number} minute @param {number} min */
  const isPastMinute = (hour, minute, min) => hour * 60 + minute < min;
  /** @param {'am' | 'pm'} meridiem @param {number} min */
  const isPastMeridiem = (meridiem, min) => min >= 1440 || (meridiem === 'am' && 11 * 60 + (typing ? 59 : 55) < min);
  function suggestedTime() {
    const now = new Date();
    if (draft.date !== localDate(now)) return DEFAULT_REMINDER_TIME;
    if (now.getHours() < 23) return `${pad(now.getHours() + 1)}:00`;
    const nextMinute = Math.min(59, Math.ceil((now.getMinutes() + 1) / 5) * 5);
    return `23:${pad(nextMinute)}`;
  }
  let shownTime = '';
  /** @type {'hour' | 'minute'} */
  let dialMode = 'hour';
  let typing = false;
  /**
   * @param {'meridiem' | 'hour' | 'minute'} kind @param {string | number} value @param {string} label @param {boolean} checked
   * @param {string} [text] @param {string} [style] @param {boolean} [disabled]
   */
  function clockButton(kind, value, label, checked, text = label, style = '', disabled = false) {
    return `<button type="button" role="radio" data-clock="${kind}" data-value="${value}" aria-checked="${checked}"
      aria-label="${e(label)}" tabindex="${checked && !disabled ? 0 : -1}"${disabled ? ' class="is-past" disabled' : ''}${style}>${e(text)}</button>`;
  }
  // A number's place on the dial: the 12 o'clock spot first, then clockwise.
  /** @param {number} index @param {number} ring @param {boolean} [inner] */
  const dialSpot = (index, ring, inner = false) => {
    const angle = index * Math.PI / 6;
    return ` style="--x:${(50 + ring * Math.sin(angle)).toFixed(2)}%;--y:${(50 - ring * Math.cos(angle)).toFixed(2)}%"${inner ? ' data-ring="inner"' : ''}`;
  };
  function renderClock() {
    const min = minMinute();
    const [hours, minutes] = shownTime.split(':').map(Number);
    const twelve = twelveHour();
    const hourText = twelve ? String(hours % 12 || 12) : pad(hours);
    const meridiem = twelve ? `<div class="reminder-clock-meridiem" role="radiogroup" aria-label="Morning or afternoon">
      ${clockButton('meridiem', 'am', 'AM', hours < 12, 'AM', '', isPastMeridiem('am', min))}${clockButton('meridiem', 'pm', 'PM', hours >= 12, 'PM', '', isPastMeridiem('pm', min))}</div>` : '';
    timeMode.innerHTML = icon(typing ? 'clock' : 'keyboard');
    timeMode.setAttribute('aria-label', typing ? 'Choose the time on a clock' : 'Type the time');
    if (typing) {
      clock.innerHTML = `<div class="reminder-clock-head is-typing">
          <label class="reminder-clock-field"><input name="hour" inputmode="numeric" autocomplete="off"
            value="${e(hourText)}"><span>Hour</span></label><span class="reminder-clock-colon" aria-hidden="true">:</span><label
            class="reminder-clock-field"><input name="minute" inputmode="numeric" maxlength="2" autocomplete="off"
            value="${pad(minutes)}"><span>Minute</span></label>
          ${meridiem}
        </div>`;
      return;
    }
    let numbers, hand;
    if (dialMode === 'hour') {
      const values = twelve ? Array.from({ length: 12 }, (_, i) => (hours >= 12 ? 12 : 0) + i) : Array.from({ length: 24 }, (_, i) => i);
      numbers = values.map(hour => {
        const inner = !twelve && hour >= 12;
        return clockButton('hour', hour, formatTime(`${pad(hour)}:00`).replace(':00', ''), hour === hours,
          twelve ? String(hour % 12 || 12) : pad(hour), dialSpot(hour % 12, inner ? INNER_RING : OUTER_RING, inner),
          isPastDialHour(hour, min));
      }).join('');
      hand = { angle: (hours % 12) * 30, inner: !twelve && hours >= 12 };
    } else {
      numbers = MINUTES.map((minute, i) => clockButton('minute', minute, `${pad(minute)} minutes`, minute === minutes,
        pad(minute), dialSpot(i, OUTER_RING), isPastMinute(hours, minute, min))).join('');
      hand = { angle: minutes * 6, inner: false };
    }
    clock.innerHTML = `<div class="reminder-clock-head">
        <button type="button" data-reminder="dial-mode" data-mode="hour" aria-pressed="${dialMode === 'hour'}"
          aria-label="Hour, ${e(hourText)}">${e(hourText)}</button><span class="reminder-clock-colon" aria-hidden="true">:</span><button
          type="button" data-reminder="dial-mode" data-mode="minute" aria-pressed="${dialMode === 'minute'}"
          aria-label="Minutes, ${pad(minutes)}">${pad(minutes)}</button>
        ${meridiem}
      </div>
      <div class="reminder-dial">
        <div class="reminder-dial-hand"${hand.inner ? ' data-ring="inner"' : ''} style="--angle:${hand.angle}deg" aria-hidden="true"></div>
        <div class="reminder-dial-numbers" role="radiogroup" aria-label="${dialMode === 'hour' ? 'Hour' : 'Minutes'}">${numbers}</div>
      </div>`;
    // Each group keeps one stop for Tab: its chosen button, or its first enabled button.
    for (const group of clock.querySelectorAll('[role="radiogroup"]')) {
      if (!group.querySelector('[tabindex="0"]')) {
        const firstEnabled = find(group, 'button:not(:disabled)');
        if (firstEnabled) firstEnabled.tabIndex = 0;
      }
    }
  }
  // The number a point on the dial is nearest: by its angle, and on a 24-hour clock by how far it is from the centre.
  /** @param {PointerEvent} event */
  function dialValue(event) {
    const dial = part(clock, '.reminder-dial').getBoundingClientRect();
    const dx = event.clientX - (dial.left + dial.width / 2), dy = event.clientY - (dial.top + dial.height / 2);
    const index = Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360) / 30) % 12;
    if (dialMode === 'minute') return index * 5;
    const hours = Number(shownTime.slice(0, 2));
    if (twelveHour()) return (hours >= 12 ? 12 : 0) + index;
    return Math.hypot(dx, dy) < dial.width * (OUTER_RING + INNER_RING) / 200 ? 12 + index : index;
  }
  // While a finger drags round the dial, the hand and the number under it follow without choosing yet.
  /** @param {number} value */
  function pointDial(value) {
    const inner = dialMode === 'hour' && !twelveHour() && value >= 12;
    const hand = part(clock, '.reminder-dial-hand');
    hand.style.setProperty('--angle', `${(dialMode === 'hour' ? value % 12 * 30 : value * 6)}deg`);
    hand.toggleAttribute('data-ring', inner);
    if (inner) hand.dataset.ring = 'inner';
    for (const button of findAll(clock, '.reminder-dial [data-clock]')) {
      button.setAttribute('aria-checked', String(Number(button.dataset.value) === value));
    }
  }
  /** @param {'hour' | 'minute'} name @returns {HTMLInputElement | null} */
  const typedField = name => find(clock, `[name="${name}"]`);
  // The typed hour and minutes as a time, or null when they don't make one. On a 12-hour clock AM or PM decides.
  function typedTime() {
    const hourText = typedField('hour')?.value.trim() ?? '';
    const minuteText = typedField('minute')?.value.trim() || '0';
    if (!/^\d{1,2}$/.test(hourText) || !/^\d{1,2}$/.test(minuteText)) return null;
    let hours = Number(hourText);
    const minutes = Number(minuteText);
    if (minutes > 59) return null;
    if (twelveHour()) {
      if (hours < 1 || hours > 12) return null;
      hours = hours % 12 + (Number(shownTime.slice(0, 2)) >= 12 ? 12 : 0);
    } else if (hours > 23) return null;
    return `${pad(hours)}:${pad(minutes)}`;
  }
  const typedTimeError = () => twelveHour() ? 'Enter an hour from 1 to 12 and minutes from 0 to 59.' : 'Enter an hour from 0 to 23 and minutes from 0 to 59.';
  function focusHourField() {
    const hour = typedField('hour');
    hour?.focus();
    hour?.select();
  }
  function showTimeView() {
    shownTime = draft.time || suggestedTime();
    dialMode = 'hour';
    typing = false;
    timeDirty = false;
    timeTitle.textContent = `Select time · ${formatReminder({ date: draft.date })}`;
    renderClock();
    showError(timeView, '');
    dateView.hidden = true;
    timeView.hidden = false;
    position();
    find(clock, '.reminder-dial [tabindex="0"]:not(:disabled)')?.focus();
  }
  // A tap on an hour sets it and turns the dial to the minutes; a tap on the minutes sets them. OK keeps the time.
  /** @param {HTMLButtonElement} button */
  function pickClock(button) {
    if (button.disabled) return;
    const min = minMinute();
    const [hours, minutes] = shownTime.split(':').map(Number);
    const { clock: kind, value } = button.dataset;
    const refocus = clock.contains(document.activeElement);
    tick();
    timeDirty = true;
    showError(timeView, '');
    if (kind === 'meridiem') {
      // What was typed stays when AM or PM changes.
      const typed = typing && typedTime();
      const [h, m] = (typed || shownTime).split(':').map(Number);
      let nextH = value === 'pm' ? h % 12 + 12 : h % 12;
      let nextM = m;
      if (!typing && isPastMinute(nextH, nextM, min)) {
        const snapped = nextDialSlot(min);
        if (snapped < 1440 && (value === 'pm') === (snapped >= 720)) {
          nextH = Math.floor(snapped / 60);
          nextM = snapped % 60;
        }
      }
      shownTime = `${pad(nextH)}:${pad(nextM)}`;
    } else if (kind === 'hour') {
      const nextHour = Number(value);
      const nextMin = isPastMinute(nextHour, minutes, min) ? nextDialSlot(min) % 60 : minutes;
      shownTime = `${pad(nextHour)}:${pad(nextMin)}`;
      dialMode = 'minute';
    } else {
      shownTime = `${pad(hours)}:${pad(Number(value))}`;
    }
    renderClock();
    if (refocus) find(clock, kind === 'meridiem' ? `[data-clock="meridiem"][data-value="${value}"]:not(:disabled)` : '.reminder-dial [tabindex="0"]:not(:disabled)')?.focus();
  }
  /** @param {string} time */
  function chooseTime(time) {
    draft.time = time;
    showError(dateView, '');
    renderTime();
  }

  // Repeat view
  function showRepeatView() {
    const currentToday = todayDate();
    /** @type {ReminderRepeat} */
    const repeat = draft.repeat ?? { every: 1, unit: 'day' };
    repeatDirty = false;
    form.every.value = String(repeat.every);
    form.unit.value = repeat.unit;
    form.start.min = currentToday;
    form.start.value = draft.date < currentToday ? currentToday : draft.date;
    form.ends.value = repeat.until ? 'until' : repeat.count ? 'count' : 'never';
    form.until.min = form.start.value;
    form.until.value = repeat.until && repeat.until >= form.start.value ? repeat.until : addDays(form.start.value, 30);
    form.count.value = String(repeat.count ?? 30);
    setWeekdays(repeat.weekdays ?? [weekdayOf(form.start.value)]);
    updateRepeatFields();
    showError(repeatView, '');
    dateView.hidden = true;
    repeatView.hidden = false;
    position();
    form.every.focus();
  }
  /** @param {HTMLElement | null} [focus] */
  function showDateView(focus = repeatButton) {
    repeatView.hidden = true;
    timeView.hidden = true;
    dateView.hidden = false;
    position();
    focus?.focus();
  }
  /** @param {number[]} selected */
  function setWeekdays(selected) {
    for (const button of findAll(form, '[data-reminder="weekday"]')) {
      button.setAttribute('aria-pressed', String(selected.includes(Number(button.dataset.day))));
    }
  }
  const selectedWeekdays = () => [...findAll(form, '[data-reminder="weekday"][aria-pressed="true"]')].map(b => Number(b.dataset.day));
  function updateRepeatFields() {
    part(form, '.reminder-weekdays').hidden = form.unit.value !== 'week';
    form.until.disabled = form.ends.value !== 'until';
    form.count.disabled = form.ends.value !== 'count';
    const plural = Number(form.every.value) > 1;
    for (const option of form.unit.options) option.textContent = option.value + (plural ? 's' : '');
  }
  /** The repeat the form holds, or null and what is wrong with it. @returns {[StartedRepeat, ''] | [null, string]} */
  function readRepeat() {
    const currentToday = todayDate();
    const every = Number(form.every.value);
    if (!Number.isInteger(every) || every < 1 || every > MAX_REPEAT_EVERY) return [null, `Repeat every 1 to ${MAX_REPEAT_EVERY}.`];
    if (!form.start.value) return [null, 'Choose a start date.'];
    if (form.start.value < currentToday) return [null, 'Choose a start date from today onwards.'];
    /** @type {StartedRepeat} */
    const repeat = { every, unit: /** @type {ReminderRepeat['unit']} */ (form.unit.value), start: form.start.value };
    if (repeat.unit === 'week') {
      const weekdays = selectedWeekdays();
      if (!weekdays.length) return [null, 'Choose at least one day of the week.'];
      repeat.weekdays = weekdays;
    }
    if (form.ends.value === 'until') {
      if (!form.until.value || form.until.value < repeat.start) return [null, 'Choose an end date after the start date.'];
      repeat.until = form.until.value;
    } else if (form.ends.value === 'count') {
      const count = Number(form.count.value);
      if (!Number.isInteger(count) || count < 1 || count > MAX_REPEAT_COUNT) return [null, `End after 1 to ${MAX_REPEAT_COUNT} occurrences.`];
      repeat.count = count;
    }
    return [repeat, ''];
  }
  // The first occurrence is the first matching day on or after the start date.
  /** @param {StartedRepeat} repeat */
  function firstOccurrence(repeat) {
    if (repeat.unit !== 'week') return repeat.start;
    for (let i = 0; i < 7; i++) {
      const date = addDays(repeat.start, i);
      if (repeat.weekdays?.includes(weekdayOf(date))) return date;
    }
    return repeat.start;
  }

  /** @param {Reminder | null} [result] */
  function finish(result) {
    if (result !== undefined && save(result) === false) return;
    close();
  }
  function done() {
    if (isPastReminder(draft.date, draft.time)) {
      if (dateView.hidden) showDateView(null);
      showError(dateView, pastTimeError(draft.date, draft.time, 'date'));
      return;
    }
    if (draft.repeat?.until && draft.date > draft.repeat.until) {
      if (dateView.hidden) showDateView(null);
      showError(dateView, 'End date must be on or after the reminder date.');
      return;
    }
    if (reminder && !draftChanged()) {
      close();
      return;
    }
    finish(draftReminder());
  }
  function draftReminder() {
    /** @type {Reminder} */
    const reminder = { date: draft.date };
    if (draft.time) reminder.time = draft.time;
    if (draft.repeat) reminder.repeat = { ...draft.repeat, start: draft.repeat.start ?? draft.date };
    return reminder;
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    events.abort();
    if (dialog.open) dialog.close();
    dialog.remove();
    if (openPicker === picker) openPicker = null;
    trigger.setAttribute?.('aria-expanded', 'false');
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    onClose?.();
  }

  /** @param {number} step */
  function stepMonth(step) {
    const [year, monthNumber] = partsOf(`${month}-01`);
    const next = new Date(year, monthNumber - 1 + step, 1);
    const nextMonth = localDate(next).slice(0, 7);
    if (nextMonth < todayDate().slice(0, 7)) return false;
    month = nextMonth;
    renderCalendar();
    return true;
  }

  dialog.addEventListener('click', event => {
    const control = closestTo(event.target, '[data-reminder]');
    if (!control) {
      /** @type {HTMLButtonElement | null} */
      const button = closestTo(event.target, '[data-clock]');
      // A pointer picks on the dial when it lifts (see below); a click from the keyboard picks here.
      if (button && !button.disabled && (event.detail === 0 || !button.closest('.reminder-dial'))) pickClock(button);
      return;
    }
    switch (control.dataset.reminder) {
      case 'month':
        stepMonth(Number(control.dataset.step));
        break;
      case 'day':
        if (!control.dataset.date || control.dataset.date < todayDate()) break;
        draft.date = focusDate = control.dataset.date;
        if (draft.date.slice(0, 7) !== month) month = draft.date.slice(0, 7);
        if (draft.repeat) {
          draft.repeat.start = draft.date;
          if (draft.repeat.unit === 'week') {
            const { weekdays } = draft.repeat;
            if (weekdays?.length === 1) {
              draft.repeat.weekdays = [weekdayOf(draft.date)];
            } else if (weekdays && weekdays.length > 1 && !weekdays.includes(weekdayOf(draft.date))) {
              draft.date = focusDate = firstOccurrence({ ...draft.repeat, start: draft.date });
              if (draft.date.slice(0, 7) !== month) month = draft.date.slice(0, 7);
            }
          }
        }
        showError(dateView, '');
        renderCalendar();
        renderRepeat();
        find(days, `[data-date="${draft.date}"]`)?.focus();
        break;
      case 'time': showTimeView(); break;
      case 'clear-time': chooseTime(''); timeButton.focus(); break;
      case 'dial-mode': {
        const refocus = clock.contains(document.activeElement);
        dialMode = control.dataset.mode === 'minute' ? 'minute' : 'hour';
        renderClock();
        if (refocus) find(clock, `[data-mode="${dialMode}"]`)?.focus();
        break;
      }
      // The keyboard button swaps the dial for typing, keeping what was typed when it swaps back if it makes a time.
      case 'time-mode':
        if (typing) shownTime = typedTime() || shownTime;
        typing = !typing;
        dialMode = 'hour';
        showError(timeView, '');
        renderClock();
        if (typing) focusHourField();
        else timeMode.focus();
        break;
      case 'time-cancel': showDateView(timeButton); break;
      case 'repeat': showRepeatView(); break;
      case 'clear-repeat': draft.repeat = null; renderRepeat(); repeatButton.focus(); break;
      case 'weekday':
        control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true'));
        repeatDirty = true;
        break;
      case 'repeat-cancel': showDateView(); break;
      case 'remove': finish(null); break;
      case 'cancel': close(); break;
      case 'done': done(); break;
    }
  }, { signal });

  days.addEventListener('keydown', event => {
    /** @type {Record<string, number>} */
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next;
    if (event.key in steps) next = addDays(focusDate, (getComputedStyle(dialog).direction === 'rtl' && Math.abs(steps[event.key]) === 1 ? -1 : 1) * steps[event.key]);
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const [y, m, d] = partsOf(focusDate);
      const target = new Date(y, m - 1 + (event.key === 'PageUp' ? -1 : 1), 1);
      const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
      next = dateFromParts(target.getFullYear(), target.getMonth() + 1, Math.min(d, last));
    } else return;
    event.preventDefault();
    const currentToday = todayDate();
    if (next < currentToday) next = currentToday;
    focusDate = next;
    month = next.slice(0, 7);
    renderCalendar();
    find(days, `[data-date="${next}"]`)?.focus();
  }, { signal });

  // Swipe left/right on the calendar with touch to step between months.
  /** @type {{ pointerId: number, startX: number, startY: number, swiped: boolean } | null} */
  let calendarSwipe = null;
  let suppressCalendarClick = false;
  calendar.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || event.isPrimary === false) return;
    suppressCalendarClick = false;
    calendarSwipe = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, swiped: false };
  }, { signal });
  window.addEventListener('pointermove', event => {
    if (!calendarSwipe || event.pointerId !== calendarSwipe.pointerId) return;
    const dx = event.clientX - calendarSwipe.startX;
    const dy = event.clientY - calendarSwipe.startY;
    if (!calendarSwipe.swiped && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) calendarSwipe.swiped = true;
  }, { signal });
  window.addEventListener('pointerup', event => {
    if (!calendarSwipe || event.pointerId !== calendarSwipe.pointerId) return;
    const swipe = calendarSwipe;
    calendarSwipe = null;
    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      suppressCalendarClick = true;
      queueMicrotask(() => { suppressCalendarClick = false; });
      const rtl = getComputedStyle(dialog).direction === 'rtl';
      const step = (dx < 0 ? 1 : -1) * (rtl ? -1 : 1);
      if (stepMonth(step)) tick();
    } else if (swipe.swiped) {
      suppressCalendarClick = true;
      queueMicrotask(() => { suppressCalendarClick = false; });
    }
  }, { signal });
  window.addEventListener('pointercancel', event => {
    if (calendarSwipe && event.pointerId === calendarSwipe.pointerId) calendarSwipe = null;
  }, { signal });
  calendar.addEventListener('click', event => {
    if (!suppressCalendarClick) return;
    suppressCalendarClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });

  // On the dial, the hand follows the pointer and the number it points at when the pointer lifts is the one chosen.
  /** @type {number | null} */
  let dialPointer = null;
  /** @type {number | null} */
  let dialPicked = null;
  /** @param {number} value @returns {HTMLButtonElement | null} */
  const dialButton = value => find(clock, `.reminder-dial [data-value="${value}"]:not(:disabled)`);
  clock.addEventListener('pointerdown', event => {
    const dial = closestTo(event.target, '.reminder-dial');
    if (!dial || event.button !== 0) return;
    event.preventDefault();
    dialPointer = event.pointerId;
    dialPicked = null;
    dial.setPointerCapture(event.pointerId);
    const val = dialValue(event);
    if (dialButton(val)) {
      dialPicked = val;
      pointDial(val);
    }
  }, { signal });
  clock.addEventListener('pointermove', event => {
    if (event.pointerId !== dialPointer) return;
    const val = dialValue(event);
    if (dialButton(val)) {
      dialPicked = val;
      pointDial(val);
    }
  }, { signal });
  clock.addEventListener('pointerup', event => {
    if (event.pointerId !== dialPointer) return;
    dialPointer = null;
    const val = dialValue(event);
    const button = dialButton(val) || (dialPicked !== null ? dialButton(dialPicked) : null);
    dialPicked = null;
    if (button) pickClock(button);
  }, { signal });
  clock.addEventListener('pointercancel', event => {
    if (event.pointerId !== dialPointer) return;
    dialPointer = null;
    dialPicked = null;
    renderClock();
  }, { signal });
  // The arrow keys move round the dial or between AM and PM; Tab moves between groups.
  clock.addEventListener('keydown', event => {
    const button = closestTo(event.target, '[data-clock]');
    if (!button?.parentElement) return;
    const group = /** @type {HTMLButtonElement[]} */ ([...button.parentElement.children]);
    const buttons = group.filter(b => !b.disabled);
    if (!buttons.length) return;
    /** @type {Record<string, number>} */
    const steps = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    let index = buttons.findIndex(other => other === button);
    if (event.key in steps) index = (index + steps[event.key] + buttons.length) % buttons.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = buttons.length - 1;
    else return;
    event.preventDefault();
    for (const other of group) other.tabIndex = -1;
    buttons[index].tabIndex = 0;
    buttons[index].focus();
  }, { signal });
  // Typing keeps to digits, and two digits of hour move on to the minutes, taking any more digits with them, as when
  // 0745 is pasted.
  clock.addEventListener('input', event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement)) return;
    const digits = field.value.replace(/\D/g, '');
    field.value = digits.slice(0, 2);
    timeDirty = true;
    showError(timeView, '');
    if (field.name === 'hour' && digits.length >= 2) {
      const minute = typedField('minute');
      minute?.focus();
      if (minute && digits.length > 2) minute.value = digits.slice(2, 4);
      else minute?.select();
    }
  }, { signal });
  function applyTime({ feedback = false } = {}) {
    const time = typing ? typedTime() : shownTime;
    if (!time) { showError(timeView, typedTimeError()); focusHourField(); return false; }
    if (draft.date <= todayDate() && isPastReminder(draft.date, time)) {
      showError(timeView, pastTimeError(draft.date, time, 'time'));
      if (typing) focusHourField();
      return false;
    }
    if (feedback) tick();
    chooseTime(time);
    return true;
  }
  function applyRepeat() {
    const [repeat, error] = readRepeat();
    if (!repeat) { showError(repeatView, error); return false; }
    const firstDate = firstOccurrence(repeat);
    if (isPastReminder(firstDate, draft.time)) {
      showError(repeatView, pastTimeError(firstDate, draft.time, 'repeat'));
      return false;
    }
    draft.repeat = repeat;
    draft.date = draft.repeat.start = firstDate;
    return true;
  }
  timeView.addEventListener('submit', event => {
    event.preventDefault();
    if (applyTime({ feedback: true })) showDateView(timeButton);
  }, { signal });

  form.addEventListener('input', () => { repeatDirty = true; updateRepeatFields(); }, { signal });
  form.addEventListener('change', event => {
    repeatDirty = true;
    const { name, value } = /** @type {HTMLInputElement | HTMLSelectElement} */ (event.target);
    if (name === 'ends') (value === 'until' ? form.until : value === 'count' ? form.count : null)?.focus();
  }, { signal });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (applyRepeat()) done();
  }, { signal });

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!repeatView.hidden) showDateView();
    else if (!timeView.hidden) showDateView(timeButton);
    else close();
  }, { signal });
  // Clicking the backdrop saves any changes made to the reminder; if nothing changed, it closes.
  function dismissOnOutside() {
    if (!timeView.hidden) {
      if (timeDirty && !applyTime()) return;
    } else if (!repeatView.hidden) {
      if (repeatDirty && !applyRepeat()) return;
    }
    if (draftChanged()) done();
    else close();
  }
  dismissOnBackdrop(dialog, dismissOnOutside, () => true, { signal });

  renderCalendar();
  renderTime();
  renderRepeat();
  document.body.append(dialog);
  dialog.showModal();
  position();
  trigger.setAttribute?.('aria-expanded', 'true');
  find(days, '[tabindex="0"]')?.focus();

  function position() {
    // Narrow screens center the panel over a dimmed page, like a dialog.
    const anchored = !matchMedia(phoneLayout).matches && trigger.isConnected;
    dialog.classList.toggle('is-anchored', anchored);
    if (!anchored) { dialog.style.left = dialog.style.top = ''; return; }
    const rect = trigger.getBoundingClientRect();
    const margin = 8, gap = 6;
    const width = dialog.offsetWidth, height = dialog.offsetHeight;
    const below = rect.bottom + gap;
    const top = below + height <= innerHeight - margin ? below : Math.max(margin, Math.min(rect.top - gap - height, innerHeight - height - margin));
    const left = Math.max(margin, Math.min(innerWidth - width - margin, rect.left));
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }
  window.addEventListener('resize', position, { signal });

  const picker = { close, dialog };
  openPicker = picker;
  return picker;
}
