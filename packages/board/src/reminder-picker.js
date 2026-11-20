import { localDate, weekdayOf, MAX_REPEAT_COUNT, MAX_REPEAT_EVERY } from './core.js';
import { escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { describeRepeat, formatDay, formatTime, weekdayName } from './reminder-format.js';

export { describeRepeat, formatReminder, isOverdue } from './reminder-format.js';

const pad = n => String(n).padStart(2, '0');
const dateFromParts = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
const partsOf = date => date.split('-').map(Number);
const asDate = date => { const [y, m, d] = partsOf(date); return new Date(y, m - 1, d); };
const addDays = (date, days) => { const d = asDate(date); d.setDate(d.getDate() + days); return localDate(d); };

function firstWeekday() {
  try {
    const locale = new Intl.Locale(navigator.language);
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    if (info?.firstDay) return info.firstDay % 7;
  } catch { /* Fall back to Monday. */ }
  return 1;
}

/** Reads typed times like 9, 930, 9:30, 9.30pm or 21:00. Returns '' for empty text and null when unreadable. */
export function parseTime(text) {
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

// Quarter hours, like most calendars. Any other minute can be typed.
const timeOptions = Array.from({ length: 96 }, (_, i) => `${pad(Math.floor(i / 4))}:${pad(i % 4 * 15)}`);
let openPicker = null;

export const reminderPickerOpen = () => Boolean(openPicker);
export function closeReminderPicker() {
  openPicker?.close();
}

/**
 * Opens the floating reminder panel next to `trigger`.
 * `save(reminder | null)` returns false when the change can't be saved, which keeps the panel open.
 */
export function showReminderPicker({ trigger, title, reminder, save, hint = '', onClose }) {
  openPicker?.close();
  const today = localDate();
  const initialDate = reminder?.date ?? today;
  const draft = {
    date: initialDate,
    time: reminder?.time ?? '',
    repeat: reminder?.repeat ? { ...reminder.repeat } : null,
  };
  let month = initialDate.slice(0, 7);
  let focusDate = initialDate;
  const weekStart = firstWeekday();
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
        <div class="reminder-time-field">
          <input type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${ids}-times"
            aria-label="Time" placeholder="Set time" autocomplete="off" spellcheck="false" enterkeyhint="done" inputmode="text">
          <button type="button" class="icon-button reminder-field-clear" data-reminder="clear-time" aria-label="Remove time" hidden>${icon('close')}</button>
          <ul id="${ids}-times" class="reminder-times" role="listbox" aria-label="Times" hidden></ul>
        </div>
      </div>
      <div class="reminder-row reminder-repeat-row">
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
  const times = dialog.querySelector('.reminder-times');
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

  // Time suggestions
  let activeOption = -1;
  function openTimes() {
    const typed = parseTime(timeInput.value) || draft.time || (draft.date === today ? null : '09:00');
    // Today the list starts at the next quarter hour.
    const now = new Date();
    const quarter = Math.min(95, Math.floor((now.getHours() * 60 + now.getMinutes()) / 15) + 1);
    const next = typed ?? timeOptions[quarter];
    times.innerHTML = timeOptions.map((time, i) => `<li role="option" id="${ids}-time-${i}" data-time="${time}"
      aria-selected="${time === draft.time}">${e(formatTime(time))}</li>`).join('');
    times.hidden = false;
    timeInput.setAttribute('aria-expanded', 'true');
    const index = Math.max(0, timeOptions.findIndex(time => time >= next));
    setActiveOption(index, 'start');
  }
  function closeTimes() {
    times.hidden = true;
    timeInput.setAttribute('aria-expanded', 'false');
    if (matchMedia('(pointer: coarse)').matches) timeInput.inputMode = 'none';
    timeInput.removeAttribute('aria-activedescendant');
    activeOption = -1;
  }
  function setActiveOption(index, block = 'nearest') {
    const options = times.children;
    options[activeOption]?.classList.remove('is-active');
    activeOption = Math.max(0, Math.min(options.length - 1, index));
    const option = options[activeOption];
    option.classList.add('is-active');
    timeInput.setAttribute('aria-activedescendant', option.id);
    times.scrollTop = block === 'start' ? option.offsetTop - 4
      : Math.min(Math.max(times.scrollTop, option.offsetTop + option.offsetHeight - times.clientHeight), option.offsetTop);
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
    const reminder = { date: draft.date };
    if (draft.time) reminder.time = draft.time;
    if (draft.repeat) reminder.repeat = { ...draft.repeat, start: draft.repeat.start ?? draft.date };
    finish(reminder);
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
      const option = event.target.closest('[role="option"]');
      if (option) chooseTime(option.dataset.time);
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
      case 'clear-time': chooseTime(''); timeInput.focus(); break;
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

  // On touch screens the keyboard would cover the time list, so the first tap only opens the
  // list. Tapping the field again while the list is open brings up the keyboard to type a time.
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch) timeInput.inputMode = 'none';
  let listWasOpen = false;
  timeInput.addEventListener('pointerdown', () => { listWasOpen = !times.hidden; }, { signal });
  timeInput.addEventListener('focus', () => { if (times.hidden) openTimes(); }, { signal });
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
    const typed = parseTime(timeInput.value);
    if (typed) setActiveOption(timeOptions.findIndex(time => time >= typed), 'start');
  }, { signal });
  timeInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (times.hidden) openTimes();
      else setActiveOption(activeOption + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const typed = parseTime(timeInput.value);
      // A typed time wins over the highlighted suggestion unless the text is untouched.
      if (!times.hidden && activeOption >= 0 && (typed === null || typed === '' || typed === draft.time)) {
        chooseTime(times.children[activeOption].dataset.time);
      } else commitTypedTime();
    } else if (event.key === 'Escape' && !times.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeTimes();
      renderTime();
    } else if (event.key === 'Tab' && !times.hidden) {
      if (!commitTypedTime()) event.preventDefault();
    }
  }, { signal });
  timeInput.addEventListener('blur', event => {
    if (times.contains(event.relatedTarget)) return;
    // Choosing an option with the pointer happens before blur finishes.
    setTimeout(() => {
      if (closed || document.activeElement === timeInput || times.hidden) return;
      if (parseTime(timeInput.value) === null) { showError(dateView, 'Enter a time like 9:30 or 6pm.'); closeTimes(); }
      else commitTypedTime();
    }, 150);
  }, { signal });
  times.addEventListener('pointerdown', event => event.preventDefault(), { signal });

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
    const anchored = matchMedia('(width > 720px)').matches && trigger.isConnected;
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
