// While another tab owns the workspace, this tab stays readable but stops taking edits:
// nothing made here would be saved, so the board shouldn't invite changes it will throw away.

// Actions that change the workspace or open a surface whose only purpose is changing it.
const staleEditActions = new Set([
  'category.add', 'category.rename', 'category.delete', 'category.manage',
  'category.archive', 'category.unarchive', 'category.undo-archive', 'category.share',
  'category.set-list-width', 'category.menu',
  'list.add', 'list.rename', 'list.rename-dialog', 'list.menu', 'list.manage', 'list.set-sort', 'list.move-picker',
  'list.move-to-category', 'list.archive', 'list.unarchive', 'list.undo-archive', 'list.share', 'list.leave',
  'list.delete', 'list.delete-completed', 'list.undo-delete-completed', 'storage.deleteCompleted', 'storage.emptyTrash', 'list.undo-move', 'task.undo-move',
  'task.add', 'task.menu', 'task.screen-menu', 'task.move-to', 'note.open', 'note.screen-menu', 'note.undo-convert',
  'image.undo-remove', 'image.undo-move', 'task.delete', 'task.open', 'task.reminder',
  'task.reminder-clear', 'task.undo-reminder',
  'task.inline', 'task.toggle', 'task.subtask.add',
  'trash.restore', 'trash.purge', 'delete', 'save', 'toggle', 'kind', 'parent',
  'undo', 'backup.restore', 'backup.googleTasks', 'backup.googleKeep',
]);

// Typing stays possible where it doesn't edit tasks: search, settings and account forms.
const typingAllowed = '.task-search, #task-search-screen, #editor';

/**
 * Whether an event would start or continue an edit.
 * @param {{ type: string, key?: string, ctrlKey?: boolean, metaKey?: boolean, pointerType?: string, target: { closest(selector: string): any } | null }} event
 * @param {{ hasContextMenu?: (target: any) => boolean }} [options]
 */
export function blocksStaleEdit({ type, key, ctrlKey, metaKey, pointerType, target }, { hasContextMenu } = {}) {
  if (!target?.closest) return false;
  if (type === 'click') {
    const action = target.closest('[data-action]')?.dataset?.action;
    if (action) return staleEditActions.has(action) || action.startsWith('task.menu-');
    // A plain click on a card opens it for editing; links in task text still open.
    return Boolean(target.closest('[data-task]')) && !target.closest('a');
  }
  if (type === 'contextmenu') return pointerType !== 'touch' && Boolean(hasContextMenu?.(target));
  if (type === 'pointerdown') return Boolean(target.closest('[data-drag], .list-title-drag'));
  if (type === 'paste' || type === 'drop' || type === 'dblclick') return !target.closest(typingAllowed);
  if (type === 'keydown') {
    if ((ctrlKey || metaKey) && (key === 'z' || key === 'Z' || key === 'y' || key === 'Y')) {
      return !target.closest(typingAllowed);
    }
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
 * @param {{ isStale: () => boolean, onBlocked: () => void, hasContextMenu?: (target: any) => boolean, root?: Document }} options
 */
export function attachStaleTabGuard({ isStale, onBlocked, hasContextMenu, root = document }) {
  const guard = event => {
    if (!isStale()) return;
    if (event.type === 'contextmenu') {
      const textSelection = root.defaultView?.getSelection?.();
      if (textSelection && !textSelection.isCollapsed && textSelection.containsNode(event.target, true)) return;
    }
    if (!blocksStaleEdit(event, { hasContextMenu })) return;
    event.preventDefault();
    // Runs first and stops the board's own handlers, including other capturing ones.
    event.stopImmediatePropagation();
    onBlocked();
  };
  for (const type of ['click', 'contextmenu', 'pointerdown', 'paste', 'drop', 'dblclick', 'keydown', 'beforeinput']) {
    root.addEventListener(type, guard, { capture: true });
  }
}
