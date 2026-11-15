import { CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, transition, uid } from './core.js';
import { button, compactDialogHTML } from './view.js';
import { copy as t, escapeHTML as e } from './text.js';

export function sharedTask(text) {
  const trimmed = text.trim();
  const [first, ...lines] = trimmed.split(/\r?\n/);
  if (/^https?:\/\/\S+$/i.test(first)) {
    return { title: 'Review shared link', details: trimmed.slice(0, 10000) };
  }
  const details = first.length > 300 ? trimmed : lines.join('\n').trim();
  return { title: first.slice(0, 300), details: details.slice(0, 10000) };
}

export function showSharedTaskDialog({ text, finishShare, state, category, dialog, openDialog, trackChanges, saveTask }) {
  const { title, details } = sharedTask(text);
  const groups = state.categories.filter(category => category.lists.length);
  const firstDestination = (category?.lists[0] ?? groups[0]?.lists[0])?.id;
  const destinations = groups.flatMap(category => category.lists.map(list => ({ categoryId: category.id, listId: list.id })));
  const destinationPicker = destinations.length
    ? `<div><label class="field-label" for="share-destination">Save to</label>
      <select id="share-destination" class="dialog-field" name="destination">${groups.map(category => `<optgroup label="${e(category.name)}">${category.lists.map(list =>
        `<option value="${e(list.id)}"${list.id === firstDestination ? ' selected' : ''}>${e(list.name)}</option>`).join('')}</optgroup>`).join('')}</select></div>`
    : `${state.categories.length ? '' : `<div><label class="field-label" for="share-category">New category</label>
        <input id="share-category" class="dialog-field" name="categoryName" maxlength="${CATEGORY_NAME_LIMIT}" value="Inbox" required></div>`}
      <div><label class="field-label" for="share-list">New list${category ? ` in ${e(category.name)}` : ''}</label>
        <input id="share-list" class="dialog-field" name="listName" maxlength="${LIST_NAME_LIMIT}" value="To do" required></div>`;
  const content = `
    <div><label class="field-label" for="share-title">Title</label>
      <input id="share-title" class="dialog-field" name="title" value="${e(title)}" maxlength="300" required></div>
    <div><label class="field-label" for="share-details">Details</label>
      <textarea id="share-details" class="dialog-field" name="details" maxlength="10000" rows="3">${e(details)}</textarea></div>
    ${destinationPicker}
    <p class="danger-text share-error" role="alert"></p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="submit" class="primary-button">Add task</button>`;
  openDialog(compactDialogHTML('Add shared task', content, actions, { wide: true, form: true }));
  const form = dialog.querySelector('form');
  const alert = form.querySelector('[role="alert"]');
  dialog.querySelector('[data-action="dialog.close"]').focus();
  const initial = new FormData(form);
  trackChanges(() => [...new FormData(form)].some(([name, value]) => value !== initial.get(name)));
  dialog.addEventListener('close', finishShare, { once: true });
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const fields = new FormData(form);
      const target = destinations.find(item => item.listId === fields.get('destination'));
      let next = state;
      let categoryId = target?.categoryId ?? category?.id;
      const listId = target?.listId ?? uid();
      if (!categoryId) {
        categoryId = uid();
        next = transition(next, { type: 'category.add', id: categoryId, name: fields.get('categoryName') });
      }
      if (!target) next = transition(next, { type: 'list.add', categoryId, id: listId, name: fields.get('listName') });
      const id = uid();
      next = transition(next, { type: 'task.add', id, categoryId, listId, title: fields.get('title'), details: fields.get('details') });
      next = transition(next, { type: 'category.select', categoryId });
      const result = saveTask(next, id);
      if (!result.ok) {
        alert.textContent = result.error || 'The task could not be saved. Try again.';
        return;
      }
    } catch (error) {
      alert.textContent = error.message;
    }
  };
}
