// The shared lists in a backup. A backup holds the person's own workspace, as it always has, and beside it the
// shared lists their device could read when it was made: each list's name, kind, the category it was in and its
// items as the board showed them, the person's own reminders included. Restoring never changes a shared list for
// anyone: each comes back as a list of the person's own, named "… (from backup)", with new IDs, unless the shared
// list is on the board holding the same items, when there is nothing to bring back.
//
// They sit under the backup's `shared` key, which an older Noticas ignores, so its restores go on working.
import {
  assertWorkspaceLimits, CATEGORY_NAME_LIMIT, isNotesList, isSharedCategory, isSharedList, LIST_NAME_LIMIT, stampVersion, uid, validateList, validateState,
} from './model.js';

export const FROM_BACKUP = ' (from backup)';
const MAX_SHARED_IN_BACKUP = 1000;
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const withoutStamps = tasks => tasks.map(({ at: _, ...item }) => item);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The shared lists of a board, as a backup holds them. A list that hasn't loaded has nothing to keep. */
export function sharedListsForBackup(board) {
  const lists = [];
  for (const category of board.categories) {
    for (const list of category.lists) {
      if (!isSharedList(list) || list.unavailable) continue;
      lists.push({
        sharedId: list.sharedId, name: list.name, ...(isNotesList(list) ? { kind: 'notes' } : {}), category: category.name,
        tasks: withoutStamps(list.tasks),
      });
    }
  }
  return lists;
}

/**
 * A backup's `shared` value as this Noticas can use it: the lists that pass the rules every list follows. Anything
 * else is left out, so a damaged entry never stops the person's own lists from coming back.
 */
export function readSharedBackupLists(value) {
  if (!Array.isArray(value)) return [];
  const lists = [];
  for (const entry of value.slice(0, MAX_SHARED_IN_BACKUP)) {
    if (!isObject(entry) || typeof entry.name !== 'string' || !Array.isArray(entry.tasks)) continue;
    const list = { id: uid(), name: entry.name.trim() ? entry.name : 'List', ...(entry.kind === 'notes' ? { kind: 'notes' } : {}), tasks: entry.tasks };
    if (!validateList({ ...list, name: list.name.slice(0, LIST_NAME_LIMIT) })) continue;
    lists.push({
      ...(typeof entry.sharedId === 'string' ? { sharedId: entry.sharedId } : {}), name: list.name, ...(list.kind ? { kind: list.kind } : {}),
      category: typeof entry.category === 'string' ? entry.category : '', tasks: withoutStamps(list.tasks),
    });
  }
  return lists;
}

// A name with " (from backup)" after it that still fits a list's name, cut at a whole character.
function fromBackupName(name) {
  let base = name.trim();
  while (base.length + FROM_BACKUP.length > LIST_NAME_LIMIT) base = Array.from(base).slice(0, -1).join('').trimEnd();
  return `${base || 'List'}${FROM_BACKUP}`;
}

// The list as one of the person's own, with new IDs throughout.
function ownCopy(entry) {
  const ids = new Map(entry.tasks.map(item => [item.id, uid()]));
  return {
    id: uid(), name: fromBackupName(entry.name), ...(entry.kind ? { kind: entry.kind } : {}),
    tasks: entry.tasks.map(item => {
      const copy = { ...item, id: ids.get(item.id) };
      if (item.parentId !== undefined) {
        if (ids.has(item.parentId)) copy.parentId = ids.get(item.parentId);
        else delete copy.parentId;
      }
      if (item.reminder?.next !== undefined) copy.reminder = { ...item.reminder, next: ids.get(item.reminder.next) ?? item.reminder.next };
      return copy;
    }),
  };
}

const fits = workspace => {
  if (!validateState(workspace)) return false;
  try { assertWorkspaceLimits(workspace); return true; } catch { return false; }
};

/**
 * The restored workspace with the backup's shared lists added as lists of the person's own: each in the person's
 * category of the same name, else a new category of that name, else the first category with room. `board` is the
 * board as it stands, whose shared lists say what needs no copy. A list that doesn't fit is left out and counted.
 * @returns {{ workspace: any, added: number, skipped: number }}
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
    const name = entry.category.trim().slice(0, CATEGORY_NAME_LIMIT).trim();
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
