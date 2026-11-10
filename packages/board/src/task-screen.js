import { icon } from './icons.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, iconButton, resizeTaskInput } from './view.js';

export function showTaskScreen({ dialog, list, task, save, onClose }) {
  dialog.setAttribute('aria-label', task.title);
  dialog.innerHTML = `
    <div class="task-screen-panel">
      <header>${iconButton('task.back', t.back, 'back', 'autofocus')}</header>
      <p class="task-screen-list">${e(list.name)}</p>
      <textarea name="title" aria-label="Title" rows="1" maxlength="300" enterkeyhint="done" required></textarea>
      <label class="task-screen-details">
        ${icon('details')}
        <textarea name="details" aria-label="${t.details}" placeholder="${t.addDetails}" rows="1" maxlength="10000"></textarea>
      </label>
    </div>
    <div id="task-screen-warning" role="alert" hidden></div>
    <footer>${button('task.screen-toggle', task.done ? t.reopenTask : t.markCompleted, null, 'primary-button')}</footer>`;

  const title = dialog.querySelector('[name="title"]');
  const details = dialog.querySelector('[name="details"]');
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

  function close(toggle = false) {
    if (!commit()) return;
    events.abort();
    dialog.close();
    dialog.replaceChildren();
    onClose({ edited, toggle });
  }

  title.addEventListener('blur', () => { if (!title.value.trim()) title.value = saved.title; }, { signal });
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      title.blur();
    }
  }, { signal });
  dialog.addEventListener('change', commit, { signal });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); }, { signal });
  dialog.querySelector('[data-action="task.back"]').addEventListener('click', () => close(), { signal });
  dialog.querySelector('[data-action="task.screen-toggle"]').addEventListener('click', () => close(true), { signal });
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
  return { close, save: commit };
}
