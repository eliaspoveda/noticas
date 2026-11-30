// Compares the board before and after a sync brings another device's changes, so the board can show
// what arrived instead of redrawing everything at once. It reads only workspace data, never the page.

const taskSignature = task => JSON.stringify([task.title, task.details, Boolean(task.done), task.reminder ?? null]);
const listSignature = list => JSON.stringify([list.name, list.sortOrder ?? null, list.tasks.map(task => [task.id, taskSignature(task), task.parentId ?? null])]);
const categorySignature = category => JSON.stringify([category.name, category.lists.map(list => [list.id, listSignature(list)])]);

function index(workspace) {
  const tasks = new Map();
  const lists = new Map();
  const categories = new Map();
  for (const category of workspace?.categories ?? []) {
    categories.set(category.id, category);
    for (const list of category.lists) {
      lists.set(list.id, { list, categoryId: category.id });
      for (const task of list.tasks) tasks.set(task.id, { task, listId: list.id });
    }
  }
  return { tasks, lists, categories };
}

/**
 * @typedef {{
 *   addedTasks: Set<string>, editedTasks: Set<string>, removedTasks: Set<string>,
 *   addedLists: Set<string>, renamedLists: Set<string>, removedLists: Set<string>,
 *   changedLists: Set<string>, changedCategories: Set<string>, count: number,
 * }} WorkspaceChanges
 */

/**
 * Tasks, lists and categories whose content differs between two workspaces.
 * A task that only changed position is left out: the board slides it to its new place instead.
 * @returns {WorkspaceChanges}
 */
export function workspaceChanges(before, after) {
  const old = index(before);
  const next = index(after);
  const addedTasks = new Set();
  const editedTasks = new Set();
  const removedTasks = new Set();
  const addedLists = new Set();
  const renamedLists = new Set();
  const removedLists = new Set();
  const changedLists = new Set();
  const changedCategories = new Set();

  for (const [id, { task, listId }] of next.tasks) {
    const previous = old.tasks.get(id);
    if (!previous) addedTasks.add(id);
    else if (previous.listId !== listId || taskSignature(previous.task) !== taskSignature(task)) editedTasks.add(id);
  }
  for (const id of old.tasks.keys()) if (!next.tasks.has(id)) removedTasks.add(id);

  for (const [id, { list }] of next.lists) {
    const previous = old.lists.get(id)?.list;
    if (!previous) addedLists.add(id);
    else {
      if (previous.name !== list.name) renamedLists.add(id);
      if (listSignature(previous) !== listSignature(list)) changedLists.add(id);
    }
  }
  for (const id of old.lists.keys()) if (!next.lists.has(id)) removedLists.add(id);

  for (const [id, category] of next.categories) {
    const previous = old.categories.get(id);
    if (!previous || categorySignature(previous) !== categorySignature(category)) changedCategories.add(id);
  }

  const count = addedTasks.size + editedTasks.size + removedTasks.size + addedLists.size + renamedLists.size + removedLists.size;
  return { addedTasks, editedTasks, removedTasks, addedLists, renamedLists, removedLists, changedLists, changedCategories, count };
}
