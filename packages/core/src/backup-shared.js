// The shared lists in a backup. A backup holds the person's own workspace, as it always has, and beside it the
// shared lists their device could read when it was made: each list's name, the category it was in and its
// items as the board showed them, the person's own reminders included. Restoring never changes a shared list for
// anyone: each comes back as a list of the person's own, named "… (from backup)", with new IDs, unless the shared
// list is on the board holding the same items, when there is nothing to bring back.
//
// They sit under the backup's `shared` key, which an older Noticas ignores, so its restores go on working.
import {
  assertWorkspaceLimits, CATEGORY_NAME_LIMIT, convertNotesLists, isSharedCategory, isSharedList, LIST_NAME_LIMIT, stampVersion, uid, validateList, validateState,
} from './model.js';

/** @typedef {{ sharedId?: string, name: string, category: string, tasks: import('./model.js').Item[] }} SharedBackupList A shared list as a backup holds it. */

export const FROM_BACKUP = ' (from backup)';
const MAX_SHARED_IN_BACKUP = 1000;
/** @param {unknown} value */
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
/** @param {import('./model.js').Item[]} tasks */
const withoutStamps = tasks => tasks.map(({ at: _, ...item }) => item);
/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The shared lists of a board, as a backup holds them. A list that hasn't loaded has nothing to keep.
 * @param {import('./model.js').Workspace} board
 * @returns {SharedBackupList[]}
 */
export function sharedListsForBackup(board) {
  const lists = [];
  for (const category of board.categories) {
    for (const list of category.lists) {
      if (!isSharedList(list) || list.unavailable) continue;
      lists.push({
        sharedId: list.sharedId, name: list.name, category: category.name,
        tasks: withoutStamps(list.tasks),
      });
    }
  }
  return lists;
}

/** Truncates `value` to at most `limit` UTF-16 code units without splitting a surrogate pair. @param {string} value @param {number} limit */
function truncateUtf16(value, limit) {
  if (value.length <= limit) return value;
  let end = limit;
  if (end > 0 && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/**
 * A backup's `shared` value as this Noticas can use it: the lists that pass the rules every list follows. Anything
 * else is left out, so a damaged entry never stops the person's own lists from coming back.
 * @param {unknown} value
 * @returns {SharedBackupList[]}
 */
export function readSharedBackupLists(value) {
  if (!Array.isArray(value)) return [];
  const lists = [];
  for (const entry of value.slice(0, MAX_SHARED_IN_BACKUP)) {
    if (!isObject(entry) || typeof entry.name !== 'string' || !Array.isArray(entry.tasks)) continue;
    const list = { id: uid(), name: entry.name.trim() ? entry.name : 'List', kind: entry.kind, tasks: structuredClone(entry.tasks) };
    // TEMPORARY: a backup made when lists were for tasks or for notes (convertNotesLists).
    convertNotesLists([list]);
    delete list.kind;
    if (!validateList({ ...list, name: truncateUtf16(list.name, LIST_NAME_LIMIT) })) continue;
    lists.push({
      ...(typeof entry.sharedId === 'string' ? { sharedId: entry.sharedId } : {}), name: list.name,
      category: typeof entry.category === 'string' ? entry.category : '', tasks: withoutStamps(list.tasks),
    });
  }
  return lists;
}

// A name with " (from backup)" after it that still fits a list's name, cut at a whole character.
/** @param {string} name */
function fromBackupName(name) {
  let base = name.trim();
  while (base.length + FROM_BACKUP.length > LIST_NAME_LIMIT) base = Array.from(base).slice(0, -1).join('').trimEnd();
  return `${base || 'List'}${FROM_BACKUP}`;
}

// The list as one of the person's own, with new IDs throughout.
/** @param {SharedBackupList} entry @returns {import('./model.js').List} */
function ownCopy(entry) {
  /** @type {Map<string, string>} */
  const ids = new Map(entry.tasks.map(item => [item.id, uid()]));
  return {
    id: uid(), name: fromBackupName(entry.name),
    tasks: entry.tasks.map(item => {
      const copy = { ...item, id: /** @type {string} */ (ids.get(item.id)) };
      if (item.parentId !== undefined) {
        if (ids.has(item.parentId)) copy.parentId = ids.get(item.parentId);
        else delete copy.parentId;
      }
      if (item.reminder?.next !== undefined) copy.reminder = { ...item.reminder, next: ids.get(item.reminder.next) ?? item.reminder.next };
      return copy;
    }),
  };
}

/** @param {import('./model.js').Workspace} workspace */
const fits = workspace => {
  if (!validateState(workspace)) return false;
  try { assertWorkspaceLimits(workspace); return true; } catch { return false; }
};

/**
 * The restored workspace with the backup's shared lists added as lists of the person's own: each in the person's
 * category of the same name, else a new category of that name, else the first category with room. `board` is the
 * board as it stands, whose shared lists say what needs no copy. A list that doesn't fit is left out and counted.
 * @param {import('./model.js').Workspace} workspace
 * @param {SharedBackupList[]} shared
 * @param {import('./model.js').Workspace | null | undefined} board
 * @returns {{ workspace: import('./model.js').Workspace, added: number, skipped: number }}
 */
export function withBackupSharedLists(workspace, shared, board) {
  const live = new Map();
  for (const category of board?.categories ?? []) {
    for (const list of category.lists) if (isSharedList(list) && !list.unavailable) live.set(list.sharedId, withoutStamps(list.tasks));
  }
  let next = workspace;
  let added = 0;
  let skipped = 0;
  for (const entry of shared) {
    if (entry.sharedId && live.has(entry.sharedId) && same(live.get(entry.sharedId), entry.tasks)) continue;
    const list = ownCopy(entry);
    const own = next.categories.filter(category => !isSharedCategory(category));
    const name = truncateUtf16(entry.category.trim(), CATEGORY_NAME_LIMIT).trim();
    /** @type {((categories: import('./model.js').Category[]) => import('./model.js').Category[])[]} */
    const tries = [];
    const named = own.find(category => category.name === name);
    if (named) tries.push(categories => categories.map(category => category.id === named.id ? { ...category, lists: [...category.lists, list] } : category));
    else if (name) tries.push(categories => [...categories, { id: uid(), name, lists: [list] }]);
    for (const category of own) {
      if (category !== named) tries.push(categories => categories.map(each => each.id === category.id ? { ...each, lists: [...each.lists, list] } : each));
    }
    const placed = tries.map(place => ({ ...next, categories: place(next.categories) })).find(fits);
    if (placed) {
      next = placed;
      added += 1;
    } else {
      skipped += 1;
    }
  }
  return { workspace: stampVersion({ ...next }), added, skipped };
}
