import { DEFAULT_REMINDER_TIME, localDate, weekdayOf, MAX_REPEAT_COUNT, MAX_REPEAT_EVERY } from './core.js';
import { escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { asDate, describeQuickPick, describeRepeat, formatDay, formatTime, quickReminderPicks, weekdayName } from './reminder-format.js';
import { weekStart as chosenWeekStart } from './week-start.js';
import { timeFormatChoice } from './time-format.js';
import { phoneLayout } from './platform.js';

const pad = n => String(n).padStart(2, '0');
const dateFromParts = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
const partsOf = date => date.split('-').map(Number);
const addDays = (date, days) => { const d = asDate(date); d.setDate(d.getDate() + days); return localDate(d); };

/** Reads typed times like 9, 930, 9:30, 9.30pm or 21:00. Returns '' for empty text and null when unreadable. */
function parseTime(text) {
  const value = text.trim().toLowerCase().replace(/\s+/g, '');
  if (!value) return '';
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?(a|am|p|pm)?$/.exec(value);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  const meridiem = match[3]?.[0];
  if (minutes > 59 || hours > 23 || (meridiem && (hours < 1 || hours > 12))) return null;
  if (meridiem === 'p' && hours < 12) hours += 12;
  if (meridiem === 'a' && hours === 12) hours = 0;
  return `${pad(hours)}:${pad(minutes)}`;
}

// The time is picked on a clock face in two taps: an hour, then the minutes in fives. A finger can also drag the hand
// round the dial. Any other minute can be typed. Set time closes the clock on the time it shows, for when the minutes
// wanted are the ones already marked.
const MINUTES = Array.from({ length: 12 }, (_, i) => i * 5);
// Where the numbers sit, as a share of the dial's width from its centre: 24-hour clocks put 12 to 23 on an inner ring.
const OUTER_RING = 40, INNER_RING = 26;
let openPicker = null;

// Each tap on an hour, minute or AM/PM is felt as a light tick (the app passes its haptics in).
let tick = () => {};

export const reminderPickerOpen = () => Boolean(openPicker);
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
 */
export function showReminderPicker({ trigger, title, reminder, save, hint = '', onClose, repeats = !trigger?.closest?.('[data-shared]') }) {
  openPicker?.close();
  const today = localDate();
  const initialDate = reminder?.date ?? today;
  const draft = {
    date: initialDate,
    time: reminder?.time ?? '',
    repeat: repeats && reminder?.repeat ? { ...reminder.repeat } : null,
  };
  let month = initialDate.slice(0, 7);
  let focusDate = initialDate;
  const weekStart = chosenWeekStart();
  const ids = `reminder-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  const quickPicks = quickReminderPicks(now, weekStart);

  const dialog = document.createElement('dialog');
  dialog.className = 'reminder-picker';
  dialog.setAttribute('aria-label', `Reminder for ${title}`);
  dialog.innerHTML = `
    <div class="reminder-view" data-view="date">
      <div class="reminder-quick" role="group" aria-label="Quick choices">${quickPicks.map(pick => {
        const detail = describeQuickPick(pick, now);
        return `<button type="button" data-reminder="quick" data-date="${pick.date}" data-time="${pick.time}"
          aria-label="${e(`${pick.label}, ${detail}`)}"><span>${e(pick.label)}</span><span class="reminder-quick-detail">${e(detail)}</span></button>`;
      }).join('')}</div>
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
        <div class="reminder-time-field">
          <input type="text" role="combobox" aria-haspopup="dialog" aria-expanded="false" aria-controls="${ids}-times"
            aria-label="Time" aria-describedby="${ids}-time-help" placeholder="Set time" autocomplete="off" spellcheck="false" enterkeyhint="done" inputmode="text">
          <span id="${ids}-time-help" class="sr-only">Type a time, or press Down to choose an hour and minutes.</span>
          <button type="button" class="icon-button reminder-field-clear" data-reminder="clear-time" aria-label="Remove time" hidden>${icon('close')}</button>
          <div id="${ids}-times" class="reminder-clock" role="group" aria-label="Choose a time" hidden></div>
        </div>
      </div>
      <div class="reminder-row reminder-repeat-row"${repeats ? '' : ' hidden'}>
        ${icon('repeat')}
        <button type="button" class="reminder-repeat-button" data-reminder="repeat"></button>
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
    </form>`;

  const dateView = dialog.querySelector('[data-view="date"]');
  const repeatView = dialog.querySelector('[data-view="repeat"]');
  const monthTitle = dialog.querySelector(`#${ids}-month`);
  const days = dialog.querySelector('tbody');
  const timeInput = dialog.querySelector('[role="combobox"]');
  const times = dialog.querySelector('.reminder-clock');
  const clearTime = dialog.querySelector('[data-reminder="clear-time"]');
  const repeatButton = dialog.querySelector('[data-reminder="repeat"]');
  const clearRepeat = dialog.querySelector('[data-reminder="clear-repeat"]');
  const form = repeatView;
  const events = new AbortController();
  const { signal } = events;

  function renderCalendar() {
    const [year, monthNumber] = partsOf(`${month}-01`);
    monthTitle.textContent = new Date(year, monthNumber - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const first = dateFromParts(year, monthNumber, 1);
    const start = addDays(first, -((weekdayOf(first) - weekStart + 7) % 7));
    if (focusDate.slice(0, 7) !== month) focusDate = draft.date.slice(0, 7) === month ? draft.date : first;
    let rows = '';
    for (let week = 0; week < 6; week++) {
      rows += '<tr>';
      for (let i = 0; i < 7; i++) {
        const date = addDays(start, week * 7 + i);
        const outside = date.slice(0, 7) !== month;
        const selected = date === draft.date;
        rows += `<td role="gridcell" aria-selected="${selected}"><button type="button" data-reminder="day" data-date="${date}"
          class="${outside ? 'is-outside' : ''}${date === today ? ' is-today' : ''}" tabindex="${date === focusDate ? 0 : -1}"
          aria-label="${e(formatDay(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}${date === today ? ', today' : ''}"
          ${selected ? 'aria-current="date"' : ''}>${Number(date.slice(8))}</button></td>`;
      }
      rows += '</tr>';
      // Skip a sixth row that only holds the next month.
      if (week === 4 && addDays(start, 35).slice(0, 7) !== month) break;
    }
    days.innerHTML = rows;
  }

  function renderTime() {
    if (document.activeElement !== timeInput) timeInput.value = draft.time ? formatTime(draft.time) : '';
    clearTime.hidden = !draft.time;
  }

  function renderRepeat() {
    repeatButton.textContent = draft.repeat ? describeRepeat(draft.repeat) : 'Repeat';
    repeatButton.classList.toggle('has-value', Boolean(draft.repeat));
    clearRepeat.hidden = !draft.repeat;
  }

  function showError(view, message) {
    const error = view.querySelector('.reminder-error');
    error.hidden = !message;
    error.textContent = message;
  }

  // The clock face. The hour shown is the chosen time's, or a suggestion until one is chosen: the next
  // hour today, the usual reminder time on other days.
  const twelveHour = () => timeFormatChoice() === '12h';
  function suggestedTime() {
    if (draft.date !== today) return DEFAULT_REMINDER_TIME;
    const next = Math.min(23, new Date().getHours() + 1);
    return `${pad(next)}:00`;
  }
  let shownTime = '';
  let pickedHour = false;
  let dialMode = 'hour';
  function clockButton(kind, value, label, checked, text = label, style = '') {
    return `<button type="button" role="radio" data-clock="${kind}" data-value="${value}" aria-checked="${checked}"
      aria-label="${e(label)}" tabindex="${checked ? 0 : -1}"${style}>${e(text)}</button>`;
  }
  // A number's place on the dial: the 12 o'clock spot first, then clockwise.
  const dialSpot = (index, ring, inner = false) => {
    const angle = index * Math.PI / 6;
    return ` style="--x:${(50 + ring * Math.sin(angle)).toFixed(2)}%;--y:${(50 - ring * Math.cos(angle)).toFixed(2)}%"${inner ? ' data-ring="inner"' : ''}`;
  };
  function renderClock() {
    const [hours, minutes] = shownTime.split(':').map(Number);
    const chosen = Boolean(draft.time) || pickedHour;
    const twelve = twelveHour();
    const hourText = twelve ? String(hours % 12 || 12) : pad(hours);
    const meridiem = twelve ? `<div class="reminder-clock-meridiem" role="radiogroup" aria-label="Morning or afternoon">
      ${clockButton('meridiem', 'am', 'AM', hours < 12)}${clockButton('meridiem', 'pm', 'PM', hours >= 12)}</div>` : '';
    let numbers, hand;
    if (dialMode === 'hour') {
      const values = twelve ? Array.from({ length: 12 }, (_, i) => (hours >= 12 ? 12 : 0) + i) : Array.from({ length: 24 }, (_, i) => i);
      numbers = values.map(hour => {
        const inner = !twelve && hour >= 12;
        return clockButton('hour', hour, formatTime(`${pad(hour)}:00`).replace(':00', ''), chosen && hour === hours,
          twelve ? String(hour % 12 || 12) : pad(hour), dialSpot(hour % 12, inner ? INNER_RING : OUTER_RING, inner));
      }).join('');
      hand = { angle: (hours % 12) * 30, inner: !twelve && hours >= 12 };
    } else {
      numbers = MINUTES.map((minute, i) => clockButton('minute', minute, `${pad(minute)} minutes`,
        Boolean(draft.time) && minute === minutes, pad(minute), dialSpot(i, OUTER_RING))).join('');
      hand = { angle: minutes * 6, inner: false };
    }
    times.innerHTML = `<div class="reminder-clock-head${chosen ? '' : ' is-suggested'}">
        <button type="button" data-reminder="dial-mode" data-mode="hour" aria-pressed="${dialMode === 'hour'}"
          aria-label="Hour, ${e(hourText)}">${e(hourText)}</button><span aria-hidden="true">:</span><button type="button"
          data-reminder="dial-mode" data-mode="minute" aria-pressed="${dialMode === 'minute'}" aria-label="Minutes, ${pad(minutes)}">${pad(minutes)}</button>
        ${meridiem}
      </div>
      <div class="reminder-dial">
        <div class="reminder-dial-hand"${hand.inner ? ' data-ring="inner"' : ''} style="--angle:${hand.angle}deg" aria-hidden="true"></div>
        <div class="reminder-dial-numbers" role="radiogroup" aria-label="${dialMode === 'hour' ? 'Hour' : 'Minutes'}">${numbers}</div>
      </div>
      <button type="button" class="primary-button reminder-clock-set" data-reminder="set-time"${chosen ? '' : ' disabled'}>Set time</button>`;
    // Each group keeps one stop for Tab: its chosen button, or its first.
    for (const group of times.querySelectorAll('[role="radiogroup"]')) {
      if (!group.querySelector('[tabindex="0"]')) group.querySelector('button').tabIndex = 0;
    }
  }
  // The number a point on the dial is nearest: by its angle, and on a 24-hour clock by how far it is from the centre.
  function dialValue(event) {
    const dial = times.querySelector('.reminder-dial').getBoundingClientRect();
    const dx = event.clientX - (dial.left + dial.width / 2), dy = event.clientY - (dial.top + dial.height / 2);
    const index = Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360) / 30) % 12;
    if (dialMode === 'minute') return index * 5;
    const hours = Number(shownTime.slice(0, 2));
    if (twelveHour()) return (hours >= 12 ? 12 : 0) + index;
    return Math.hypot(dx, dy) < dial.width * (OUTER_RING + INNER_RING) / 200 ? 12 + index : index;
  }
  // While a finger drags round the dial, the hand and the number under it follow without choosing yet.
  function pointDial(value) {
    const inner = dialMode === 'hour' && !twelveHour() && value >= 12;
    const hand = times.querySelector('.reminder-dial-hand');
    hand.style.setProperty('--angle', `${(dialMode === 'hour' ? value % 12 * 30 : value * 6)}deg`);
    hand.toggleAttribute('data-ring', inner);
    if (inner) hand.dataset.ring = 'inner';
    for (const button of times.querySelectorAll('.reminder-dial [data-clock]')) {
      button.setAttribute('aria-checked', String(Number(button.dataset.value) === value));
    }
  }
  function openTimes() {
    shownTime = parseTime(timeInput.value) || draft.time || suggestedTime();
    pickedHour = false;
    dialMode = 'hour';
    renderClock();
    times.hidden = false;
    placeTimes();
    timeInput.setAttribute('aria-expanded', 'true');
  }
  // The clock opens under the time field, or over the calendar above it when the screen has no room below, as when
  // the panel sits low or the screen is short.
  function placeTimes() {
    times.classList.remove('opens-up');
    const field = timeInput.getBoundingClientRect();
    const roomBelow = innerHeight - 8 - field.bottom, roomAbove = field.top - 8;
    if (times.offsetHeight + 2 > roomBelow && roomAbove > roomBelow) times.classList.add('opens-up');
  }
  function closeTimes() {
    times.hidden = true;
    timeInput.setAttribute('aria-expanded', 'false');
    if (matchMedia('(pointer: coarse)').matches) timeInput.inputMode = 'none';
  }
  // A tap on an hour sets it and turns the dial to the minutes; a tap on the minutes finishes the time.
  function pickClock(button) {
    const [hours, minutes] = shownTime.split(':').map(Number);
    const value = button.dataset.value;
    const keepFocus = times.contains(document.activeElement);
    tick();
    if (button.dataset.clock === 'meridiem') {
      shownTime = `${pad(value === 'pm' ? hours % 12 + 12 : hours % 12)}:${pad(minutes)}`;
      if (draft.time) setTime(shownTime);
    } else if (button.dataset.clock === 'hour') {
      // A typed minute that isn't a quarter hour stays; otherwise the hour starts on the hour until minutes are picked.
      shownTime = `${pad(Number(value))}:${pad(draft.time ? minutes : 0)}`;
      pickedHour = true;
      dialMode = 'minute';
      setTime(shownTime);
    } else {
      setTime(`${pad(hours)}:${pad(Number(value))}`);
      closeTimes();
      if (keepFocus) focusInputQuietly();
      return;
    }
    renderClock();
    // From the keyboard, an hour moves on to the minutes; with a pointer, focus stays in the field.
    if (keepFocus) {
      times.querySelector(button.dataset.clock === 'hour' ? '[data-clock="minute"][tabindex="0"]' : `[data-clock="meridiem"][data-value="${value}"]`)?.focus();
    }
  }
  function setTime(time) {
    draft.time = time;
    timeInput.value = formatTime(time);
    showError(dateView, '');
    clearTime.hidden = false;
  }
  // Back in the field after the clock, without opening them again.
  let quietFocus = false;
  function focusInputQuietly() {
    quietFocus = true;
    timeInput.focus();
    quietFocus = false;
  }
  function chooseTime(time) {
    draft.time = time;
    timeInput.value = time ? formatTime(time) : '';
    showError(dateView, '');
    closeTimes();
    renderTime();
  }
  function commitTypedTime() {
    const time = parseTime(timeInput.value);
    if (time === null) {
      showError(dateView, 'Enter a time like 9:30 or 6pm.');
      return false;
    }
    chooseTime(time);
    return true;
  }

  // Repeat view
  function showRepeatView() {
    const repeat = draft.repeat ?? { every: 1, unit: 'day' };
    form.every.value = repeat.every;
    form.unit.value = repeat.unit;
    form.start.value = draft.date;
    form.ends.value = repeat.until ? 'until' : repeat.count ? 'count' : 'never';
    form.until.value = repeat.until ?? addDays(draft.date, 30);
    form.count.value = repeat.count ?? 30;
    setWeekdays(repeat.weekdays ?? [weekdayOf(draft.date)]);
    updateRepeatFields();
    showError(repeatView, '');
    dateView.hidden = true;
    repeatView.hidden = false;
    form.every.focus();
  }
  function showDateView(focus = repeatButton) {
    repeatView.hidden = true;
    dateView.hidden = false;
    focus?.focus();
  }
  function setWeekdays(selected) {
    for (const button of form.querySelectorAll('[data-reminder="weekday"]')) {
      button.setAttribute('aria-pressed', String(selected.includes(Number(button.dataset.day))));
    }
  }
  const selectedWeekdays = () => [...form.querySelectorAll('[data-reminder="weekday"][aria-pressed="true"]')].map(b => Number(b.dataset.day));
  function updateRepeatFields() {
    form.querySelector('.reminder-weekdays').hidden = form.unit.value !== 'week';
    form.until.disabled = form.ends.value !== 'until';
    form.count.disabled = form.ends.value !== 'count';
    const plural = Number(form.every.value) > 1;
    for (const option of form.unit.options) option.textContent = option.value + (plural ? 's' : '');
  }
  function readRepeat() {
    const every = Number(form.every.value);
    if (!Number.isInteger(every) || every < 1 || every > MAX_REPEAT_EVERY) return [null, `Repeat every 1 to ${MAX_REPEAT_EVERY}.`];
    if (!form.start.value) return [null, 'Choose a start date.'];
    const repeat = { every, unit: form.unit.value, start: form.start.value };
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
  function firstOccurrence(repeat) {
    if (repeat.unit !== 'week') return repeat.start;
    for (let i = 0; i < 7; i++) {
      const date = addDays(repeat.start, i);
      if (repeat.weekdays.includes(weekdayOf(date))) return date;
    }
    return repeat.start;
  }

  function finish(result) {
    if (result !== undefined && save(result) === false) return;
    close();
  }
  function done() {
    if (!times.hidden || timeInput.value !== (draft.time ? formatTime(draft.time) : '')) {
      if (!commitTypedTime()) { timeInput.focus(); return; }
    }
    finish(draftReminder());
  }
  function draftReminder() {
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

  dialog.addEventListener('click', event => {
    const control = event.target.closest('[data-reminder]');
    if (!control) {
      const clock = event.target.closest('[data-clock]');
      // A pointer picks on the dial when it lifts (see below); a click from the keyboard picks here.
      if (clock && (event.detail === 0 || !clock.closest('.reminder-dial'))) pickClock(clock);
      return;
    }
    switch (control.dataset.reminder) {
      case 'month': {
        const [year, monthNumber] = partsOf(`${month}-01`);
        const next = new Date(year, monthNumber - 1 + Number(control.dataset.step), 1);
        month = localDate(next).slice(0, 7);
        renderCalendar();
        break;
      }
      case 'day':
        draft.date = focusDate = control.dataset.date;
        if (draft.date.slice(0, 7) !== month) month = draft.date.slice(0, 7);
        if (draft.repeat) draft.repeat.start = draft.date;
        renderCalendar();
        renderRepeat();
        days.querySelector(`[data-date="${draft.date}"]`)?.focus();
        break;
      // A quick choice sets the day and time and saves at once. A repeat keeps going from the new day.
      case 'quick':
        tick();
        draft.date = control.dataset.date;
        draft.time = control.dataset.time;
        if (draft.repeat) draft.repeat.start = draft.date;
        finish(draftReminder());
        break;
      case 'clear-time': chooseTime(''); timeInput.focus(); break;
      case 'dial-mode': {
        const keepFocus = times.contains(document.activeElement);
        dialMode = control.dataset.mode;
        renderClock();
        if (keepFocus) times.querySelector(`[data-mode="${dialMode}"]`)?.focus();
        break;
      }
      case 'set-time': {
        const keepFocus = times.contains(document.activeElement);
        tick();
        setTime(shownTime);
        closeTimes();
        if (keepFocus) focusInputQuietly();
        break;
      }
      case 'repeat': showRepeatView(); break;
      case 'clear-repeat': draft.repeat = null; renderRepeat(); repeatButton.focus(); break;
      case 'weekday': control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true')); break;
      case 'repeat-cancel': showDateView(); break;
      case 'remove': finish(null); break;
      case 'cancel': close(); break;
      case 'done': done(); break;
    }
  }, { signal });

  days.addEventListener('keydown', event => {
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
    focusDate = next;
    month = next.slice(0, 7);
    renderCalendar();
    days.querySelector(`[data-date="${next}"]`)?.focus();
  }, { signal });

  // On touch screens the keyboard would cover the clock, so the first tap only opens them. Tapping the field again
  // while they are open brings up the keyboard to type a time.
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch) timeInput.inputMode = 'none';
  let listWasOpen = false;
  timeInput.addEventListener('pointerdown', () => { listWasOpen = !times.hidden; }, { signal });
  timeInput.addEventListener('focus', () => { if (times.hidden && !quietFocus) openTimes(); }, { signal });
  timeInput.addEventListener('click', () => {
    if (times.hidden) openTimes();
    else if (touch && listWasOpen && timeInput.inputMode === 'none') {
      timeInput.inputMode = 'text';
      // Keyboards only notice the new input mode when the field gains focus again.
      timeInput.blur();
      timeInput.focus();
    }
    listWasOpen = false;
  }, { signal });
  timeInput.addEventListener('input', () => {
    showError(dateView, '');
    if (times.hidden) openTimes();
    // The clock follows a typed time, which counts once it is saved with Enter, Tab or Done.
    const typed = parseTime(timeInput.value);
    if (typed) {
      shownTime = typed;
      renderClock();
    }
  }, { signal });
  timeInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (times.hidden) openTimes();
      times.querySelector('.reminder-dial [tabindex="0"]')?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const typed = parseTime(timeInput.value);
      if (typed === '' && !times.hidden && !draft.time) closeTimes();
      else commitTypedTime();
    } else if (event.key === 'Escape' && !times.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeTimes();
      renderTime();
    } else if (event.key === 'Tab' && !times.hidden && !event.shiftKey) {
      // Tab from the field goes into the clock while they are open.
      const typed = parseTime(timeInput.value);
      if (typed === null) { event.preventDefault(); commitTypedTime(); return; }
      if (typed && typed !== draft.time) { setTime(typed); shownTime = typed; renderClock(); }
      event.preventDefault();
      times.querySelector('.reminder-dial [tabindex="0"]')?.focus();
    } else if (event.key === 'Tab' && !times.hidden) {
      if (!commitTypedTime()) event.preventDefault();
    }
  }, { signal });
  timeInput.addEventListener('blur', event => {
    if (times.contains(event.relatedTarget)) return;
    setTimeout(() => {
      if (closed || document.activeElement === timeInput || times.contains(document.activeElement) || times.hidden) return;
      if (parseTime(timeInput.value) === null) { showError(dateView, 'Enter a time like 9:30 or 6pm.'); closeTimes(); }
      else commitTypedTime();
    }, 150);
  }, { signal });
  // A press on the clock keeps focus in the field, so a phone's keyboard stays away. On the dial, the hand follows the
  // pointer and the number it points at when the pointer lifts is the one chosen.
  let dialPointer = null;
  times.addEventListener('pointerdown', event => {
    event.preventDefault();
    const dial = event.target.closest('.reminder-dial');
    if (!dial || event.button !== 0) return;
    dialPointer = event.pointerId;
    dial.setPointerCapture(event.pointerId);
    pointDial(dialValue(event));
  }, { signal });
  times.addEventListener('pointermove', event => {
    if (event.pointerId === dialPointer) pointDial(dialValue(event));
  }, { signal });
  times.addEventListener('pointerup', event => {
    if (event.pointerId !== dialPointer) return;
    dialPointer = null;
    const value = dialValue(event);
    const button = times.querySelector(`.reminder-dial [data-value="${value}"]`);
    if (button) pickClock(button);
  }, { signal });
  times.addEventListener('pointercancel', event => {
    if (event.pointerId !== dialPointer) return;
    dialPointer = null;
    renderClock();
  }, { signal });
  // On the clock, the arrow keys move round the dial or within a group, Tab moves between groups and Escape returns to the field.
  times.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeTimes();
      focusInputQuietly();
      return;
    }
    const button = event.target.closest('[data-clock]');
    if (!button) return;
    const group = button.parentElement;
    const buttons = [...group.children];
    const columns = getComputedStyle(group).gridTemplateColumns.split(' ').length || buttons.length;
    const rtl = getComputedStyle(group).direction === 'rtl' ? -1 : 1;
    const steps = { ArrowRight: rtl, ArrowLeft: -rtl, ArrowDown: columns, ArrowUp: -columns };
    let index = buttons.indexOf(button);
    if (event.key in steps) index = Math.max(0, Math.min(buttons.length - 1, index + steps[event.key]));
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = buttons.length - 1;
    else return;
    event.preventDefault();
    for (const other of buttons) other.tabIndex = -1;
    buttons[index].tabIndex = 0;
    buttons[index].focus();
  }, { signal });
  // Leaving the clock for anything but the field saves what they show.
  times.addEventListener('focusout', event => {
    if (times.contains(event.relatedTarget) || event.relatedTarget === timeInput) return;
    setTimeout(() => { if (!closed && !times.contains(document.activeElement)) closeTimes(); }, 0);
  }, { signal });

  form.addEventListener('input', updateRepeatFields, { signal });
  form.addEventListener('change', event => {
    if (event.target.name === 'ends') (event.target.value === 'until' ? form.until : event.target.value === 'count' ? form.count : null)?.focus();
  }, { signal });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const [repeat, error] = readRepeat();
    if (!repeat) { showError(repeatView, error); return; }
    draft.repeat = repeat;
    draft.date = draft.repeat.start = firstOccurrence(repeat);
    done();
  }, { signal });

  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!repeatView.hidden) showDateView();
    else close();
  }, { signal });
  // A press on the backdrop lands on the dialog itself.
  let backdropPress = false;
  dialog.addEventListener('pointerdown', event => { backdropPress = event.target === dialog && isOutside(event); }, { signal });
  dialog.addEventListener('pointerup', event => {
    if (backdropPress && event.target === dialog && isOutside(event)) close();
    backdropPress = false;
  }, { signal });
  function isOutside(event) {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }

  renderCalendar();
  renderTime();
  renderRepeat();
  document.body.append(dialog);
  dialog.showModal();
  position();
  trigger.setAttribute?.('aria-expanded', 'true');
  days.querySelector('[tabindex="0"]')?.focus();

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
  window.addEventListener('resize', () => { position(); if (!times.hidden) placeTimes(); }, { signal });

  const picker = { close, dialog };
  openPicker = picker;
  return picker;
}
