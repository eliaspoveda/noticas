import { isSharedList, itemName, LIST_ITEM_LIMIT, OPEN_ITEM_LIMIT } from './core.js';

// What a person reads when a change would pass one of Noticas's limits: what was full, what wasn't done, and what
// they can do about it. The core's own sentence, which the command line prints, says the limit alone; here the
// action that was refused is known, so the message can name the list and the item.

/**
 * @typedef {import('../../core/src/model.js').Item} Item
 * @typedef {import('../../core/src/model.js').List} List
 * @typedef {import('../../core/src/model.js').Category} Category
 * @typedef {import('../../core/src/model.js').TrashEntry} TrashEntry
 * @typedef {import('../../core/src/model.js').Workspace} Workspace
 * @typedef {import('../../core/src/model.js').WorkspaceAction} WorkspaceAction
 * @typedef {{ code?: string, message: string, listId?: string, listName?: string, sharedList?: boolean, shared?: string, categoryName?: string }} LimitError
 */

const LIMIT = LIST_ITEM_LIMIT.toLocaleString('en');
const TOTAL = OPEN_ITEM_LIMIT.toLocaleString('en');
/** @param {string | undefined} name */
const quote = name => {
  const text = String(name ?? '').trim();
  return `“${text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text}”`;
};
/** @param {Item[]} tasks */
const openCount = tasks => tasks.reduce((n, task) => n + (task.done === true ? 0 : 1), 0);
/** @param {{ categories: Category[] }} state */
const allLists = state => state.categories.flatMap(category => category.lists);

// The item the action was about, by name, and what was to happen to it.
/** @param {WorkspaceAction} action @param {Workspace} state */
function attempt(action, state) {
  const category = state.categories.find(each => each.id === (action.categoryId || state.selectedId));
  const listId = 'listId' in action ? action.listId : undefined;
  const taskId = 'taskId' in action ? action.taskId : undefined;
  const list = listId ? category?.lists.find(each => each.id === listId) : undefined;
  const task = taskId ? list?.tasks.find(each => each.id === taskId) : undefined;
  switch (action.type) {
    case 'task.add': return { outcome: 'added', item: itemName({ title: action.title ?? '', details: action.details ?? '', images: action.images }) };
    case 'task.toggle': return task?.done ? { outcome: 'reopened', item: itemName(task) } : {};
    case 'task.move': return task ? { outcome: 'moved', item: itemName(task) } : {};
    case 'task.kind': return task ? { outcome: action.kind === 'note' ? 'turned into a note' : 'turned into a task', item: itemName(task) } : {};
    case 'list.move': return list && action.toCategoryId ? { outcome: 'moved', item: list.name } : {};
    case 'undo': {
      const entry = action.deletedId === undefined ? state.trash.at(-1) : state.trash.find(each => each.entity.id === action.deletedId);
      if (!entry) return {};
      return { outcome: 'restored', item: entry.kind === 'task' ? itemName(entry.entity) : entry.entity.name };
    }
    default: return {};
  }
}

// What is full, said so it reads before ", so …".
/** @param {LimitError} error @param {{ categories: Category[] }} state */
function subject(error, state) {
  switch (error.code) {
    case 'list': {
      const list = allLists(state).find(each => each.id === error.listId);
      const count = !list ? 0 : error.sharedList ? list.tasks.length : openCount(list.tasks);
      const name = quote(error.listName);
      const full = count >= LIST_ITEM_LIMIT;
      if (error.sharedList) {
        return full ? `${name} has ${LIMIT} tasks and notes, completed tasks included, the most a shared list can have`
          : `${name} can have up to ${LIMIT} tasks and notes, completed tasks included`;
      }
      return full ? `${name} has ${LIMIT} open tasks and notes, the most a list can have` : `${name} can have up to ${LIMIT} open tasks and notes`;
    }
    case 'total': {
      const count = allLists(state).reduce((n, list) => n + (isSharedList(list) ? 0 : openCount(list.tasks)), 0);
      return count >= OPEN_ITEM_LIMIT ? `You have ${TOTAL} open tasks and notes, the most Noticas can hold`
        : `Noticas can hold up to ${TOTAL} open tasks and notes`;
    }
    case 'size': return 'Noticas is full';
    case 'shared-size': {
      const list = allLists(state).find(each => each.sharedId === error.shared);
      return list ? `${quote(list.name)} is full` : 'This shared list is full';
    }
    case 'categories': {
      const archived = state.categories.filter(category => Number.isSafeInteger(category.archivedAt)).length;
      return `You have the most categories Noticas can hold${archived ? `, ${archived} of them archived` : ''}`;
    }
    case 'lists': return error.categoryName ? `${quote(error.categoryName)} has the most lists a category can have` : 'This category has the most lists it can have';
    default: return '';
  }
}

/** @param {LimitError} error */
function remedy(error) {
  switch (error.code) {
    case 'list':
      if (error.sharedList) return 'Delete some of its completed tasks or notes to make room.';
      return 'Complete, move or delete some of its tasks or notes to make room.';
    case 'total': return 'Complete or delete some to make room.';
    case 'size': return 'Delete completed tasks or notes you no longer need to make room.';
    case 'shared-size': return 'Delete some of its tasks or notes, completed tasks included, to make room.';
    case 'categories': return 'Delete a category to make room.';
    case 'lists': return 'Move or delete one of its lists to make room.';
    default: return '';
  }
}

/**
 * The sentence for a WorkspaceLimitError that `action` raised on `state`, the state before it. Errors without a
 * code, as the Google Tasks import's, already say all there is.
 * @param {LimitError} error @param {WorkspaceAction} action @param {Workspace} state
 */
export function limitMessage(error, action, state) {
  const what = subject(error, state);
  if (!what) return error.message;
  const { outcome, item } = attempt(action, state);
  const result = outcome === 'reopened' ? `${quote(item)} stays completed`
    : outcome ? `${quote(item)} wasn’t ${outcome}`
    : error.code === 'size' || error.code === 'shared-size' ? 'this change wasn’t saved' : '';
  return `${what}${result ? `, so ${result}` : ''}. ${remedy(error)}`;
}

/**
 * What a person reads when only some of the tasks they moved together fit in the list they chose.
 * @param {number} moved @param {number} total @param {LimitError | null | undefined} error @param {string} list
 */
export function partialMoveMessage(moved, total, error, list) {
  const why = error?.code === 'list' ? `${quote(list)} has no room for the rest.`
    : error ? `${subject(error, { categories: [] }) || 'Noticas has no room'}, so the rest stayed where they were.`
    : 'The rest stayed where they were.';
  return `${moved} of ${total} tasks moved to ${quote(list)}. ${why} ${error ? remedy(error) : ''}`.trim();
}

/** Whether a list has completed tasks to offer deleting when Noticas is full. @param {List | null | undefined} list */
export const hasCompleted = list => Boolean(list && !isSharedList(list) && list.tasks.some(task => task.done));

/** @param {TrashEntry} entry */
const entryName = entry => entry.kind === 'task' ? itemName(entry.entity) : entry.entity.name;

/**
 * What to say when deletions were dropped from Recently deleted so a change would fit: `deleted` when what this
 * change deleted couldn't be kept there (IDs in `deletedIds`), `older` when earlier deletions gave way.
 * @param {TrashEntry[]} [dropped] @param {string[]} [deletedIds]
 */
export function trashGaveWay(dropped = [], deletedIds = []) {
  const own = dropped.filter(entry => deletedIds.includes(entry.entity.id));
  const older = dropped.length - own.length;
  return {
    deleted: !own.length ? ''
      : own.length === 1 ? `Noticas is full, so ${quote(entryName(own[0]))} was deleted for good instead of kept in Recently deleted.`
      : `Noticas is full, so ${own.length} items were deleted for good instead of kept in Recently deleted.`,
    older: own.length || !older ? ''
      : older === 1 ? 'Noticas is full, so the oldest item in Recently deleted was deleted for good to make room.'
      : `Noticas is full, so the ${older} oldest items in Recently deleted were deleted for good to make room.`,
  };
}
