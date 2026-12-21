// Compares the board before and after a sync brings another device's changes, so the board can show
// what arrived instead of redrawing everything at once. It reads only workspace data, never the page.

const taskSignature = task => JSON.stringify([task.title, task.details, Boolean(task.done), task.reminder ?? null]);

function index(workspace) {
  const tasks = new Map();
  const lists = new Map();
  for (const category of workspace?.categories ?? []) {
    for (const list of category.lists) {
      lists.set(list.id, { list, categoryId: category.id });
      for (const task of list.tasks) tasks.set(task.id, { task, listId: list.id });
    }
  }
  return { tasks, lists };
}

/**
 * @typedef {{
 *   addedTasks: Set<string>, editedTasks: Set<string>, removedTasks: Set<string>,
 *   addedLists: Set<string>, renamedLists: Set<string>, removedLists: Set<string>,
 *   count: number,
 * }} WorkspaceChanges
 */

/**
 * Tasks and lists whose content differs between two workspaces.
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

  for (const [id, { task, listId }] of next.tasks) {
    const previous = old.tasks.get(id);
    if (!previous) {
      // A shared list that was unavailable (e.g. still loading) had no tasks to compare against.
      if (!old.lists.get(listId)?.list.unavailable) addedTasks.add(id);
    } else if (previous.listId !== listId || taskSignature(previous.task) !== taskSignature(task)) {
      editedTasks.add(id);
    }
  }
  for (const [id, { listId }] of old.tasks) {
    if (!next.tasks.has(id) && !next.lists.get(listId)?.list.unavailable) removedTasks.add(id);
  }

  for (const [id, { list }] of next.lists) {
    const previous = old.lists.get(id)?.list;
    if (!previous) addedLists.add(id);
    else if (!previous.unavailable && !list.unavailable && previous.name !== list.name) renamedLists.add(id);
  }
  for (const id of old.lists.keys()) if (!next.lists.has(id)) removedLists.add(id);


  const count = addedTasks.size + editedTasks.size + removedTasks.size + addedLists.size + renamedLists.size + removedLists.size;
  return { addedTasks, editedTasks, removedTasks, addedLists, renamedLists, removedLists, count };
}
