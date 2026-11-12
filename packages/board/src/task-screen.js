import { icon } from './icons.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, iconButton, resizeTaskInput, storageWarningHTML } from './view.js';

export function showTaskScreen({ dialog, list, task, lists, save, move, onClose, dismissOnBackdrop }) {
  dialog.setAttribute('aria-label', task.title);
  dialog.innerHTML = `
    <div class="task-screen-panel">
      <header>
        ${iconButton('task.back', t.back, 'back', 'autofocus', null)}
        ${iconButton('task.screen-menu', t.taskOptions, 'dots', 'aria-haspopup="menu" aria-expanded="false"')}
      </header>
      ${button('task.pick-list', list.name, 'chevron-down', 'task-screen-list', 'aria-haspopup="dialog" aria-controls="task-list-picker"')}
      <textarea name="title" aria-label="Title" rows="1" maxlength="300" enterkeyhint="done" required></textarea>
      <label class="task-screen-details">
        ${icon('details')}
        <textarea name="details" aria-label="${t.details}" placeholder="${t.detailsPlaceholder}" rows="1" maxlength="10000"></textarea>
      </label>
      <p class="danger-text" data-workspace-limit role="alert" hidden></p>
    </div>
    ${storageWarningHTML('task-screen-warning')}
    <footer>${button('task.screen-toggle', task.done ? t.reopenTask : t.markCompleted, null, 'primary-button')}</footer>
    <dialog id="task-list-picker" aria-labelledby="task-list-picker-title">
      <h2 id="task-list-picker-title">${t.moveTaskTo}</h2>
      <p class="danger-text" data-workspace-limit role="alert" hidden></p>
      <div class="task-list-choices"></div>
    </dialog>`;

  const title = dialog.querySelector('[name="title"]');
  const details = dialog.querySelector('[name="details"]');
  const picker = dialog.querySelector('#task-list-picker');
  const trigger = dialog.querySelector('[data-action="task.pick-list"]');
  const choices = picker.querySelector('.task-list-choices');
  title.value = task.title;
  details.value = task.details;
  let saved = { title: task.title, details: task.details };
  let edited = false;
  const events = new AbortController();
  const { signal } = events;

  function commit() {
    const next = { title: title.value.trim() || saved.title, details: details.value.trim() };
    if (next.title === saved.title && next.details === saved.details) return true;
    if (!save(next)) return false;
    edited = true;
    saved = next;
    dialog.setAttribute('aria-label', next.title);
    return true;
  }

  function close(action) {
    if (!commit()) return;
    events.abort();
    if (picker.open) picker.close();
    dialog.close();
    dialog.replaceChildren();
    onClose({ edited, action });
  }
  const back = () => picker.open ? picker.close() : close();

  title.addEventListener('blur', () => { if (!title.value.trim()) title.value = saved.title; }, { signal });
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      title.blur();
    }
  }, { signal });
  dialog.addEventListener('change', commit, { signal });
  dialog.addEventListener('cancel', event => { event.preventDefault(); back(); }, { signal });
  dialog.querySelector('[data-action="task.back"]').addEventListener('click', back, { signal });
  dialog.querySelector('[data-action="task.screen-toggle"]').addEventListener('click', () => close('toggle'), { signal });
  trigger.addEventListener('click', () => {
    picker.querySelector('[data-workspace-limit]').hidden = true;
    choices.innerHTML = lists.map(({ id, name }) => button('task.choose-list', name, 'check', '',
      `data-id="${e(id)}"${id === list.id ? ' aria-current="true" autofocus' : ''}`)).join('');
    picker.showModal();
  }, { signal });
  choices.addEventListener('click', event => {
    const id = event.target.closest('[data-action="task.choose-list"]')?.dataset.id;
    const destination = lists.find(list => list.id === id);
    if (!destination) return;
    if (destination.id !== list.id) {
      if (!commit() || !move(destination)) return;
      list = destination;
      trigger.querySelector('span').textContent = list.name;
      edited = true;
    }
    picker.close();
  }, { signal });
  dismissOnBackdrop(picker, () => picker.close(), () => true);
  dialog.showModal();
  if (!CSS.supports('field-sizing: content')) {
    const resize = () => {
      resizeTaskInput(title);
      resizeTaskInput(details);
    };
    resize();
    title.addEventListener('blur', resize, { signal });
    dialog.addEventListener('input', resize, { signal });
    window.addEventListener('resize', resize, { signal });
  }
  return { back, close, save: commit };
}
