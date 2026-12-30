import { TITLE_LIMIT, oneLine } from './auth-core.js';
import { setMousePointer } from './mouse-hover.js';

export const keyboardFocus = ':root:not(.pointer-focus) :focus-visible';

// Focuses a field that Enter opened, such as the next subtask or the next new task's title, with its caret but without
// the keyboard focus ring: its highlighted card already shows where typing goes. The ring comes back on its next focus.
/**
 * @param {HTMLElement} input
 * @param {FocusOptions} [options]
 */
export function focusSubtaskInput(input, options) {
  input.classList.add('subtask-enter-focus');
  input.addEventListener('blur', () => input.classList.remove('subtask-enter-focus'), { once: true });
  input.focus(options);
}

// Scripted focus can inherit :focus-visible from a text field after a click.
const root = document.documentElement;
let pointerInput = false;
/** @param {PointerEvent} event */
function updateMouseHover(event) {
  setMousePointer(event.pointerType === 'mouse');
}
// Layout changes can fire pointerover for a stationary mouse after a touch.
document.addEventListener('pointermove', updateMouseHover, { capture: true, passive: true });
document.addEventListener('pointerdown', event => {
  updateMouseHover(event);
  pointerInput = true;
  root.classList.add('pointer-focus');
}, true);
document.addEventListener('keydown', event => {
  if (!['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) pointerInput = false;
}, true);
// Moves focus without its ring, as after Escape closes an edit. The ring comes back once a key moves focus on.
/** @param {HTMLElement | null | undefined} element */
export function focusQuietly(element) {
  if (!element) return;
  pointerInput = true;
  root.classList.add('pointer-focus');
  element.focus({ preventScroll: true });
}
document.addEventListener('focusin', () => {
  // Typing in a clicked field keeps its editing indicator until focus moves.
  if (!pointerInput) root.classList.remove('pointer-focus');
}, true);

// Classes stand in for :has() checks on text fields, which made Chrome re-check ancestors
// whenever cards were inserted into a large board.
const promptRows = '.task-details-prompt,.task-subtask-prompt,.task-screen-subtask-draft';
/** @param {HTMLInputElement | HTMLTextAreaElement} input */
export function syncPromptValue(input) {
  input.closest?.(promptRows)?.classList.toggle('has-value', input.value !== '');
}
// A title field is a textarea so a long title wraps, but a title is one line: a line break that gets in, from a paste
// or from Enter while a keyboard is still composing, becomes a space where it was. Every title field, of a task, a
// subtask or a note, takes TITLE_LIMIT characters. This listens first, so the field's own handlers see the one line.
/** @param {HTMLTextAreaElement} field */
function keepTitleOneLine(field) {
  if (field.maxLength !== TITLE_LIMIT || !/[\r\n]/.test(field.value)) return;
  const before = oneLine(field.value.slice(0, field.selectionEnd));
  field.value = before + oneLine(field.value.slice(field.selectionEnd));
  field.setSelectionRange(before.length, before.length);
}
document.addEventListener('input', event => {
  const target = /** @type {HTMLTextAreaElement | null} */ (event.target);
  if (!target?.matches?.('textarea')) return;
  keepTitleOneLine(target);
  syncPromptValue(target);
}, true);
