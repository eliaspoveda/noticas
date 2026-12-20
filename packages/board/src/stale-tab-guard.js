// While another tab owns the workspace, this tab stays readable but stops taking edits:
// nothing made here would be saved, so the board shouldn't invite changes it will throw away.

// Actions that change the workspace or open a surface whose only purpose is changing it.
const staleEditActions = new Set([
  'category.add', 'category.rename', 'category.delete', 'category.manage',
  'list.add', 'list.rename', 'list.menu', 'list.set-sort', 'list.move-picker',
  'list.move-to-category', 'list.delete', 'list.delete-completed', 'list.undo-delete-completed', 'storage.deleteCompleted', 'storage.emptyTrash', 'list.undo-move', 'task.undo-move',
  'task.add', 'task.menu', 'task.screen-menu', 'note.screen-menu', 'image.undo-remove', 'image.undo-move', 'task.delete', 'task.open', 'task.reminder',
  'task.reminder-clear', 'task.undo-reminder', 'note.reminder',
  'task.inline', 'task.toggle', 'task.subtask.add',
  'undo', 'backup.restore', 'backup.googleTasks', 'backup.googleKeep',
]);

// Typing stays possible where it doesn't edit tasks: search, settings and account forms.
const typingAllowed = '.task-search, #task-search-screen, #editor';

/**
 * Whether an event would start or continue an edit.
 * @param {{ type: string, key?: string, target: { closest(selector: string): any } | null }} event
 */
export function blocksStaleEdit({ type, key, target }) {
  if (!target?.closest) return false;
  if (type === 'click') {
    const action = target.closest('[data-action]')?.dataset?.action;
    if (action) return staleEditActions.has(action);
    // A plain click on a card opens it for editing; links in task text still open.
    return Boolean(target.closest('[data-task]')) && !target.closest('a');
  }
  if (type === 'contextmenu') return Boolean(target.closest('.category-tab'));
  if (type === 'keydown') {
    // F2 on a list's title renames the list.
    if (key === 'F2') return Boolean(target.closest('.list-title-drag'));
    // Space or Enter on a card or a drag handle picks it up to move.
    if (key !== ' ' && key !== 'Enter') return false;
    const item = target.closest('[data-task], [data-drag]');
    return Boolean(item) && item === target;
  }
  if (type === 'beforeinput') return !target.closest(typingAllowed);
  return false;
}

/**
 * @param {{ isStale: () => boolean, onBlocked: () => void, root?: Document }} options
 */
export function attachStaleTabGuard({ isStale, onBlocked, root = document }) {
  const guard = event => {
    if (!isStale() || !blocksStaleEdit(event)) return;
    event.preventDefault();
    // Runs first and stops the board's own handlers, including other capturing ones.
    event.stopImmediatePropagation();
    onBlocked();
  };
  for (const type of ['click', 'contextmenu', 'keydown', 'beforeinput']) {
    root.addEventListener(type, guard, { capture: true });
  }
}
