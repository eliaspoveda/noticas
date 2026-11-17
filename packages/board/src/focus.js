export const keyboardFocus = ':root:not(.pointer-focus) :focus-visible';

export function focusSubtaskInput(input) {
  input.classList.add('subtask-enter-focus');
  input.addEventListener('blur', () => input.classList.remove('subtask-enter-focus'), { once: true });
  input.focus();
}

// Scripted focus can inherit :focus-visible from a text field after a click.
const root = document.documentElement;
let pointerInput = false;
function updateMouseHover(event) {
  root.classList.toggle('mouse-hover', event.pointerType === 'mouse');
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
document.addEventListener('focusin', () => {
  // Typing in a clicked field keeps its editing indicator until focus moves.
  if (!pointerInput) root.classList.remove('pointer-focus');
}, true);

// Classes stand in for :has() checks on text fields, which made Chrome re-check ancestors
// whenever cards were inserted into a large board.
const promptRows = '.task-details-prompt,.task-subtask-prompt,.task-screen-subtask-draft';
export function syncPromptValue(input) {
  input.closest?.(promptRows)?.classList.toggle('has-value', input.value !== '');
}
document.addEventListener('input', event => {
  if (event.target.matches?.('textarea')) syncPromptValue(event.target);
}, true);

let subtaskFocusList = null;
export function syncSubtaskPromptFocus() {
  const active = document.activeElement;
  const list = active?.matches?.('.task-subtask-prompt textarea') ? active.closest('.list') : null;
  if (list === subtaskFocusList) return;
  subtaskFocusList?.classList.remove('subtask-prompt-focus');
  list?.classList.add('subtask-prompt-focus');
  subtaskFocusList = list;
}
document.addEventListener('focusin', syncSubtaskPromptFocus, true);
document.addEventListener('focusout', () => queueMicrotask(syncSubtaskPromptFocus), true);
