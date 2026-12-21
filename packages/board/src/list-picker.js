import { escapeHTML as e } from './text.js';
import { button, categoryIconHTML, workspaceLimitHTML } from './view.js';

// The one list picker. A new task's or note's sheet, a saved task's page and a note's page all open it to choose a
// list in any category. An item keeps its kind wherever it goes, since any list holds tasks and notes.
export function listPickerHTML(id, title) {
  return `<dialog id="${id}" class="list-picker" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${e(title)}</h2>
      ${workspaceLimitHTML}
      <div class="task-list-choices"></div>
    </dialog>`;
}

// Every list, grouped under its category when there are several, with the current one ticked.
export function listChoicesHTML(groups, currentId) {
  const choice = item => button('task.choose-list', item.name, 'check', '',
    `data-id="${e(item.id)}"${item.id === currentId ? ' aria-current="true" autofocus' : ''}`);
  return groups.length > 1
    ? groups.map(group => `<section class="task-list-group" aria-labelledby="task-list-group-${e(group.id)}">
        <h3 id="task-list-group-${e(group.id)}">${group.category ? categoryIconHTML(group.category) : ''}<span>${e(group.name)}</span></h3>${group.lists.map(choice).join('')}
      </section>`).join('')
    : groups.flatMap(group => group.lists).map(choice).join('');
}

/**
 * Opens the picker from its trigger. choose is given the list picked, other than the current one, and the picker
 * closes unless it returns false.
 * @param {{ picker: HTMLDialogElement, trigger: HTMLElement, groups: () => { id: string, name: string, lists: { id: string, name: string }[] }[],
 *   currentId: () => string, choose: (list: any) => boolean | void, dismissOnBackdrop: Function, signal: AbortSignal }} options
 */
export function attachListPicker({ picker, trigger, groups, currentId, choose, dismissOnBackdrop, signal }) {
  const choices = /** @type {HTMLElement} */ (picker.querySelector('.task-list-choices'));
  trigger.addEventListener('click', () => {
    /** @type {HTMLElement} */ (picker.querySelector('[data-workspace-limit]')).hidden = true;
    choices.innerHTML = listChoicesHTML(groups(), currentId());
    trigger.setAttribute('aria-expanded', 'true');
    picker.showModal();
    // The order stays as it is; the current list starts in the middle of the picker where the list allows.
    choices.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }, { signal });
  picker.addEventListener('close', () => trigger.setAttribute('aria-expanded', 'false'), { signal });
  dismissOnBackdrop(picker, () => picker.close(), () => true);
  choices.addEventListener('click', event => {
    const id = /** @type {HTMLElement} */ (event.target).closest('[data-action="task.choose-list"]')?.getAttribute('data-id');
    const destination = groups().flatMap(group => group.lists).find(item => item.id === id);
    if (!destination) return;
    if (destination.id !== currentId() && choose(destination) === false) return;
    if (picker.open) picker.close();
  }, { signal });
}
