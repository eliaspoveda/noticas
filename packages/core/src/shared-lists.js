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
import { emptyState, fillSharedList, isSharedList, splitBoard, stampVersion, TRASH_LIMIT, uid } from './model.js';
import { mergeSharedList, readSharedList, sharedListFits, stampSharedList } from './shared-list.js';
import { decryptSharedList, encryptSharedList, makeListGrant, newListKey, openListGrant } from './shared-list-crypto.js';
import { createSharedListContainer } from './shared-list-sync.js';
import { isAccountPublicKey } from './workspace-crypto.js';

/**
 * Why sharing could not be done, for the app to put into words: `code` is one of 'offline', 'missing', 'too-large',
 * 'list-limit', 'not-owner', 'no-account', 'already', 'full', 'invite-limit', 'key-changed', 'joined-limit',
 * 'category-full', 'closed', 'not-saved' and 'failed'.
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
const refusals = { NL001: 'list-limit', NL002: 'full', NL003: 'invite-limit', NL004: 'joined-limit', 23505: 'already', 42501: 'not-owner' };
// A refusal from the server has a code; anything else is a request that didn't get through.
const sharedListError = error => error instanceof SharedListError ? error
  : new SharedListError(error?.code ? refusals[error.code] ?? 'failed' : 'offline', error);
const MAX_LISTS_PER_CATEGORY = 30;

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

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
/** @param {Record<string, any>} item */
const withoutReminder = ({ reminder, ...item }) => item;

/** A workspace that holds one list, for a recovery copy of a shared list. */
export function listAsWorkspace(name, content) {
  const list = { id: uid(), name, tasks: content.tasks.map(({ at, ...item }) => item) };
  if (content.kind) list.kind = content.kind;
  return stampVersion({ ...emptyState(), categories: [{ id: uid(), name: 'Shared', lists: [list] }] });
}

// Every ID a shared list's contents use.
const idsOf = content => [
  ...content.tasks.map(item => item.id),
  ...content.trash.flatMap(entry => [entry.entity.id, ...(entry.children ?? []).map(child => child.id)]),
];

// IDs in a shared list are its own: nothing says they differ from the ones in the person's own lists, and a task
// moved between the two keeps its ID, so a copy can be left on each side. On the board every ID has to be one
// thing, so a personal task that shares an ID with a shared one is given a new ID, the same on every device.
function separatePersonalIds(workspace, sharedIds) {
  const taken = new Set(sharedIds);
  const personal = new Set();
  const collect = item => { personal.add(item.id); };
  const eachTask = (tasks, visit) => tasks.forEach(visit);
  const eachPersonalTask = visit => {
    for (const category of workspace.categories) for (const list of category.lists) eachTask(list.tasks, visit);
    for (const entry of workspace.trash) {
      if (entry.kind === 'task') { visit(entry.entity); eachTask(entry.children ?? [], visit); }
      else if (entry.kind === 'list') eachTask(entry.entity.tasks, visit);
      else if (entry.kind === 'category') for (const list of entry.entity.lists) eachTask(list.tasks, visit);
    }
  };
  let clash = false;
  eachPersonalTask(item => { collect(item); if (taken.has(item.id)) clash = true; });
  if (!clash) return workspace;
  for (const category of workspace.categories) { personal.add(category.id); for (const list of category.lists) personal.add(list.id); }
  const renamed = new Map();
  const rename = id => {
    if (!taken.has(id)) return id;
    if (!renamed.has(id)) {
      let next;
      for (let count = 1; !next || taken.has(next) || personal.has(next); count++) next = id.length > 70 ? uid() : `${id}-${count}`;
      renamed.set(id, next);
      personal.add(next);
    }
    return renamed.get(id);
  };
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
    trash: workspace.trash.map(entry => entry.kind === 'task'
      ? { ...entry, entity: task(entry.entity), ...(entry.children ? { children: entry.children.map(task) } : {}) }
      : entry.kind === 'list' ? { ...entry, entity: list(entry.entity) }
      : entry.kind === 'category' ? { ...entry, entity: { ...entry.entity, lists: entry.entity.lists.map(list) } } : entry),
  };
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
 *   leaves?: boolean,
 *   images?: { copy: (items: any[], sharedId: string) => Promise<void>, empty: (sharedId: string) => Promise<void>, ready?: (sharedId: string) => boolean } | null,
 * }} options
 * `sync` is the sync engine that holds the workspace. `accountKeys` gives the account's key pairs, opened with the
 * workspace key. `changed` runs when the board has changed underneath the app: a shared list's contents arrived or
 * were merged, a list became available or unavailable, or something pinned was saved in the workspace. The app
 * then takes `board()` again. `notice` hands over what the person should be told. `images`, where pictures are kept
 * as files, copies a list's pictures into the list's folder (`copy(items, sharedId)`), empties that folder
 * (`empty(sharedId)`) and says whether the folder has every picture this device still owes it (`ready(sharedId)`):
 * a list's contents are uploaded only once it has. `leaves` is whether a list that is gone for this account leaves
 * the board here, with a recovery copy and a notice: the command line, which can show neither, leaves that to the apps.
 */
export function createSharedLists({ sync, client, owner, store, accountKeys, now = Date.now, online, changed = () => {}, notice = () => {}, images = null, leaves = true }) {
  /**
   * Each shared list on the board. `shown` is the contents the app's board was last made from, or null when the
   * list was shown as unavailable; `behind` says the list has moved on since.
   * @type {Map<string, { container: any, shown: any, opened: number, reason: string | null }>}
   */
  const lists = new Map();
  /** The highest epoch accepted for each list, also while the workspace can't be saved. @type {Map<string, number>} */
  const floors = new Map();
  /** Lists being set up, which have no pointer in the workspace yet. */
  const held = new Set();
  /** Lists whose pointer is on its way in a workspace that is being merged. */
  const awaited = new Set();
  /** Lists that are being shared, by the workspace list's ID. @type {Map<string, Promise<string>>} */
  const sharing = new Map();
  /** Edits already carried into a shared list, so a merge that runs again doesn't carry them twice. */
  const carried = new Set();
  let resumed = false;
  /** The rows fetched for one round of checks. */
  const rounds = new WeakMap();
  let fetches = 0;
  let lastBoard = null;
  let telling = false;
  let stopped = false;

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
    const pinned = pointerOf(sync.workspace, sharedId)?.shared ?? listsOf(sync.workspace).find(list => list.sharing?.id === sharedId)?.sharing.shared;
    if (!pinned) return null;
    return { owner: pinned.owner, signingKey: pinned.signingKey, epoch: Math.max(pinned.epoch, floors.get(sharedId) ?? 1) };
  }

  /** Changes the workspace from here, not from the app's board. Returns whether it was saved. */
  function edit(change) {
    const current = sync.workspace;
    const next = change(current);
    if (!next || next === current) return true;
    try {
      if (sync.saveWorkspace(stampVersion(next)) === false) return false;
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

  // Every list this account can read, without its contents, once for each round of checks.
  async function fetchHeads() {
    const at = ++fetches;
    const { data, error } = await client.from('noticas_shared_lists').select('id,owner_id,epoch,revision');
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

  function open(sharedId) {
    const existing = lists.get(sharedId);
    if (existing) return existing;
    /** @type {{ container: any, shown: any, opened: number, reason: string | null }} */
    const entry = { container: null, shown: null, opened: ++fetches, reason: 'loading' };
    entry.container = createSharedListContainer({
      id: sharedId, owner, client, store, online, now, accountKeys,
      pins: () => pins(sharedId),
      heads: context => heads(context, entry, sharedId),
      raiseFloor: epoch => raiseFloor(sharedId, epoch),
      wake: delay => sync.wake(delay),
      canUpload: () => canUploadList(sharedId),
      changed: () => {
        if (lists.get(sharedId) !== entry) return;
        if (entry.container.status.mode === 'gone') gone(sharedId);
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
          say({ kind: 'emptied', sharedId, name: change.previous.name, kept: keepRecovery(change.previous.name, change.previous) });
        }
        settle(sharedId, change);
        dropReminders(sharedId, change.content);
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
    sync.detach(sharedId);
    if (forget) void entry.container.remove();
  }

  function track(workspace) {
    const wanted = new Set(pointersOf(workspace).map(({ list }) => list.sharedId));
    for (const id of wanted) {
      open(id);
      awaited.delete(id);
    }
    for (const id of [...lists.keys()]) if (!wanted.has(id) && !held.has(id) && !awaited.has(id)) close(id);
    // Sharing that was interrupted is finished, once, and so is a move between two containers.
    if (!resumed && !stopped) {
      resumed = true;
      for (const list of listsOf(workspace)) if (list.sharing && !isSharedList(list)) finishSharing(list.id).catch(() => {});
      finishMoves().catch(() => {});
    }
  }

  // A reminder is the person's own, kept on the pointer by task: one for a task that someone finished or deleted
  // goes, so it alerts nobody.
  function dropReminders(sharedId, content) {
    const reminders = pointerOf(sync.workspace, sharedId)?.reminders;
    if (!reminders || !content) return;
    const open = new Set(content.tasks.filter(item => !item.done).map(item => item.id));
    if (Object.keys(reminders).every(id => open.has(id))) return;
    edit(workspace => changeList(workspace, sharedId, ({ reminders: kept = {}, ...list }) => {
      const left = Object.fromEntries(Object.entries(kept).filter(([id]) => open.has(id)));
      return Object.keys(left).length ? { ...list, reminders: left } : list;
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
      for (const item of content.tasks) if (!had.has(item.id) && leaving.has(item.id) && leaving.get(item.id) !== sharedId) note(leaving.get(item.id), sharedId, item);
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

  async function finishMoves() {
    const moves = readMoves();
    if (!moves.length) return;
    for (const move of moves) {
      const ids = new Set(move.items.map(item => item.id));
      if (move.to) {
        if (!pointerOf(sync.workspace, move.to)) {
          // The list has left the board. What was on its way there is kept, unless the workspace still has it.
          const own = workspaceIds(sync.workspace, true);
          const lost = move.items.filter(item => !own.has(item.id));
          if (lost.length) keepRecovery('List', { tasks: lost });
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
    }
    await Promise.all([...lists.values()].map(entry => entry.container.flush()));
    forgetMoves(moves.map(move => move.key));
    tell();
  }

  function keepRecovery(name, content) {
    try { return sync.keepListRecovery(crypto.randomUUID(), name, listAsWorkspace(name, content)); } catch { return false; }
  }

  /**
   * What a merge left out of a shared list is not dropped without a word.
   * @param {string} sharedId
   * @param {{ notes?: any, lost?: any }} change
   */
  function settle(sharedId, { notes, lost }) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const name = lists.get(sharedId)?.container.content?.name ?? pointer?.name ?? '';
    if (notes?.replaced?.length) say({ kind: 'replaced', sharedId, name, replaced: notes.replaced });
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
    if (lost) say({ kind: 'lost', sharedId, name, kept: keepRecovery(name, lost) });
  }

  // The list is gone for this account: its owner deleted it, or the account is no longer on it. The copy this
  // device holds, with anything that was still to upload, is kept among its recovery copies.
  function gone(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!leaves || !entry || !pointer || held.has(sharedId) || awaited.has(sharedId)) return;
    const content = entry.container.content;
    const kept = content ? keepRecovery(content.name ?? pointer.name, content) : false;
    if (content && !kept) return;
    if (!edit(workspace => changeList(workspace, sharedId, () => null))) return;
    say({ kind: 'gone', sharedId, name: content?.name ?? pointer.name, kept });
  }

  // Why a list can't be shown now, or null when it can.
  function unavailable(entry) {
    const { container } = entry;
    if (!container.known || !container.content) return container.status.mode === 'error' ? 'error' : 'loading';
    if (container.status.mode === 'error' || container.status.mode === 'gone') return container.status.mode;
    return null;
  }

  /**
   * The board for a workspace: every pointer filled in from its shared list, and the lists' deletions in the
   * trash. A workspace without shared lists is its own board.
   */
  function board(workspace = sync.workspace) {
    // A list accepted on two devices at once has two pointers once their workspaces meet. The first stays.
    const seen = new Set();
    if (pointersOf(workspace).some(({ list }) => seen.has(list.sharedId) || !seen.add(list.sharedId))) {
      seen.clear();
      const once = { ...workspace, categories: workspace.categories.map(category => ({ ...category, lists: category.lists.filter(list => !isSharedList(list) || (!seen.has(list.sharedId) && seen.add(list.sharedId))) })) };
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
    const used = new Set(workspace.categories.flatMap(category => [category.id, ...category.lists.map(list => list.id)]));
    const shown = new Map();
    for (const { list } of pointers) {
      const entry = /** @type {any} */ (lists.get(list.sharedId));
      let reason = unavailable(entry);
      const content = entry.container.content;
      const ids = reason ? [] : idsOf(content);
      // An ID another shared list uses, or a list or category of the person's own, can't be shown twice.
      if (!reason && (new Set(ids).size !== ids.length || ids.some(id => used.has(id)))) reason = 'clash';
      if (!reason) for (const id of ids) used.add(id);
      entry.shown = reason ? null : content;
      entry.reason = reason === 'clash' ? unavailable(entry) : reason;
      shown.set(list.sharedId, reason ? { reason } : { content });
    }
    const sharedIds = new Set([...shown.values()].flatMap(({ content }) => content ? idsOf(content) : []));
    const personal = separatePersonalIds(workspace, sharedIds);
    const trashes = [personal.trash];
    const categories = personal.categories.map(category => !category.lists.some(isSharedList) ? category : {
      ...category,
      lists: category.lists.map(list => {
        if (!isSharedList(list)) return list;
        const { content, reason } = shown.get(list.sharedId);
        if (reason) return { ...list, tasks: [], unavailable: reason };
        trashes.push(content.trash.map(entry => ({ ...entry, categoryId: category.id, listId: list.id, shared: list.sharedId })));
        return fillSharedList({ ...list, tasks: [] }, content);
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
    return {
      ...workspace,
      categories: workspace.categories.map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.map(list => {
          const entry = isSharedList(list) ? lists.get(list.sharedId) : null;
          return entry && !unavailable(entry) ? fillSharedList({ ...list, tasks: [] }, entry.container.content) : list;
        }),
      }),
    };
  }

  /**
   * Saves a board the app changed: the workspace's part in the workspace, and each shared list that changed in
   * that list. Returns whether everything was saved on this device.
   */
  function save(next, preferenceOnly = false) {
    const { workspace: split, lists: contents } = splitBoard(next);
    if (!contents.size && !lists.size && split === next) {
      const saved = sync.saveWorkspace(next, preferenceOnly);
      if (saved) lastBoard = next;
      return saved;
    }
    // The pointers are this module's: what is pinned comes from the workspace as it stands, and a pointer the
    // workspace no longer holds is not put back by a board drawn before it went.
    const current = sync.workspace;
    const workspace = stampVersion({
      ...split,
      categories: split.categories.map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.flatMap(list => {
          if (!isSharedList(list)) return [list];
          const pointer = pointerOf(current, list.sharedId);
          if (!pointer) return [];
          const epoch = Math.max(pointer.shared.epoch, floors.get(list.sharedId) ?? 1);
          return [{ ...list, shared: epoch === pointer.shared.epoch ? pointer.shared : { ...pointer.shared, epoch } }];
        }),
      }),
    });
    const moves = movesIn(current, workspace, contents);
    if (moves.length) sync.writeNote('moves', [...readMoves(), ...moves]);
    let behind = false;
    for (const [sharedId, content] of contents) {
      const entry = lists.get(sharedId);
      if (!entry?.shown || !pointerOf(workspace, sharedId)) continue;
      const stamped = stampSharedList(entry.shown, content, now());
      if (same(stamped, entry.shown)) continue;
      const latest = entry.container.content;
      if (latest === entry.shown) {
        entry.container.save(stamped);
        entry.shown = stamped;
        continue;
      }
      // The list moved on after the board was drawn: the change is merged into it like another person's.
      const merged = mergeSharedList(entry.shown, stamped, latest, now());
      if (merged.content && !same(merged.content, latest)) entry.container.save(merged.content);
      settle(sharedId, { notes: merged, lost: merged.content ? undefined : stamped });
      behind = true;
    }
    const saved = sameWorkspace(workspace, current) ? true : sync.saveWorkspace(workspace, preferenceOnly);
    if (saved) lastBoard = next;
    if (moves.length) {
      const touched = moves.flatMap(move => [move.from, move.to]).filter(Boolean).map(id => lists.get(id)?.container.flush());
      void Promise.all(touched).then(written => { if (saved && written.every(done => done !== false)) forgetMoves(moves.map(move => move.key)); }, () => {});
    }
    track(sync.workspace);
    if (behind) tell();
    return saved;
  }

  /**
   * Applies edits made to a list's items in the workspace to the shared list those items have since moved into,
   * by item ID. `started` are the items as they were before the edits and `items` as they are after.
   */
  /** @param {string} sharedId @param {any[]} started @param {any[]} items @param {{ name?: string, kind?: string }} [list] */
  function carry(sharedId, started, items, { name, kind } = {}) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const entry = open(sharedId);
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
      settle(sharedId, { notes: merged });
    }
    if (pointer && Object.keys(reminders).length) {
      edit(workspace => changeList(workspace, sharedId, list => ({ ...list, reminders: { ...reminders, ...list.reminders } })));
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
    for (const [id, list] of mine) {
      const other = theirs.get(id);
      if (!other || isSharedList(list) === isSharedList(other)) continue;
      const [pointer, plain, side] = isSharedList(list) ? [list, other, 'cloud'] : [other, list, 'device'];
      const started = before.get(id);
      moves.push({ sharedId: pointer.sharedId, started: started && !isSharedList(started) ? started.tasks : [], items: plain.tasks, name: pointer.name, kind: pointer.kind });
      sides[side] = changeListById(sides[side], id, () => ({ ...pointer }));
    }
    if (!moves.length) return null;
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
   */
  async function share(listId) {
    const list = listsOf(sync.workspace).find(each => each.id === listId);
    if (!list) throw new SharedListError('missing');
    if (isSharedList(list)) return list.sharedId;
    if (!list.sharing) {
      // Said before anything changes: a list too large to be shared stays as it is.
      if (!sharedListFits(contentOf(list))) throw new SharedListError('too-large');
      let keys;
      try { keys = await accountKeys(); } catch (error) { throw sharedListError(error); }
      // The workspace notes what is being done first, so a device that stops in the middle finishes it later.
      const note = { id: uid(), shared: { owner, signingKey: keys.signingPublicKey, epoch: 1 } };
      if (!edit(workspace => changeListById(workspace, listId, each => each.sharing || isSharedList(each) ? each : { ...each, sharing: note }))) throw new SharedListError('not-saved');
    }
    return finishSharing(listId);
  }

  function finishSharing(listId) {
    const running = sharing.get(listId);
    if (running) return running;
    const work = (async () => {
      const noted = listsOf(sync.workspace).find(each => each.id === listId);
      if (!noted?.sharing) throw new SharedListError('missing');
      const { id, shared } = noted.sharing;
      const forget = () => edit(workspace => changeListById(workspace, listId, ({ sharing: _, ...each }) => each));
      held.add(id);
      try {
        const { container } = open(id);
        await container.load();
        let started = null;
        if (!container.known) {
          const { rows } = await fetchHeads();
          if (rows.has(id)) {
            // An earlier attempt made the list. It is read back like any other.
            await container.check({ round: {} });
            if (!container.known) throw container.status.error ?? new SharedListError('offline');
          } else {
            const current = listsOf(sync.workspace).find(each => each.id === listId);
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
        // The list exists, so its folder takes the pictures. Only then does the workspace let go of the items.
        if (images) await images.copy(container.content.tasks, id);
        const current = listsOf(sync.workspace).find(each => each.id === listId);
        if (!current || isSharedList(current)) return id;
        const { sharing: _, tasks, ...rest } = current;
        const reminders = ownReminders(tasks);
        const pointer = { ...rest, tasks: [], sharedId: id, shared, ...(Object.keys(reminders).length ? { reminders } : {}) };
        if (!edit(workspace => changeListById(workspace, listId, () => pointer))) throw new SharedListError('not-saved');
        // What changed in the list while it was being shared goes into the shared list too.
        const before = started ?? container.content.tasks;
        if (!same(tasks.map(withoutReminder), before.map(({ at, ...item }) => withoutReminder(item)))) carry(id, before.map(({ at, ...item }) => item), tasks);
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

  const owned = sharedId => {
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer || pointer.shared.owner !== owner) throw new SharedListError('not-owner');
    return pointer;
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
   */
  async function invite(sharedId, email, role = 'editor') {
    const pointer = owned(sharedId);
    const address = String(email).trim().toLowerCase();
    const record = pointer.shared.members ?? [];
    let found;
    try {
      [found] = await ask(client.rpc('noticas_invite_to_list', { p_list_id: sharedId, p_email: address, p_role: role })) ?? [];
    } catch (error) {
      // Asked a second time after the grant was stored.
      if (/** @type {any} */ (error).code === 'already' && record.some(member => member.email === address)) return;
      throw error;
    }
    const cancel = () => client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: address }).then(() => {}, () => {});
    if (!found?.user_id || !isAccountPublicKey(found.public_key)) {
      await cancel();
      throw new SharedListError('no-account');
    }
    const known = pointersOf(sync.workspace).flatMap(({ list }) => list.shared.members ?? []).find(member => member.id === found.user_id || member.email === address);
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw new SharedListError('key-changed');
    }
    let keys, granted;
    try {
      keys = await accountKeys();
      granted = await lists.get(sharedId)?.container.grant({ round: {} });
    } catch (error) { throw sharedListError(error); }
    if (granted?.role !== 'owner') throw new SharedListError('not-owner');
    // The owner's record says who is on the list; the grant on the server follows it.
    const member = { id: found.user_id, email: address, role, publicKey: found.public_key };
    if (!edit(workspace => changeList(workspace, sharedId, list => ({
      ...list, shared: { ...list.shared, members: [...(list.shared.members ?? []).filter(each => each.id !== member.id), member] },
    })))) throw new SharedListError('not-saved');
    let grant;
    try {
      grant = await makeListGrant({
        listKey: granted.key, signingKey: keys.signingKey, listId: sharedId, epoch: granted.epoch, ownerId: owner, recipientId: member.id,
        recipientPublicKey: member.publicKey, role,
      });
    } catch (error) { throw sharedListError(error); }
    await ask(client.rpc('noticas_add_list_member', {
      p_list_id: sharedId, p_user_id: member.id, p_epoch: granted.epoch, p_role: role, p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
    }));
  }

  /** The people an owned list is shared with, from the owner's record, and whether each has accepted. */
  async function people(sharedId) {
    const record = owned(sharedId).shared.members ?? [];
    /** @type {any[] | null} */
    let rows = null;
    try { rows = await ask(client.from('noticas_list_members').select('user_id,accepted_at').eq('list_id', sharedId)); } catch { /* Shown without it. */ }
    return record.map(({ id, email, role }) => {
      const row = rows?.find(each => each.user_id === id);
      return { id, email, role, state: !rows ? 'unknown' : !row ? 'missing' : row.accepted_at ? 'accepted' : 'invited' };
    });
  }

  /**
   * The lists others have shared with this account that it has not answered. Each is opened with its grant to
   * name it; what will be pinned for it is what the server names now, trusted this first time.
   */
  async function invites() {
    const grants = await ask(client.from('noticas_list_members').select('list_id,epoch,role,wrapped_key,signature,accepted_at').eq('user_id', owner).is('accepted_at', null));
    const known = new Set(listsOf(sync.workspace).map(list => list.sharedId ?? list.sharing?.id));
    const offers = [];
    for (const grant of grants ?? []) {
      const sharedId = grant.list_id;
      if (known.has(sharedId) || grant.role === 'owner') continue;
      try {
        const [row, signingKey, email, keys] = await Promise.all([
          ask(client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,ciphertext').eq('id', sharedId).maybeSingle()),
          ask(client.rpc('noticas_list_owner_signing_key', { p_list_id: sharedId })),
          ask(client.rpc('noticas_list_owner_email', { p_list_id: sharedId })).catch(() => null),
          accountKeys(),
        ]);
        if (!row || row.epoch !== grant.epoch || !isAccountPublicKey(signingKey)) continue;
        const opened = await openListGrant({
          privateKey: keys.privateKey, listId: sharedId, ownerId: row.owner_id, ownerSigningKey: signingKey, recipientId: owner,
          recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
        });
        const { list } = await decryptSharedList(opened.key, { listId: sharedId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, grant.epoch);
        const content = readSharedList(list, now());
        offers.push({
          sharedId, name: content.name, kind: content.kind, count: content.tasks.length, role: grant.role, from: typeof email === 'string' ? email : '',
          shared: { owner: row.owner_id, signingKey, epoch: grant.epoch, ...(typeof email === 'string' && email ? { email } : {}) },
        });
      } catch { /* An invite this device can't open is not offered. */ }
    }
    return offers;
  }

  /** Puts a list from `invites()` on the board, in a category, and tells the server it was accepted. */
  async function accept(offer, categoryId) {
    const existing = pointerOf(sync.workspace, offer.sharedId);
    if (existing) return existing.id;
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
    await ask(client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: false }));
  }

  /** Deletes a shared list this account owns, for everyone on it. */
  async function deleteForEveryone(sharedId) {
    owned(sharedId);
    held.add(sharedId);
    try {
      for (let attempt = 0; ; attempt++) {
        // The list stays while its folder holds a file, so the folder is emptied first.
        try { if (images) await images.empty(sharedId); } catch (error) { throw sharedListError(error); }
        const { error } = await client.rpc('noticas_delete_shared_list', { p_id: sharedId }).then(answer => answer, failure => ({ error: failure }));
        if (!error) break;
        if (error.code !== 'NS002' || attempt >= 2) throw sharedListError(error);
      }
      if (!edit(workspace => changeList(workspace, sharedId, () => null))) throw new SharedListError('not-saved');
    } finally {
      held.delete(sharedId);
      track(sync.workspace);
      tell();
    }
  }

  return {
    board, peek, save, carry, pins, beforeMerge, share, invite, people, invites, accept, decline, deleteForEveryone, canUploadWorkspace,
    /** Whether `board` is the one last made or saved here: nothing in it waits to be saved. */
    saved: candidate => candidate === lastBoard,
    /** The shared lists whose contents changed since the app last took the board. */
    get behind() { return [...lists.values()].some(entry => entry.shown && entry.container.content !== entry.shown); },
    /** The container of a shared list on the board. */
    list: sharedId => lists.get(sharedId)?.container ?? null,
    /** This account's role on a list, once its grant has been opened. */
    role: sharedId => lists.get(sharedId)?.container.role ?? null,
    /** Keeps a list's container while it has no pointer yet, and lets it go again. */
    hold(sharedId) { held.add(sharedId); return open(sharedId).container; },
    release(sharedId) { held.delete(sharedId); track(sync.workspace); },
    edit,
    stop() { stopped = true; },
  };
}
