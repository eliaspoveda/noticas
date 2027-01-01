import { isNote, taskChildren } from './core.js';

const MAX_HISTORY = 50;

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').WorkspaceAction} WorkspaceAction
 * @typedef {WorkspaceAction | WorkspaceAction[]} UndoActions
 * @typedef {{ label: string, undo: UndoActions, redo: UndoActions }} UndoStep
 * @typedef {{
 *   token: symbol,
 *   label: string,
 *   undo: UndoActions,
 *   redo: UndoActions,
 *   steps: UndoStep[],
 * }} UndoHistoryEntry
 */

/**
 * Finds a category, list, and task in a workspace snapshot.
 * @param {Workspace} state
 * @param {{ categoryId?: string | null, listId?: string, taskId?: string }} target
 */
function locate(state, { categoryId, listId, taskId }) {
  const catIndex = categoryId
    ? state.categories.findIndex(c => c.id === categoryId)
    : state.categories.findIndex(c => c.id === state.selectedId);
  const category = catIndex >= 0 ? state.categories[catIndex] : null;
  if (!listId) return { category, catIndex, list: null, listIndex: -1, task: null, taskIndex: -1 };
  let foundCategory = category;
  let foundCatIndex = catIndex;
  let listIndex = foundCategory ? foundCategory.lists.findIndex(l => l.id === listId) : -1;
  if (listIndex < 0) {
    for (let i = 0; i < state.categories.length; i++) {
      const idx = state.categories[i].lists.findIndex(l => l.id === listId);
      if (idx >= 0) {
        foundCategory = state.categories[i];
        foundCatIndex = i;
        listIndex = idx;
        break;
      }
    }
  }
  const list = listIndex >= 0 && foundCategory ? foundCategory.lists[listIndex] : null;
  if (!taskId || !list) return { category: foundCategory, catIndex: foundCatIndex, list, listIndex, task: null, taskIndex: -1 };
  const taskIndex = list.tasks.findIndex(t => t.id === taskId);
  return { category: foundCategory, catIndex: foundCatIndex, list, listIndex, task: taskIndex >= 0 ? list.tasks[taskIndex] : null, taskIndex };
}

/**
 * Builds an undo/redo history step for a completed workspace transition, or null if the action should not be
 * recorded (such as preference changes, sync merges, or non-reversible actions).
 * @param {Workspace} before
 * @param {WorkspaceAction} action
 * @param {Workspace} after
 * @returns {UndoStep | null}
 */
function buildHistoryEntry(before, action, after) {
  if (!action || !before || !after || before === after) return null;
  const catId = action.categoryId ?? before.selectedId;
  switch (action.type) {
    case 'task.add': {
      const afterLoc = locate(after, { categoryId: catId, listId: action.listId, taskId: action.id });
      if (!afterLoc.category || !afterLoc.list || !afterLoc.task) return null;
      return {
        label: isNote(afterLoc.task) ? 'Add note' : 'Add task',
        undo: { type: 'task.delete', categoryId: afterLoc.category.id, listId: afterLoc.list.id, taskId: afterLoc.task.id },
        redo: { type: 'undo', deletedId: afterLoc.task.id },
      };
    }
    case 'task.subtask.add': {
      const afterLoc = locate(after, { categoryId: catId, listId: action.listId, taskId: action.id });
      if (!afterLoc.category || !afterLoc.list || !afterLoc.task) return null;
      return {
        label: 'Add subtask',
        undo: { type: 'task.delete', categoryId: afterLoc.category.id, listId: afterLoc.list.id, taskId: afterLoc.task.id },
        redo: { type: 'undo', deletedId: afterLoc.task.id },
      };
    }
    case 'task.edit': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || !next.category || !next.list) return null;
      const nextList = next.list;
      const textChanged = prev.task.title !== next.task.title || prev.task.details !== next.task.details;
      const addedSubtaskIds = (action.subtasks ?? []).flatMap(sub =>
        (sub?.id && nextList.tasks.some(t => t.id === sub.id) ? [sub.id] : []));
      if (!textChanged && !addedSubtaskIds.length) return null;
      /** @type {WorkspaceAction[]} */
      const undoActions = [];
      /** @type {WorkspaceAction[]} */
      const redoActions = [];
      for (const subId of [...addedSubtaskIds].reverse()) {
        undoActions.push({ type: 'task.delete', categoryId: next.category.id, listId: nextList.id, taskId: subId });
      }
      if (textChanged) {
        undoActions.push({ type: 'task.edit', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id, title: prev.task.title, details: prev.task.details });
        redoActions.push({ type: 'task.edit', categoryId: next.category.id, listId: nextList.id, taskId: next.task.id, title: next.task.title, details: next.task.details });
      }
      for (const subId of addedSubtaskIds) {
        redoActions.push({ type: 'undo', deletedId: subId });
      }
      const label = textChanged
        ? (isNote(next.task) ? 'Edit note' : 'Edit task')
        : (addedSubtaskIds.length > 1 ? 'Add subtasks' : 'Add subtask');
      return {
        label,
        undo: undoActions.length === 1 ? undoActions[0] : undoActions,
        redo: redoActions.length === 1 ? redoActions[0] : redoActions,
      };
    }
    case 'task.images': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || !next.category || !next.list) return null;
      const prevImgs = prev.task.images ?? [];
      const nextImgs = next.task.images ?? [];
      if (JSON.stringify(prevImgs) === JSON.stringify(nextImgs)) return null;
      return {
        label: nextImgs.length < prevImgs.length ? 'Remove image' : 'Add image',
        undo: { type: 'task.images', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id, images: structuredClone(prevImgs) },
        redo: { type: 'task.images', categoryId: next.category.id, listId: next.list.id, taskId: next.task.id, images: structuredClone(nextImgs) },
      };
    }
    case 'task.toggle': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || prev.task.done === next.task.done) return null;
      /** @type {WorkspaceAction} */
      const toggle = { type: 'task.toggle', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id };
      /** @type {WorkspaceAction} */
      const undo = next.task.done
        ? {
          ...toggle,
          reopenSubtaskIds: taskChildren(prev.list.tasks, prev.task.id)
            .filter(child => !child.done)
            .map(child => child.id),
        }
        : toggle;
      return { label: next.task.done ? 'Complete task' : 'Reopen task', undo, redo: toggle };
    }
    case 'task.delete': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !prev.category || !prev.list) return null;
      const deletedTaskId = prev.task.id;
      if (!after.trash?.some(entry => entry.entity?.id === deletedTaskId)) return null;
      return {
        label: isNote(prev.task) ? 'Delete note' : 'Delete task',
        undo: { type: 'undo', deletedId: prev.task.id },
        redo: { type: 'task.delete', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id },
      };
    }
    case 'task.move': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: action.toCategoryId ?? prev.category?.id, listId: action.toListId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || !next.category || !next.list) return null;
      return {
        label: isNote(next.task) ? 'Move note' : 'Move task',
        undo: {
          type: 'task.move', categoryId: next.category.id, listId: next.list.id, taskId: next.task.id,
          toCategoryId: prev.category.id, toListId: prev.list.id, index: prev.taskIndex,
          ...(typeof prev.task.done === 'boolean' && { done: prev.task.done }),
          parentId: prev.task.parentId ?? undefined, withSubtasks: true,
        },
        redo: {
          type: 'task.move', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id,
          toCategoryId: next.category.id, toListId: next.list.id, index: next.taskIndex,
          ...(typeof next.task.done === 'boolean' && { done: next.task.done }),
          parentId: next.task.parentId ?? undefined, withSubtasks: true,
        },
      };
    }
    case 'task.kind': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || !next.category || !next.list) return null;
      const prevKind = isNote(prev.task) ? 'note' : 'task';
      const nextKind = isNote(next.task) ? 'note' : 'task';
      if (prevKind === nextKind) return null;
      const children = prevKind === 'task' ? taskChildren(prev.list.tasks, prev.task.id) : [];
      const textChanged = prev.task.title !== next.task.title || prev.task.details !== next.task.details;
      const needsFullRestore = prevKind === 'task' && (Boolean(prev.task.done) || Boolean(prev.task.parentId) || children.length > 0 || textChanged);
      return {
        label: nextKind === 'note' ? 'Convert to note' : 'Convert to task',
        undo: needsFullRestore
          ? { type: 'task.restore', categoryId: prev.category.id, listId: prev.list.id, index: prev.taskIndex, items: structuredClone([prev.task, ...children]) }
          : { type: 'task.kind', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id, kind: prevKind },
        redo: { type: 'task.kind', categoryId: next.category.id, listId: next.list.id, taskId: next.task.id, kind: nextKind },
      };
    }
    case 'task.reminder':
    case 'task.reminder-done': {
      const prev = locate(before, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      const next = locate(after, { categoryId: catId, listId: action.listId, taskId: action.taskId });
      if (!prev.task || !next.task || !prev.category || !prev.list || !next.category || !next.list) return null;
      return {
        label: next.task.reminder ? 'Set reminder' : 'Remove reminder',
        undo: { type: 'task.reminder', categoryId: prev.category.id, listId: prev.list.id, taskId: prev.task.id, reminder: prev.task.reminder ? structuredClone(prev.task.reminder) : null },
        redo: { type: 'task.reminder', categoryId: next.category.id, listId: next.list.id, taskId: next.task.id, reminder: next.task.reminder ? structuredClone(next.task.reminder) : null },
      };
    }
    case 'list.add': {
      const afterLoc = locate(after, { categoryId: catId, listId: action.id });
      if (!afterLoc.category || !afterLoc.list) return null;
      return {
        label: 'Add list',
        undo: { type: 'list.delete', categoryId: afterLoc.category.id, listId: afterLoc.list.id },
        redo: { type: 'undo', deletedId: afterLoc.list.id },
      };
    }
    case 'list.rename': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      const next = locate(after, { categoryId: catId, listId: action.listId });
      if (!prev.list || !next.list || !prev.category || !next.category || prev.list.name === next.list.name) return null;
      return {
        label: 'Rename list',
        undo: { type: 'list.rename', categoryId: prev.category.id, listId: prev.list.id, name: prev.list.name },
        redo: { type: 'list.rename', categoryId: next.category.id, listId: next.list.id, name: next.list.name },
      };
    }
    case 'list.sort': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      const next = locate(after, { categoryId: catId, listId: action.listId });
      if (!prev.list || !next.list || !prev.category || !next.category) return null;
      const prevSort = prev.list.sortOrder ?? 'manual';
      const nextSort = next.list.sortOrder ?? 'manual';
      if (prevSort === nextSort) return null;
      return {
        label: 'Sort list',
        undo: { type: 'list.sort', categoryId: prev.category.id, listId: prev.list.id, sortOrder: prevSort },
        redo: { type: 'list.sort', categoryId: next.category.id, listId: next.list.id, sortOrder: nextSort },
      };
    }
    case 'list.delete': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      if (!prev.list || !prev.category) return null;
      const deletedListId = prev.list.id;
      if (!after.trash?.some(entry => entry.entity?.id === deletedListId)) return null;
      /** @type {WorkspaceAction} */
      const restore = { type: 'undo', deletedId: deletedListId };
      /** @type {UndoActions} */
      const undo = prev.list.archivedAt
        ? [restore, { type: 'list.archive', categoryId: prev.category.id, listId: deletedListId }]
        : restore;
      return {
        label: 'Delete list',
        undo,
        redo: { type: 'list.delete', categoryId: prev.category.id, listId: prev.list.id },
      };
    }
    case 'list.archive': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      if (!prev.list || !prev.category) return null;
      return {
        label: 'Archive list',
        undo: { type: 'list.unarchive', categoryId: prev.category.id, listId: prev.list.id },
        redo: { type: 'list.archive', categoryId: prev.category.id, listId: prev.list.id },
      };
    }
    case 'list.unarchive': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      if (!prev.list || !prev.category) return null;
      return {
        label: 'Unarchive list',
        undo: { type: 'list.archive', categoryId: prev.category.id, listId: prev.list.id },
        redo: { type: 'list.unarchive', categoryId: prev.category.id, listId: prev.list.id },
      };
    }
    case 'list.move': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      const next = locate(after, { categoryId: action.toCategoryId ?? prev.category?.id, listId: action.listId });
      if (!prev.list || !next.list || !prev.category || !next.category) return null;
      if (prev.category.id === next.category.id && prev.listIndex === next.listIndex) return null;
      const crossCategory = prev.category.id !== next.category.id;
      /** @type {WorkspaceAction} */
      const moveBack = {
        type: 'list.move',
        categoryId: next.category.id,
        listId: next.list.id,
        toCategoryId: prev.category.id,
        index: prev.listIndex,
        ...(crossCategory && { selectDestination: true }),
      };
      return {
        label: 'Move list',
        undo: prev.list.archivedAt && !next.list.archivedAt
          ? [moveBack, { type: 'list.archive', categoryId: prev.category.id, listId: prev.list.id }]
          : moveBack,
        redo: {
          type: 'list.move',
          categoryId: prev.category.id,
          listId: prev.list.id,
          toCategoryId: next.category.id,
          index: next.listIndex,
          ...(crossCategory && after.selectedId === next.category.id && { selectDestination: true }),
        },
      };
    }
    case 'list.delete-completed': {
      const prev = locate(before, { categoryId: catId, listId: action.listId });
      if (!prev.list || !prev.category) return null;
      const items = prev.list.tasks.flatMap((task, index) => (task.done ? [{ index, task: structuredClone(task) }] : []));
      if (!items.length) return null;
      return {
        label: 'Clear completed',
        undo: { type: 'list.restore-completed', categoryId: prev.category.id, listId: prev.list.id, items },
        redo: { type: 'list.delete-completed', categoryId: prev.category.id, listId: prev.list.id },
      };
    }
    case 'category.rename': {
      const prev = locate(before, { categoryId: catId });
      const next = locate(after, { categoryId: catId });
      if (!prev.category || !next.category) return null;
      if (prev.category.name === next.category.name && prev.category.icon === next.category.icon) return null;
      return {
        label: 'Rename category',
        undo: { type: 'category.rename', categoryId: prev.category.id, name: prev.category.name, icon: prev.category.icon },
        redo: { type: 'category.rename', categoryId: next.category.id, name: next.category.name, icon: next.category.icon },
      };
    }
    case 'category.move': {
      const prev = locate(before, { categoryId: catId });
      const next = locate(after, { categoryId: catId });
      if (!prev.category || !next.category || prev.catIndex === next.catIndex) return null;
      return {
        label: 'Move category',
        undo: { type: 'category.move', categoryId: prev.category.id, index: prev.catIndex },
        redo: { type: 'category.move', categoryId: next.category.id, index: next.catIndex },
      };
    }
    case 'category.add': {
      const afterLoc = locate(after, { categoryId: action.id });
      if (!afterLoc.category) return null;
      return {
        label: 'Add category',
        undo: { type: 'category.delete', categoryId: afterLoc.category.id },
        redo: { type: 'undo', deletedId: afterLoc.category.id },
      };
    }
    case 'category.import': {
      const addedIds = (action.categories ?? [])
        .map(c => c?.id)
        .filter(id => id && after.categories.some(c => c.id === id));
      if (!addedIds.length) return null;
      /** @type {WorkspaceAction[]} */
      const undoActions = [
        ...[...addedIds].reverse().map(id => /** @type {WorkspaceAction} */ ({ type: 'category.delete', categoryId: id })),
        ...(before.selectedId ? [/** @type {WorkspaceAction} */ ({ type: 'category.select', categoryId: before.selectedId })] : []),
      ];
      /** @type {WorkspaceAction[]} */
      const redoActions = addedIds.map(id => ({ type: 'undo', deletedId: id }));
      return {
        label: 'Import',
        undo: undoActions.length === 1 ? undoActions[0] : undoActions,
        redo: redoActions.length === 1 ? redoActions[0] : redoActions,
      };
    }
    case 'category.archive': {
      const prev = locate(before, { categoryId: catId });
      if (!prev.category) return null;
      const categoryId = prev.category.id;
      const archivedListIds = prev.category.lists
        .filter(l => l.archivedAt)
        .map(l => l.id);
      /** @type {WorkspaceAction} */
      const unarchive = { type: 'category.unarchive', categoryId };
      return {
        label: 'Archive category',
        undo: archivedListIds.length
          ? [unarchive, ...archivedListIds.map(listId => /** @type {WorkspaceAction} */ ({ type: 'list.archive', categoryId, listId }))]
          : unarchive,
        redo: { type: 'category.archive', categoryId },
      };
    }
    case 'category.unarchive': {
      const prev = locate(before, { categoryId: catId });
      if (!prev.category) return null;
      return {
        label: 'Unarchive category',
        undo: { type: 'category.archive', categoryId: prev.category.id },
        redo: { type: 'category.unarchive', categoryId: prev.category.id },
      };
    }
    case 'category.delete': {
      const prev = locate(before, { categoryId: catId });
      if (!prev.category) return null;
      const categoryId = prev.category.id;
      if (!after.trash?.some(entry => entry.entity?.id === categoryId)) return null;
      const archivedListIds = prev.category.lists
        .filter(l => l.archivedAt)
        .map(l => l.id);
      /** @type {WorkspaceAction[]} */
      const undoActions = [
        { type: 'undo', deletedId: categoryId },
        ...archivedListIds.map(listId => /** @type {WorkspaceAction} */ ({ type: 'list.archive', categoryId, listId })),
        ...(prev.category.archivedAt ? [/** @type {WorkspaceAction} */ ({ type: 'category.archive', categoryId })] : []),
      ];
      return {
        label: 'Delete category',
        undo: undoActions.length === 1 ? undoActions[0] : undoActions,
        redo: { type: 'category.delete', categoryId },
      };
    }
    default:
      return null;
  }
}

/**
 * Combines one or more step entries into a single atomic history entry.
 * @param {string} label
 * @param {UndoStep[]} steps
 * @param {symbol} token
 * @returns {UndoHistoryEntry}
 */
function composeBatchEntry(label, steps, token) {
  if (steps.length === 1) {
    return { token, label: steps[0].label, undo: steps[0].undo, redo: steps[0].redo, steps: [...steps] };
  }
  return {
    token,
    label: label || steps[0].label,
    undo: [...steps].reverse().flatMap(step => (Array.isArray(step.undo) ? step.undo : [step.undo])),
    redo: steps.flatMap(step => (Array.isArray(step.redo) ? step.redo : [step.redo])),
    steps: [...steps],
  };
}

/**
 * In-session undo/redo history stack for desktop keyboard shortcuts (Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z),
 * supporting atomic multi-item batches and explicit token reconciliation with toast Undo actions.
 * @param {{ limit?: number }} [options]
 */
export function createUndoHistory({ limit = MAX_HISTORY } = {}) {
  /** @type {UndoHistoryEntry[]} */
  const undoStack = [];
  /** @type {UndoHistoryEntry[]} */
  const redoStack = [];
  /** @type {{ label: string, token: symbol, steps: UndoStep[] } | null} */
  let activeBatch = null;
  let suppressDepth = 0;

  /** @param {UndoHistoryEntry} entry */
  function pushEntry(entry) {
    undoStack.push(entry);
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
  }

  /**
   * @template T
   * @param {string} label
   * @param {() => T} fn
   * @returns {T}
   */
  function batch(label, fn) {
    if (activeBatch) return fn();
    const group = { label, token: Symbol('undo-entry'), steps: /** @type {UndoStep[]} */ ([]) };
    activeBatch = group;
    try {
      return fn();
    } finally {
      activeBatch = null;
      if (group.steps.length > 0) pushEntry(composeBatchEntry(label, group.steps, group.token));
    }
  }

  return {
    /**
     * Records a single transition, or appends it to the currently open batch.
     * @param {Workspace} before
     * @param {WorkspaceAction} action
     * @param {Workspace} after
     * @returns {boolean}
     */
    record(before, action, after) {
      if (suppressDepth > 0) return false;
      if (action?.type === 'workspace.delete-completed' && before !== after) {
        undoStack.length = 0;
        redoStack.length = 0;
        activeBatch = null;
        return false;
      }
      const step = buildHistoryEntry(before, action, after);
      if (!step) return false;
      if (activeBatch) {
        activeBatch.steps.push(step);
        return true;
      }
      pushEntry({ ...step, token: Symbol('undo-entry'), steps: [step] });
      return true;
    },

    batch,

    /**
     * Appends recorded steps inside `fn` onto the top `undoStack` entry when its token matches `token`
     * (used when a primary drag drop is followed asynchronously by its travelling batch peers); otherwise
     * records `fn` as a normal batch.
     * @template T
     * @param {symbol | null | undefined} token
     * @param {string} label
     * @param {() => T} fn
     * @returns {T}
     */
    extendLastBatch(token, label, fn) {
      const top = undoStack.at(-1);
      if (activeBatch || !token || !top || top.token !== token) return batch(label, fn);
      const group = { label, token, steps: /** @type {UndoStep[]} */ ([]) };
      activeBatch = group;
      try {
        return fn();
      } finally {
        activeBatch = null;
        if (group.steps.length > 0) {
          undoStack[undoStack.length - 1] = composeBatchEntry(label || top.label, [...top.steps, ...group.steps], token);
          redoStack.length = 0;
        }
      }
    },

    /**
     * Runs `fn` without recording transitions onto `undoStack` (used by toast Undo handlers).
     * @template T
     * @param {() => T} fn
     * @returns {T}
     */
    withoutRecording(fn) {
      suppressDepth += 1;
      try {
        return fn();
      } finally {
        suppressDepth -= 1;
      }
    },

    /**
     * Reconciles `undoHistory` when an action is undone via a toast Undo button or Recently deleted restore.
     * If the matching entry is on top of `undoStack`, moves it to `redoStack`; if deeper, removes it so `Ctrl+Z`
     * never tries to undo an already-undone change.
     * @param {symbol | null | undefined} token
     * @returns {boolean}
     */
    reconcileToastUndo(token) {
      if (!token) return false;
      const index = undoStack.findIndex(entry => entry.token === token);
      if (index < 0) return false;
      if (index === undoStack.length - 1) {
        const entry = undoStack.pop();
        if (entry) redoStack.push(entry);
      } else {
        undoStack.splice(index, 1);
      }
      return true;
    },

    /** @returns {symbol | null} */
    lastToken() {
      return activeBatch ? activeBatch.token : (undoStack.at(-1)?.token ?? null);
    },

    canUndo() { return undoStack.length > 0; },
    canRedo() { return redoStack.length > 0; },
    popUndo() {
      const entry = undoStack.pop();
      if (!entry) return null;
      redoStack.push(entry);
      return entry;
    },
    popRedo() {
      const entry = redoStack.pop();
      if (!entry) return null;
      undoStack.push(entry);
      return entry;
    },
    /**
     * Restores a popped entry back to its source stack when all of its dispatched undo/redo steps were refused.
     * @param {UndoHistoryEntry} entry
     * @param {boolean} redo
     */
    revertPop(entry, redo = false) {
      const from = redo ? undoStack : redoStack;
      const to = redo ? redoStack : undoStack;
      if (from.at(-1) === entry) from.pop();
      to.push(entry);
    },
    /**
     * Drops a popped entry from the destination stack when it was refused or became a no-op,
     * so it doesn't stay wedged at the top of the undo stack or pollute redo.
     * @param {UndoHistoryEntry} entry
     * @param {boolean} redo
     */
    discardPop(entry, redo = false) {
      const from = redo ? undoStack : redoStack;
      if (from.at(-1) === entry) from.pop();
    },
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
      activeBatch = null;
    },
  };
}
