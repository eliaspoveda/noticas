import { convertNotesLists, emptyState, fillSharedList, isSharedCategory, isSharedList, pointerReminder, stampVersion, uid } from '../model.js';
import { unsharingIn } from '../shared-categories.js';
import { parseBackup } from '../storage.js';

/**
 * @import { Caught, Json } from '../loose-types.js'
 * @import {
 *   Category, DeletedItem, Item, List, ListSharing, PointerReminder, SharedListContent, SharedListPin, TrashEntry, Workspace,
 * } from '../model.js'
 * @import { ArrangedList, Pointer } from './state.js'
 * @import { Reminder } from '../reminders.js'
 */

/**
 * Why sharing could not be done, for the app to put into words: `code` is one of 'offline', 'missing', 'too-large',
 * 'list-limit', 'not-owner', 'no-account', 'already', 'full', 'invite-limit', 'key-changed', 'joined-limit',
 * 'category-full', 'closed', 'not-saved', 'not-ready', 'not-now', 'no-heir', 'heir-changed', 'no-room', 'unsent',
 * 'unsent-stuck' and 'failed'.
 */
export class SharedListError extends Error {
  /** @param {string} code @param {unknown} [cause] */
  constructor(code, cause) {
    super(`Sharing failed: ${code}`);
    this.name = 'SharedListError';
    this.code = code;
    this.cause = cause;
  }
}

/** @type {Record<string, string>} */
export const refusals = {
  NL001: 'list-limit', NL002: 'full', NL003: 'invite-limit', NL004: 'joined-limit', NL005: 'no-room',
  NL009: 'blocked', NL010: 'block-limit', NS001: 'not-now', NS003: 'heir-changed', NS005: 'closed',
  23505: 'already', 42501: 'not-owner',
};

// A refusal from the server has a code; anything else is a request that didn't get through.
/** @param {Caught} error @returns {SharedListError} */
export const sharedListError = error => error instanceof SharedListError ? error
  : new SharedListError(error?.code ? refusals[error.code] ?? 'failed' : 'offline', error);

export const MAX_LISTS_PER_CATEGORY = 30;
// The IDs of the recovery copies kept in the record store begin with this; a shared list's ID never does.
export const COPY = 'recovery.';
// How long a list that is gone waits before it is tried again, when there was no room for its recovery copy.
export const RETRY = 30_000;
// How long a list that is gone is shown as this device has it while the workspace can't say what became of it.
export const SETTLE_WAIT = 2 * 60_000;
// How old the note on a list that was being shared for an invite must be before another start takes it back:
// a younger one may be another of the person's devices still at it.
export const ABANDONED = 5 * 60_000;
// How long after a grant was accepted a device waits before putting its list on the board itself.
export const ADOPT_AFTER = 60_000;
// How often the owner's device checks the grants of a list it owns for people its record has lost.
export const RECORD_AGAIN = 5 * 60_000;
export const OWN_TEXTS = 60;
export const EMAIL_WAIT = 6_000;
export const ASK_AGAIN = 60_000;
export const ROTATE_AGAIN = 10_000;
export const RENEW_AGAIN = 60_000;

/** @param {unknown} a @param {unknown} b */
export const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** @param {string | null | undefined} value */
export const ms = value => value ? new Date(value).getTime() : null;

// Compares two workspaces whatever order their fields were written in.
/** @param {Json} a @param {Json} b @returns {boolean} */
export function sameWorkspace(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((value, index) => sameWorkspace(value, b[index]));
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length && keys.every(key => sameWorkspace(a[key], b[key]));
}

/** @param {Pick<Workspace, 'categories'>} workspace */
export const listsOf = workspace => workspace.categories.flatMap(category => category.lists);
/** @param {Workspace} workspace @param {string} id @param {(list: List) => List} change @returns {Workspace} */
export const changeListById = (workspace, id, change) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => list.id === id) ? category
    : { ...category, lists: category.lists.map(list => list.id === id ? change(list) : list) }),
});
/** @param {Item[]} tasks @returns {Record<string, PointerReminder>} */
export const ownReminders = tasks => Object.fromEntries(tasks.flatMap(item => item.reminder && !item.done ? [[item.id, pointerReminder({ ...item, reminder: item.reminder })]] : []));
/** @param {Pick<Workspace, 'categories'>} workspace @returns {{ category: Category, list: Pointer }[]} */
export const pointersOf = workspace => workspace.categories.flatMap(category => category.lists.filter(isSharedList).map(list => ({ category, list: /** @type {Pointer} */ (list) })));
/** @param {Workspace} workspace @param {string} sharedId @returns {Pointer | null} */
export const pointerOf = (workspace, sharedId) => pointersOf(workspace).find(({ list }) => list.sharedId === sharedId)?.list ?? null;
/** @param {Workspace} workspace @param {string} sharedId @param {(list: Pointer) => List | null} change @returns {Workspace} */
export const changeList = (workspace, sharedId, change) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => list.sharedId === sharedId) ? category
    : { ...category, lists: category.lists.flatMap(list => list.sharedId === sharedId ? change(/** @type {Pointer} */ (list)) ?? [] : [list]) }),
});
// The list in a workspace that stands for a shared list: its pointer, or while the list is being shared, the
// person's own list that carries the note. What is pinned for the shared list is on either.
/** @param {Workspace} workspace @param {string} sharedId @returns {List | null} */
export const holderOf = (workspace, sharedId) => listsOf(workspace).find(list => isSharedList(list) ? list.sharedId === sharedId : list.sharing?.id === sharedId) ?? null;
/** @param {List} holder @returns {SharedListPin} */
export const pinnedOf = holder => /** @type {SharedListPin} */ (isSharedList(holder) ? holder.shared : holder.sharing?.shared);
// What stands for an account's ID in the owner's record while an invited address has no account yet.
/** @param {string} address */
export const inviteId = address => `invite:${address}`;
/**
 * @param {Workspace} workspace
 * @param {string} sharedId
 * @param {(pin: SharedListPin) => SharedListPin} change
 * @returns {Workspace}
 */
export function changePinned(workspace, sharedId, change) {
  const holder = holderOf(workspace, sharedId);
  return !holder ? workspace : changeListById(workspace, holder.id, list => isSharedList(list) || !list.sharing
    ? { ...list, shared: change(pinnedOf(list)) } : { ...list, sharing: { ...list.sharing, shared: change(list.sharing.shared) } });
}
/** @template {{ reminder?: unknown }} T @param {T} item @returns {Omit<T, 'reminder'>} */
export const withoutReminder = ({ reminder, ...item }) => item;

/**
 * A workspace that holds one list, for a recovery copy of a shared list.
 * @param {string} name
 * @param {{ tasks: Item[], kind?: string }} content
 */
export function listAsWorkspace(name, content) {
  const list = { id: uid(), name, tasks: content.tasks.map(({ at, ...item }) => item) };
  // TEMPORARY, with convertNotesLists: contents saved before lists held both still carry the list's kind.
  if (content.kind === 'notes') convertNotesLists([{ ...list, kind: 'notes' }]);
  return stampVersion({ ...emptyState(), categories: [{ id: uid(), name: 'Shared', lists: [list] }] });
}

/**
 * An item of a list copied under other IDs. A subtask whose parent isn't among them stands on its own.
 * @param {import('../model.js').Item} item
 * @param {Map<string, string>} ids
 */
function withIds(item, ids) {
  const copy = { ...structuredClone(item), id: /** @type {string} */ (ids.get(item.id)) };
  const parentId = item.parentId && ids.get(item.parentId);
  if (parentId) copy.parentId = parentId;
  else delete copy.parentId;
  return copy;
}

/**
 * The list a recovery copy of a shared list holds, as a list to add to the board: new IDs throughout, so it can sit
 * beside the list it was copied from and beside an earlier copy of it. `raw` is the copy's backup text.
 * @param {string} raw
 * @returns {List}
 */
export function listFromCopy(raw) {
  const source = parseBackup(raw).categories.flatMap(category => category.lists)[0];
  if (!source) throw new Error('This copy holds no list.');
  const ids = new Map(source.tasks.map(item => [item.id, /** @type {string} */ (uid())]));
  const tasks = source.tasks.map(item => withIds(item, ids));
  return { id: uid(), name: source.name, tasks };
}

// A list without a note that it is being shared or that its shared list is still to be deleted.
/** @param {List} list @returns {List} */
export const withoutNote = list => list.sharing && !isSharedList(list) ? (({ sharing, ...rest }) => rest)(list) : list;
// Whether a deletion in the trash holds a list deleted for everyone whose shared list may still be on the server.
// A category deleted for everyone carries its own note until its shared category is deleted (shared-categories.js).
/** @param {TrashEntry} entry @returns {boolean} */
export const holdsNote = entry => (entry.kind === 'list' ? [entry.entity] : entry.kind === 'category' ? entry.entity.lists : [])
  .some(list => list.sharing && !isSharedList(list)) || (entry.kind === 'category' && Boolean(entry.entity.sharing));
// Every ID a list or a deletion uses.
/** @param {List} list @returns {string[]} */
export const idsOfList = list => [list.id, ...list.tasks.map(item => item.id)];
/** @param {TrashEntry} entry @returns {string[]} */
export const idsOfEntry = entry => entry.kind === 'category' ? [entry.entity.id, ...entry.entity.lists.flatMap(idsOfList)]
  : entry.kind === 'list' ? idsOfList(entry.entity) : [entry.entity.id, ...(entry.children ?? []).map(child => child.id)];

/**
 * A board or workspace as a backup holds it: the person's own lists, without the shared lists or their deletions,
 * and without the notes that say a list is being shared or that its shared list is still to be deleted. Those say
 * what one of the person's devices is doing on the server, and a copy must never do it again.
 * @param {Workspace} workspace
 * @returns {Workspace}
 */
export function ownWorkspace(workspace) {
  const noted = workspace.categories.some(category => isSharedCategory(category) || category.sharing || category.lists.some(list => isSharedList(list) || list.sharing))
    || workspace.trash.some(entry => entry.shared || holdsNote(entry));
  if (!noted) return workspace;
  /** @param {Category} category */
  const own = ({ sharing: _, ...category }) => ({ ...category, lists: category.lists.filter(list => !isSharedList(list)).map(withoutNote) });
  return stampVersion({
    ...workspace,
    // A shared category is everyone's in it, not part of a backup of the person's own.
    categories: workspace.categories.filter(category => !isSharedCategory(category)).map(own),
    trash: workspace.trash.filter(entry => !entry.shared).map(entry => entry.kind === 'list' ? { ...entry, entity: withoutNote(entry.entity) }
      : entry.kind === 'category' ? { ...entry, entity: own(entry.entity) } : entry),
  });
}

/**
 * A backup's workspace restored in place of `current`, a board or a workspace. The backup gives the person's own
 * lists; what stands for a shared list stays where it is: each pointer, in its category or else the first, each
 * list that carries a note about its shared list, the shared lists' deletions, and the lists in the trash whose
 * shared list is still to be deleted. A list of the backup's that has the ID of one that stays, as one made before
 * the list was shared does, comes back beside it as a list of the person's own with new IDs, and a deletion of the
 * backup's that one that stays already holds is left out, so one ID always names one thing.
 * @param {Workspace} backup
 * @param {Workspace} current
 * @returns {Workspace}
 */
export function restoredWorkspace(backup, current) {
  const restored = ownWorkspace(backup);
  // A shared category stays whole, where it is: restoring a backup leaves it as it is. So does a category that was
  // one a moment ago and whose shared category is still to be deleted, which no backup holds as it is now.
  /** @param {Category} category */
  const whole = category => isSharedCategory(category) || unsharingIn({ categories: [category] }).size > 0;
  const sharedCategories = current.categories.flatMap((category, index) => whole(category) ? [{ category, index }] : []);
  const staying = current.categories.filter(category => !whole(category))
    .map(category => ({ category, lists: category.lists.flatMap((list, index) => isSharedList(list) || list.sharing ? [{ list, index }] : []) }))
    .filter(({ lists }) => lists.length);
  const kept = current.trash.filter(entry => entry.shared || holdsNote(entry));
  if (!staying.length && !kept.length && !sharedCategories.length) return restored;
  const taken = new Set([
    ...sharedCategories.flatMap(({ category }) => [
      category.id,
      ...category.lists.flatMap(list => isSharedList(list) ? [list.id] : idsOfList(list)),
    ]),
    ...staying.flatMap(({ lists }) => lists.flatMap(({ list }) => isSharedList(list) ? [list.id] : idsOfList(list))),
    ...kept.filter(entry => !entry.shared).flatMap(idsOfEntry),
  ]);
  // A category or list of the backup's that shares an ID with one that stays gets new ones, and so do its deletions.
  const movedCategories = new Map();
  const moved = new Map();
  /** @param {List} list @returns {List} */
  const fresh = list => {
    if (!idsOfList(list).some(id => taken.has(id))) return list;
    const ids = new Map(list.tasks.map(item => [item.id, uid()]));
    moved.set(list.id, uid());
    return {
      ...list, id: moved.get(list.id), tasks: list.tasks.map(item => {
        const copy = { ...item, id: /** @type {string} */ (ids.get(item.id)) };
        if (item.parentId !== undefined) copy.parentId = ids.get(item.parentId) ?? item.parentId;
        if (item.reminder?.next !== undefined) copy.reminder = { ...item.reminder, next: ids.get(item.reminder.next) ?? item.reminder.next };
        return copy;
      }),
    };
  };
  /** @param {Category} category @returns {Category} */
  const freshCategory = category => {
    const lists = category.lists.map(fresh);
    if (!taken.has(category.id)) return { ...category, lists };
    const id = uid();
    movedCategories.set(category.id, id);
    return { ...category, id, lists };
  };
  const categories = restored.categories.map(freshCategory);
  if (!categories.length && staying.length) categories.push({ id: staying[0]?.category.id ?? uid(), name: staying[0]?.category.name ?? 'Lists', lists: [] });
  for (const { category, lists } of staying) {
    const into = categories.find(each => each.id === category.id) ?? categories[0];
    for (const { list, index } of lists) into.lists.splice(Math.min(index, into.lists.length), 0, list);
  }
  for (const { category, index } of sharedCategories) {
    categories.splice(Math.min(index, categories.length), 0, category);
  }
  const trash = [...restored.trash.filter(entry => !idsOfEntry(entry).some(id => taken.has(id)))
    .map(entry => {
      const listId = entry.kind === 'task' && moved.has(entry.listId) ? moved.get(entry.listId) : entry.listId;
      const categoryId = (entry.kind === 'task' || entry.kind === 'list') && movedCategories.has(entry.categoryId)
        ? movedCategories.get(entry.categoryId) : entry.categoryId;
      return listId !== entry.listId || categoryId !== entry.categoryId ? { ...entry, listId, categoryId } : entry;
    }), ...kept]
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => (a.entry.deleted ?? 0) - (b.entry.deleted ?? 0) || a.order - b.order)
    .map(({ entry }) => entry);
  const selectedId = movedCategories.get(restored.selectedId) ?? restored.selectedId;
  return stampVersion({ ...restored, categories, selectedId, trash });
}

// Every ID a workspace uses, in its categories and in its trash, apart from a shared list's pointer and deletions.
/** @param {Workspace} workspace @param {Pointer} pointer @returns {Set<string>} */
export function idsIn(workspace, pointer) {
  const taken = new Set(workspace.categories.flatMap(category => [category.id, ...category.lists.flatMap(each => [each.id, ...each.tasks.map(item => item.id)])]));
  for (const entry of workspace.trash ?? []) {
    if (entry.shared === pointer.sharedId) continue;
    for (const each of entry.kind === 'category' ? [entry.entity, ...entry.entity.lists ?? []] : [entry.entity]) {
      taken.add(each.id);
      for (const item of 'tasks' in each ? each.tasks : []) taken.add(item.id);
    }
    for (const child of entry.children ?? []) taken.add(child.id);
  }
  taken.delete(pointer.id);
  return taken;
}

/**
 * A shared list as a list of its owner's own, when they delete it for everyone or take it back because nobody else
 * is on it: its items as the board showed them, with the owner's reminders. Items get new IDs only where the
 * workspace already uses theirs; `renamed` says whether they did.
 * @param {Workspace} workspace
 * @param {Pointer} pointer
 * @param {SharedListContent} content
 * @returns {{ list: List, renamed: boolean }}
 */
export function listOfOwn(workspace, pointer, content) {
  const { sharedId, shared, reminders, unavailable, at: stamp, ...list } = fillSharedList(pointer, content);
  const taken = idsIn(workspace, pointer);
  const renamed = list.tasks.some(item => taken.has(item.id));
  const ids = new Map(list.tasks.map(item => [item.id, renamed ? uid() : item.id]));
  list.tasks = list.tasks.map(({ at, ...item }) => withIds(item, ids));
  return { list, renamed };
}

// A workspace whose pointer to a shared list is gone and, when `list` is given, whose trash holds the list instead.
/** @param {Workspace} workspace @param {string} sharedId @param {List | null} list @param {number} at @returns {Workspace} */
export function trashSharedList(workspace, sharedId, list, at) {
  const category = workspace.categories.find(each => each.lists.some(peer => peer.sharedId === sharedId));
  if (!category) return workspace;
  const index = category.lists.findIndex(peer => peer.sharedId === sharedId);
  const next = changeList(workspace, sharedId, () => null);
  const trash = (next.trash ?? []).filter(entry => entry.shared !== sharedId);
  return { ...next, trash: list ? [...trash, { kind: 'list', entity: list, index, categoryId: category.id, deleted: at }] : trash };
}

// The lists in a workspace's trash that were deleted for everyone while their shared list may still be on the
// server, by the shared list's ID: each carries the note a taken-back list does until the shared list is deleted.
/** @param {Workspace} workspace @returns {Map<string, ListSharing>} */
export function deletingIn(workspace) {
  const noted = new Map();
  for (const entry of workspace.trash) {
    for (const list of entry.kind === 'list' ? [entry.entity] : entry.kind === 'category' ? entry.entity.lists : []) {
      if (list.sharing?.hold && !isSharedList(list)) noted.set(list.sharing.id, list.sharing);
    }
  }
  return noted;
}

// A workspace whose trash no longer notes that the shared list `sharedId` is still to be deleted.
/** @param {Workspace} workspace @param {string} sharedId @returns {Workspace} */
export function withoutDeleting(workspace, sharedId) {
  /** @param {List} list */
  const plain = list => list.sharing?.id === sharedId && !isSharedList(list) ? (({ sharing, ...rest }) => rest)(list) : list;
  if (!deletingIn(workspace).has(sharedId)) return workspace;
  return {
    ...workspace,
    trash: workspace.trash.map(entry => entry.kind === 'list' ? { ...entry, entity: plain(entry.entity) }
      : entry.kind === 'category' ? { ...entry, entity: { ...entry.entity, lists: entry.entity.lists.map(plain) } } : entry),
  };
}

// What was deleted inside a shared list, as the workspace's own deletions in the list `at` names, where its IDs allow.
/**
 * @param {Workspace} workspace
 * @param {Pointer} pointer
 * @param {SharedListContent} content
 * @param {{ categoryId: string, listId: string }} at
 * @returns {DeletedItem[]}
 */
export function ownDeletions(workspace, pointer, content, at) {
  const taken = idsIn(workspace, pointer);
  for (const item of content.tasks) taken.add(item.id);
  /** @param {Item} item @returns {Item} */
  const own = ({ at: stamp, ...item }) => item;
  return content.trash.flatMap(({ replaced, ...entry }) => {
    const items = [entry.entity, ...entry.children ?? []];
    if (replaced || entry.deleted === undefined || items.some(item => taken.has(item.id))) return [];
    for (const item of items) taken.add(item.id);
    return [{ ...entry, entity: own(entry.entity), ...(entry.children ? { children: entry.children.map(own) } : {}), ...at }];
  });
}

// Deletions in the order they were made. One saved without its date comes before those with one.
/** @param {{ deleted?: number }} a @param {{ deleted?: number }} b */
export const oldestDeletedFirst = (a, b) => (a.deleted ?? 0) - (b.deleted ?? 0);

/**
 * A workspace in which a shared list is its owner's own again, where its pointer was, with the items it held. The
 * list carries a note that its shared list is still to be deleted, as a list does that was shared for an invite
 * that never went through, so a device that stops before deleting it finishes later. With `deletions`, what was
 * deleted inside the list goes into the workspace's trash, where its IDs allow.
 * @param {Workspace} workspace
 * @param {string} sharedId
 * @param {SharedListContent} content
 * @param {number} at
 * @returns {Workspace}
 */
export function takenBack(workspace, sharedId, content, at, deletions = true) {
  const { category, list: pointer } = pointersOf(workspace).find(({ list }) => list.sharedId === sharedId) ?? {};
  if (!category || !pointer) return workspace;
  const { list, renamed } = listOfOwn(workspace, pointer, content);
  const { owner, signingKey, epoch, handedOver } = pointer.shared;
  const next = changeList(workspace, sharedId, () => ({ ...list, sharing: { id: sharedId, shared: { owner, signingKey, epoch, ...(handedOver ? { handedOver } : {}) }, hold: true, at } }));
  const carried = renamed || !deletions ? [] : ownDeletions(workspace, pointer, content, { categoryId: category.id, listId: list.id });
  const trash = [...(next.trash ?? []).filter(entry => entry.shared !== sharedId), ...carried].sort(oldestDeletedFirst);
  return { ...next, trash };
}

// Every ID a shared list's contents use.
/** @param {SharedListContent} content */
export const idsOf = content => [
  ...content.tasks.map(item => item.id),
  ...content.trash.flatMap(entry => [entry.entity.id, ...(entry.children ?? []).map(child => child.id)]),
];

// A shared list's contents with every ID changed by `rename`, wherever one item names another.
/** @param {SharedListContent} content @param {(id: string) => string} rename @returns {SharedListContent} */
export function renamedContent(content, rename) {
  /** @param {Item} each */
  const item = each => {
    const copy = { ...each, id: rename(each.id) };
    if (each.parentId !== undefined) copy.parentId = rename(each.parentId);
    if (each.reminder?.next !== undefined) copy.reminder = { ...each.reminder, next: rename(each.reminder.next) };
    return copy;
  };
  return {
    ...content,
    tasks: content.tasks.map(item),
    trash: content.trash.map(entry => ({
      ...entry, entity: item(entry.entity),
      ...(entry.children ? { children: entry.children.map(item) } : {}),
      ...(entry.replaced ? { replaced: { ...entry.replaced, id: rename(entry.replaced.id) } } : {}),
    })),
  };
}

// The same holds between two shared lists: a task moved from one to the other while someone else edited it is
// kept in both, since the edit wins over the move's removal. Each list keeps its own copy. On the board an item of
// a list whose ID an earlier list, or a list or category of the person's own, already uses is shown under another
// ID, the same on every device of the person's; `back` takes each such ID back to the list's own when the board
// is saved. A list whose contents use one ID twice can't be shown.
/**
 * @param {Workspace} workspace
 * @param {(pointer: Pointer) => { content?: SharedListContent | null, reason?: string | null }} contentOf
 * @returns {Map<string, ArrangedList>}
 */
export function arrange(workspace, contentOf) {
  const used = new Set(workspace.categories.flatMap(category => [category.id, ...category.lists.map(list => list.id)]));
  const shown = new Map();
  for (const { list } of pointersOf(workspace)) {
    const { content, reason } = contentOf(list);
    if (reason || !content) { shown.set(list.sharedId, { reason: reason ?? 'loading' }); continue; }
    const ids = idsOf(content);
    if (new Set(ids).size !== ids.length) { shown.set(list.sharedId, { reason: 'clash' }); continue; }
    const taken = ids.filter(id => used.has(id));
    if (!taken.length) {
      for (const id of ids) used.add(id);
      shown.set(list.sharedId, { content, shown: content, back: null });
      continue;
    }
    const known = new Set([...used, ...ids]);
    const given = new Map(), back = new Map();
    for (const id of taken) {
      let next;
      for (let count = 1; !next || known.has(next); count++) next = id.length > 70 ? `${id.slice(0, 60)}-${count}` : `${id}-${count}`;
      known.add(next);
      given.set(id, next);
      back.set(next, id);
    }
    const renamed = renamedContent(content, id => given.get(id) ?? id);
    for (const id of idsOf(renamed)) used.add(id);
    const reminders = list.reminders && Object.fromEntries(Object.entries(list.reminders).map(([id, reminder]) => [given.get(id) ?? id, reminder]));
    shown.set(list.sharedId, { content, shown: renamed, back, ...(reminders ? { reminders } : {}) });
  }
  return shown;
}

// Every task of the person's own in a workspace, deleted ones included.
/** @param {Workspace} workspace @param {(item: Item) => unknown} visit */
export function eachPersonalTask(workspace, visit) {
  for (const category of workspace.categories) for (const list of category.lists) list.tasks.forEach(visit);
  for (const entry of workspace.trash) {
    if (entry.shared) continue;
    if (entry.kind === 'task') { visit(entry.entity); (entry.children ?? []).forEach(visit); }
    else if (entry.kind === 'list') entry.entity.tasks.forEach(visit);
    else if (entry.kind === 'category') for (const list of entry.entity.lists) list.tasks.forEach(visit);
  }
}

// A workspace with the IDs of the person's own tasks changed by `rename`, wherever one task names another.
/** @param {Workspace} workspace @param {(id: string) => string} rename @returns {Workspace} */
export function withPersonalIds(workspace, rename) {
  /** @param {Item} item @returns {Item} */
  const task = item => {
    const id = rename(item.id);
    const parentId = item.parentId === undefined ? undefined : rename(item.parentId);
    const next = item.reminder?.next === undefined ? undefined : rename(item.reminder.next);
    if (id === item.id && parentId === item.parentId && next === item.reminder?.next) return item;
    const copy = { ...item, id };
    if (parentId !== undefined) copy.parentId = parentId;
    if (next !== undefined) copy.reminder = { .../** @type {Reminder} */ (item.reminder), next };
    return copy;
  };
  /** @param {List} entity @returns {List} */
  const list = entity => ({ ...entity, tasks: entity.tasks.map(task) });
  return {
    ...workspace,
    categories: workspace.categories.map(category => ({ ...category, lists: category.lists.map(list) })),
    trash: workspace.trash.map(entry => entry.shared ? entry : entry.kind === 'task'
      ? { ...entry, entity: task(entry.entity), ...(entry.children ? { children: entry.children.map(task) } : {}) }
      : entry.kind === 'list' ? { ...entry, entity: list(entry.entity) }
      : entry.kind === 'category' ? { ...entry, entity: { ...entry.entity, lists: entry.entity.lists.map(list) } } : entry),
  };
}

// IDs in a shared list are its own: nothing says they differ from the ones in the person's own lists, and a task
// moved between the two keeps its ID, so a copy can be on each side: for a moment, while a move has reached the
// list and not yet the workspace, or for good, when someone else's edit kept the task in the list. On the board
// every ID has to be one thing, so a personal task that shares an ID with a shared one is shown under another ID,
// the same on every device. That ID is the board's alone: `renamed` takes each one back to the workspace's, and
// the workspace is saved with its own (see `restorePersonalIds`).
/** @param {Workspace} workspace @param {Iterable<string>} sharedIds @returns {Workspace} */
export function separatePersonalIds(workspace, sharedIds, renamed = new Map()) {
  const taken = new Set(sharedIds);
  const personal = new Set();
  let clash = false;
  eachPersonalTask(workspace, item => { personal.add(item.id); if (taken.has(item.id)) clash = true; });
  if (!clash) return workspace;
  for (const category of workspace.categories) { personal.add(category.id); for (const list of category.lists) personal.add(list.id); }
  const given = new Map();
  return withPersonalIds(workspace, id => {
    if (!taken.has(id)) return id;
    if (!given.has(id)) {
      let next;
      for (let count = 1; !next || taken.has(next) || personal.has(next); count++) next = id.length > 70 ? uid() : `${id}-${count}`;
      given.set(id, next);
      renamed.set(next, id);
      personal.add(next);
    }
    return given.get(id);
  });
}

// The workspace part of a board with the IDs the board gave its personal tasks taken back to the workspace's own:
// a task the saved workspace holds under one ID is not saved under another. An ID the board gave is left alone
// once the workspace has a use for both, as when the shared task of that ID was moved into the person's lists.
/** @param {Workspace} workspace @param {Workspace} current @param {Map<string, string>} renamed @returns {Workspace} */
export function restorePersonalIds(workspace, current, renamed) {
  if (!renamed.size) return workspace;
  const saved = new Set(), present = new Set();
  eachPersonalTask(current, item => saved.add(item.id));
  eachPersonalTask(workspace, item => present.add(item.id));
  const back = new Map();
  for (const id of present) {
    const original = renamed.get(id);
    if (original !== undefined && !saved.has(id) && saved.has(original) && !present.has(original)) back.set(id, original);
  }
  return back.size ? withPersonalIds(workspace, id => back.get(id) ?? id) : workspace;
}

// The IDs of the items in a workspace's own lists, and with `deleted` the ones in its trash as well.
/** @param {Workspace} workspace */
export function workspaceIds(workspace, deleted = false) {
  const ids = new Set();
  for (const category of workspace.categories) for (const list of category.lists) if (!isSharedList(list)) for (const item of list.tasks) ids.add(item.id);
  if (deleted) {
    for (const entry of workspace.trash) {
      if (entry.shared) continue;
      if (entry.kind === 'task') for (const item of [entry.entity, ...entry.children ?? []]) ids.add(item.id);
      else for (const list of entry.kind === 'list' ? [entry.entity] : entry.entity.lists) for (const item of list.tasks) ids.add(item.id);
    }
  }
  return ids;
}

// Deletions from every list in the order they were made, keeping each list's own order.
/** @param {TrashEntry[][]} groups @returns {TrashEntry[]} */
export function mergeTrash(groups) {
  const merged = [];
  const at = groups.map(() => 0);
  for (;;) {
    let pick = -1;
    for (let index = 0; index < groups.length; index++) {
      if (at[index] >= groups[index].length) continue;
      if (pick === -1 || (groups[index][at[index]].deleted ?? 0) < (groups[pick][at[pick]].deleted ?? 0)) pick = index;
    }
    if (pick === -1) return merged;
    merged.push(groups[pick][at[pick]++]);
  }
}

/** @param {Workspace} workspace @param {Set<string>} ids @returns {Workspace} */
export const withoutItems = (workspace, ids) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => !isSharedList(list) && list.tasks.some(item => ids.has(item.id))) ? category
    : { ...category, lists: category.lists.map(list => isSharedList(list) ? list : { ...list, tasks: list.tasks.filter(item => !ids.has(item.id)) }) }),
});

/** @param {string} text */
export const markOf = text => {
  let mark = 2166136261;
  for (let index = 0; index < text.length; index++) mark = Math.imul(mark ^ text.charCodeAt(index), 16777619);
  return `${text.length.toString(36)}.${(mark >>> 0).toString(36)}`;
};
