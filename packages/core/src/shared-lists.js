// The shared lists on an account's board.
//
// The workspace holds a pointer for each shared list (model.js), and each list's contents are a container of
// their own beside the workspace (shared-list-sync.js). This puts the two together for the apps: `board()` is
// the workspace with every pointer filled in from its list, and `save(board)` takes a changed board apart again,
// saving what belongs to the workspace there and what belongs to a shared list in that list alone, so a change
// to a shared list uploads only that list.
//
// What is pinned for a list, its owner, the owner's signing key and the epoch floor, is this module's to keep:
// a board is never trusted to carry it, so a board drawn before the floor was raised can't lower it again.
import {
  emptyState, fillSharedList, fitWorkspaceLimits, inSharedCategory, isSharedCategory, isSharedList, splitBoard, stampVersion, TRASH_LIMIT, uid, validateState,
} from './model.js';
import { createSharedCategories, isCategoryRecord, sharedCategoriesOnce, unsharingIn } from './shared-categories.js';
import { mergeSharedList, readSharedList, sharedListFits, stampSharedList } from './shared-list.js';
import {
  decryptSharedList, encryptSharedList, makeListGrant, makeListHandover, newListKey, openListGrant, openListHandover, verifyListGrant,
} from './shared-list-crypto.js';
import { createSharedListContainer } from './shared-list-sync.js';
import { accountName, isAccountPublicKey } from './workspace-crypto.js';
import { trustedStamp } from './trusted-time.js';
import { serializeBackup } from './workspace-backup.js';
import { parseBackup } from './storage.js';

/**
 * Why sharing could not be done, for the app to put into words: `code` is one of 'offline', 'missing', 'too-large',
 * 'list-limit', 'not-owner', 'no-account', 'already', 'full', 'invite-limit', 'key-changed', 'joined-limit',
 * 'category-full', 'closed', 'not-saved', 'not-ready', 'not-now', 'no-heir', 'heir-changed', 'no-room', 'unsent',
 * 'unsent-stuck' and 'failed'.
 */
export class SharedListError extends Error {
  /** @param {string} code @param {any} [cause] */
  constructor(code, cause) {
    super(`Sharing failed: ${code}`);
    this.name = 'SharedListError';
    this.code = code;
    this.cause = cause;
  }
}
const refusals = {
  NL001: 'list-limit', NL002: 'full', NL003: 'invite-limit', NL004: 'joined-limit', NL005: 'no-room', NS001: 'not-now', NS003: 'heir-changed', NS005: 'closed',
  23505: 'already', 42501: 'not-owner',
};
// A refusal from the server has a code; anything else is a request that didn't get through.
const sharedListError = error => error instanceof SharedListError ? error
  : new SharedListError(error?.code ? refusals[error.code] ?? 'failed' : 'offline', error);
const MAX_LISTS_PER_CATEGORY = 30;
// The IDs of the recovery copies kept in the record store begin with this; a shared list's ID never does.
const COPY = 'recovery.';
// How long a list that is gone waits before it is tried again, when there was no room for its recovery copy.
const RETRY = 30_000;
// How long a list that is gone is shown as this device has it while the workspace can't say what became of it.
const SETTLE_WAIT = 2 * 60_000;
// How old the note on a list that was being shared for an invite must be before another start takes it back:
// a younger one may be another of the person's devices still at it.
const ABANDONED = 5 * 60_000;
// How long after a grant was accepted a device waits before putting its list on the board itself.
const ADOPT_AFTER = 60_000;
// How often the owner's device checks the grants of a list it owns for people its record has lost.
const RECORD_AGAIN = 5 * 60_000;

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const ms = value => value ? new Date(value).getTime() : null;

// Compares two workspaces whatever order their fields were written in.
function sameWorkspace(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((value, index) => sameWorkspace(value, b[index]));
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length && keys.every(key => sameWorkspace(a[key], b[key]));
}

const listsOf = workspace => workspace.categories.flatMap(category => category.lists);
const changeListById = (workspace, id, change) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => list.id === id) ? category
    : { ...category, lists: category.lists.map(list => list.id === id ? change(list) : list) }),
});
const ownReminders = tasks => Object.fromEntries(tasks.filter(item => item.reminder && !item.done).map(item => [item.id, ownReminder(item.reminder)]));
const pointersOf = workspace => workspace.categories.flatMap(category => category.lists.filter(isSharedList).map(list => ({ category, list })));
const pointerOf = (workspace, sharedId) => pointersOf(workspace).find(({ list }) => list.sharedId === sharedId)?.list ?? null;
const changeList = (workspace, sharedId, change) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => list.sharedId === sharedId) ? category
    : { ...category, lists: category.lists.flatMap(list => list.sharedId === sharedId ? change(list) ?? [] : [list]) }),
});
const ownReminder = ({ date, time }) => (time ? { date, time } : { date });
// The list in a workspace that stands for a shared list: its pointer, or while the list is being shared, the
// person's own list that carries the note. What is pinned for the shared list is on either.
const holderOf = (workspace, sharedId) => listsOf(workspace).find(list => isSharedList(list) ? list.sharedId === sharedId : list.sharing?.id === sharedId) ?? null;
const pinnedOf = holder => isSharedList(holder) ? holder.shared : holder.sharing.shared;
// What stands for an account's ID in the owner's record while an invited address has no account yet.
const inviteId = address => `invite:${address}`;
function changePinned(workspace, sharedId, change) {
  const holder = holderOf(workspace, sharedId);
  return !holder ? workspace : changeListById(workspace, holder.id, list => isSharedList(list)
    ? { ...list, shared: change(list.shared) } : { ...list, sharing: { ...list.sharing, shared: change(list.sharing.shared) } });
}
/** @param {Record<string, any>} item */
const withoutReminder = ({ reminder, ...item }) => item;

/** A workspace that holds one list, for a recovery copy of a shared list. */
export function listAsWorkspace(name, content) {
  const list = { id: uid(), name, tasks: content.tasks.map(({ at, ...item }) => item) };
  if (content.kind) list.kind = content.kind;
  return stampVersion({ ...emptyState(), categories: [{ id: uid(), name: 'Shared', lists: [list] }] });
}

/**
 * The list a recovery copy of a shared list holds, as a list to add to the board: new IDs throughout, so it can sit
 * beside the list it was copied from and beside an earlier copy of it. `raw` is the copy's backup text.
 */
export function listFromCopy(raw) {
  const source = parseBackup(raw).categories.flatMap(category => category.lists)[0];
  if (!source) throw new Error('This copy holds no list.');
  const ids = new Map(source.tasks.map(item => [item.id, uid()]));
  const tasks = source.tasks.map(item => {
    const copy = { ...structuredClone(item), id: ids.get(item.id) };
    if (ids.has(item.parentId)) copy.parentId = ids.get(item.parentId);
    else delete copy.parentId;
    return copy;
  });
  return { id: uid(), name: source.name, tasks, ...(source.kind ? { kind: source.kind } : {}) };
}

// A list without a note that it is being shared or that its shared list is still to be deleted.
const withoutNote = list => list.sharing && !isSharedList(list) ? (({ sharing, ...rest }) => rest)(list) : list;
// Whether a deletion in the trash holds a list deleted for everyone whose shared list may still be on the server.
// A category deleted for everyone carries its own note until its shared category is deleted (shared-categories.js).
const holdsNote = entry => (entry.kind === 'list' ? [entry.entity] : entry.kind === 'category' ? entry.entity.lists : [])
  .some(list => list.sharing && !isSharedList(list)) || (entry.kind === 'category' && Boolean(entry.entity.sharing));
// Every ID a list or a deletion uses.
const idsOfList = list => [list.id, ...list.tasks.map(item => item.id)];
const idsOfEntry = entry => entry.kind === 'category' ? [entry.entity.id, ...entry.entity.lists.flatMap(idsOfList)]
  : entry.kind === 'list' ? idsOfList(entry.entity) : [entry.entity.id, ...(entry.children ?? []).map(child => child.id)];

/**
 * A board or workspace as a backup holds it: the person's own lists, without the shared lists or their deletions,
 * and without the notes that say a list is being shared or that its shared list is still to be deleted. Those say
 * what one of the person's devices is doing on the server, and a copy must never do it again.
 */
export function ownWorkspace(workspace) {
  const noted = workspace.categories.some(category => isSharedCategory(category) || category.sharing || category.lists.some(list => isSharedList(list) || list.sharing))
    || workspace.trash.some(entry => entry.shared || holdsNote(entry));
  if (!noted) return workspace;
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
 */
export function restoredWorkspace(backup, current) {
  const restored = ownWorkspace(backup);
  // A shared category stays whole, where it is: restoring a backup leaves it as it is. So does a category that was
  // one a moment ago and whose shared category is still to be deleted, which no backup holds as it is now.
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
  const fresh = list => {
    if (!idsOfList(list).some(id => taken.has(id))) return list;
    const ids = new Map(list.tasks.map(item => [item.id, uid()]));
    moved.set(list.id, uid());
    return {
      ...list, id: moved.get(list.id), tasks: list.tasks.map(item => {
        const copy = { ...item, id: ids.get(item.id) };
        if (item.parentId !== undefined) copy.parentId = ids.get(item.parentId) ?? item.parentId;
        if (item.reminder?.next !== undefined) copy.reminder = { ...item.reminder, next: ids.get(item.reminder.next) ?? item.reminder.next };
        return copy;
      }),
    };
  };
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
function idsIn(workspace, pointer) {
  const taken = new Set(workspace.categories.flatMap(category => [category.id, ...category.lists.flatMap(each => [each.id, ...each.tasks.map(item => item.id)])]));
  for (const entry of workspace.trash ?? []) {
    if (entry.shared === pointer.sharedId) continue;
    for (const each of entry.kind === 'category' ? [entry.entity, ...entry.entity.lists ?? []] : [entry.entity]) {
      taken.add(each.id);
      for (const item of each.tasks ?? []) taken.add(item.id);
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
 */
function listOfOwn(workspace, pointer, content) {
  const { sharedId, shared, reminders, unavailable, at: stamp, ...list } = fillSharedList(pointer, content);
  const taken = idsIn(workspace, pointer);
  const renamed = list.tasks.some(item => taken.has(item.id));
  const ids = new Map(list.tasks.map(item => [item.id, renamed ? uid() : item.id]));
  list.tasks = list.tasks.map(({ at, ...item }) => {
    /** @type {Record<string, any>} */
    const copy = { ...structuredClone(item), id: ids.get(item.id) };
    if (ids.has(item.parentId)) copy.parentId = ids.get(item.parentId);
    else delete copy.parentId;
    return copy;
  });
  return { list, renamed };
}

// A workspace whose pointer to a shared list is gone and, when `list` is given, whose trash holds the list instead.
function trashSharedList(workspace, sharedId, list, at) {
  const category = workspace.categories.find(each => each.lists.some(peer => peer.sharedId === sharedId));
  if (!category) return workspace;
  const index = category.lists.findIndex(peer => peer.sharedId === sharedId);
  const next = changeList(workspace, sharedId, () => null);
  const trash = (next.trash ?? []).filter(entry => entry.shared !== sharedId);
  return { ...next, trash: list ? [...trash, { kind: 'list', entity: list, index, categoryId: category.id, deleted: at }] : trash };
}

// The lists in a workspace's trash that were deleted for everyone while their shared list may still be on the
// server, by the shared list's ID: each carries the note a taken-back list does until the shared list is deleted.
function deletingIn(workspace) {
  const noted = new Map();
  for (const entry of workspace.trash) {
    for (const list of entry.kind === 'list' ? [entry.entity] : entry.kind === 'category' ? entry.entity.lists : []) {
      if (list.sharing?.hold && !isSharedList(list)) noted.set(list.sharing.id, list.sharing);
    }
  }
  return noted;
}
// A workspace whose trash no longer notes that the shared list `sharedId` is still to be deleted.
function withoutDeleting(workspace, sharedId) {
  const plain = list => list.sharing?.id === sharedId && !isSharedList(list) ? (({ sharing, ...rest }) => rest)(list) : list;
  if (!deletingIn(workspace).has(sharedId)) return workspace;
  return {
    ...workspace,
    trash: workspace.trash.map(entry => entry.kind === 'list' ? { ...entry, entity: plain(entry.entity) }
      : entry.kind === 'category' ? { ...entry, entity: { ...entry.entity, lists: entry.entity.lists.map(plain) } } : entry),
  };
}

/**
 * A workspace in which a shared list is its owner's own again, where its pointer was, with the items it held. The
 * list carries a note that its shared list is still to be deleted, as a list does that was shared for an invite
 * that never went through, so a device that stops before deleting it finishes later. With `deletions`, what was
 * deleted inside the list goes into the workspace's trash, where its IDs allow.
 */
function takenBack(workspace, sharedId, content, at, deletions = true) {
  const category = workspace.categories.find(each => each.lists.some(peer => peer.sharedId === sharedId));
  if (!category) return workspace;
  const pointer = category.lists.find(peer => peer.sharedId === sharedId);
  const { list, renamed } = listOfOwn(workspace, pointer, content);
  const { owner, signingKey, epoch, handedOver } = pointer.shared;
  const next = changeList(workspace, sharedId, () => ({ ...list, sharing: { id: sharedId, shared: { owner, signingKey, epoch, ...(handedOver ? { handedOver } : {}) }, hold: true, at } }));
  const taken = idsIn(workspace, pointer);
  for (const item of list.tasks) taken.add(item.id);
  const own = ({ at: stamp, ...item }) => item;
  const carried = renamed || !deletions ? [] : content.trash.flatMap(({ replaced, ...entry }) => {
    const items = [entry.entity, ...entry.children ?? []];
    if (replaced || entry.deleted === undefined || items.some(item => taken.has(item.id))) return [];
    for (const item of items) taken.add(item.id);
    return [{ ...entry, entity: own(entry.entity), ...(entry.children ? { children: entry.children.map(own) } : {}), categoryId: category.id, listId: list.id }];
  });
  const trash = [...(next.trash ?? []).filter(entry => entry.shared !== sharedId), ...carried].sort((a, b) => a.deleted - b.deleted);
  return { ...next, trash };
}

// Every ID a shared list's contents use.
const idsOf = content => [
  ...content.tasks.map(item => item.id),
  ...content.trash.flatMap(entry => [entry.entity.id, ...(entry.children ?? []).map(child => child.id)]),
];

// A shared list's contents with every ID changed by `rename`, wherever one item names another.
function renamedContent(content, rename) {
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
function arrange(workspace, contentOf) {
  const used = new Set(workspace.categories.flatMap(category => [category.id, ...category.lists.map(list => list.id)]));
  const shown = new Map();
  for (const { list } of pointersOf(workspace)) {
    const { content, reason } = contentOf(list);
    if (reason) { shown.set(list.sharedId, { reason }); continue; }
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
function eachPersonalTask(workspace, visit) {
  for (const category of workspace.categories) for (const list of category.lists) list.tasks.forEach(visit);
  for (const entry of workspace.trash) {
    if (entry.shared) continue;
    if (entry.kind === 'task') { visit(entry.entity); (entry.children ?? []).forEach(visit); }
    else if (entry.kind === 'list') entry.entity.tasks.forEach(visit);
    else if (entry.kind === 'category') for (const list of entry.entity.lists) list.tasks.forEach(visit);
  }
}

// A workspace with the IDs of the person's own tasks changed by `rename`, wherever one task names another.
function withPersonalIds(workspace, rename) {
  const task = item => {
    const id = rename(item.id);
    const parentId = item.parentId === undefined ? undefined : rename(item.parentId);
    const next = item.reminder?.next === undefined ? undefined : rename(item.reminder.next);
    if (id === item.id && parentId === item.parentId && next === item.reminder?.next) return item;
    const copy = { ...item, id };
    if (parentId !== undefined) copy.parentId = parentId;
    if (next !== undefined) copy.reminder = { ...item.reminder, next };
    return copy;
  };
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
function separatePersonalIds(workspace, sharedIds, renamed = new Map()) {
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
function restorePersonalIds(workspace, current, renamed) {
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
function workspaceIds(workspace, deleted = false) {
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
function mergeTrash(groups) {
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

/**
 * @param {{
 *   sync: any, client: any, owner: string, store: import('./record-store.js').RecordStore,
 *   accountKeys: (context?: any) => Promise<{ publicKey: string, privateKey: CryptoKey, signingPublicKey: string, signingKey: CryptoKey }>,
 *   now?: () => number, online?: () => boolean, changed?: () => void, notice?: (notice: Record<string, any>) => void,
 *   leaves?: boolean, finishesSharing?: boolean, rotates?: boolean,
 *   images?: { copy: (items: any[], sharedId: string) => Promise<void>, queue?: (items: any[], sharedId: string, from?: string) => void, empty: (sharedId: string) => Promise<void>, ready?: (sharedId: string) => boolean, take?: (items: any[], sharedId: string, options?: { all?: boolean }) => Promise<void> } | null,
 * }} options
 * `sync` is the sync engine that holds the workspace. `accountKeys` gives the account's key pairs, opened with the
 * workspace key. `changed` runs when the board has changed underneath the app: a shared list's contents arrived or
 * were merged, a list became available or unavailable, or something pinned was saved in the workspace. The app
 * then takes `board()` again. `notice` hands over what the person should be told. `images`, where pictures are kept
 * as files, copies a list's pictures into the list's folder (`copy(items, sharedId)`), empties that folder
 * (`empty(sharedId)`), says whether the folder has every picture this device still owes it (`ready(sharedId)`):
 * a list's contents are uploaded only once it has, and copies a list's pictures from its folder into the account's
 * own (`take(items, sharedId)`), as before its owner deletes the list for everyone and keeps it in the trash. `leaves` is whether a list that is gone for this account leaves
 * the board here, with a recovery copy and a notice: the command line, which can show neither, leaves that to the apps.
 * `finishesSharing` is whether this device carries on with sharing that was interrupted on one of the person's
 * devices: the command line, which holds no pictures to put into the list's folder, leaves that to the apps too.
 */
export function createSharedLists({
  sync, client, owner, store, accountKeys, now = () => trustedStamp(Date.now()), online, changed = () => {}, notice = () => {}, images = null, leaves = true,
  finishesSharing = true, rotates = true,
}) {
  /**
   * Each shared list on the board. `shown` is the contents the app's board was last made from, or null when the
   * list was shown as unavailable; `behind` says the list has moved on since.
   * `kept` says a recovery copy of the list has been made or none is wanted, `tried` when one was last tried, and
   * `told` that the person has been told there is no room for one.
   * @type {Map<string, { container: any, shown: any, opened: number, reason: string | null, own: boolean, kept?: boolean, tried?: number, told?: boolean, due?: boolean, rotated?: number, settling?: boolean, settled?: boolean, asked?: number, epoch?: number, recorded?: number, listId?: string, foundGone?: number }>}
   */
  const lists = new Map();
  /** The highest epoch accepted for each list, also while the workspace can't be saved. @type {Map<string, number>} */
  const floors = new Map();
  /**
   * The owner a list was handed to, as this device followed it, with the people the handover names, until the
   * pointer says so. @type {Map<string, { pin: any, members: any[] }>}
   */
  const repinned = new Map();
  /** Lists being set up, which have no pointer in the workspace yet. */
  const held = new Set();
  /** The requests to take a list over that this account made or was sent, read once for each round of checks. */
  const requestRounds = new WeakMap();
  /** The last request this device saw for each list, for who to name when the list was taken over. */
  const remembered = new Map();
  /** Lists this device's person just took over, whose notice that the list is theirs is not needed here. */
  const taking = new Set();
  /** The signature each request was last answered with here, so a yes is sent again only for a new one. */
  const answered = new Map();
  /** Requests whose end this device has told its person about. */
  const toldEnded = new Set();
  /** When each request was last renewed here. */
  const renewed = new Map();
  /** When this device last sent again a yes that waits, and the limits it was stopped by and told about. */
  const yesTried = new Map();
  const toldBlocked = new Set();
  /** When this device last tried to take back each request it took for ended. */
  const endTried = new Map();
  /** Lists whose pointer is on its way in a workspace that is being merged. */
  const awaited = new Set();
  /** Lists that are being shared, by the workspace list's ID. @type {Map<string, Promise<string>>} */
  const sharing = new Map();
  /** Edits already carried into a shared list, so a merge that runs again doesn't carry them twice. */
  const carried = new Set();
  /** The IDs the board gave personal tasks, each with the workspace's own for it. @type {Map<string, string>} */
  const renamed = new Map();
  /** For each shared list, the IDs the board gave its items, each with the list's own for it. @type {Map<string, Map<string, string>>} */
  const boardIds = new Map();
  /** Lists being taken off the board because they are gone. */
  const leaving = new Set();
  /** The recovery copies kept in the record store, for want of room beside the workspace. @type {Map<string, any>} */
  const copies = new Map();
  let resumed = false, swept = false;
  /** The rows fetched for one round of checks. */
  const rounds = new WeakMap();
  let fetches = 0;
  let lastBoard = null;
  let telling = false;
  let stopped = false;
  // The shared categories on the board (shared-categories.js). Their check runs before the lists': a list in one
  // takes its key from the category.
  const categories = createSharedCategories({
    sync, client, owner, store, accountKeys, now, online, images, rotates, leaves, finishes: finishesSharing, listOfOwn,
    edit: change => edit(change), tell: () => tell(), say: message => say(message),
    listEntry: sharedId => lists.get(sharedId), openList: (sharedId, categoryId) => open(sharedId, categoryId),
    carry: (sharedId, started, items) => carry(sharedId, started, items),
    contentOf: list => contentOf(list), ownReminders, error: (code, cause) => new SharedListError(code, cause),
  });
  sync.attach(categories.container);

  function tell() {
    if (telling || stopped) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      if (stopped) return;
      try { changed(); } catch { /* The lists are kept either way. */ }
    });
  }
  function say(message) {
    try { notice(message); } catch { /* A notice is never needed for the lists to work. */ }
  }

  function pins(sharedId) {
    // A list that is being shared has what will be pinned on its note until it becomes a pointer.
    const holder = holderOf(sync.workspace, sharedId);
    if (!holder) return null;
    const pinned = pinnedOf(holder);
    // An owner this device followed the list to stands from that moment, also while the workspace can't be saved.
    const followed = repinned.get(sharedId)?.pin;
    const from = followed && followed.handedOver.epoch > (pinned.handedOver?.epoch ?? 0) ? followed : pinned;
    return {
      owner: from.owner, signingKey: from.signingKey, epoch: Math.max(pinned.epoch, from.epoch, floors.get(sharedId) ?? 1),
      ...(from.handedOver ? { handedOver: from.handedOver } : {}),
    };
  }

  // A list that was handed to this account is its own at once, but the key it holds is still the one it was given
  // as someone the list was shared with, which it can't give to anyone. Until one of its devices has changed the
  // key, nobody is added to the list.
  const takingOver = sharedId => {
    const pin = pins(sharedId);
    return Boolean(pin?.handedOver && pin.owner === owner && pin.epoch <= pin.handedOver.epoch);
  };

  /**
   * Pins the owner a list was handed to, once the container has followed the handovers to them. For everyone
   * else on the list only who shared it changes. For the new owner the pointer takes the record of the people on
   * the list from the handover, and the person is told that the list is theirs: their devices change its key and
   * carry on with its invites from here.
   */
  function repin(sharedId, pin, members) {
    repinned.set(sharedId, { pin, members });
    const entry = lists.get(sharedId);
    if (entry) entry.own = pin.owner === owner;
    savePin(sharedId);
  }
  /** Lists handed to this account whose new owner was told their workspace has no room to note the people. */
  const toldNoRoom = new Set();
  // Tried again with every look at the server until the workspace takes it.
  function savePin(sharedId) {
    const waiting = repinned.get(sharedId);
    const before = pointerOf(sync.workspace, sharedId);
    if (!waiting || !before) return;
    const { pin, members } = waiting;
    const done = shared => (shared.handedOver?.epoch ?? 0) >= pin.handedOver.epoch;
    if (!done(before.shared)) {
      const mine = pin.owner === owner;
      const heir = members.find(member => member.id === pin.owner);
      const saved = edit(workspace => changeList(workspace, sharedId, list => {
        if (done(list.shared)) return list;
        const { members: _, email: __, viewer: ___, ...pinned } = list.shared;
        return {
          ...list,
          shared: {
            ...pinned, owner: pin.owner, signingKey: pin.signingKey, epoch: Math.max(pinned.epoch, pin.epoch), handedOver: pin.handedOver,
            ...(mine ? { members: members.filter(member => member.id !== owner) } : heir?.email ? { email: heir.email } : {}),
          },
        };
      }));
      if (!saved) {
        // The list is this person's, but nobody can be invited or removed and its key can't change until their
        // workspace notes who is on it. They are told once; it is tried again with every look at the server.
        if (mine && !toldNoRoom.has(sharedId)) {
          toldNoRoom.add(sharedId);
          say({ kind: 'owned-no-room', sharedId, name: lists.get(sharedId)?.container.content?.name ?? before.name ?? '' });
        }
        return;
      }
      if (mine) {
        // The device whose person said yes just said so; their other devices tell them.
        if (!taking.delete(sharedId)) say({ kind: 'owned', sharedId, name: lists.get(sharedId)?.container.content?.name ?? before.name ?? '', from: before.shared.email ?? '' });
        // The key is changed as soon as the list has been read.
        queueMicrotask(() => sync.wake());
      }
      tell();
    }
    repinned.delete(sharedId);
  }

  /**
   * Changes the workspace from here, not from the app's board. As for any change the person makes, the trash's
   * oldest deletions give way when the workspace would pass its size limit. Returns whether it was saved.
   */
  function edit(change) {
    const current = sync.workspace;
    const next = change(current);
    if (!next || next === current) return true;
    const fitted = { ...next };
    try { fitWorkspaceLimits(fitted, now()); } catch { /* Refused when it is saved. */ }
    try {
      if (sync.saveWorkspace(stampVersion(fitted)) === false) return false;
    } catch { return false; }
    tell();
    return true;
  }

  function raiseFloor(sharedId, epoch) {
    if (epoch <= (floors.get(sharedId) ?? 0)) return;
    floors.set(sharedId, epoch);
    edit(workspace => {
      const pointer = pointerOf(workspace, sharedId);
      return pointer && pointer.shared.epoch < epoch
        ? changeList(workspace, sharedId, list => ({ ...list, shared: { ...list.shared, epoch } })) : workspace;
    });
  }

  // A list shared to view only says so on its pointer, so every device of the person knows it while the grant
  // that says it can't be read: offline, or before the first look at the server. Only that role is noted, and
  // the note goes when a grant says otherwise.
  function noteRole(sharedId, role) {
    const viewer = role === 'viewer';
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer || Boolean(pointer.shared.viewer) === viewer) return;
    edit(workspace => !pointerOf(workspace, sharedId) ? workspace : changeList(workspace, sharedId, list => {
      const { viewer: _, ...pinned } = list.shared;
      return { ...list, shared: viewer ? { ...pinned, viewer: true } : pinned };
    }));
  }

  // Every list this account can read, without its contents, once for each round of checks.
  async function fetchHeads() {
    const at = ++fetches;
    const { data, error } = await client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,rotation_due');
    if (error) throw error;
    return { at, rows: new Map(data.map(row => [row.id, row])) };
  }
  async function heads(context, entry, sharedId) {
    const round = context?.round ?? {};
    if (!rounds.has(round)) rounds.set(round, fetchHeads());
    let fetched = await rounds.get(round);
    // A list set up after the rows were fetched is not taken for one that is gone.
    if (!fetched.rows.has(sharedId) && entry.opened >= fetched.at) {
      rounds.set(round, fetchHeads());
      fetched = await rounds.get(round);
    }
    return fetched.rows;
  }

  /** @param {string} sharedId @param {string | null} [fallbackCategoryId] */
  function open(sharedId, fallbackCategoryId = null) {
    const existing = lists.get(sharedId);
    if (existing) return existing;
    /** @type {{ container: any, shown: any, opened: number, reason: string | null, own: boolean, kept?: boolean, tried?: number, told?: boolean, due?: boolean, rotated?: number, settling?: boolean, settled?: boolean, asked?: number, epoch?: number, recorded?: number, listId?: string, foundGone?: number }} */
    // Whether the list is this account's own is noted while its pointer still says so: it decides what is kept
    // of the list when it goes.
    const entry = { container: null, shown: null, opened: ++fetches, reason: 'loading', own: pins(sharedId)?.owner === owner };
    // A list in a shared category takes its key from the category, and the category does for it what a list's own
    // people, key and handovers would need.
    const categoryId = holderOf(sync.workspace, sharedId)?.shared?.category ?? fallbackCategoryId;
    entry.container = createSharedListContainer({
      id: sharedId, owner, client, store, online, now, accountKeys,
      category: categoryId ? {
        epoch: () => categories.epoch(categoryId), key: epoch => categories.listKey(categoryId, sharedId, epoch),
        other: epoch => categories.otherKey(categoryId, sharedId, epoch), opened: (epoch, key, revision) => categories.opened(categoryId, sharedId, epoch, key, revision),
      } : null,
      pins: () => pins(sharedId),
      repin: (pin, members) => repin(sharedId, pin, members),
      heads: async context => {
        const rows = await heads(context, entry, sharedId);
        savePin(sharedId);
        // The server marks a list whose key someone who has gone still holds; the owner's devices change it.
        entry.due = Boolean(rows.get(sharedId)?.rotation_due);
        entry.epoch = rows.get(sharedId)?.epoch;
        const round = context?.round;
        if (categoryId) return rows;
        queueMicrotask(() => {
          considerRecord(sharedId); considerRotation(sharedId); considerInvites(sharedId); considerHandover(sharedId, round);
          // A list found gone that is still on the board, as while the workspace can't be taken in, is tried again.
          if (lists.get(sharedId) === entry && entry.container.status.mode === 'gone' && now() - (entry.tried ?? 0) > RETRY) void gone(sharedId);
        });
        return rows;
      },
      raiseFloor: epoch => raiseFloor(sharedId, epoch),
      noteRole: role => noteRole(sharedId, role),
      wake: delay => sync.wake(delay),
      canUpload: () => canUploadList(sharedId),
      changed: () => {
        if (lists.get(sharedId) !== entry) return;
        if (entry.container.status.mode === 'gone' && !categoryId) void gone(sharedId);
        // Only what changes the board is passed on: an upload that finished changes nothing the app shows.
        const reason = unavailable(entry);
        if (reason !== entry.reason) tell();
        entry.reason = reason;
      },
      applied: change => {
        if (lists.get(sharedId) !== entry) return;
        // A change that takes away more than the list's trash can hold: the copy from before it is kept first.
        const stays = new Set(change.content?.tasks.map(item => item.id));
        if (change.previous?.tasks.filter(item => !stays.has(item.id)).length > TRASH_LIMIT) {
          say({ kind: 'emptied', sharedId, name: change.previous.name, kept: keepRecovery(change.previous.name, change.previous, sharedId) });
        }
        settle(sharedId, change);
        ownReplaced(sharedId, change);
        dropReminders(sharedId, change.previous, change.content);
        tell();
      },
    });
    lists.set(sharedId, entry);
    sync.attach(entry.container);
    entry.container.load().then(tell, () => {});
    return entry;
  }

  function close(sharedId, forget = true) {
    const entry = lists.get(sharedId);
    if (!entry) return;
    lists.delete(sharedId);
    floors.delete(sharedId);
    repinned.delete(sharedId);
    sync.detach(sharedId);
    if (forget) void drop(sharedId, entry);
  }

  // The workspace no longer points to a list this device holds: the person's other device saw that it is gone,
  // or took it off the board. On the owner's devices, what this device changed in it and never sent is kept as
  // a recovery copy before the record goes, and the person is told, as when this device finds the list gone
  // itself. Of a list that was shared with this person nothing is kept, whether its owner deleted it for
  // everyone, took this person off it, or the person left it on another device; they are told when that takes
  // changes of theirs with it.
  async function drop(sharedId, entry) {
    const { container } = entry;
    await container.load();
    const content = container.content;
    // A list that is this person's own now, taken back or deleted for everyone by another of their devices, is
    // theirs also when this device still had someone else pinned as its owner, as when it was handed to them.
    const own = entry.own || ownNow(entry);
    if (leaves && !entry.kept && !own && container.unsent && content) {
      say({ kind: 'gone', sharedId, name: content.name, kept: false, reason: await reasonGone(sharedId) });
    } else if (leaves && !entry.kept && container.unsent && content) {
      const kept = await keepCopy(content.name, content);
      if (!kept) {
        // No room for the copy: the record stays on this device, and the next start tries again.
        container.stop();
        say({ kind: 'gone', sharedId, name: content.name, kept: false, unsent: true, stays: true });
        return;
      }
      say({ kind: 'gone', sharedId, name: content.name, kept: true, unsent: true });
    }
    await container.remove();
    if (!own) forgetCopies(sharedId);
  }

  // A list that was shared with this person has left their board: the copies this device kept of it along the way,
  // as before a change that took away more than its trash holds, go with it, and so do moves into it still to be
  // finished, since nothing of a list shared with someone stays with them once they are no longer on it.
  function forgetCopies(sharedId) {
    for (const copy of sync.recoveries()) if (copy.sharedId === sharedId) sync.removeRecovery(copy.id);
    for (const copy of [...copies.values()]) if (copy.sharedId === sharedId) void removeCopy(copy.id);
    const moves = readMoves().filter(move => move.to === sharedId);
    if (moves.length) forgetMoves(moves.map(move => move.key));
  }

  // Whether the workspace holds as a list of the person's own, on the board or in the trash, the list that the
  // pointer of `entry` was: the pointer's list keeps its ID when the list is taken back or deleted for everyone.
  function ownNow(entry) {
    if (!entry.listId) return false;
    const own = list => list.id === entry.listId && !isSharedList(list);
    const { categories, trash = [] } = sync.workspace;
    return categories.some(category => category.lists.some(own))
      || trash.some(each => each.kind === 'list' ? own(each.entity) : each.kind === 'category' && each.entity.lists.some(own));
  }

  // Records left in the store by a device that stopped before it could let go of them are let go of now, with a
  // recovery copy for one that holds changes never sent. The recovery copies the store holds are read here too.
  async function sweep() {
    for (const id of await store.ids()) {
      if (stopped) return;
      const stored = await store.get(id).catch(() => null);
      if (!stored) continue;
      if (isCategoryRecord(id)) continue;
      if (id.startsWith(COPY)) {
        if (typeof stored.record?.copy?.backup === 'string') copies.set(id, { id, ...stored.record.copy });
        continue;
      }
      if (lists.has(id) || held.has(id) || awaited.has(id) || holderOf(sync.workspace, id)) continue;
      const { content, pending } = stored.record ?? {};
      if (leaves && pending && content) {
        const kept = await keepCopy(content.name, content);
        say({ kind: 'gone', sharedId: id, name: content.name, kept, unsent: true, stays: !kept });
        if (!kept) continue;
      }
      if (!lists.has(id) && !held.has(id) && !awaited.has(id) && !holderOf(sync.workspace, id)) await store.remove(id).catch(() => {});
    }
  }

  function track(workspace) {
    const wanted = new Set(pointersOf(workspace).map(({ list }) => list.sharedId));
    for (const id of wanted) {
      const entry = open(id);
      entry.listId = pointerOf(workspace, id)?.id ?? entry.listId;
      awaited.delete(id);
      // A list that is gone and could not leave the board, for want of room for its copy, is tried again.
      if (entry.container.status.mode === 'gone' && now() - (entry.tried ?? 0) > RETRY) void gone(id);
    }
    for (const id of [...lists.keys()]) if (!wanted.has(id) && !held.has(id) && !awaited.has(id)) close(id);
    // A list deleted for everyone that is still on the server is deleted there, by any of its owner's devices.
    if (finishesSharing && !stopped) {
      for (const [sharedId, note] of deletingIn(workspace)) {
        if (note.shared?.owner !== owner || deleting.has(sharedId) || now() - (deleteTried.get(sharedId) ?? -Infinity) < RETRY) continue;
        finishDeleting(sharedId).catch(() => {});
      }
    }
    // Sharing that was interrupted is finished, once, and so is a move between two containers.
    if (!resumed && !stopped) {
      resumed = true;
      if (finishesSharing) for (const list of listsOf(workspace)) if (list.sharing && !isSharedList(list)) finishSharing(list.id).catch(() => {});
      finishMoves().catch(() => {});
    }
    // Only a device that holds its workspace can tell which records nothing points to any more.
    if (!swept && !stopped && sync.hasWorkspace) {
      swept = true;
      sweep().catch(() => {});
    }
  }

  // A reminder is the person's own, kept on the pointer by task: one for a task that someone finished or deleted
  // goes, so it alerts nobody, and turning the list into notes clears its reminders and reminder sort order.
  // The reminder is in the workspace and its task in the list, and the two arrive apart, so only a task this
  // device saw in the list, or sees finished in it, counts: one that isn't there yet keeps its reminder.
  function dropReminders(sharedId, previous, content) {
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer || !content) return;
    const notes = content.kind === 'notes';
    const reminders = pointer.reminders;
    const clearSort = notes && pointer.sortOrder === 'reminder';
    if (!reminders && !clearSort) return;
    const before = new Set(previous?.tasks.map(item => item.id));
    const tasks = new Map(content.tasks.map(item => [item.id, item]));
    const over = id => notes || (tasks.has(id) ? tasks.get(id).done : before.has(id));
    if (!clearSort && (!reminders || !Object.keys(reminders).some(over))) return;
    edit(workspace => changeList(workspace, sharedId, ({ reminders: kept = {}, sortOrder, ...list }) => {
      const left = Object.fromEntries(Object.entries(kept).filter(([id]) => !over(id)));
      const sort = notes && sortOrder === 'reminder' ? {} : (sortOrder ? { sortOrder } : {});
      return { ...list, ...sort, ...(Object.keys(left).length ? { reminders: left } : {}) };
    }));
  }

  // A move between the workspace and a shared list, or between two shared lists, is a copy and then a removal:
  // the container that loses items is uploaded only after the one that gains them. What each waiting change
  // takes out of its container and puts into it is read from the copy the change started from.
  function workspaceMove() {
    const base = sync.pendingBase;
    if (!base) return null;
    const before = workspaceIds(base), kept = workspaceIds(sync.workspace, true), now = workspaceIds(sync.workspace);
    return { removed: [...before].filter(id => !kept.has(id)), added: [...now].filter(id => !before.has(id)) };
  }
  function listMove(entry) {
    const { container } = entry;
    const base = container.pendingBase, content = container.content;
    if (!base || !content || !container.hasPendingChanges || container.status.mode === 'error') return null;
    const before = new Set(base.tasks.map(item => item.id)), kept = new Set(idsOf(content));
    return { removed: [...before].filter(id => !kept.has(id)), added: content.tasks.map(item => item.id).filter(id => !before.has(id)) };
  }
  const waitsFor = (losing, gaining) => Boolean(losing && gaining) && losing.removed.some(id => gaining.added.includes(id));

  /** Whether the workspace's waiting changes can be uploaded now. */
  function canUploadWorkspace() {
    const mine = workspaceMove();
    if (!mine?.removed.length) return true;
    for (const entry of lists.values()) {
      const theirs = listMove(entry);
      // When items went both ways, the workspace goes first.
      if (waitsFor(mine, theirs) && !waitsFor(theirs, mine)) return false;
    }
    return true;
  }
  function canUploadList(sharedId) {
    const entry = lists.get(sharedId);
    if (!entry) return true;
    // The pictures are in the list's folder before the items that show them.
    if (images?.ready && !images.ready(sharedId)) return false;
    const mine = listMove(entry);
    if (!mine?.removed.length) return true;
    if (waitsFor(mine, workspaceMove())) return false;
    for (const [otherId, other] of lists) {
      if (otherId === sharedId) continue;
      const theirs = listMove(other);
      if (waitsFor(mine, theirs) && !(waitsFor(theirs, mine) && sharedId < otherId)) return false;
    }
    return true;
  }

  // The same move on this device: the workspace is saved at once and a list's record a moment later, so what is
  // being moved is noted first, and a device that stopped in between finishes the move when it next starts.
  function movesIn(current, workspace, contents) {
    /** Where each item that leaves a container leaves from. @type {Map<string, string>} */
    const leaving = new Map();
    const before = workspaceIds(current), after = workspaceIds(workspace, true);
    for (const id of before) if (!after.has(id)) leaving.set(id, '');
    for (const [sharedId, content] of contents) {
      const shown = lists.get(sharedId)?.shown;
      if (!shown) continue;
      const kept = new Set(idsOf(content));
      for (const item of shown.tasks) if (!kept.has(item.id)) leaving.set(item.id, sharedId);
    }
    if (!leaving.size) return [];
    const moves = new Map();
    const note = (from, to, item) => {
      const key = `${from}>${to}`;
      if (!moves.has(key)) moves.set(key, { key: uid(), from, to, items: [] });
      moves.get(key).items.push(item);
    };
    for (const list of listsOf(workspace)) {
      if (isSharedList(list)) continue;
      for (const item of list.tasks) if (leaving.get(item.id) && !before.has(item.id)) note(leaving.get(item.id), '', item);
    }
    for (const [sharedId, content] of contents) {
      const shown = lists.get(sharedId)?.shown;
      if (!shown) continue;
      const had = new Set(shown.tasks.map(item => item.id));
      for (const item of content.tasks) {
        if (had.has(item.id)) continue;
        // A personal task the board showed under another ID left the workspace under its own.
        const from = leaving.get(item.id) ?? (leaving.get(renamed.get(item.id) ?? item.id) === '' ? '' : undefined);
        if (from !== undefined && from !== sharedId) note(from, sharedId, item);
      }
    }
    return [...moves.values()];
  }
  const readMoves = () => {
    const noted = sync.readNote('moves');
    return Array.isArray(noted) ? noted.filter(move => move && typeof move.from === 'string' && typeof move.to === 'string' && Array.isArray(move.items)) : [];
  };
  function forgetMoves(keys) {
    const left = readMoves().filter(move => !keys.includes(move.key));
    sync.writeNote('moves', left.length ? left : null);
  }
  const withoutItems = (workspace, ids) => ({
    ...workspace,
    categories: workspace.categories.map(category => !category.lists.some(list => !isSharedList(list) && list.tasks.some(item => ids.has(item.id))) ? category
      : { ...category, lists: category.lists.map(list => isSharedList(list) ? list : { ...list, tasks: list.tasks.filter(item => !ids.has(item.id)) }) }),
  });

  const moveConfirmed = (move, flushed) => {
    const ids = move.items.map(item => item.id);
    if (move.from && flushed.get(move.from) === false) return false;
    if (!move.to) return ids.every(id => workspaceIds(sync.workspace, true).has(id));
    if (!pointerOf(sync.workspace, move.to)) return true;
    if (flushed.get(move.to) === false) return false;
    const content = lists.get(move.to)?.container.content;
    const held = content ? new Set(idsOf(content)) : null;
    return Boolean(held && ids.every(id => held.has(id)));
  };

  async function finishMoves() {
    const moves = readMoves();
    if (!moves.length) return;
    const settledMoves = [];
    for (const move of moves) {
      const ids = new Set(move.items.map(item => item.id));
      if (move.to) {
        if (!pointerOf(sync.workspace, move.to)) {
          // The list has left the board. What was on its way there is kept, unless the workspace still has it.
          const own = workspaceIds(sync.workspace, true);
          const lost = move.items.filter(item => !own.has(item.id));
          // A move this device has let go of meanwhile, as with a list shared with this person that left the board, keeps nothing.
          if (lost.length && readMoves().some(each => each.key === move.key)) keepRecovery('List', { tasks: lost }, move.to);
          settledMoves.push(move);
          continue;
        }
        const { container } = open(move.to);
        await container.load();
        const held = new Set(container.content ? idsOf(container.content) : []);
        const missing = move.items.filter(item => !held.has(item.id));
        if (missing.length) carry(move.to, [], missing);
      } else if (![...ids].every(id => workspaceIds(sync.workspace, true).has(id))) continue;
      // What gains the items holds them, so what they came from lets go of them.
      if (!move.from) edit(workspace => withoutItems(workspace, ids));
      else {
        const source = lists.get(move.from)?.container;
        await source?.load();
        const content = source?.content;
        if (content?.tasks.some(item => ids.has(item.id))) {
          source.save(stampSharedList(content, { ...content, tasks: content.tasks.filter(item => !ids.has(item.id) && !ids.has(item.parentId)) }, now()));
        }
      }
      settledMoves.push(move);
    }
    const flushed = new Map();
    await Promise.all([...lists.entries()].map(async ([id, entry]) => {
      flushed.set(id, (await entry.container.flush()) !== false);
    }));
    const doneKeys = settledMoves.filter(move => moveConfirmed(move, flushed)).map(move => move.key);
    if (doneKeys.length) forgetMoves(doneKeys);
    tell();
  }

  // `sharedId` names the shared list the copy was made of, so that the copy goes with it when the list leaves the
  // board of someone it was shared with.
  function keepRecovery(name, content, sharedId) {
    try { return sync.keepListRecovery(crypto.randomUUID(), name, listAsWorkspace(name, content), sharedId); } catch { return false; }
  }
  async function removeCopy(id) {
    if (!id.startsWith(COPY)) return;
    await store.remove(id);
    copies.delete(id);
  }

  // A recovery copy of a whole list, which can be as large as the list: when there is no room for it beside the
  // workspace, it goes into the record store, where the list itself was kept.
  async function keepCopy(name, content) {
    if (keepRecovery(name, content)) return true;
    const id = `${COPY}${crypto.randomUUID()}`;
    try {
      const copy = { side: 'list', name, savedAt: now(), backup: serializeBackup(listAsWorkspace(name, content)) };
      if (await store.put(id, { copy }, null) === false) return false;
      copies.set(id, { id, ...copy });
      return true;
    } catch { return false; }
  }

  // The text this device wrote into shared lists lately, by a short mark of each, so it knows its own when
  // someone else's device reports having replaced it unseen. Kept on the device, beside the workspace.
  const OWN_TEXTS = 60;
  const markOf = text => {
    let mark = 2166136261;
    for (let index = 0; index < text.length; index++) mark = Math.imul(mark ^ text.charCodeAt(index), 16777619);
    return `${text.length.toString(36)}.${(mark >>> 0).toString(36)}`;
  };
  const readTexts = () => {
    const noted = sync.readNote('texts');
    return Array.isArray(noted) ? noted.filter(text => text && typeof text.list === 'string' && typeof text.id === 'string') : [];
  };
  function rememberTexts(sharedId, previous, stamped) {
    const before = new Map((previous?.tasks ?? []).map(item => [item.id, item]));
    const written = [];
    for (const item of stamped.tasks) {
      const old = before.get(item.id);
      if (!old) continue;
      for (const field of ['title', 'details']) {
        if (old[field] !== item[field] && item[field]?.trim()) written.push({ list: sharedId, id: item.id, field, mark: markOf(item[field]) });
      }
    }
    if (!written.length) return;
    const again = text => written.some(other => other.list === text.list && other.id === text.id && other.field === text.field);
    sync.writeNote('texts', [...readTexts().filter(text => !again(text)), ...written].slice(-OWN_TEXTS));
  }
  // A replaced text that has just arrived and is this device's own: another person's device found the clash,
  // so this person is told where their text went.
  function ownReplaced(sharedId, { content, previous, notes }) {
    const texts = readTexts();
    if (!content || !texts.some(text => text.list === sharedId)) return;
    const had = new Set((previous?.trash ?? []).map(entry => entry.entity.id));
    const own = entry => text => text.list === sharedId && text.id === entry.replaced.id && text.field === entry.replaced.field
      && text.mark === markOf(String(entry.entity[entry.replaced.field] ?? ''));
    const arrived = content.trash.filter(entry => entry.replaced && !had.has(entry.entity.id) && texts.some(own(entry)));
    if (!arrived.length) return;
    sync.writeNote('texts', texts.filter(text => !arrived.some(entry => own(entry)(text))));
    // A clash this device found itself has been said already.
    const said = new Set((notes?.clashes ?? []).map(clash => clash.entry));
    const told = arrived.filter(entry => !said.has(entry.entity.id));
    if (told.length) say({ kind: 'replaced', sharedId, name: content.name, entry: told[0].entity.id, count: told.length });
  }

  /**
   * What a merge left out of a shared list is not dropped without a word.
   * @param {string} sharedId
   * @param {{ notes?: any, lost?: any }} change
   */
  function settle(sharedId, { notes, lost }) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const name = lists.get(sharedId)?.container.content?.name ?? pointer?.name ?? '';
    // This device and someone else changed the same text unseen: its person is the one asked which to keep.
    if (notes?.clashes?.length) say({ kind: 'clash', sharedId, name, clashes: notes.clashes });
    if (notes?.overflow?.length) {
      // The list had no room for what this device added: it goes into a personal list next to it.
      const items = notes.overflow.map(({ at, ...item }) => item);
      const kind = lists.get(sharedId)?.container.content?.kind;
      const beside = { id: uid(), name: pointer?.name ?? name, ...(kind ? { kind } : {}), tasks: items.map(({ parentId, ...item }) => items.some(other => other.id === parentId) ? { ...item, parentId } : item) };
      const placed = pointer && edit(workspace => ({
        ...workspace,
        categories: workspace.categories.map(category => !category.lists.some(list => list.sharedId === sharedId) ? category
          : { ...category, lists: category.lists.flatMap(list => list.sharedId === sharedId ? [list, beside] : [list]) }),
      }));
      const kept = placed || keepRecovery(name, { tasks: items, kind });
      say({ kind: 'overflow', sharedId, name, placed: Boolean(placed), kept: Boolean(kept), count: items.length });
    }
    if (lost) say({ kind: 'lost', sharedId, name, kept: keepRecovery(name, lost, sharedId) });
  }

  // The list is gone for this account: its owner deleted it, or the account is no longer on it. The copy this
  // device holds, with anything that was still to upload, is kept among its recovery copies, and only then does
  // the list leave the board. With no room for the copy the list stays, shown as not available, the person is
  // told why, and it is tried again.
  async function gone(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    // A list in a shared category leaves the board as the category's content says.
    if (!leaves || !entry || !pointer || inSharedCategory(pointer) || held.has(sharedId) || awaited.has(sharedId) || leaving.has(sharedId)) return;
    leaving.add(sharedId);
    entry.tried = now();
    try {
      const content = entry.container.content;
      const name = content?.name ?? pointer.name ?? '';
      // A list is gone for someone it was shared with because its owner deleted it for everyone or took them
      // off it, and then they keep nothing of it: no copy is made on their devices. On the owner's own other
      // devices the list goes the same way, except that what a device changed and never sent is kept as a
      // recovery copy first.
      const own = entry.own = pointer.shared.owner === owner;
      // A list handed to this person that their other device took back as their own may still have its old
      // owner pinned here: what this device had not sent is then only kept once the workspace says so.
      if ((own || entry.container.unsent) && !entry.settled) {
        // Another of the owner's devices deleted the list for everyone or took it back, and what it did with
        // the list is in the workspace it saved. This device looks at the cloud's workspace once more before it
        // lets go of the pointer itself, and shows the list as it has it until then.
        entry.foundGone ??= now();
        entry.settling = now() - entry.foundGone < SETTLE_WAIT;
        try { await sync.refresh(); } catch { /* Not known: the list stays. */ }
        // Until the workspace is the cloud's, as while the app can't take a newer one in, the list stays on the
        // board and is tried again: it never leaves the board on the way. It is shown as this device has it for a
        // short while, and then as not available, so that nobody goes on editing a list that is gone without a word.
        if (!sync.inStep) {
          if (now() - entry.foundGone >= SETTLE_WAIT) entry.settling = false;
          return;
        }
        entry.settling = false;
        entry.settled = true;
        if (lists.get(sharedId) !== entry || stopped || entry.container.status.mode !== 'gone' || !pointerOf(sync.workspace, sharedId)) return;
      }
      const unsent = own && Boolean(content) && Boolean(entry.container.unsent);
      const kept = unsent && (entry.kept || await keepCopy(name, content));
      if (lists.get(sharedId) !== entry || stopped) return;
      if (unsent && !kept) {
        if (!entry.told) say({ kind: 'gone', sharedId, name, kept: false, unsent: true, stays: true });
        entry.told = true;
        return;
      }
      // Nothing more is to be kept of it when the record goes.
      entry.kept = true;
      if (entry.container.status.mode !== 'gone' || !pointerOf(sync.workspace, sharedId)) return;
      // The people in the record, to name whoever took the list over: the server's notice says who, and this
      // device remembers whom it last asked.
      const members = pointer.shared.members ?? [];
      const asked = remembered.get(sharedId)?.to_user;
      if (!edit(workspace => changeList(workspace, sharedId, () => null))) return;
      const notice = await noticeGone(sharedId);
      if (!own) say({ kind: 'gone', sharedId, name, kept: false, reason: notice.reason });
      else if (notice.reason === 'handed_over') {
        const to = members.find(member => member.id === (notice.other ?? asked))?.email ?? '';
        say({ kind: 'taken', sharedId, name, to, kept: unsent });
      } else if (unsent) say({ kind: 'gone', sharedId, name, kept: true, unsent: true });
    } finally {
      leaving.delete(sharedId);
      // A list that stays after the wait is shown as gone from now on.
      if (lists.get(sharedId) === entry && !stopped) {
        const reason = unavailable(entry);
        if (reason !== entry.reason) {
          entry.reason = reason;
          tell();
        }
      }
    }
  }

  // Why a list went away from this account, as the server noted it for the person's app to say: 'removed' when
  // the owner took them off the list, 'list_deleted' when the owner deleted it for everyone, 'owner_deleted'
  // when the owner's account went, 'handed_over' when someone took over a list this account owned, with that
  // person as `other`. The note is cleared once read. A null reason when there is none, as when the person left
  // the list themself, or when it can't be read.
  async function noticeGone(sharedId) {
    try {
      const row = await ask(client.from('noticas_list_notices').select('reason,other_user').eq('list_id', sharedId).eq('user_id', owner).maybeSingle());
      if (!row) return { reason: null, other: null };
      void client.rpc('noticas_clear_list_notice', { p_list_id: sharedId }).then(() => {}, () => {});
      return { reason: typeof row.reason === 'string' ? row.reason : null, other: typeof row.other_user === 'string' ? row.other_user : null };
    } catch { return { reason: null, other: null }; }
  }
  const reasonGone = async sharedId => (await noticeGone(sharedId)).reason;

  // Why a list can't be shown now, or null when it can.
  function unavailable(entry) {
    const { container } = entry;
    if (!container.known || !container.content) return container.status.mode === 'error' ? 'error' : 'loading';
    // A list of this account's own that has just been found gone is shown until the workspace says what became of it.
    if (container.status.mode === 'gone' && entry.settling) return null;
    if (container.status.mode === 'error' || container.status.mode === 'gone') return container.status.mode;
    return null;
  }

  /**
   * The board for a workspace: every pointer filled in from its shared list, and the lists' deletions in the
   * trash. A workspace without shared lists is its own board.
   */
  function board(workspace = sync.workspace) {
    // A list or a category accepted on two devices at once is there twice once their workspaces meet. The first
    // stays.
    const seen = new Set();
    const folded = sharedCategoriesOnce(workspace, now());
    if (folded !== workspace || pointersOf(workspace).some(({ list }) => seen.has(list.sharedId) || !seen.add(list.sharedId))) {
      seen.clear();
      const once = { ...folded, categories: folded.categories.map(category => ({ ...category, lists: category.lists.filter(list => !isSharedList(list) || (!seen.has(list.sharedId) && seen.add(list.sharedId))) })) };
      if (workspace === sync.workspace) edit(() => once);
      workspace = once;
    }
    track(workspace);
    const pointers = pointersOf(workspace);
    if (!pointers.length) {
      lastBoard = workspace;
      return workspace;
    }
    // Which lists can be shown, and with which IDs.
    const shown = arrange(workspace, list => {
      const entry = /** @type {any} */ (lists.get(list.sharedId));
      const reason = unavailable(entry);
      return reason ? { reason } : { content: entry.container.content };
    });
    boardIds.clear();
    for (const { list } of pointers) {
      const entry = /** @type {any} */ (lists.get(list.sharedId));
      const { content, reason, back } = shown.get(list.sharedId);
      entry.shown = reason ? null : content;
      entry.reason = reason === 'clash' ? unavailable(entry) : reason;
      if (back) boardIds.set(list.sharedId, back);
    }
    const sharedIds = new Set([...shown.values()].flatMap(({ shown: content }) => content ? idsOf(content) : []));
    const personal = separatePersonalIds(workspace, sharedIds, renamed);
    const trashes = [personal.trash];
    const categories = personal.categories.map(category => !category.lists.some(isSharedList) ? category : {
      ...category,
      lists: category.lists.map(list => {
        if (!isSharedList(list)) return list;
        const { shown: content, reason, reminders } = shown.get(list.sharedId);
        if (reason) return { ...list, tasks: [], unavailable: reason };
        trashes.push(content.trash.map(entry => ({ ...entry, categoryId: category.id, listId: list.id, shared: list.sharedId })));
        return fillSharedList({ ...list, tasks: [], ...(reminders ? { reminders } : {}) }, content);
      }),
    });
    lastBoard = { ...personal, categories, trash: trashes.length > 1 ? mergeTrash(trashes) : personal.trash };
    return lastBoard;
  }

  /**
   * The workspace with the items of its shared lists filled in, for reading only: what reminders are made from.
   * A list that can't be shown has none.
   */
  function peek(workspace = sync.workspace) {
    if (!pointersOf(workspace).length) return workspace;
    // Every item goes by the ID the board shows it under, so a reminder names the same task everywhere.
    const shown = arrange(workspace, list => {
      const entry = lists.get(list.sharedId);
      return entry && !unavailable(entry) ? { content: entry.container.content } : { reason: 'unavailable' };
    });
    const personal = separatePersonalIds(workspace, [...shown.values()].flatMap(({ shown: content }) => content ? idsOf(content) : []));
    return {
      ...personal,
      categories: personal.categories.map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.map(list => {
          const { shown: content, reminders } = isSharedList(list) ? shown.get(list.sharedId) : {};
          return content ? fillSharedList({ ...list, tasks: [], ...(reminders ? { reminders } : {}) }, content) : list;
        }),
      }),
    };
  }

  // A board's shared lists, each under its own IDs, whatever the board showed its items under.
  function contentsOf(shownContents) {
    return new Map([...shownContents].map(([sharedId, content]) => {
      const back = boardIds.get(sharedId);
      return [sharedId, back ? renamedContent(content, id => back.get(id) ?? id) : content];
    }));
  }
  /**
   * This account's role on a list: as its grant says once that has been read, and until then 'viewer' for a
   * list its pointer notes as shared to view only. Null when nothing says.
   */
  const roleOf = sharedId => lists.get(sharedId)?.container.role ?? (pointerOf(sync.workspace, sharedId)?.shared.viewer ? 'viewer' : null);
  // The first list shared with this account to view only whose name, kind or items a board would change. Its
  // trash is left out: every change to a board drops the deletions that are past their time from each list's
  // trash, which is no change of the person's, and a deletion or a restore of theirs changes the items.
  const changeable = content => ({ name: content.name, kind: content.kind, tasks: content.tasks });
  function changedViewOnly(contents) {
    for (const [sharedId, content] of contents) {
      const entry = lists.get(sharedId);
      if (!entry?.shown || roleOf(sharedId) !== 'viewer') continue;
      if (!same(changeable(stampSharedList(entry.shown, content, now())), changeable(entry.shown))) return sharedId;
    }
    return null;
  }
  /**
   * Whether a board the app is about to save changes a list that was shared with this account to view only: its
   * name, its kind or its items. The server would refuse the save, so the app refuses the change
   * and says why. The person's own reminders on its tasks are theirs and no change to the list. Returns the
   * list as the board has it, or null.
   */
  function viewOnly(next) {
    const sharedId = changedViewOnly(contentsOf(splitBoard(next).lists));
    return sharedId ? next.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId) ?? null : null;
  }

  /**
   * Saves a board the app changed: the workspace's part in the workspace, and each shared list that changed in
   * that list. Returns whether everything was saved on this device.
   */
  function save(next, preferenceOnly = false) {
    const { workspace: split0, lists: shownContents } = splitBoard(next);
    // Each item of a shared list is saved under the list's own ID, whatever the board showed it under.
    const contents = contentsOf(shownContents);
    // Nothing of a board that changes a view-only list is saved: the app asks `viewOnly` first, and this holds
    // for whatever doesn't.
    if (changedViewOnly(contents)) return false;
    const parted = !boardIds.size ? split0 : {
      ...split0,
      categories: split0.categories.map(category => !category.lists.some(list => isSharedList(list) && boardIds.has(list.sharedId)) ? category : {
        ...category,
        lists: category.lists.map(list => {
          const back = isSharedList(list) && list.reminders && boardIds.get(list.sharedId);
          return back ? { ...list, reminders: Object.fromEntries(Object.entries(list.reminders).map(([id, reminder]) => [back.get(id) ?? id, reminder])) } : list;
        }),
      }),
    };
    // The board shows a personal task that shares its ID with a shared one under another ID. The workspace keeps
    // its own: saved under the board's, the task would stay behind as a second copy when a move that was still
    // on its way takes the first out of the workspace.
    const split = restorePersonalIds(parted, sync.workspace, renamed);
    if (!contents.size && !lists.size && split === next && !sync.workspace.categories.some(isSharedCategory) && !next.categories.some(isSharedCategory)) {
      const saved = sync.saveWorkspace(next, preferenceOnly);
      if (saved) lastBoard = next;
      return saved;
    }
    // The pointers are this module's: what is pinned comes from the workspace as it stands, and a pointer the
    // workspace no longer holds is not put back by a board drawn before it went.
    const current = sync.workspace;
    // What is pinned for a shared category is this module's too.
    const pinned = category => {
      if (!isSharedCategory(category)) return category;
      const was = current.categories.find(each => each.sharedCategoryId === category.sharedCategoryId);
      return was ? { ...category, sharedCategory: was.sharedCategory } : category;
    };
    const drawn = stampVersion({
      ...split,
      categories: split.categories.map(pinned).map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.flatMap(list => {
          if (!isSharedList(list)) return [list];
          const pointer = pointerOf(current, list.sharedId);
          if (!pointer) return [];
          const epoch = Math.max(pointer.shared.epoch, floors.get(list.sharedId) ?? 1);
          // The board made the reminders from the tasks it showed. One for a task this device has not been given
          // yet, set on another of the person's devices, had no task to show on and stays where it is.
          const drawn = lists.get(list.sharedId)?.shown?.tasks;
          const waiting = drawn && pointer.reminders ? Object.entries(pointer.reminders).filter(([id]) => !drawn.some(item => item.id === id)) : [];
          const reminders = waiting.length ? { reminders: { ...Object.fromEntries(waiting), ...list.reminders } } : {};
          return [{ ...list, ...reminders, shared: epoch === pointer.shared.epoch ? pointer.shared : { ...pointer.shared, epoch } }];
        }),
      }),
    });
    // What the board changed in a shared category goes to the category's content and the server as well.
    const fixed = categories.saved(current, drawn);
    const workspace = fixed === drawn ? drawn : stampVersion(fixed);
    const moves = movesIn(current, workspace, contents);
    const inbound = moves.filter(move => move.to);
    const outbound = moves.filter(move => !move.to);
    /** @type {Map<string, Set<string>>} */
    const deferredByList = new Map();
    for (const move of outbound) {
      let ids = deferredByList.get(move.from);
      if (!ids) deferredByList.set(move.from, ids = new Set());
      for (const item of move.items) ids.add(item.id);
    }
    const withKeptTasks = (shown, content, ids) => {
      const have = new Set(idsOf(content));
      const restore = shown.tasks.filter(item => (ids.has(item.id) || ids.has(item.parentId)) && !have.has(item.id));
      if (!restore.length) return content;
      const tasks = [...content.tasks];
      for (const item of restore) {
        const at = shown.tasks.indexOf(item);
        tasks.splice(Math.min(at, tasks.length), 0, item);
      }
      return { ...content, tasks };
    };
    if (inbound.length) sync.writeNote('moves', [...readMoves(), ...inbound]);
    let behind = false;
    const writeListContent = (sharedId, content) => {
      const entry = lists.get(sharedId);
      if (!entry?.shown || !pointerOf(workspace, sharedId)) return;
      const stamped = stampSharedList(entry.shown, content, now());
      if (same(stamped, entry.shown)) return;
      // All that can differ in a view-only list here is its trash, tidied by age on the board. That is for the
      // devices of the people who can edit to save: this one's save would be refused.
      if (roleOf(sharedId) === 'viewer') return;
      rememberTexts(sharedId, entry.shown, stamped);
      const latest = entry.container.content;
      if (latest === entry.shown) {
        entry.container.save(stamped);
        entry.shown = stamped;
        return;
      }
      // The list moved on after the board was drawn: the change is merged into it like another person's.
      const merged = mergeSharedList(entry.shown, stamped, latest, now());
      if (merged.content && !same(merged.content, latest)) entry.container.save(merged.content);
      settle(sharedId, { notes: merged, lost: merged.content ? undefined : stamped });
      behind = true;
    };
    // Save destination shared lists first so an item moving between lists reaches the destination before leaving its source.
    const inboundTargets = new Set(inbound.map(move => move.to));
    const orderedContents = [...contents.entries()].sort(([a], [b]) => Number(inboundTargets.has(b)) - Number(inboundTargets.has(a)));
    for (const [sharedId, content] of orderedContents) {
      const entry = lists.get(sharedId);
      if (!entry?.shown || !pointerOf(workspace, sharedId)) continue;
      const deferred = deferredByList.get(sharedId);
      writeListContent(sharedId, deferred ? withKeptTasks(entry.shown, content, deferred) : content);
    }
    const saved = sameWorkspace(workspace, current) ? true : sync.saveWorkspace(workspace, preferenceOnly);
    if (saved) {
      lastBoard = next;
      categories.send(current, workspace);
      if (outbound.length) {
        sync.writeNote('moves', [...readMoves(), ...outbound]);
        for (const sharedId of deferredByList.keys()) writeListContent(sharedId, contents.get(sharedId));
      }
    }
    if (moves.length) {
      const touchedIds = [...new Set(moves.flatMap(move => [move.from, move.to]).filter(Boolean))];
      void Promise.all(touchedIds.map(async id => /** @type {const} */ ([id, (await lists.get(id)?.container.flush()) !== false])))
        .then(results => {
          if (!saved) return;
          const flushed = new Map(results);
          const completed = moves.filter(move => moveConfirmed(move, flushed)).map(move => move.key);
          if (completed.length) forgetMoves(completed);
        }, () => {});
    }
    track(sync.workspace);
    if (behind) tell();
    return saved;
  }

  /**
   * Applies edits made to a list's items in the workspace to the shared list those items have since moved into,
   * by item ID. `started` are the items as they were before the edits and `items` as they are after.
   */
  /** @param {string} sharedId @param {any[]} started @param {any[]} items @param {{ name?: string, kind?: string, categoryId?: string | null }} [list] */
  function carry(sharedId, started, items, { name, kind, categoryId = null } = {}) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const entry = open(sharedId, categoryId ?? holderOf(sync.workspace, sharedId)?.shared?.category ?? null);
    if (!pointer) awaited.add(sharedId);
    const reminders = ownReminders(items);
    const listKind = kind ?? pointer?.kind;
    const as = tasks => ({ version: 1, name: name ?? pointer?.name ?? 'List', ...(listKind ? { kind: listKind } : {}), tasks: tasks.map(withoutReminder), trash: [] });
    const base = as(started);
    const edited = stampSharedList(base, as(items), now());
    const latest = entry.container.content;
    if (!latest) entry.container.save(edited, base);
    else {
      const merged = mergeSharedList(base, edited, latest, now());
      if (merged.content && !same(merged.content, latest)) entry.container.save(merged.content, entry.container.known ? undefined : base);
      settle(sharedId, { notes: merged, lost: merged.content ? undefined : edited });
    }
    if (pointer && Object.keys(reminders).length) {
      edit(workspace => changeList(workspace, sharedId, list => ({ ...list, reminders: { ...reminders, ...list.reminders } })));
    }
    const withImages = items.filter(item => item.images?.length);
    if (withImages.length) {
      if (images?.queue) images.queue(withImages, sharedId, '');
      else if (images?.copy) void images.copy(withImages, sharedId);
    }
    tell();
  }

  /**
   * For the workspace's merge: a list that one side holds as its own and the other as a pointer has been shared
   * since the two parted. The edits made to its items on the side that still holds them go into the shared list
   * by item ID, instead of meeting the pointer as edits to deleted items.
   */
  function beforeMerge(base, device, cloud) {
    const index = workspace => new Map(listsOf(workspace).map(list => [list.id, list]));
    const [before, mine, theirs] = [base, device, cloud].map(index);
    const moves = [];
    const sides = { device, cloud };
    let settled = false;
    const stands = (side, list) => {
      const other = side === 'cloud' ? 'device' : 'cloud';
      sides[other] = changeListById(sides[other], list.id, () => list);
      settled = true;
    };
    for (const [id, list] of mine) {
      const other = theirs.get(id);
      if (!other) continue;
      const started = before.get(id);
      if (isSharedList(list) && isSharedList(other)) {
        // Taken back and shared again on one side, while the other still has the pointer to the shared list
        // that is gone: the newer pointer stands whole, with nothing of the old one's pins.
        if (list.sharedId !== other.sharedId) stands(started?.sharedId === other.sharedId ? 'device' : 'cloud', started?.sharedId === other.sharedId ? list : other);
        continue;
      }
      if (isSharedList(list) === isSharedList(other)) continue;
      const [pointer, plain, side] = isSharedList(list) ? [list, other, 'cloud'] : [other, list, 'device'];
      if (started && isSharedList(started) && started.sharedId === pointer.sharedId) {
        // The pointer was there before the two parted, so the list was not shared since: its owner took it back,
        // or deleted it for everyone and restored it. It stands as the owner's own, with the items it came back with.
        stands(side, plain);
        continue;
      }
      moves.push({
        sharedId: pointer.sharedId, categoryId: pointer.shared?.category ?? null,
        started: started && !isSharedList(started) ? started.tasks : [], items: plain.tasks, name: pointer.name, kind: pointer.kind,
      });
      sides[side] = changeListById(sides[side], id, () => ({ ...pointer }));
    }
    if (!moves.length && !settled) return null;
    return {
      ...sides,
      merged() {
        for (const { sharedId, started, items, ...list } of moves) {
          const key = JSON.stringify([sharedId, started, items]);
          if (carried.has(key)) continue;
          carried.add(key);
          carry(sharedId, started, items, list);
        }
      },
    };
  }

  // The contents a list of the workspace has as a shared list.
  const contentOf = list => stampSharedList(null, { version: 1, name: list.name, ...(list.kind ? { kind: list.kind } : {}), tasks: list.tasks.map(withoutReminder), trash: [] }, now());

  /**
   * Shares a list of the workspace: its items move into a new shared list, and the list stays where it is as a
   * pointer to it. Returns the shared list's ID. A list that is shared already is left as it is.
   *
   * With `invitee`, the list is shared in order to invite that person, and becomes a shared list only once the
   * invite has gone through: when it can't, as for an address nobody uses Noticas with, the shared list that was
   * made for it is deleted again and the person's list is as it was, with its items.
   * @param {string} listId
   * @param {{ email: string, role?: string }} [invitee]
   */
  async function share(listId, invitee) {
    // Sharing this list that is under way, as when the app finishes what was interrupted, is let through first.
    await sharing.get(listId)?.catch(() => {});
    const list = listsOf(sync.workspace).find(each => each.id === listId);
    if (!list) throw new SharedListError('missing');
    if (isSharedList(list)) {
      if (invitee) await invite(list.sharedId, invitee.email, invitee.role);
      return list.sharedId;
    }
    if (!list.sharing) {
      // Said before anything changes: a list too large to be shared stays as it is.
      if (!sharedListFits(contentOf(list))) throw new SharedListError('too-large');
      let keys;
      try { keys = await accountKeys(); } catch (error) { throw sharedListError(error); }
      // The workspace notes what is being done first, so a device that stops in the middle finishes it later.
      // `hold` says the list is shared for an invite: without anyone invited it is taken back, not finished.
      const note = { id: uid(), shared: { owner, signingKey: keys.signingPublicKey, epoch: 1 }, ...(invitee ? { hold: true, at: now() } : {}) };
      if (!edit(workspace => changeListById(workspace, listId, each => each.sharing || isSharedList(each) ? each : { ...each, sharing: note }))) throw new SharedListError('not-saved');
    }
    return /** @type {Promise<string>} */ (finishSharing(listId, invitee));
  }

  // Deletes a shared list this account owns from the server, then empties its image folder on a best-effort
  // basis. Deleting the DB row first ensures a failed delete or concurrent handover never leaves a live list
  // with wiped images; any leftover files are reclaimed by clear-orphan-images.
  async function removeFromServer(sharedId) {
    const { error } = await client.rpc('noticas_delete_shared_list', { p_id: sharedId }).then(answer => answer, failure => ({ error: failure }));
    if (error) throw sharedListError(error);
    if (images) await images.empty(sharedId).catch(() => {});
  }

  /**
   * Carries on with sharing a list that carries a note: makes the shared list unless an earlier attempt did,
   * invites `invitee` when there is one, puts the pictures into the list's folder, and only then turns the
   * person's list into a pointer. Resolves with the shared list's ID, or with null when the list was taken back.
   * @returns {Promise<string | null>}
   */
  function finishSharing(listId, invitee) {
    const running = sharing.get(listId);
    if (running) return running;
    const work = (async () => {
      const find = () => listsOf(sync.workspace).find(each => each.id === listId);
      const noted = find();
      if (!noted?.sharing || isSharedList(noted)) throw new SharedListError('missing');
      const { id, hold, at } = noted.sharing;
      const forget = () => edit(workspace => changeListById(workspace, listId, ({ sharing: _, ...each }) => each));
      const invited = () => Boolean(find()?.sharing?.shared.members?.length);
      // Takes the list back: the shared list made for it is deleted, and the person's list, which still holds
      // its items, loses its note.
      const takeBack = async () => {
        await removeFromServer(id);
        const entry = lists.get(id);
        if (entry) entry.kept = true;
        if (!forget()) throw new SharedListError('not-saved');
      };
      held.add(id);
      try {
        const { container } = open(id);
        await container.load();
        if (hold && !invitee && !invited()) {
          // Shared for an invite that never went through. A note this young may be another device still at it.
          if (now() - (at ?? 0) >= ABANDONED) await takeBack();
          return null;
        }
        let started = null;
        if (!container.known) {
          const { rows } = await fetchHeads();
          if (rows.has(id)) {
            // An earlier attempt made the list. It is read back like any other.
            await container.check({ round: {} });
            if (!container.known) throw container.status.error ?? new SharedListError('offline');
          } else {
            const current = find();
            const content = contentOf(current);
            if (!sharedListFits(content)) { forget(); throw new SharedListError('too-large'); }
            const keys = await accountKeys();
            const { key, epoch } = await newListKey();
            const revision = uid();
            const grant = await makeListGrant({
              listKey: key, signingKey: keys.signingKey, listId: id, epoch, ownerId: owner, recipientId: owner, recipientPublicKey: keys.publicKey, role: 'owner',
            });
            const { error } = await client.rpc('noticas_create_shared_list', {
              p_id: id, p_revision: revision, p_ciphertext: await encryptSharedList(key, { listId: id, revision, generation: 1, epoch }, content),
              p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
            });
            if (error) {
              // Refused for good, as at the limit on shared lists: the list stays the person's own.
              if (error.code) forget();
              throw error;
            }
            container.seed({ content, revision, generation: 1 });
            started = current.tasks;
          }
        }
        // The list exists, so its folder takes the pictures: before anyone else is given the list, and before
        // the workspace lets go of the items.
        let copied = false;
        const pictures = async () => {
          if (images) await images.copy(container.content.tasks, id);
          copied = true;
        };
        if (invitee) {
          try {
            await invite(id, invitee.email, invitee.role, pictures);
          } catch (error) {
            // Nobody else is on the list, so it is not left shared with no one.
            if (hold && !invited()) await takeBack().catch(() => {});
            throw error;
          }
        }
        if (!copied) await pictures();
        const current = find();
        if (!current || isSharedList(current)) return id;
        const { sharing: note, tasks, ...rest } = current;
        const reminders = ownReminders(tasks);
        const pointer = { ...rest, tasks: [], sharedId: id, shared: note.shared, ...(Object.keys(reminders).length ? { reminders } : {}) };
        if (!edit(workspace => changeListById(workspace, listId, () => pointer))) throw new SharedListError('not-saved');
        // What changed in the list while it was being shared goes into the shared list too.
        const before = started ?? container.content.tasks;
        if (!same(tasks.map(withoutReminder), before.map(({ at: _, ...item }) => withoutReminder(item)))) carry(id, before.map(({ at: _, ...item }) => item), tasks);
        return id;
      } catch (error) {
        throw sharedListError(error);
      } finally {
        held.delete(id);
        sharing.delete(listId);
        track(sync.workspace);
        tell();
      }
    })();
    sharing.set(listId, work);
    return work;
  }

  // The list in the workspace that stands for a shared list this account owns.
  const owned = sharedId => {
    const holder = holderOf(sync.workspace, sharedId);
    if (!holder || pinnedOf(holder).owner !== owner) throw new SharedListError('not-owner');
    return holder;
  };
  const ask = async request => {
    let answer;
    try { answer = await request; } catch (error) { throw sharedListError(error); }
    if (answer.error) throw sharedListError(answer.error);
    return answer.data;
  };

  /**
   * Gives someone with an account a shared list this account owns. The key the server names for them is trusted
   * the first time and kept in the owner's record of the people on the list; a different key later is refused.
   * `before` runs once the address is known to be someone the list can go to, and before they are given it.
   * An invite that fails leaves nothing behind: the invite on the server is cancelled and the person is not
   * kept in the owner's record, so they don't show as someone the list was shared with.
   * Says 'pending' for an address that has no account yet, and 'already' for someone the list was given to before.
   * @param {string} sharedId @param {string} email @param {string} [role] @param {() => Promise<void>} [before]
   * @returns {Promise<'pending' | 'already' | undefined>}
   */
  async function invite(sharedId, email, role = 'editor', before) {
    const holder = owned(sharedId);
    // Said before the server is asked anything: an invite that fails further down is cancelled, and the invites
    // that came with a list wait for its new key instead.
    if (takingOver(sharedId)) throw new SharedListError('not-ready');
    const address = String(email).trim().toLowerCase();
    const record = pinnedOf(holder).members ?? [];
    let found;
    try {
      [found] = await ask(client.rpc('noticas_invite_to_list', { p_list_id: sharedId, p_email: address, p_role: role })) ?? [];
    } catch (error) {
      // Asked a second time after the grant was stored, or for someone already on the list.
      if (/** @type {any} */ (error).code === 'already' && record.some(member => member.email === address)) return 'already';
      throw error;
    }
    // An invite that was waiting for this address to have an account goes on waiting whatever fails here: the
    // person may have said yes already, and the owner's next look tries again. Only a new invite is cancelled.
    const waited = record.some(each => each.pending && each.email === address);
    const cancel = () => waited ? Promise.resolve()
      : client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: address }).then(() => {}, () => {});
    if (!found?.user_id || !isAccountPublicKey(found.public_key)) {
      // Nobody uses Noticas with that address yet. The invite stays open on the server, and the owner's record
      // names the address without an account or a key: the grant is made once someone signs up with it.
      const recorded = record.find(member => member.email === address);
      if (recorded) {
        if (recorded.pending && recorded.emailed === undefined) await soon(emailInvite(sharedId, address));
        return 'pending';
      }
      const waiting = { id: inviteId(address), email: address, role, pending: now() };
      const saved = edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => (
        { ...pinned, members: [...members.filter(each => each.email !== address), waiting] })));
      if (!saved) {
        await cancel();
        throw new SharedListError('not-saved');
      }
      await soon(emailInvite(sharedId, address));
      return 'pending';
    }
    const known = [...pointersOf(sync.workspace).map(({ list }) => list.shared), pinnedOf(holder)]
      .flatMap(pinned => pinned.members ?? []).find(member => !member.pending && (member.id === found.user_id || member.email === address));
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw new SharedListError('key-changed');
    }
    const member = { id: found.user_id, email: address, role, publicKey: found.public_key };
    // Everything that can fail on this device is done before anything is recorded.
    let granted, grant;
    try {
      const keys = await accountKeys();
      granted = await lists.get(sharedId)?.container.grant({ round: {} });
      if (granted?.role !== 'owner') throw new SharedListError('not-owner');
      grant = await makeListGrant({
        listKey: granted.key, signingKey: keys.signingKey, listId: sharedId, epoch: granted.epoch, ownerId: owner, recipientId: member.id,
        recipientPublicKey: member.publicKey, role,
      });
      if (before) await before();
    } catch (error) {
      await cancel();
      throw sharedListError(error);
    }
    // The owner's record says who is on the list; the grant on the server follows it.
    // An address that was waiting for an account is the same person: the entry made for the address gives way.
    const previous = record.find(each => each.id === member.id || each.email === address);
    const keep = entry => edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => {
      const next = [...members.filter(each => each.id !== member.id && each.email !== address), ...(entry ? [entry] : [])];
      return next.length ? { ...pinned, members: next } : pinned;
    }));
    if (!keep(member)) {
      await cancel();
      throw new SharedListError('not-saved');
    }
    try {
      await ask(client.rpc('noticas_add_list_member', {
        p_list_id: sharedId, p_user_id: member.id, p_epoch: granted.epoch, p_role: role, p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
      }));
    } catch (failure) {
      const error = /** @type {any} */ (failure);
      if (error.code === 'offline') {
        // The request may have reached the server. The record is undone only on a clear answer that the grant
        // is not there: a person who holds a grant is never left out of the owner's record.
        let rows;
        try { rows = await ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId).eq('user_id', member.id)); } catch { throw error; }
        if (rows?.length) {
          tellInvited(sharedId, member.id, previous);
          return;
        }
      }
      keep(previous);
      await cancel();
      throw error;
    }
    tellInvited(sharedId, member.id, previous);
  }

  /**
   * Tells someone just given a grant about it while Noticas is closed. Someone who said yes before the grant
   * existed is waiting for the list, and is told that it is there; anyone else is told that they were invited,
   * by a push to their browsers. The server knows which of the two is due, and sends neither twice.
   * @param {string} sharedId @param {string} userId @param {{ pending?: number } | undefined} previous
   */
  function tellInvited(sharedId, userId, previous) {
    if (previous?.pending) notify(sharedId, 'ready', userId);
    notify(sharedId, 'invited', userId);
  }

  // How often the owner's device asks whether an invited address has an account by now.
  const EMAIL_WAIT = 6_000;
  // The invite doesn't wait long for its email: past this, the answer is recorded when it comes.
  const soon = work => /** @type {Promise<void>} */ (new Promise(resolve => {
    const timer = setTimeout(resolve, EMAIL_WAIT);
    /** @type {any} */ (timer).unref?.();
    work.finally(() => { clearTimeout(timer); resolve(); });
  }));
  const emailsAsked = new Set();
  /**
   * Asks the server to email someone invited at an address that has no account: who invited them and where to
   * sign up. The server decides whether an email goes, since an address gets few of them and can ask for none.
   * The owner's record keeps the answer, `emailed` true or false, so it is asked once; without an answer it is
   * asked again the next time Noticas is opened. Never fails: the invite stands without its email.
   */
  async function emailInvite(sharedId, address) {
    const key = `${sharedId}:${address}`;
    if (emailsAsked.has(key) || !client.functions) return;
    emailsAsked.add(key);
    try {
      const { data, error } = await client.functions.invoke('invite-email', { body: { listId: sharedId, email: address } });
      if (error || typeof data?.sent !== 'boolean') return;
      edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({
        ...pinned, members: members.map(member => member.id === inviteId(address) && member.pending ? { ...member, emailed: data.sent } : member),
      })));
    } catch { /* Asked again another time. */ }
  }

  const noticesAsked = new Set();
  /**
   * Asks the server to tell the other person that an invite moved on while they were not looking: `accepted`
   * tells a list's owner that this account said yes and waits for the list, `ready` tells `userId` that the
   * list they had said yes to is theirs now, `asked` tells `userId` that this account asks them to take the
   * list over, and `invited` tells `userId` that this account just invited them. The server decides whether
   * anyone is told, and tells them once. Asked once each time Noticas is open, except `asked` and `invited`,
   * which are asked for each request and each grant, and never fails.
   */
  function notify(sharedId, notice, userId) {
    const key = `${notice}:${sharedId}:${userId ?? ''}`;
    if ((notice !== 'asked' && notice !== 'invited' && noticesAsked.has(key)) || !client.functions) return;
    noticesAsked.add(key);
    void Promise.resolve().then(() => client.functions.invoke('invite-email', { body: { listId: sharedId, notice, ...(userId ? { userId } : {}) } }))
      .then(() => {}, () => {});
  }

  const ASK_AGAIN = 60_000;
  const settling = new Map();
  /**
   * Carries on with the invites of an owned list that wait for their address to have an account: an invite that
   * is no longer open, because it was declined or ran out, goes from the owner's record, and an address someone
   * has signed up with since gets its grant, as if it had just been invited. Safe to run at any time.
   */
  function settleInvites(sharedId) {
    const running = settling.get(sharedId);
    if (running) return running;
    const work = (async () => {
      const waiting = () => (pointerOf(sync.workspace, sharedId)?.shared.members ?? []).filter(member => member.pending && !member.removing);
      if (!waiting().length) return;
      const rows = await ask(client.from('noticas_list_invites').select('email,accepted_by,expires_at').eq('list_id', sharedId)) ?? [];
      const open = new Set(rows.filter(row => new Date(row.expires_at).getTime() > now()).map(row => row.email));
      const closed = new Set(waiting().filter(member => !open.has(member.email)).map(member => member.id));
      if (closed.size) {
        edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({ ...pinned, members: members.filter(member => !closed.has(member.id)) })));
        tell();
      }
      for (const member of waiting()) {
        try { await invite(sharedId, member.email, member.role); } catch { /* Asked again later. */ }
      }
    })().catch(() => {}).finally(() => settling.delete(sharedId));
    settling.set(sharedId, work);
    return work;
  }
  // After each look at the server, at most once a minute for each list.
  function considerInvites(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!rotates || stopped || !entry || !pointer || pointer.shared.owner !== owner || held.has(sharedId)) return;
    if (!(pointer.shared.members ?? []).some(member => member.pending && !member.removing)) return;
    if (takingOver(sharedId) || now() - (entry.asked ?? -Infinity) < ASK_AGAIN) return;
    entry.asked = now();
    void settleInvites(sharedId);
  }

  /** The people an owned list is shared with, from the owner's record, and whether each has accepted. */
  async function people(sharedId) {
    const record = pinnedOf(owned(sharedId)).members ?? [];
    /** @type {any[] | null} */
    let rows = null;
    const [called] = await Promise.all([
      names(sharedId),
      ask(client.from('noticas_list_members').select('user_id,accepted_at').eq('list_id', sharedId)).then(found => { rows = found; }, () => { /* Shown without it. */ }),
    ]);
    return record.map(({ id, email, role, removing, pending, emailed }) => {
      const row = rows?.find(each => each.user_id === id);
      const state = removing ? 'removing' : pending ? 'pending' : !rows ? 'unknown' : !row ? 'missing' : row.accepted_at ? 'accepted' : 'invited';
      // Someone invited before they have an account: whether Noticas emailed them about it.
      if (state === 'pending') return { id, email, role, state, emailed: emailed === true };
      // The server names only people who have accepted the list.
      const name = called.get(id);
      return { id, email, role, state, ...(name ? { name } : {}) };
    });
  }

  /**
   * What the people on a shared list chose to be called, by account, for those who have a name and whom the
   * server names to this account: the list's owner, and once this account has accepted the list, everyone else
   * who has. Empty when it can't be asked. A name is not checked by anyone: the address is who they are.
   * @returns {Promise<Map<string, string>>}
   */
  async function names(sharedId) {
    try {
      const rows = await ask(client.rpc('noticas_list_names', { p_list_id: sharedId }));
      return new Map((rows ?? []).flatMap(row => {
        const name = accountName(row?.name);
        return name && typeof row.user_id === 'string' ? [[row.user_id, name]] : [];
      }));
    } catch { return new Map(); }
  }

  /**
   * The people this account gave a list it owns to at `epoch`, as the grants on the server prove them: a grant
   * counts only when this account's own signing key signed it, over the public key it names, so the server can
   * put nobody into the owner's record. The key and address come from the owner's records of their other lists
   * when those know the person, and otherwise from the server, whose key is then checked by the signature and
   * whose address only labels the person. People in `known` are left out.
   * @returns {Promise<{ id: string, email: string, role: string, publicKey: string }[]>}
   */
  async function provenPeople(sharedId, epoch, known = new Set()) {
    const rows = await ask(client.from('noticas_list_members').select('user_id,epoch,role,wrapped_key,signature').eq('list_id', sharedId)) ?? [];
    const others = rows.filter(row => row.user_id !== owner && row.epoch === epoch && !known.has(row.user_id));
    if (!others.length) return [];
    const [found, keys] = await Promise.all([ask(client.rpc('noticas_list_people_keys', { p_list_id: sharedId })), accountKeys()]);
    const pinned = pointersOf(sync.workspace).flatMap(({ list }) => list.shared.members ?? []).filter(member => !member.pending);
    const people = [];
    for (const row of others) {
      const before = pinned.find(member => member.id === row.user_id);
      const told = (found ?? []).find(each => each.user_id === row.user_id);
      const publicKey = before?.publicKey ?? told?.public_key;
      const email = before?.email ?? (typeof told?.email === 'string' ? told.email.trim().toLowerCase() : '');
      if (!isAccountPublicKey(publicKey) || !email) continue;
      try {
        await verifyListGrant({
          ownerSigningKey: keys.signingPublicKey, listId: sharedId, ownerId: owner, recipientId: row.user_id, recipientPublicKey: publicKey,
          epoch, role: row.role, wrappedKey: row.wrapped_key, signature: row.signature,
        });
      } catch { continue; }
      people.push({ id: row.user_id, email, role: row.role, publicKey });
    }
    return people;
  }

  /**
   * Puts back into the owner's record of a list anyone its grants prove this account gave the list's current key
   * to, whom the record doesn't name: the record lost them, as when the workspace came back from a copy made
   * before they were added. Another of the owner's devices puts someone into the record before it gives them a
   * grant, so only a device whose workspace is as the cloud has it does this, and the person it puts back is one
   * that device's own record would name. Resolves with whether anyone was put back.
   */
  async function completeRecord(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!entry?.epoch || !pointer || pointer.shared.owner !== owner || takingOver(sharedId) || !sync.inStep) return false;
    // Only the grants of the key version this device has pinned count: one the owner signed for an older version may
    // be for someone they have removed since, which a server showing that older version would bring back.
    const pinned = Math.max(pointer.shared.epoch, floors.get(sharedId) ?? 1);
    if (entry.epoch !== pinned) return false;
    const named = new Set((pointer.shared.members ?? []).filter(member => !member.pending).map(member => member.id));
    const people = await provenPeople(sharedId, pinned, named);
    if (!people.length || !sync.inStep || lists.get(sharedId) !== entry) return false;
    const current = pointerOf(sync.workspace, sharedId)?.shared.members ?? [];
    const missing = people.filter(person => !current.some(member => member.id === person.id));
    if (!missing.length) return false;
    // An address that was waiting for an account is the person who has one now.
    const saved = edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({
      ...pinned, members: [...members.filter(member => !missing.some(person => person.id === member.id || (member.pending && person.email === member.email))), ...missing],
    })));
    if (saved) tell();
    return saved;
  }
  // After each look at the server, every few minutes for each list this account owns.
  function considerRecord(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!rotates || stopped || !entry || !pointer || pointer.shared.owner !== owner || held.has(sharedId) || !sync.inStep) return;
    if (now() - (entry.recorded ?? -Infinity) < RECORD_AGAIN) return;
    entry.recorded = now();
    completeRecord(sharedId).catch(() => {});
  }

  /** Changes of key under way, one for each list. @type {Map<string, Promise<boolean>>} */
  const rotating = new Map();

  /**
   * Changes the key of a list this account owns, so that nobody who has gone from it holds the key to what is
   * written from now on: the contents go up under a new key with the next epoch, with a new grant for everyone
   * who stays, in one step on the server. The people in the owner's record marked `removing` are taken off the
   * list in that same step.
   *
   * The owner's record decides who gets the new key, never the server's rows: a grant goes only to someone in
   * the record, to the public key saved there. Someone on the server's list the record doesn't know was added
   * by another of the owner's devices a moment ago, and the change waits for that record to arrive.
   *
   * Resolves with whether the key was changed. False means not now: this device holds changes it has not sent,
   * someone saved in between, or the record is behind. Whatever made the change due is still there for the next
   * round to try again.
   * @returns {Promise<boolean>}
   */
  function rotate(sharedId) {
    const running = rotating.get(sharedId);
    if (running) return running;
    const work = (async () => {
      const entry = lists.get(sharedId);
      const record = pinnedOf(owned(sharedId)).members ?? [];
      if (!entry) throw new SharedListError('missing');
      const { container } = entry;
      const granted = await container.grant({ round: {} });
      // A list that was handed to this account has its first change of key made with the key the account was
      // given as someone on the list: the new key is its own to give out.
      const handed = pins(sharedId)?.handedOver;
      if (granted?.role !== 'owner' && !(granted && handed?.epoch === granted.epoch)) throw new SharedListError('not-owner');
      const [rows, invited, keys] = await Promise.all([
        ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId)),
        ask(client.from('noticas_list_invites').select('email,accepted_by').eq('list_id', sharedId)),
        accountKeys(),
      ]);
      const onList = new Set((rows ?? []).map(row => row.user_id));
      if ([...onList].some(id => id !== owner && !record.some(member => member.id === id))) {
        // Someone the owner's own signature gave the key to, whom the record has lost, is put back for the next
        // round; anyone else waits for the record to arrive from another of the owner's devices.
        await completeRecord(sharedId).catch(() => false);
        return false;
      }
      const going = record.filter(member => member.removing);
      const staying = record.filter(member => !member.removing && onList.has(member.id));
      // People in the record who are neither on the list nor invited to it have gone on their own.
      const asked = member => (invited ?? []).some(invite => invite.email === member.email || invite.accepted_by === member.id);
      const left = record.filter(member => !member.removing && !onList.has(member.id) && !asked(member));
      // The record lets go of the people who are off the list.
      const forget = () => {
        const gone = new Set([...going, ...left].map(member => member.id));
        if (!gone.size) return;
        edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => {
          // A record left empty says that the list had people on it and has none now: it is then taken back.
          return { ...pinned, members: members.filter(member => !gone.has(member.id)) };
        }));
        tell();
      };
      // Another of the owner's devices has already changed the key and taken these people off: only this
      // device's record was behind.
      // Nobody is left once these people are let go of, and nobody has to be taken off: the list needs no new
      // key, since it is about to be its owner's own again.
      const empties = record.length === going.length + left.length;
      if ((!entry.due || empties) && !going.some(member => onList.has(member.id))) {
        forget();
        await takeBack(sharedId);
        return true;
      }
      const next = await newListKey(granted.epoch + 1);
      const grants = await Promise.all([{ id: owner, publicKey: keys.publicKey, role: 'owner' }, ...staying].map(async person => {
        const grant = await makeListGrant({
          listKey: next.key, signingKey: keys.signingKey, listId: sharedId, epoch: next.epoch, ownerId: owner, recipientId: person.id,
          recipientPublicKey: person.publicKey, role: person.role,
        });
        return { user_id: person.id, role: person.role, wrapped_key: grant.wrappedKey, signature: grant.signature };
      }));
      // The contents go up whole, so they are taken only when this device holds nothing the server lacks. They
      // are read here, after everything that takes time, and the server refuses them if someone saved since.
      const expected = container.syncedRevision;
      const content = container.content;
      if (!expected || !content || lists.get(sharedId) !== entry || stopped) return false;
      const revision = uid();
      const generation = container.generation + 1;
      const answer = await client.rpc('noticas_rotate_list_key', {
        p_id: sharedId, p_expected_revision: expected, p_new_revision: revision, p_new_epoch: next.epoch,
        p_ciphertext: await encryptSharedList(next.key, { listId: sharedId, revision, generation, epoch: next.epoch }, content),
        p_grants: grants, p_removed: going.map(member => member.id),
      }).then(result => result, failure => ({ data: null, error: failure }));
      if (answer.error) {
        // The people on the list changed while this was being put together. The next round reads them again.
        if (answer.error.code === 'NS001') return false;
        throw sharedListError(answer.error);
      }
      // The server answers with the row as it stands when someone saved in between.
      if (Array.isArray(answer.data) ? answer.data.length : answer.data) return false;
      entry.due = false;
      forget();
      // The floor rises with the key, so this device never accepts the old one again; the list is then read
      // back under the new key like any other change.
      raiseFloor(sharedId, next.epoch);
      sync.wake();
      tell();
      await takeBack(sharedId);
      return true;
    })().finally(() => rotating.delete(sharedId));
    rotating.set(sharedId, work);
    return work;
  }

  // The pointer of a list this account owns whose record says that it had people on it and has none now.
  const alone = sharedId => {
    const pointer = pointerOf(sync.workspace, sharedId);
    return pointer && pointer.shared.owner === owner && Array.isArray(pointer.shared.members) && !pointer.shared.members.length ? pointer : null;
  };
  const takingBack = new Map();
  /**
   * Takes back a list this account owns once nobody else is on it: the list is the owner's own again, where it
   * was, with its items, its pictures and what was deleted in it, and the shared list is deleted from the server.
   * It is done only when this device holds the list as the server has it and the server shows nobody else on it.
   * The workspace takes the list first, with a note that the shared list is still to be deleted, so a device that
   * stops in between loses nothing and finishes later. Resolves with whether the list was taken back.
   * @returns {Promise<boolean>}
   */
  function takeBack(sharedId) {
    const running = takingBack.get(sharedId);
    if (running) return running;
    const entry = lists.get(sharedId);
    if (!rotates || stopped || !entry || !alone(sharedId) || held.has(sharedId)) return Promise.resolve(false);
    held.add(sharedId);
    const work = (async () => {
      const { container } = entry;
      // One look at the server at least: after a change of key the list is read back under the new one first.
      for (let round = 0; round < 3 && (!round || !container.syncedRevision); round++) await container.check({ round: {} });
      const [rows, heads] = await Promise.all([ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId)), fetchHeads()]);
      const content = container.content;
      const pointer = alone(sharedId);
      if (!pointer || !content || !container.syncedRevision || heads.rows.get(sharedId)?.revision !== container.syncedRevision) return false;
      if ((rows ?? []).some(row => row.user_id !== owner) || lists.get(sharedId) !== entry || stopped) return false;
      const at = now();
      // What was deleted in the list comes along unless the workspace has no room for it.
      const fits = deletions => validateState(stampVersion(takenBack(sync.workspace, sharedId, content, at, deletions)));
      const deletions = fits(true);
      if (!deletions && !fits(false)) return false;
      // The pictures go into the owner's own folder before the list's folder goes, every one of them.
      const items = [...content.tasks, ...deletions ? content.trash.flatMap(each => [each.entity, ...each.children ?? []]) : []];
      if (images?.take) await images.take(items, sharedId, { all: true });
      if (!alone(sharedId) || content !== container.content) return false;
      entry.kept = true;
      if (!edit(workspace => takenBack(workspace, sharedId, content, at, deletions))) {
        entry.kept = false;
        return false;
      }
      // The owner's other devices hear that the list is their own again before they can find the shared list
      // gone, so it never leaves their boards in between: the workspace goes up first. When it can't, the shared
      // list stays for the next start of the app to delete.
      for (let tries = 0; tries < 5 && !sync.syncedRevision && !stopped; tries++) await sync.refresh();
      if (!sync.syncedRevision || stopped) return true;
      await removeFromServer(sharedId);
      edit(workspace => changeListById(workspace, pointer.id, ({ sharing, ...list }) => sharing?.id === sharedId ? list : { ...list, sharing }));
      return true;
    })().catch(() => false).finally(() => {
      takingBack.delete(sharedId);
      held.delete(sharedId);
      track(sync.workspace);
      tell();
    });
    takingBack.set(sharedId, work);
    return work;
  }

  // How long a change of key that didn't go through waits before a round tries it again.
  const ROTATE_AGAIN = 10_000;
  // After each look at the server: a list of this account's whose key is due for a change gets one. It is due
  // when the server says someone has gone from it, and when the owner's record says someone is to be removed.
  function considerRotation(sharedId) {
    const entry = lists.get(sharedId);
    if (!rotates || stopped || !entry || rotating.has(sharedId) || held.has(sharedId)) return;
    const holder = pointerOf(sync.workspace, sharedId);
    if (!holder || holder.shared.owner !== owner) return;
    const due = entry.due || (holder.shared.members ?? []).some(member => member.removing);
    if (!due && !alone(sharedId)) return;
    if (now() - (entry.rotated ?? -Infinity) < ROTATE_AGAIN) return;
    // A list nobody else is on any more is taken back; one that people have gone from gets a new key first.
    (due ? rotate(sharedId) : takeBack(sharedId)).then(done => { entry.rotated = done ? undefined : now(); }, () => { entry.rotated = now(); });
  }

  /**
   * Takes someone off a list this account owns. The owner's record says so first, so the removal is finished by
   * whichever of the owner's devices is next able to, also after this one stops; then the list's key is changed
   * with them left out, which is what takes them off on the server. Resolves with whether that is done: false
   * means it waits, and `people` shows them as being removed until it is.
   */
  async function remove(sharedId, memberId) {
    const record = pinnedOf(owned(sharedId)).members ?? [];
    const member = record.find(each => each.id === memberId);
    if (!member) return true;
    if (member.pending) {
      // Nobody holds a key for an address that has no account: the invite is cancelled, and that is all.
      await settling.get(sharedId);
      await ask(client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: member.email }));
      const current = (pinnedOf(owned(sharedId)).members ?? []).find(each => each.email === member.email);
      // Someone signed up with the address and got their grant meanwhile: they are removed like anyone else.
      if (current && !current.pending) return remove(sharedId, current.id);
      if (!edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({ ...pinned, members: members.filter(each => each.id !== memberId) })))) throw new SharedListError('not-saved');
      tell();
      await takeBack(sharedId);
      return true;
    }
    const marked = edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({
      ...pinned, members: members.map(member => member.id === memberId && !member.removing ? { ...member, removing: now() } : member),
    })));
    if (!marked) throw new SharedListError('not-saved');
    // A change of key that was already under way may have read the record before it said so.
    await rotating.get(sharedId)?.catch(() => {});
    try { await rotate(sharedId); } catch { /* It waits for the next round. */ }
    // The list may be the owner's own again by now, when this was the last person on it.
    const holder = holderOf(sync.workspace, sharedId);
    const done = !holder || !(pinnedOf(holder).members ?? []).some(member => member.id === memberId);
    if (!done) sync.wake();
    return done;
  }

  /**
   * Takes this account off a list someone else shared with it: the list goes from the board on all the person's
   * devices and nothing of it is kept; everyone else keeps it. What this device changed and had not sent goes
   * to the list first.
   */
  /**
   * @param {string} sharedId
   * @param {{ dropUnsent?: boolean }} [options] `dropUnsent` when the person has been told that what this device
   *   changed can't be sent, and leaves without it
   */
  async function leave(sharedId, { dropUnsent = false } = {}) {
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer) throw new SharedListError('missing');
    if (pointer.shared.owner === owner) throw new SharedListError('owner-stays');
    held.add(sharedId);
    try {
      const entry = lists.get(sharedId);
      // What this device changed goes to the list first, since nothing of it is kept once the person has left. While
      // it can't be sent for want of a connection, they stay on the list. When it can't be sent otherwise, as when
      // the server refuses it or the list can't be read, they are told, and can then leave without it.
      for (let round = 0; round < 3 && entry?.container.hasPendingChanges; round++) await entry.container.check({ round: {} });
      if (entry?.container.hasPendingChanges && online && !online()) throw new SharedListError('unsent');
      if (entry?.container.hasPendingChanges && !dropUnsent) throw new SharedListError('unsent-stuck');
      await ask(client.rpc('noticas_leave_list', { p_list_id: sharedId }));
      // The person chose to let go of it: no copy is made, and no notice follows.
      if (entry) entry.kept = true;
      if (!edit(workspace => changeList(workspace, sharedId, () => null))) throw new SharedListError('not-saved');
    } finally {
      held.delete(sharedId);
      track(sync.workspace);
      tell();
    }
  }

  /**
   * The people this account can ask to take over a list it owns, the person longest on it first: those who have
   * accepted it and can edit, as the server names them, and only people the owner's record knows. Whether a list
   * fits in their limits is theirs to find out when they say yes, so nothing here says it.
   * @returns {Promise<{ id: string, email: string, name: string, signingKey: string }[]>}
   */
  async function heirs(sharedId) {
    const pointer = owned(sharedId);
    if (!isSharedList(pointer)) return [];
    const [rows, called] = await Promise.all([
      ask(client.rpc('noticas_list_heir', { p_list_id: sharedId })).then(found => found ?? []), names(sharedId),
    ]);
    const record = pinnedOf(owned(sharedId)).members ?? [];
    return rows.flatMap(row => {
      const member = isAccountPublicKey(row?.signing_key) && record.find(each => each.id === row.user_id && !each.pending && !each.removing);
      return member ? [{ id: member.id, email: member.email, name: called.get(member.id) ?? '', signingKey: row.signing_key }] : [];
    });
  }
  /** The first of `heirs`, the person longest on the list who can be asked, or null when nobody can. */
  async function heir(sharedId) {
    return (await heirs(sharedId))[0] ?? null;
  }

  function requests(round = {}) {
    if (!requestRounds.has(round)) {
      requestRounds.set(round, ask(client.from('noticas_list_handover_requests')
        .select('list_id,from_owner,to_user,epoch,payload,signature,expires_at,accepted_at,declined_at'))
        .then(rows => new Map((rows ?? []).map(row => [row.list_id, row]))));
    }
    return requestRounds.get(round);
  }
  const RENEW_AGAIN = 60_000;

  /**
   * The request to take over a list this account owns, as the server has it: who was asked (`to`, with their
   * `email` and `name`), until when (`expires`, in milliseconds), and whether they said yes (`accepted`), said no
   * (`declined`) or let it run out (`expired`). Null when there is none.
   */
  async function handoverRequest(sharedId) {
    const holder = owned(sharedId);
    const [found, called] = await Promise.all([requests({}), names(sharedId)]);
    const row = found.get(sharedId);
    if (!row || row.from_owner !== owner) return null;
    remembered.set(sharedId, row);
    const member = (pinnedOf(holder).members ?? []).find(each => each.id === row.to_user);
    const expires = ms(row.expires_at) ?? 0;
    return {
      to: row.to_user, email: member?.email ?? '', name: called.get(row.to_user) ?? '', expires,
      accepted: Boolean(row.accepted_at), declined: Boolean(row.declined_at), expired: !row.declined_at && expires <= now(),
    };
  }

  /**
   * The shared lists this account owns as the server has them, by ID: also one handed to it that this device has
   * not followed yet, which its board still shows as someone else's.
   * @returns {Promise<string[]>}
   */
  async function ownedLists() {
    // A list in a shared category goes with its category, which doesn't change hands.
    const rows = await ask(client.from('noticas_shared_lists').select('id').eq('owner_id', owner).is('category_id', null));
    return (rows ?? []).map(row => row.id);
  }

  /** Takes back the request to take over a list this account owns. */
  async function withdrawHandover(sharedId) {
    await ask(client.rpc('noticas_withdraw_list_handover', { p_list_id: sharedId }));
    remembered.delete(sharedId);
    tell();
  }

  // Takes back a request that was declined or has run out, by the server's clock: one this device takes for run
  // out because its own clock is ahead stays. Resolves with whether it was taken back.
  async function endHandover(sharedId) {
    const ended = await ask(client.rpc('noticas_withdraw_list_handover', { p_list_id: sharedId, p_ended: true }));
    if (ended) {
      remembered.delete(sharedId);
      tell();
    }
    return ended === true;
  }

  // Signs a handover of a list this account owns to `to`, at the epoch of the grant this device holds and with
  // the people in the owner's record, and gives it to the server as the list's request.
  async function sendRequest(sharedId, granted, to, renewing = false) {
    let handover;
    try {
      const keys = await accountKeys();
      handover = await makeListHandover({
        signingKey: keys.signingKey, listId: sharedId, epoch: granted.epoch, fromOwner: owner, toOwner: to.id, toSigningKey: to.signingKey,
        members: pinnedOf(owned(sharedId)).members ?? [],
      });
    } catch (error) { throw sharedListError(error); }
    const { error } = await client.rpc('noticas_ask_to_take_list', {
      p_list_id: sharedId, p_to: to.id, p_epoch: granted.epoch, p_payload: handover.payload, p_signature: handover.signature,
      ...(renewing ? { p_renew: true } : {}),
    }).then(answer => answer, failure => ({ error: failure }));
    return error ?? null;
  }

  /**
   * Asks `heirId`, one of `heirs`, to take over a list this account owns, which is how its owner deletes it for
   * themself alone. The list stays theirs, on their board, until that person says yes; then it goes from the
   * board on all the owner's devices and the person is its owner. What this device changed and had not sent goes
   * to the list first, and a change of key that was due is made first, since a list changes hands at rest. The
   * owner's device signs the handover now: it names the person, the key they sign with as the server gives it,
   * trusted this once as a public key is when someone is invited, and the people on the list from the owner's
   * record. The person's device checks it before it offers it to them, and their yes sends back the signature
   * it checked. Asking someone else replaces an earlier request. The person is told, as a push or by email
   * (`notify`). Throws 'no-heir' when nobody can be asked, 'heir-changed' when `heirId` can't be asked now, and
   * 'not-now' when the list could not be brought to rest.
   */
  async function askToTakeOver(sharedId, heirId) {
    const pointer = owned(sharedId);
    if (!isSharedList(pointer)) throw new SharedListError('missing');
    const entry = lists.get(sharedId);
    if (!entry) throw new SharedListError('missing');
    held.add(sharedId);
    try {
      const { container } = entry;
      for (let attempt = 0; ; attempt++) {
        for (let round = 0; round < 3 && (!round || container.hasPendingChanges); round++) await container.check({ round: {} });
        if (entry.due || takingOver(sharedId) || (pinnedOf(owned(sharedId)).members ?? []).some(member => member.removing)) {
          await rotating.get(sharedId)?.catch(() => {});
          if (!await rotate(sharedId)) throw new SharedListError('not-now');
          // The list is read back under its new key.
          await container.check({ round: {} });
        }
        const everyone = await heirs(sharedId);
        if (!everyone.length) throw new SharedListError('no-heir');
        const next = everyone.find(each => each.id === heirId);
        if (!next) throw new SharedListError('heir-changed');
        let granted;
        try { granted = await container.grant({ round: {} }); } catch (error) { throw sharedListError(error); }
        if (granted?.role !== 'owner' || container.hasPendingChanges) throw new SharedListError('not-now');
        const error = await sendRequest(sharedId, granted, next);
        if (!error) {
          remembered.set(sharedId, { to_user: next.id });
          notify(sharedId, 'asked', next.id);
          break;
        }
        // Someone left or was added, or the key changed, while this was being put together: once more from the top.
        if (error.code !== 'NS001' || attempt >= 2) throw sharedListError(error);
      }
    } finally {
      held.delete(sharedId);
      track(sync.workspace);
      tell();
    }
  }

  // Whether a handover names the people in the owner's record now.
  const namesRecord = (payload, record) => {
    try {
      const key = members => members.map(member => member.pending === undefined ? `id:${member.id}` : `pending:${member.email}`).sort().join(',');
      return key(JSON.parse(payload).members) === key(record);
    } catch { return false; }
  };

  // The list has moved on from the handover of its request: its key changed, or its people. The owner's device
  // signs it again for the same person, which keeps the request's deadline and their yes, once the list is at
  // rest. One that can't be renewed now is tried again in a minute.
  async function renew(sharedId, row) {
    const entry = lists.get(sharedId);
    if (!entry || held.has(sharedId) || rotating.has(sharedId) || entry.due || takingOver(sharedId)) return;
    const record = pinnedOf(owned(sharedId)).members ?? [];
    if (record.some(member => member.removing) || entry.container.hasPendingChanges) return;
    const granted = await entry.container.grant({ round: {} });
    if (granted?.role !== 'owner' || entry.container.hasPendingChanges) return;
    // The key changed a moment ago and this device hasn't read the list under it yet: tried again next time.
    if (granted.epoch !== entry.epoch) {
      renewed.delete(sharedId);
      return;
    }
    if (row.epoch === granted.epoch && namesRecord(row.payload, record)) return;
    const to = (await heirs(sharedId)).find(each => each.id === row.to_user);
    if (to) await sendRequest(sharedId, granted, to, true);
  }

  /**
   * Checks a request to take over a list this account is on: the owner this device has pinned for the list
   * signed its handover exactly as it stands, to this account and the key it signs with. Throws otherwise.
   */
  async function checkRequest(sharedId, row) {
    const pin = pins(sharedId);
    if (!pin || pin.owner !== row.from_owner) throw new SharedListError('closed');
    const [handover, keys] = await Promise.all([
      openListHandover({ payload: row.payload, signature: row.signature, listId: sharedId, fromOwner: pin.owner, fromSigningKey: pin.signingKey }),
      accountKeys(),
    ]);
    if (handover.to !== owner || handover.epoch !== row.epoch || handover.signingKey !== keys.signingPublicKey) throw new SharedListError('closed');
  }

  // Says yes to a request this device has checked, with the handover and the signature it checked: the server
  // takes neither alone. Resolves with the server's answer: 'taken' when the list is this account's now,
  // 'waiting' when the owner's device has to sign it again.
  async function sayYes(sharedId, row) {
    await checkRequest(sharedId, row);
    taking.add(sharedId);
    let result;
    try {
      result = await ask(client.rpc('noticas_answer_list_handover', { p_list_id: sharedId, p_accept: true, p_signature: row.signature, p_payload: row.payload }));
      // Only a yes the server took counts as given: one that didn't reach it, or didn't fit, is given again.
      answered.set(sharedId, row.signature);
    } finally {
      if (result !== 'taken') taking.delete(sharedId);
    }
    if (result === 'taken') sync.wake();
    return result;
  }

  /**
   * After each look at the server, for a list with a request to take it over. On the owner's devices, a request
   * that was declined or ran out is taken back, and told about once the server has agreed that it ended, and one
   * the list has moved on from is signed again. On the devices of the person asked, a yes they gave that is
   * waiting for a newer handover is sent again once the owner's device has signed one, after this device has
   * checked it, and again a minute later when it didn't go through. One their limits stop is told about once,
   * and goes through by itself once they have made room, while the request lasts.
   */
  function considerHandover(sharedId, round) {
    if (!rotates || stopped || held.has(sharedId) || !lists.has(sharedId)) return;
    void requests(round).then(async found => {
      const row = found.get(sharedId);
      const pointer = pointerOf(sync.workspace, sharedId);
      if (!row || !pointer || stopped) return;
      remembered.set(sharedId, row);
      const open = !row.declined_at && (ms(row.expires_at) ?? 0) > now();
      if (row.from_owner === owner && pointer.shared.owner === owner) {
        const key = `${sharedId}:${row.to_user}:${row.expires_at}`;
        if (!open && !toldEnded.has(key) && now() - (endTried.get(key) ?? -Infinity) >= RENEW_AGAIN) {
          endTried.set(key, now());
          if (await endHandover(sharedId)) {
            toldEnded.add(key);
            const who = (pointer.shared.members ?? []).find(member => member.id === row.to_user)?.email ?? '';
            const name = lists.get(sharedId)?.container.content?.name ?? pointer.name ?? '';
            say({ kind: row.declined_at ? 'handover-declined' : 'handover-expired', sharedId, name, to: who });
            return;
          }
        }
        // Open as the server has it, or so it seems: a renewal never starts a request that has ended.
        if (!row.declined_at && now() - (renewed.get(sharedId) ?? -Infinity) >= RENEW_AGAIN) {
          renewed.set(sharedId, now());
          await renew(sharedId, row);
        }
      } else if (row.to_user === owner && row.accepted_at && open && answered.get(sharedId) !== row.signature
        && now() - (yesTried.get(sharedId) ?? -Infinity) >= RENEW_AGAIN) {
        yesTried.set(sharedId, now());
        try { await sayYes(sharedId, row); } catch (error) {
          const { code } = sharedListError(error);
          const key = `${sharedId}:${code}`;
          if (!['no-room', 'list-limit'].includes(code) || toldBlocked.has(key)) return;
          toldBlocked.add(key);
          const name = lists.get(sharedId)?.container.content?.name ?? pointer.name ?? '';
          say({ kind: 'take-over-blocked', sharedId, name, reason: code });
        }
      }
    }).catch(() => {});
  }

  /**
   * The lists others have shared with this account that it has not answered. Each is opened with its grant to
   * name it; what will be pinned for it is what the server names now, trusted this first time. A list said yes to
   * before it could be named goes on the board once it can be, in the category `chosenFor` gives for it if that
   * has room, or else in `categoryId`, or else the first with room.
   */
  async function invites(categoryId, chosenFor = (/** @type {string} */ _sharedId) => /** @type {string | undefined} */ (undefined)) {
    const [grants, asked] = await Promise.all([
      ask(client.from('noticas_list_members').select('list_id,epoch,role,wrapped_key,signature,accepted_at').eq('user_id', owner)),
      ask(client.from('noticas_list_invites').select('list_id,role,invited_by,accepted_by')).catch(() => []),
    ]);
    const known = new Set([...listsOf(sync.workspace).map(list => list.sharedId ?? list.sharing?.id), ...deletingIn(sync.workspace).keys()]);
    const offers = [];
    for (const grant of grants ?? []) {
      const sharedId = grant.list_id;
      if (known.has(sharedId)) continue;
      if (grant.role === 'owner') {
        try { await rebuildPointer(grant, categoryId); } catch { /* Tried again at the next look. */ }
        continue;
      }
      // A grant that is already accepted and has no list on the board is one this person said yes to before the
      // owner's device had made it: the list goes on the board now. A moment is left for a list that was just
      // accepted on another of the person's devices to arrive with the workspace instead.
      const accepted = grant.accepted_at ? new Date(grant.accepted_at).getTime() : null;
      if (accepted !== null && (!sync.inStep || now() - accepted < ADOPT_AFTER)) continue;
      try {
        const [row, signingKey, email, keys, called] = await Promise.all([
          ask(client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,ciphertext').eq('id', sharedId).maybeSingle()),
          ask(client.rpc('noticas_list_owner_signing_key', { p_list_id: sharedId })),
          ask(client.rpc('noticas_list_owner_email', { p_list_id: sharedId })).catch(() => null),
          accountKeys(),
          names(sharedId),
        ]);
        if (!row || row.epoch !== grant.epoch || !isAccountPublicKey(signingKey)) continue;
        const opened = await openListGrant({
          privateKey: keys.privateKey, listId: sharedId, ownerId: row.owner_id, ownerSigningKey: signingKey, recipientId: owner,
          recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
        });
        const { list } = await decryptSharedList(opened.key, { listId: sharedId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, grant.epoch);
        const content = readSharedList(list, now());
        const offer = {
          sharedId, name: content.name, kind: content.kind, count: content.tasks.length, role: grant.role, from: typeof email === 'string' ? email : '',
          fromName: called.get(row.owner_id) ?? '',
          shared: { owner: row.owner_id, signingKey, epoch: grant.epoch, ...(typeof email === 'string' && email ? { email } : {}), ...(grant.role === 'viewer' ? { viewer: true } : {}) },
        };
        if (accepted === null) offers.push(offer);
        else {
          const roomy = (/** @type {string | undefined} */ id) => sync.workspace.categories.find(each => (id === undefined || each.id === id) && each.lists.length < MAX_LISTS_PER_CATEGORY);
          const chosen = chosenFor(sharedId);
          const category = (chosen ? roomy(chosen) : undefined) ?? roomy(categoryId) ?? roomy(undefined);
          if (category && putOnBoard(offer, category.id)) say({ kind: 'joined', sharedId, name: offer.name, from: offer.from, fromName: offer.fromName });
        }
      } catch { /* An invite this device can't open is not offered. */ }
    }
    // An invite to this account's address that the owner's device has not turned into a grant yet, because the
    // account is newer than the invite. The list can't be named: only who sent the invite is known.
    const granted = new Set((grants ?? []).map(grant => grant.list_id));
    for (const invite of asked ?? []) {
      if (invite.invited_by === owner || known.has(invite.list_id) || granted.has(invite.list_id)) continue;
      const [from, called] = await Promise.all([
        ask(client.rpc('noticas_list_invite_sender', { p_list_id: invite.list_id })).catch(() => null), names(invite.list_id),
      ]);
      const waiting = invite.accepted_by === owner;
      // Still waiting for the owner's device: the owner is told, in case the first try never arrived.
      if (waiting) notify(invite.list_id, 'accepted');
      offers.push({
        sharedId: invite.list_id, unnamed: true, waiting, role: invite.role, from: typeof from === 'string' ? from : '',
        fromName: called.get(invite.invited_by) ?? '',
      });
    }
    // Requests to take over a list this account is on, once this device has checked that its owner signed them.
    const found = await requests({}).catch(() => new Map());
    for (const row of found.values()) {
      const pointer = pointerOf(sync.workspace, row.list_id);
      if (row.to_user !== owner || row.accepted_at || row.declined_at || (ms(row.expires_at) ?? 0) <= now() || !pointer) continue;
      try { await checkRequest(row.list_id, row); } catch { continue; }
      const called = await names(row.list_id);
      offers.push({
        handover: true, sharedId: row.list_id, name: lists.get(row.list_id)?.container.content?.name ?? pointer.name ?? '',
        from: pointer.shared.email ?? '', fromName: called.get(row.from_owner) ?? '', expires: ms(row.expires_at), request: row,
      });
    }
    return offers;
  }

  /**
   * A list this account owns that its workspace no longer points to, while the list is still on the server for
   * the people it is shared with: the pointer was lost. Once the workspace is as the cloud has it and the list
   * has been there a while, so that one another of the owner's devices is sharing has had time to arrive, the
   * pointer is made again: from the owner's own grant, which its own signing key signed, and with the people
   * whose grants it signed (provenPeople). Invites still waiting for an account are named by nothing the owner
   * signed, so they are cancelled rather than trusted, and the owner can invite those people again. The list
   * goes into the category the person has open, or else the first with room, and they are told.
   */
  async function rebuildPointer(grant, categoryId) {
    const sharedId = grant.list_id;
    const since = grant.accepted_at ? new Date(grant.accepted_at).getTime() : NaN;
    if (!rotates || stopped || !sync.inStep || !(now() - since >= ABANDONED)) return;
    if (held.has(sharedId) || awaited.has(sharedId) || deleting.has(sharedId) || takingBack.has(sharedId) || lists.has(sharedId)) return;
    const [row, keys] = await Promise.all([
      ask(client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,ciphertext').eq('id', sharedId).maybeSingle()), accountKeys(),
    ]);
    if (!row || row.owner_id !== owner || row.epoch !== grant.epoch) return;
    const opened = await openListGrant({
      privateKey: keys.privateKey, listId: sharedId, ownerId: owner, ownerSigningKey: keys.signingPublicKey, recipientId: owner,
      recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: 'owner', wrappedKey: grant.wrapped_key, signature: grant.signature,
    });
    const { list } = await decryptSharedList(opened.key, { listId: sharedId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, grant.epoch);
    const content = readSharedList(list, now());
    const members = await provenPeople(sharedId, row.epoch);
    if (holderOf(sync.workspace, sharedId) || deletingIn(sync.workspace).has(sharedId) || !sync.inStep || stopped) return;
    const category = sync.workspace.categories.find(each => each.id === categoryId && each.lists.length < MAX_LISTS_PER_CATEGORY)
      ?? sync.workspace.categories.find(each => each.lists.length < MAX_LISTS_PER_CATEGORY);
    if (!category) return;
    const pointer = {
      id: uid(), name: content.name, ...(content.kind ? { kind: content.kind } : {}), tasks: [], sharedId,
      shared: { owner, signingKey: keys.signingPublicKey, epoch: row.epoch, members },
    };
    if (!edit(workspace => holderOf(workspace, sharedId) ? workspace
      : { ...workspace, categories: workspace.categories.map(each => each.id === category.id ? { ...each, lists: [...each.lists, pointer] } : each) })) return;
    if (!pointerOf(sync.workspace, sharedId)) return;
    // The invites that were waiting are cancelled, and named in the notice, so the owner can send them again.
    const waiting = await ask(client.from('noticas_list_invites').select('email').eq('list_id', sharedId)).catch(() => []);
    const cancelled = [];
    for (const invite of waiting ?? []) {
      if (await ask(client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: invite.email })).then(() => true, () => false)) cancelled.push(invite.email);
    }
    track(sync.workspace);
    sync.wake();
    tell();
    say({ kind: 'restored', sharedId, name: content.name, cancelled });
  }

  // Puts a pointer to a list this account was granted on the board. Returns whether it was saved.
  function putOnBoard(offer, categoryId) {
    const pointer = { id: uid(), name: offer.name, ...(offer.kind ? { kind: offer.kind } : {}), tasks: [], sharedId: offer.sharedId, shared: offer.shared };
    if (!edit(workspace => pointerOf(workspace, offer.sharedId) ? workspace : ({
      ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, lists: [...each.lists, pointer] } : each),
    }))) return false;
    track(sync.workspace);
    sync.wake();
    tell();
    return true;
  }

  /**
   * Puts a list from `invites()` on the board, in a category, and tells the server it was accepted. For a request
   * to take over a list already on the board, says yes instead, and resolves with 'taken' when the list is this
   * account's now, or 'waiting' when it becomes theirs once the owner's device has signed the handover again.
   */
  async function accept(offer, categoryId) {
    if (offer.handover) {
      try { return await sayYes(offer.sharedId, offer.request); } catch (error) { throw sharedListError(error); }
    }
    const existing = pointerOf(sync.workspace, offer.sharedId);
    if (existing) return existing.id;
    if (offer.unnamed) {
      // No grant yet: the answer waits on the server for the owner's device, and the list comes to the board
      // by itself once the grant is there.
      const { error } = await client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: true }).then(answer => answer, failure => ({ error: failure }));
      if (error) throw sharedListError(error.code === '22023' ? new SharedListError('closed') : error);
      // The owner's device has to make the grant, so the owner is told.
      notify(offer.sharedId, 'accepted');
      return null;
    }
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    if (!category) throw new SharedListError('missing');
    if (category.lists.length >= MAX_LISTS_PER_CATEGORY) throw new SharedListError('category-full');
    const pointer = { id: uid(), name: offer.name, ...(offer.kind ? { kind: offer.kind } : {}), tasks: [], sharedId: offer.sharedId, shared: offer.shared };
    // The pointer comes first: an accepted list always has a board to be on.
    if (!edit(workspace => ({
      ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, lists: [...each.lists, pointer] } : each),
    }))) throw new SharedListError('not-saved');
    track(sync.workspace);
    const { error } = await client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: true }).then(answer => answer, failure => ({ error: failure }));
    if (error?.code) {
      edit(workspace => changeList(workspace, offer.sharedId, () => null));
      track(sync.workspace);
      throw sharedListError(error.code === '22023' ? new SharedListError('closed') : error);
    }
    sync.wake();
    return pointer.id;
  }

  /** Turns down a list from `invites()`. */
  async function decline(offer) {
    if (offer.handover) return void await ask(client.rpc('noticas_answer_list_handover', { p_list_id: offer.sharedId, p_accept: false, p_signature: null, p_payload: null }));
    await ask(client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: false }));
  }

  const deleting = new Set();
  /** When each list deleted for everyone was last tried on the server. @type {Map<string, number>} */
  const deleteTried = new Map();
  /**
   * Deletes from the server a shared list its owner deleted for everyone and holds in their trash, then lets go of
   * the trash's note that it was still to be deleted. Resolves with whether that is done.
   */
  async function finishDeleting(sharedId) {
    if (deleting.has(sharedId)) return false;
    deleting.add(sharedId);
    deleteTried.set(sharedId, now());
    try {
      await removeFromServer(sharedId);
      deleteTried.delete(sharedId);
      return edit(workspace => withoutDeleting(workspace, sharedId));
    } finally { deleting.delete(sharedId); }
  }

  /**
   * Deletes a shared list this account owns, for everyone on it. Its owner alone keeps it: the list goes into their
   * trash as a list of their own, as this device holds it after one look at the server, with its pictures copied
   * into their own folder first.
   * The trash takes the list before the server deletes it, with a note that the shared list is still to be deleted,
   * so a delete that stops in between, or whose answer is lost, is finished by any of the owner's devices and the
   * list is never lost. A workspace with no room for the list, even once its trash has made room as for any
   * deletion, refuses before anything is deleted.
   * Resolves with whether it was kept, which it is not when this device can't read the list.
   */
  async function deleteForEveryone(sharedId) {
    const pointer = owned(sharedId);
    if (!isSharedList(pointer)) throw new SharedListError('missing');
    held.add(sharedId);
    try {
      const entry = lists.get(sharedId);
      // One look at the server first, so the copy the owner keeps has what the others wrote that this device
      // has not fetched yet, as well as what it has not sent. Without the server, it is the copy this device has.
      try { await entry?.container.check({ round: {} }); } catch { /* Kept as this device has it. */ }
      const content = entry?.container.content ?? null;
      if (!content) {
        // Nothing of a list this device can't read is kept. A pointer left by an answer that was lost goes once
        // the list is found gone.
        await removeFromServer(sharedId);
        if (entry) entry.kept = true;
        if (!edit(workspace => trashSharedList(workspace, sharedId, null, now()))) throw new SharedListError('not-saved');
        return false;
      }
      const at = now();
      // The workspace with the list in its trash, carrying the note, or null when it has no room for it.
      const trashed = workspace => {
        const current = pointerOf(workspace, sharedId);
        if (!current) return null;
        const { list } = listOfOwn(workspace, current, content);
        const { owner: pinned, signingKey, epoch, handedOver } = current.shared;
        const noted = { ...list, sharing: { id: sharedId, shared: { owner: pinned, signingKey, epoch, ...(handedOver ? { handedOver } : {}) }, hold: true, at } };
        const next = stampVersion(trashSharedList(workspace, sharedId, noted, at));
        try { fitWorkspaceLimits(next, at); } catch { return null; }
        return next.trash.some(each => each.entity === noted) && validateState(next) ? next : null;
      };
      const first = trashed(sync.workspace);
      if (!first) throw new SharedListError('not-saved');
      // The list's folder goes with the list, so the pictures are copied out of it before anything is deleted.
      if (images?.take) {
        const items = first.trash.find(each => each.entity.sharing?.id === sharedId && each.kind === 'list').entity.tasks;
        try { await images.take(items, sharedId); } catch (error) { throw sharedListError(error); }
      }
      // What this device had not sent is in the owner's trash with the rest: no recovery copy is made of it.
      if (entry) entry.kept = true;
      const before = sync.workspace;
      let next = null;
      if (!edit(workspace => (next = trashed(workspace)) ?? workspace) || !next) {
        if (entry) entry.kept = false;
        throw new SharedListError('not-saved');
      }
      const saved = sync.workspace;
      try {
        await finishDeleting(sharedId);
      } catch (error) {
        // A delete that did not go through, as the server still has the list, changes nothing: the list is put
        // back on the board, unless the workspace changed meanwhile. Where it can't be told, or the list can't go
        // back, the note has the delete finished later, also by another of the owner's devices.
        /** @type {boolean | null} */
        let stays = null;
        try { stays = (await fetchHeads()).rows.has(sharedId); } catch { /* Not known. */ }
        if (stays === false) await finishDeleting(sharedId).catch(() => {});
        else if (stays && sync.workspace === saved && edit(() => before)) {
          deleteTried.delete(sharedId);
          if (entry) entry.kept = false;
          throw sharedListError(error);
        }
      }
      return true;
    } finally {
      held.delete(sharedId);
      track(sync.workspace);
      tell();
    }
  }

  return {
    board, peek, save, carry, pins, beforeMerge, share, invite, people, names, invites, accept, decline, deleteForEveryone, remove, leave, rotate, takeBack,
    heir, heirs, askToTakeOver, handoverRequest, withdrawHandover, ownedLists,
    canUploadWorkspace,
    /** Whether `board` is the one last made or saved here: nothing in it waits to be saved. */
    saved: candidate => candidate === lastBoard,
    /** The shared lists whose contents changed since the app last took the board. */
    get behind() { return [...lists.values()].some(entry => entry.shown && entry.container.content !== entry.shown); },
    /** The container of a shared list on the board. */
    list: sharedId => lists.get(sharedId)?.container ?? null,
    /** This account's role on a list, once its grant has been opened. */
    role: roleOf, viewOnly,
    /** Keeps a list's container while it has no pointer yet, and lets it go again. */
    hold(sharedId) { held.add(sharedId); return open(sharedId).container; },
    release(sharedId) { held.delete(sharedId); track(sync.workspace); },
    edit,
    /** The recovery copies of shared lists that are kept in the record store, shaped like the sync engine's. */
    recoveries: () => [...copies.values()],
    removeRecovery: removeCopy,
    /** Shared categories (shared-categories.js), by the category's shared ID except `shareCategory`. */
    shareCategory: categories.share, inviteToCategory: categories.invite, categoryPeople: categories.people,
    removeFromCategory: categories.remove, rotateCategory: categories.rotate, categoryOffers: categories.offers,
    acceptCategory: categories.accept, declineCategory: categories.decline, leaveCategory: categories.leave,
    deleteCategoryForEveryone: categories.deleteForEveryone, categoryDeletePlan: categories.deletePlan, takeBackCategory: categories.takeBack,
    categoryRoom: categories.room, categoryShareCheck: categories.shareCheck,
    /** A new list that is being named waits out of a shared category, until it is named or discarded. */
    holdNewList: categories.holdList, releaseNewList: categories.nameList,
    moveOutOfCategory: categories.moveOut, restoreCategoryList: categories.restoreList, purgeCategoryList: categories.purgeList, deletedCategoryLists: categories.deletedLists,
    categoryRole: categories.role, categoryStatus: categories.status,
    stop() {
      stopped = true;
      categories.stop();
      sync.detach?.(categories.container.id);
    },
  };
}
