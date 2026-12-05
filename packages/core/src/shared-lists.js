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
import { mergeSharedList, stampSharedList } from './shared-list.js';
import { createSharedListContainer } from './shared-list-sync.js';

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

// Compares two workspaces whatever order their fields were written in.
function sameWorkspace(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((value, index) => sameWorkspace(value, b[index]));
  const keys = Object.keys(a).filter(key => a[key] !== undefined);
  return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length && keys.every(key => sameWorkspace(a[key], b[key]));
}

const pointersOf = workspace => workspace.categories.flatMap(category => category.lists.filter(isSharedList).map(list => ({ category, list })));
const pointerOf = (workspace, sharedId) => pointersOf(workspace).find(({ list }) => list.sharedId === sharedId)?.list ?? null;
const changeList = (workspace, sharedId, change) => ({
  ...workspace,
  categories: workspace.categories.map(category => !category.lists.some(list => list.sharedId === sharedId) ? category
    : { ...category, lists: category.lists.flatMap(list => list.sharedId === sharedId ? change(list) ?? [] : [list]) }),
});
const ownReminder = ({ date, time }) => (time ? { date, time } : { date });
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
 * }} options
 * `sync` is the sync engine that holds the workspace. `accountKeys` gives the account's key pairs, opened with the
 * workspace key. `changed` runs when the board has changed underneath the app: a shared list's contents arrived or
 * were merged, a list became available or unavailable, or something pinned was saved in the workspace. The app
 * then takes `board()` again. `notice` hands over what the person should be told.
 */
export function createSharedLists({ sync, client, owner, store, accountKeys, now = Date.now, online, changed = () => {}, notice = () => {} }) {
  /**
   * Each shared list on the board. `shown` is the contents the app's board was last made from, or null when the
   * list was shown as unavailable; `behind` says the list has moved on since.
   * @type {Map<string, { container: any, shown: any, opened: number }>}
   */
  const lists = new Map();
  /** The highest epoch accepted for each list, also while the workspace can't be saved. @type {Map<string, number>} */
  const floors = new Map();
  /** Lists being set up, which have no pointer in the workspace yet. */
  const held = new Set();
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
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer) return null;
    return { owner: pointer.shared.owner, signingKey: pointer.shared.signingKey, epoch: Math.max(pointer.shared.epoch, floors.get(sharedId) ?? 1) };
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
    /** @type {{ container: any, shown: any, opened: number }} */
    const entry = { container: null, shown: null, opened: ++fetches };
    entry.container = createSharedListContainer({
      id: sharedId, owner, client, store, online, now, accountKeys,
      pins: () => pins(sharedId),
      heads: context => heads(context, entry, sharedId),
      raiseFloor: epoch => raiseFloor(sharedId, epoch),
      wake: delay => sync.wake(delay),
      changed: () => {
        if (lists.get(sharedId) !== entry) return;
        if (entry.container.status.mode === 'gone') gone(sharedId);
        tell();
      },
      applied: change => {
        if (lists.get(sharedId) !== entry) return;
        // A change that takes away more than the list's trash can hold: the copy from before it is kept first.
        const stays = new Set(change.content?.tasks.map(item => item.id));
        if (change.previous?.tasks.filter(item => !stays.has(item.id)).length > TRASH_LIMIT) {
          say({ kind: 'emptied', sharedId, name: change.previous.name, kept: keepRecovery(change.previous.name, change.previous) });
        }
        settle(sharedId, change);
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
    for (const id of wanted) open(id);
    for (const id of [...lists.keys()]) if (!wanted.has(id) && !held.has(id)) close(id);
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
    if (!entry || !pointer || held.has(sharedId)) return;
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
    track(sync.workspace);
    if (behind) tell();
    return saved;
  }

  /**
   * Applies edits made to a list's items in the workspace to the shared list those items have since moved into,
   * by item ID. `started` are the items as they were before the edits and `items` as they are after.
   */
  function carry(sharedId, started, items) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const entry = open(sharedId);
    const reminders = Object.fromEntries(items.filter(item => item.reminder && !item.done).map(item => [item.id, ownReminder(item.reminder)]));
    const as = tasks => ({ version: 1, name: pointer?.name ?? 'List', ...(pointer?.kind ? { kind: pointer.kind } : {}), tasks: tasks.map(withoutReminder), trash: [] });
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

  return {
    board, save, carry, pins,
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
