import { escapeHTML as e } from './text.js';
import { button, categoryIconHTML, workspaceLimitHTML } from './view.js';
import { animateDialogClose } from './dialogs.js';
import { prefersReducedMotion } from './motion.js';

/**
 * @typedef {{ id: string, name: string }} PickerListItem
 * @typedef {{ id: string, name: string, category?: import('./core.js').Category, lists: PickerListItem[] }} PickerGroup
 */

// The one list picker. A new task's or note's sheet, a saved task's page, a note's page and the board's Move to…
// popover all render their grouped lists through this module. An item keeps its kind wherever it goes, since any list
// holds tasks and notes.
/**
 * @param {string} id
 * @param {string} title
 */
export function listPickerHTML(id, title) {
  return `<dialog id="${id}" class="list-picker" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${e(title)}</h2>
      ${workspaceLimitHTML}
      <div class="task-list-choices"></div>
    </dialog>`;
}

/** @param {PickerGroup} group */
const categoryHeadingInnerHTML = group => `${group.category ? categoryIconHTML(group.category) : ''}<span>${e(group.name)}</span>`;

// Every list, grouped under its category when there are several, with the current one ticked.
/**
 * @param {PickerGroup[]} groups
 * @param {string} currentId
 */
function listChoicesHTML(groups, currentId) {
  /** @param {PickerListItem} item */
  const choice = item => button('task.choose-list', item.name, 'check', '',
    `data-id="${e(item.id)}"${item.id === currentId ? ' aria-current="true" autofocus' : ''}`);
  return groups.length > 1
    ? groups.map(group => `<section class="task-list-group" aria-labelledby="task-list-group-${e(group.id)}">
        <h3 id="task-list-group-${e(group.id)}" class="list-picker-category">${categoryHeadingInnerHTML(group)}</h3>${group.lists.map(choice).join('')}
      </section>`).join('')
    : groups.flatMap(group => group.lists).map(choice).join('');
}

// Anchored popover variant (Move to…) reusing the same category headings and group structure.
/**
 * @param {string} title
 * @param {PickerGroup[]} groups
 */
export function listMoveMenuHTML(title, groups) {
  const divider = '<div class="menu-divider" role="separator"></div>';
  /**
   * @param {PickerGroup} group
   * @param {PickerListItem} item
   */
  const choice = (group, item) => button('task.move-to', item.name, null, '',
    `role="menuitem" data-id="${e(item.id)}" data-category-id="${e(group.id)}"`);
  const body = groups.map((group, index) => (groups.length > 1
    ? `${index ? divider : ''}<div class="menu-section-label list-picker-category task-move-category" role="presentation">${categoryHeadingInnerHTML(group)}</div>
      <div role="group" aria-label="${e(group.name)}">${group.lists.map(item => choice(group, item)).join('')}</div>`
    : group.lists.map(item => choice(group, item)).join(''))).join('');
  return `<div class="task-move-title" role="presentation">${e(title)}</div><div class="menu-scroll" role="none">${body}</div>`;
}

/**
 * Opens the picker from its trigger. choose is given the list picked, other than the current one, and the picker
 * closes unless it returns false.
 * @template {PickerListItem} T
 * @param {{ picker: HTMLDialogElement, trigger: HTMLElement, groups: () => { id: string, name: string, category?: import('./core.js').Category, lists: T[] }[],
 *   currentId: () => string, choose: (list: T) => boolean | void, dismissOnBackdrop: (dialog: HTMLDialogElement, close: () => void, canClose: () => boolean) => void, signal: AbortSignal }} options
 */
export function attachListPicker({ picker, trigger, groups, currentId, choose, dismissOnBackdrop, signal }) {
  const choices = /** @type {HTMLElement} */ (picker.querySelector('.task-list-choices'));
  const closePicker = () => {
    if (!picker.open || picker.classList.contains('dialog-closing')) return;
    if (prefersReducedMotion()) { picker.close(); return; }
    choices.inert = true;
    animateDialogClose(picker, { closingClass: 'dialog-closing' });
  };
  trigger.addEventListener('click', () => {
    picker.classList.remove('dialog-closing');
    choices.inert = false;
    const first = /** @type {HTMLElement | null} */ (picker.firstElementChild);
    if (first) first.inert = false;
    /** @type {HTMLElement} */ (picker.querySelector('[data-workspace-limit]')).hidden = true;
    choices.innerHTML = listChoicesHTML(groups(), currentId());
    trigger.setAttribute('aria-expanded', 'true');
    picker.showModal();
    // The order stays as it is; the current list starts in the middle of the picker where the list allows.
    choices.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }, { signal });
  picker.addEventListener('cancel', event => {
    if (prefersReducedMotion()) return;
    event.preventDefault();
    closePicker();
  }, { signal });
  picker.addEventListener('close', () => {
    picker.classList.remove('dialog-closing');
    choices.inert = false;
    const first = /** @type {HTMLElement | null} */ (picker.firstElementChild);
    if (first) first.inert = false;
    trigger.setAttribute('aria-expanded', 'false');
  }, { signal });
  dismissOnBackdrop(picker, closePicker, () => true);
  choices.addEventListener('click', event => {
    const id = /** @type {HTMLElement} */ (event.target).closest('[data-action="task.choose-list"]')?.getAttribute('data-id');
    const destination = groups().flatMap(group => group.lists).find(item => item.id === id);
    if (!destination) return;
    if (destination.id !== currentId() && choose(destination) === false) return;
    closePicker();
  }, { signal });
}
