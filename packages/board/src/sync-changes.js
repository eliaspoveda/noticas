// Compares the board before and after a sync brings another device's changes, so the board can show
// what arrived instead of redrawing everything at once. It reads only workspace data, never the page.

import { isArchivedCategory, isArchivedList, shownLists } from './core.js';

const taskSignature = task => JSON.stringify([task.title, task.details, Boolean(task.done), task.reminder ?? null]);

function valuesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!valuesEqual(a[i], b[i])) return false;
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !valuesEqual(a[key], b[key])) return false;
  }
  return true;
}

function categoryChromeEqual(a, b) {
  return a.id === b.id && a.name === b.name && a.icon === b.icon
    && isArchivedCategory(a) === isArchivedCategory(b)
    && Boolean(a.shared) === Boolean(b.shared);
}

function listMetaEqual(a, b) {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (key === 'tasks') continue;
    if (!Object.prototype.hasOwnProperty.call(b, key) || !valuesEqual(a[key], b[key])) return false;
  }
  return true;
}

const hasAnyTask = workspace => Boolean(
  workspace?.categories?.some(category => category.lists.some(list => list.tasks.length > 0)),
);

/**
 * Structurally compares two workspaces to determine what the open board must redraw,
 * avoiding full HTML serialization just to detect equality.
 * @param {any} before
 * @param {any} after
 * @param {string | null} [openArchivedListId]
 * @returns {{ kind: 'none' } | { kind: 'lists', listIds: string[] } | { kind: 'full' }}
 */
/** @param {any} before @param {any} after @param {string | null} [openArchivedListId] */
export function boardDiff(before, after, openArchivedListId = null) {
  if (before === after) return { kind: 'none' };
  if (!before?.categories?.length || !after?.categories?.length) return { kind: 'full' };
  if (before.selectedId !== after.selectedId) return { kind: 'full' };
  if (hasAnyTask(before) !== hasAnyTask(after)) return { kind: 'full' };
  if (before.categories.length !== after.categories.length) return { kind: 'full' };
  for (let i = 0; i < before.categories.length; i++) {
    if (!categoryChromeEqual(before.categories[i], after.categories[i])) return { kind: 'full' };
  }
  const prevCat = before.categories.find(category => category.id === before.selectedId);
  const nextCat = after.categories.find(category => category.id === after.selectedId);
  if (!prevCat || !nextCat) return { kind: 'full' };
  const prevLists = shownLists(prevCat, openArchivedListId);
  const nextLists = shownLists(nextCat, openArchivedListId);
  if (prevLists.length !== nextLists.length) return { kind: 'full' };
  /** @type {string[]} */
  const changedListIds = [];
  for (let i = 0; i < prevLists.length; i++) {
    const a = prevLists[i];
    const b = nextLists[i];
    if (a.id !== b.id || isArchivedList(a) !== isArchivedList(b) || !listMetaEqual(a, b)) {
      return { kind: 'full' };
    }
    if (a !== b && !valuesEqual(a.tasks, b.tasks)) changedListIds.push(b.id);
  }
  if (!changedListIds.length) return { kind: 'none' };
  return { kind: 'lists', listIds: changedListIds };
}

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
