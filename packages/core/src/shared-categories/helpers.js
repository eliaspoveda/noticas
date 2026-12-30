import { fitWorkspaceLimits, isSharedCategory, isSharedList, OPEN_ITEM_LIMIT, stampVersion, validateState, workspaceFill } from '../model.js';
import { MAX_WORKSPACE_BYTES } from '../workspace-backup.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { Category, CategorySharing, List, SharedCategoryPin, TrashEntry, Workspace } from '../model.js'
 * @import { Pointer } from '../shared-lists/state.js'
 * @import { ListRow, Room, SharedCategory } from './state.js'
 */

export const RECORD = 'category.';
export const ASK_AGAIN = 60_000;
export const RETRY = 30_000;
// How often the owner's record of a category is checked against the grants it signed.
export const RECORD_AGAIN = 5 * 60_000;
// How long a note that a category is being shared stands before a device that is not doing it takes it for left.
export const ABANDONED = 5 * 60_000;
// How long a device watches a list without its entry, or an entry without its list, before it tidies it away.
export const STRAY_AFTER = 5 * 60_000;
// How long a new list may wait for its name before it goes into its shared category without one.
export const NAMING = 5 * 60_000;
export const MAX_CATEGORIES = 25;
export const MAX_LISTS_PER_CATEGORY = 30;

/** @param {unknown} a @param {unknown} b */
export const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * `lists` with each of `own` put back where it stands in `before`: after the nearest list ahead of it there that is
 * among them, or first when none is.
 * @param {List[]} before
 * @param {List[]} lists
 * @param {List[]} own
 */
export function inTheirPlaces(before, lists, own) {
  const placed = [...lists];
  for (const list of own) {
    let at = 0;
    for (let i = before.findIndex(each => each.id === list.id) - 1; i >= 0 && !at; i--) at = placed.findIndex(each => each.id === before[i].id) + 1;
    placed.splice(at, 0, list);
  }
  return placed;
}

/** @param {string} address */
export const inviteId = address => `invite:${address}`;
/** @param {unknown} value @returns {value is string} */
export const isCategoryIcon = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);

/** @param {Caught} error @returns {string} */
export const codeOf = error => serverCodes[error?.code] ?? (error?.code || error?.status ? 'failed' : 'offline');
/** @type {Record<string, string>} */
const serverCodes = {
  NL002: 'full', NL003: 'invite-limit', NL004: 'joined-limit', NL006: 'category-limit', NL007: 'category-lists-full', NL008: 'deleted-full',
  NL009: 'blocked', NL010: 'block-limit',
  23505: 'already', 42501: 'not-owner',
};

/** The store's records of shared categories are named so; nothing else is. @param {unknown} id */
export const isCategoryRecord = id => typeof id === 'string' && id.startsWith(RECORD);

// A category of the person's own that was a shared category carries a note, `sharing: { id, hold: true, at }`, until
// that shared category has been deleted on the server: the workspace takes the category and its lists first, so a
// device that stops in between loses nothing, and any of the owner's devices finishes the delete. The note is on
// the category where it stands, on the board or in Recently deleted.
/** @param {Category | null | undefined} category @returns {CategorySharing | null} */
export const noteOf = category => category?.sharing?.hold && !isSharedCategory(category) && typeof category.sharing.id === 'string' ? category.sharing : null;

// A category that is being shared carries a note as well, without `hold`: `sharing: { id, at, invite?, taken? }`,
// written before the shared category `id` is made on the server. `invite` is the address it is shared for, and
// `taken` says the server has taken that invite, after which the lists are brought in and, last, the person's
// grant is stored. A device that stops before `taken` leaves a share to undo, and one that stops after it a share
// to finish, which any of the owner's devices does.
/** @param {Category | null | undefined} category @returns {CategorySharing | null} */
export const beingShared = category => category?.sharing && !category.sharing.hold && typeof category.sharing.id === 'string' ? category.sharing : null;

/** @template {Category} T @param {T} category @returns {Omit<T, 'sharing'>} */
export const withoutSharing = ({ sharing: _, ...category }) => category;

/**
 * The shared categories a workspace notes as still to be deleted on the server, by their ID.
 * @param {{ categories: Category[], trash?: TrashEntry[] }} workspace
 * @returns {Map<string, CategorySharing>}
 */
export function unsharingIn(workspace) {
  /** @type {Map<string, CategorySharing>} */
  const noted = new Map();
  for (const category of [...workspace.categories, ...(workspace.trash ?? []).flatMap(entry => entry.kind === 'category' ? [entry.entity] : [])]) {
    const note = noteOf(category);
    if (note) noted.set(note.id, note);
  }
  return noted;
}

// A category without the note that its shared category is still to be deleted.
/** @param {Category} category @returns {Category} */
export const withoutCategoryNote = category => noteOf(category) ? (({ sharing: _, ...rest }) => rest)(category) : category;

// A workspace that no longer notes that the shared category `categoryId` is still to be deleted.
/** @param {Workspace} workspace @param {string} categoryId @returns {Workspace} */
export function withoutUnsharing(workspace, categoryId) {
  if (!unsharingIn(workspace).has(categoryId)) return workspace;
  /** @param {Category} category */
  const plain = category => noteOf(category)?.id === categoryId ? withoutCategoryNote(category) : category;
  return {
    ...workspace, categories: workspace.categories.map(plain),
    trash: workspace.trash.map(entry => entry.kind === 'category' ? { ...entry, entity: plain(entry.entity) } : entry),
  };
}

/**
 * The ID a list of the person's own gets when it comes into a shared category: the same on every try, so a device
 * that stops in the middle of adding it and tries again adds the same list, and different in every category.
 * @param {string} categoryId
 * @param {string} listId
 */
export async function categoryListId(categoryId, listId) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`noticas.category-list.v1:${categoryId}:${listId}`)));
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A workspace in which lists of the person's own that their shared category has no room for are out of it: each
// in the first category of their own with room, or else in Recently deleted, deleted at `at`. `to` says where each
// went, by the list's ID: the category's name, or null for Recently deleted.
/**
 * @param {Workspace} workspace
 * @param {string} categoryId
 * @param {List[]} lists
 * @param {number} at
 * @returns {{ workspace: Workspace, to: Map<string, string | null> }}
 */
export function setAsideIn(workspace, categoryId, lists, at) {
  const shared = () => /** @type {SharedCategory} */ (categoryOf(workspace, categoryId));
  const to = new Map();
  workspace = { ...workspace, categories: workspace.categories.map(category => category !== shared() ? category : { ...category, lists: category.lists.filter(list => !lists.includes(list)) }) };
  for (const list of lists) {
    const home = workspace.categories.find(each => !isSharedCategory(each) && each.lists.length < MAX_LISTS_PER_CATEGORY);
    to.set(list.id, home?.name ?? null);
    if (home) workspace = { ...workspace, categories: workspace.categories.map(each => each === home ? { ...each, lists: [...each.lists, list] } : each) };
    else workspace = { ...workspace, trash: [...workspace.trash, { kind: 'list', entity: list, index: shared().lists.length, categoryId: shared().id, deleted: at }] };
  }
  return { workspace, to };
}

/**
 * A category accepted on two devices of one account at once is in the workspace twice once their workspaces meet,
 * each device having made a pointer of its own. The first stays. It takes the lists of the person's own that the
 * other was given, which come into the category from there, and what was deleted from the other is restored into
 * it. Returns the same workspace when no shared category is in it twice.
 * @param {Workspace} workspace
 * @returns {Workspace}
 */
export function sharedCategoriesOnce(workspace, at = Date.now()) {
  const held = workspace.categories.filter(isSharedCategory);
  const first = new Map();
  for (const category of held) if (!first.has(category.sharedCategoryId)) first.set(category.sharedCategoryId, category);
  const again = held.filter(category => first.get(category.sharedCategoryId) !== category);
  if (!again.length) return workspace;
  /** @param {string} id @returns {string} */
  const kept = id => first.get(again.find(category => category.id === id)?.sharedCategoryId)?.id ?? id;
  let next = {
    ...workspace,
    categories: workspace.categories.filter(category => !again.includes(category)).map(category => first.get(category.sharedCategoryId) !== category ? category : {
      ...category,
      lists: [...category.lists, ...again.filter(each => each.sharedCategoryId === category.sharedCategoryId).flatMap(each => each.lists.filter(list => !isSharedList(list)))],
    }),
    trash: workspace.trash.map(entry => entry.categoryId && kept(entry.categoryId) !== entry.categoryId ? { ...entry, categoryId: kept(entry.categoryId) } : entry),
    ...(workspace.selectedId && kept(workspace.selectedId) !== workspace.selectedId ? { selectedId: kept(workspace.selectedId) } : {}),
  };
  // A category holds thirty lists: what the two held together beyond that is set aside, as any list is that finds
  // its category full.
  for (const category of next.categories.filter(isSharedCategory)) {
    if (category.lists.length > MAX_LISTS_PER_CATEGORY) {
      next = setAsideIn(next, /** @type {SharedCategory} */ (category).sharedCategoryId, category.lists.filter(list => !isSharedList(list)).slice(MAX_LISTS_PER_CATEGORY - category.lists.length), at).workspace;
    }
  }
  return next;
}

/** @param {Workspace} workspace @param {string} categoryId @returns {SharedCategory | null} */
export const categoryOf = (workspace, categoryId) => /** @type {SharedCategory | undefined} */ (workspace.categories.find(category => category.sharedCategoryId === categoryId)) ?? null;
/** @param {Workspace} workspace @returns {SharedCategory[]} */
export const sharedCategories = workspace => /** @type {SharedCategory[]} */ (workspace.categories.filter(isSharedCategory));
/** Whether the server has a list and it isn't deleted there. @param {ListRow | undefined} row */
export const isLive = row => Boolean(row) && !row?.deleted_at;
/** The pointers among a category's lists. @param {List[]} lists */
export const pointersIn = lists => /** @type {Pointer[]} */ (lists.filter(isSharedList));
/**
 * @param {Workspace} workspace
 * @param {string} categoryId
 * @param {(category: SharedCategory) => Category} change
 * @returns {Workspace}
 */
export const changeCategory = (workspace, categoryId, change) => ({
  ...workspace, categories: workspace.categories.map(category => category.sharedCategoryId === categoryId ? change(/** @type {SharedCategory} */ (category)) : category),
});
/**
 * @param {Workspace} workspace
 * @param {string} categoryId
 * @param {(pins: SharedCategoryPin) => SharedCategoryPin} change
 * @returns {Workspace}
 */
export const changePins = (workspace, categoryId, change) => changeCategory(workspace, categoryId, category => ({ ...category, sharedCategory: change(category.sharedCategory) }));

// The workspace without a shared category. When that category was the open one, the one that takes its place
// on the board is open, as when a category is deleted, so the board never shows no category while it has some.
/** @param {Workspace} workspace @param {string} categoryId @returns {Workspace} */
export function offBoard(workspace, categoryId) {
  const index = workspace.categories.findIndex(each => each.sharedCategoryId === categoryId);
  if (index < 0) return workspace;
  const categories = workspace.categories.filter((_, at) => at !== index);
  const open = workspace.selectedId === workspace.categories[index].id;
  return { ...workspace, categories, ...(open ? { selectedId: (categories[index] ?? categories.at(-1))?.id ?? null } : {}) };
}

// Whether the workspace says what became of a shared category it doesn't point to: one still to be deleted on
// the server, or one that was being made for a category of the person's own.
/** @param {Workspace} workspace @param {string} categoryId */
export const accountedFor = (workspace, categoryId) => unsharingIn(workspace).has(categoryId)
  || workspace.categories.some(category => !isSharedCategory(category) && beingShared(category)?.id === categoryId);

// `workspace` as it would be saved, once its trash has made room as for any deletion: whether it is within the
// limits, and when it is not, the limit it passes.
/** @param {Workspace} workspace @param {number} at @returns {{ workspace: Workspace | null, error: unknown }} */
export function fitted(workspace, at) {
  const candidate = stampVersion({ ...workspace });
  try { fitWorkspaceLimits(candidate, at); } catch (error) { return { workspace: null, error }; }
  return validateState(candidate) ? { workspace: candidate, error: null } : { workspace: null, error: null };
}

// Why a category can't come back to its owner, and by how much the workspace would be over.
/** @param {Caught} error @param {Workspace} workspace @returns {Room} */
export function roomFor(error, workspace) {
  if (error?.code === 'total') {
    const open = workspace.categories.flatMap(category => category.lists).filter(list => !isSharedList(list))
      .reduce((count, list) => count + list.tasks.filter(item => !item.done).length, 0);
    return { reason: 'tasks', over: open - OPEN_ITEM_LIMIT };
  }
  if (error?.code === 'size') return { reason: 'size', over: Math.ceil((workspaceFill({ ...workspace, trash: [] }) - 1) * MAX_WORKSPACE_BYTES) };
  return { reason: 'other', over: 0 };
}
