// Multi-select (Ctrl/Cmd-click and Shift-click ranges) for tasks and lists, plus ordered drag/menu batches.

/** @type {Record<'task' | 'list', string>} */
const SELECTION_CLASS = { task: 'task-selected', list: 'list-selected' };

/**
 * @typedef {{ primaryId: string, order: string[], categoryId?: string | null, historyToken: symbol | null }} SelectionBatch
 */

/**
 * @param {{
 *   doc?: Document,
 *   app: HTMLElement,
 *   announce: (text: string) => void,
 *   getSelectedCategoryId: () => string | null,
 *   isDragging: () => boolean,
 *   isEscapeBlocked: () => boolean,
 * }} options
 */
export function createBoardSelection({
  doc = document,
  app,
  announce,
  getSelectedCategoryId,
  isDragging,
  isEscapeBlocked,
}) {
  /** @type {{ kind: 'task' | 'list' | null, ids: Set<string>, anchor: string | null }} */
  const selection = { kind: null, ids: new Set(), anchor: null };
  /** @type {SelectionBatch | null} */
  let pendingTaskBatch = null;
  /** @type {SelectionBatch | null} */
  let pendingListBatch = null;

  /**
   * @param {'task' | 'list' | null} kind
   * @param {string} id
   * @returns {HTMLElement | null}
   */
  function selectedElement(kind, id) {
    const board = app.querySelector('#board');
    if (!board || !kind) return null;
    return /** @type {HTMLElement | null} */ (kind === 'task'
      ? board.querySelector(`[data-task="${CSS.escape(id)}"]`)
      : board.querySelector(`:scope > .list[data-list="${CSS.escape(id)}"]`));
  }

  function paintSelection() {
    for (const element of app.querySelectorAll('.task-selected,.list-selected')) {
      element.classList.remove('task-selected', 'list-selected');
    }
    if (selection.kind) {
      const cls = SELECTION_CLASS[selection.kind];
      for (const id of [...selection.ids]) {
        const element = selectedElement(selection.kind, id);
        if (element) element.classList.add(cls);
        else selection.ids.delete(id);
      }
    }
    if (!selection.ids.size) selection.kind = null;
  }

  /** @param {'task' | 'list'} kind */
  function announceSelection(kind) {
    const size = selection.ids.size;
    announce(size
      ? `${size} ${kind === 'task' ? (size === 1 ? 'task' : 'tasks') : (size === 1 ? 'list' : 'lists')} selected.`
      : 'Selection cleared.');
  }

  /**
   * @param {'task' | 'list'} kind
   * @param {string} id
   */
  function toggleSelection(kind, id) {
    if (selection.kind !== kind) selection.ids.clear();
    selection.kind = kind;
    if (selection.ids.has(id)) selection.ids.delete(id);
    else selection.ids.add(id);
    selection.anchor = selection.ids.has(id) ? id : null;
    paintSelection();
    announceSelection(kind);
  }

  /**
   * @param {'task' | 'list'} kind
   * @param {string} id
   */
  function selectRange(kind, id) {
    const board = app.querySelector('#board');
    const elements = board ? [...board.querySelectorAll(kind === 'task' ? '[data-task]' : ':scope > .list')]
      .filter(element => /** @type {HTMLElement} */ (element).checkVisibility()) : [];
    const ids = elements
      .map(element => /** @type {HTMLElement} */ (element).dataset[kind])
      .filter((/** @type {string | undefined} */ v) => Boolean(v));
    const typedIds = /** @type {string[]} */ (ids);
    const from = selection.kind === kind && selection.anchor !== null ? typedIds.indexOf(selection.anchor) : -1;
    const to = typedIds.indexOf(id);
    if (from < 0 || to < 0) {
      if (!selection.ids.has(id)) toggleSelection(kind, id);
      else selection.anchor = id;
      return;
    }
    for (const rangeId of typedIds.slice(Math.min(from, to), Math.max(from, to) + 1)) selection.ids.add(rangeId);
    paintSelection();
    announceSelection(kind);
  }

  function clearSelection() {
    if (!selection.ids.size) return false;
    selection.ids.clear();
    selection.anchor = null;
    paintSelection();
    return true;
  }

  /** @returns {string[]} */
  function selectedTaskIdsInOrder() {
    if (selection.kind !== 'task') return [];
    const board = app.querySelector('#board');
    const elements = board ? [...board.querySelectorAll('[data-task]')] : [];
    return elements
      .map(element => /** @type {HTMLElement} */ (element).dataset.task ?? '')
      .filter(id => Boolean(id) && selection.ids.has(id));
  }

  /**
   * @param {'task' | 'list'} kind
   * @returns {string[]}
   */
  function selectedInOrder(kind) {
    if (selection.kind !== kind) return [];
    const board = app.querySelector('#board');
    const elements = board ? [...board.querySelectorAll(kind === 'task' ? '[data-task]' : ':scope > .list')] : [];
    const ids = elements
      .map(element => /** @type {HTMLElement} */ (element).dataset[kind] ?? '')
      .filter(id => Boolean(id) && selection.ids.has(id));
    if (kind !== 'task') return ids;
    // A selected subtask already travels with its selected parent.
    return ids.filter(id => !selection.ids.has(selectedElement('task', id)?.dataset.parentTask ?? ''));
  }

  /**
   * @param {'task' | 'list'} kind
   * @param {string} id
   * @returns {string[]}
   */
  function selectionBatch(kind, id) {
    const order = selectedInOrder(kind);
    if (!order.includes(id)) {
      clearSelection();
      return [];
    }
    if (order.length < 2) return [];
    if (kind === 'task') {
      const childIds = new Set(
        [...app.querySelectorAll(`#board [data-parent-task="${CSS.escape(id)}"]`)]
          .map(card => /** @type {HTMLElement} */ (card).dataset.task ?? ''),
      );
      const tasks = order.filter(taskId => !childIds.has(taskId));
      pendingTaskBatch = { primaryId: id, order: tasks, categoryId: getSelectedCategoryId(), historyToken: null };
      return tasks.filter(taskId => taskId !== id);
    }
    pendingListBatch = { primaryId: id, order, historyToken: null };
    return order.filter(listId => listId !== id);
  }

  /**
   * @param {HTMLElement | null} card
   * @returns {string[] | null}
   */
  function taskMenuBatch(card) {
    const taskId = card?.dataset.task;
    const order = taskId && selection.kind === 'task' && selection.ids.has(taskId) ? selectedInOrder('task') : [];
    return order.length > 1 ? order : null;
  }

  // Holding Control/Command or Shift (as when selecting tasks) must not tick a task checkbox.
  doc.addEventListener('click', event => {
    if (!(event.ctrlKey || event.metaKey || event.shiftKey)) return;
    if (!(event.target instanceof Element) || !event.target.closest('.task-check')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  doc.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey || event.shiftKey) || event.key !== ' ') return;
    if (!(event.target instanceof Element) || !event.target.closest('.task-check')) return;
    event.preventDefault();
  }, true);

  doc.addEventListener('click', event => {
    const multi = event.ctrlKey || event.metaKey || event.shiftKey;
    if (!selection.ids.size && !multi) return;
    if (!multi || event.altKey) {
      if (!event.altKey) clearSelection();
      return;
    }
    if (!(event.target instanceof Element)) return;
    const pick = event.shiftKey ? selectRange : toggleSelection;
    const board = event.target.closest('#board');
    if (!board || isDragging()) return;
    const card = /** @type {HTMLElement | null} */ (event.target.closest('[data-task]'));
    const head = !card ? /** @type {HTMLElement | null} */ (event.target.closest('.list-head')) : null;
    if (card && card.dataset.task && !event.target.closest('a, label, input, textarea, [data-action="task.menu"]')
        && !card.querySelector('.task-inline-input')) {
      pick('task', card.dataset.task);
    } else if (head && !event.target.closest('[data-action], input')) {
      const listId = /** @type {HTMLElement | null} */ (head.closest('.list'))?.dataset.list;
      if (!listId) return;
      pick('list', listId);
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });

  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !selection.ids.size || isEscapeBlocked()) return;
    if (clearSelection()) announce('Selection cleared.');
  });

  return {
    paintSelection,
    toggleSelection,
    selectRange,
    clearSelection,
    selectedTaskIdsInOrder,
    selectedInOrder,
    selectionBatch,
    taskMenuBatch,
    getPendingTaskBatch: () => pendingTaskBatch,
    takePendingTaskBatch() {
      const batch = pendingTaskBatch;
      pendingTaskBatch = null;
      return batch;
    },
    clearPendingTaskBatch() { pendingTaskBatch = null; },
    getPendingListBatch: () => pendingListBatch,
    takePendingListBatch() {
      const batch = pendingListBatch;
      pendingListBatch = null;
      return batch;
    },
    clearPendingListBatch() { pendingListBatch = null; },
  };
}
