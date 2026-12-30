import { fitItems, fitWorkspaceLimits, itemName, stampVersion, taskCount, TRASH_LIMIT, trashExpired, validateState } from './model.js';
import { nextReminder } from './reminders.js';
import { trustedStamp } from './trusted-time.js';
import { WorkspaceLimitError } from './workspace-backup.js';

/**
 * @import { Json } from './loose-types.js'
 * @import { Category, DeletedItem, Item, List, PinnedMember, SharedListPin, TrashEntry, Workspace } from './model.js'
 * @import { ImageRef } from './images.js'
 * @import { Reminder, ReminderRepeat } from './reminders.js'
 *
 * @typedef {SharedListPin & { joined?: boolean }} Pins What is pinned for a shared list or category.
 *
 * @typedef {object} IndexRecord Something in a workspace apart from where it is, its fields gone through by name.
 * @property {string} id
 * @property {Json} item The category, list or item itself.
 * @property {Record<string, Json>} fields
 * @property {string | null} parent
 * @property {'category' | 'list' | 'task'} kind
 * @typedef {{ records: Map<string, IndexRecord>, orders: Map<string | null, string[]> }} WorkspaceIndex
 *
 * @typedef {{ id: string, title: string, field: string, device: string, cloud: string }} Issue What the person is asked to choose between.
 * @typedef {'device' | 'cloud' | { text: string }} Choice
 */

/** @param {Json} a @param {Json} b @returns {boolean} */
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  const aKeys = Object.keys(a).filter(k => a[k] !== undefined);
  const bKeys = Object.keys(b).filter(k => b[k] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) if (!Object.hasOwn(b, k) || !same(a[k], b[k])) return false;
  return true;
}
// A note may have no title; then the first line of its text names it.
/** @param {{ name?: string } | Category | List | Item} item */
const name = item => 'name' in item ? item.name ?? '' : itemName(/** @type {Item} */ (item));
// The times a note keeps, and when a category was archived. When both devices changed one, the later time stands and
// nobody is asked about a clock: a category one device archived and the other renamed stays archived, with its new
// name, and one device's unarchiving stands against the other's leaving it be.
const stamps = new Set(['created', 'edited', 'archivedAt']);
/**
 * @param {number | undefined} previous
 * @param {number | undefined} current
 * @param {number | undefined} latest
 * @returns {number | undefined}
 */
function mergeStamp(previous, current, latest) {
  if (current === latest || latest === previous) return current;
  if (current === previous) return latest;
  return Math.max(current ?? 0, latest ?? 0) || undefined;
}
// A completed task's place among the completed is numbered by the device that completed it. When two devices each
// numbered it, the later place stands and nobody is asked.
const mergeCompletedOrder = mergeStamp;
/** @param {Reminder | null | undefined} reminder */
const withoutNext = reminder => {
  if (!reminder) return reminder;
  const { next: _, ...rest } = reminder;
  return rest;
};
/** @type {Record<string, string>} */
const fieldNames = { name: 'Name', kind: 'Kind', title: 'Title', details: 'Details', done: 'Completion', parent: 'Location', reminder: 'Reminder', icon: 'Icon', images: 'Images' };
const canonicalFields = [
  'name', 'icon', 'sortOrder', 'archivedAt', 'kind', 'title', 'details', 'done', 'completedOrder',
  'parentId', 'reminder', 'images', 'created', 'edited', 'sharedId', 'shared', 'reminders',
  'sharedCategoryId', 'sharedCategory', 'sharing', 'unavailable',
];
const fieldRank = new Map(canonicalFields.map((f, i) => [f, i]));
/** @param {Iterable<string>} keys */
function sortFieldKeys(keys) {
  return [...keys].sort((a, b) => {
    const ra = fieldRank.get(a);
    const rb = fieldRank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}
/** @param {string | undefined} kind */
const describeKind = kind => kind === 'note' ? 'Note' : 'Task';
/** @param {readonly ImageRef[] | undefined} images */
const describeImages = images => !images?.length ? 'No images' : images.length === 1 ? '1 image' : `${images.length} images`;
/** @param {Reminder | null | undefined} reminder */
const describeReminder = reminder => !reminder ? 'No reminder'
  : [reminder.date, reminder.time, reminder.repeat && `repeats every ${reminder.repeat.every} ${reminder.repeat.unit}`].filter(Boolean).join(' ');

// A pointer to a shared list (model.js) is never asked about: nothing on it is the person's own wording. When both
// devices changed one of its fields, this device's stands, except for the parts below.
/**
 * @template T
 * @param {T} previous
 * @param {T} current
 * @param {T} latest
 */
function settle(previous, current, latest) {
  return same(current, latest) || same(latest, previous) || !same(current, previous) ? current : latest;
}
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
/** @param {Json} obj @param {string} key */
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
// Entries with an ID, or the values of a map, combined one by one.
function settleEach(previous = {}, current = {}, latest = {}) {
  /** @type {Record<string, Json>} */
  const merged = {};
  for (const key of new Set([...Object.keys(current), ...Object.keys(latest)])) {
    if (unsafeKeys.has(key)) continue;
    const value = settle(own(previous, key), own(current, key), own(latest, key));
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}
/** @param {PinnedMember[] | undefined} entries */
const byId = entries => Object.fromEntries((entries ?? []).map(entry => [entry.id, entry]));
// What is pinned for a shared list: the higher epoch floor always stands, so no device brings back a lower one,
// and the owner's record of the people on the list is combined entry by entry.
// A list that changed hands has a new owner pinned by the device that followed the handover. That side stands
// whole against one that has not followed it yet, whose owner, and whose record of the people if it has one,
// are from before.
/** @param {Pins} pins */
const handedAt = pins => pins.handedOver?.epoch ?? 0;
/**
 * @param {Pins | undefined} previous
 * @param {Pins | undefined} current
 * @param {Pins | undefined} latest
 * @returns {Pins | undefined}
 */
function mergePins(previous, current, latest) {
  if (!current || !latest) return current ?? latest;
  if (handedAt(current) !== handedAt(latest)) {
    return { ...(handedAt(current) > handedAt(latest) ? current : latest), epoch: Math.max(current.epoch, latest.epoch) };
  }
  const pins = { ...latest, ...current, epoch: Math.max(current.epoch, latest.epoch) };
  if (current.members || latest.members) pins.members = Object.values(settleEach(byId(previous?.members), byId(current.members), byId(latest.members)));
  // Whether the list is shared to view only is whichever side changed it, so a note one device took off stays off.
  if (settle(previous?.viewer, current.viewer, latest.viewer)) pins.viewer = true; else delete pins.viewer;
  return pins;
}
// The person's own reminders for a shared list's tasks, by task.
/** @param {Json} previous @param {Json} current @param {Json} latest */
function mergeOwnReminders(previous, current, latest) {
  const merged = settleEach(previous, current, latest);
  return Object.keys(merged).length ? merged : undefined;
}
const pointerFields = { shared: mergePins, reminders: mergeOwnReminders };
// A shared category's name, icon and members come from the category's content and pins, which every device
// writes the same way, so nothing of one is asked about either (shared-lists.js).
/** @param {IndexRecord | undefined} record */
const isPointer = record => (record?.kind === 'list' && record.fields.sharedId !== undefined)
  || (record?.kind === 'category' && record.fields.sharedCategoryId !== undefined);
const categoryPointerFields = { sharedCategory: mergePins };

/** @param {Workspace} workspace @returns {WorkspaceIndex} */
function indexWorkspace(workspace) {
  /** @type {WorkspaceIndex['records']} */
  const records = new Map();
  /** @type {WorkspaceIndex['orders']} */
  const orders = new Map();
  /** @param {Json[]} items @param {string | null} parent @param {IndexRecord['kind']} kind @param {string} [childKey] */
  function visit(items, parent, kind, childKey) {
    orders.set(parent, items.map(item => item.id));
    for (const item of items) {
      const { id } = item;
      const fields = { ...item };
      delete fields.id;
      if (childKey) delete fields[childKey];
      records.set(id, { id, item, fields, parent, kind });
      if (kind === 'category') visit(item.lists, id, 'list', 'tasks');
      if (kind === 'list') visit(item.tasks, id, 'task');
    }
  }
  visit(workspace.categories, null, 'category', 'lists');
  return { records, orders };
}

/** @param {WorkspaceIndex} index @param {string} id @param {string} root */
function inside(index, id, root) {
  for (let parent = index.records.get(id)?.parent; parent; parent = index.records.get(parent)?.parent) {
    if (parent === root) return true;
  }
  return false;
}

// Those known to be there, as when the ID came from the same index.
/** @param {WorkspaceIndex} index @param {string} id */
const recordIn = (index, id) => /** @type {IndexRecord} */ (index.records.get(id));
/** @param {WorkspaceIndex} index @param {string | null} parent */
const orderIn = (index, parent) => /** @type {string[]} */ (index.orders.get(parent));

/** @param {WorkspaceIndex} before @param {WorkspaceIndex} after @param {string} id */
function unchanged(before, after, id) {
  const original = recordIn(before, id);
  const edited = recordIn(after, id);
  if (original.parent !== edited.parent || !same(original.item, edited.item)) return false;
  const previous = orderIn(before, original.parent);
  const current = orderIn(after, edited.parent);
  const positions = new Map(current.map((item, i) => [item, i]));
  const position = positions.get(id) ?? -1;
  const previousPosition = previous.indexOf(id);
  return previous.every((item, i) => !positions.has(item) || (i < previousPosition) === ((positions.get(item) ?? -1) < position));
}

// `order` with the items only `other` has put in after the one each follows there.
/** @param {string[]} order @param {string[]} other */
export function placeMissing(order, other) {
  const present = new Set(order);
  const result = [...order];
  /** @type {string | undefined} */
  let anchor;
  for (const id of other) {
    if (!present.has(id)) {
      const index = anchor === undefined ? 0 : result.indexOf(anchor) + 1;
      result.splice(index, 0, id);
      present.add(id);
    }
    anchor = id;
  }
  return result;
}

// Merge relative order, so inserting a task doesn't look like moving all the others.
/** @param {string[]} base @param {string[]} device @param {string[]} cloud @param {string[]} ids @param {() => Choice} choose */
function mergeOrder(base, device, cloud, ids, choose) {
  if (device.length === ids.length && (same(device, cloud) || same(base, cloud))) return device;
  if (cloud.length === ids.length && same(base, device)) return cloud;

  const [basePositions, devicePositions, cloudPositions] =
    [base, device, cloud].map(order => new Map(order.map((id, i) => [id, i])));
  /** @param {Map<string, number>} map @param {string} a @param {string} b */
  const before = (map, a, b) => {
    const first = map.get(a), second = map.get(b);
    return first !== undefined && second !== undefined ? first < second : undefined;
  };
  /** @param {string} a @param {string} b */
  function preference(a, b) {
    const previous = before(basePositions, a, b);
    const local = before(devicePositions, a, b);
    const remote = before(cloudPositions, a, b);
    if (local === remote || remote === undefined) return local;
    if (local === undefined || local === previous) return remote;
    if (remote === previous) return local;
    return null;
  }
  const chosenOrder = () => choose() === 'cloud' ? placeMissing(cloud, device) : placeMissing(device, cloud);
  // Bound work on very large lists with simultaneous order changes.
  if (ids.length > 1000) return chosenOrder();

  const incoming = ids.map(() => 0);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const direction = preference(ids[i], ids[j]);
      if (direction === null) return chosenOrder();
      if (direction !== undefined) incoming[direction ? j : i]++;
    }
  }
  const result = [];
  while (result.length < ids.length) {
    const next = incoming.indexOf(0);
    if (next === -1) return chosenOrder();
    incoming[next] = -1;
    result.push(ids[next]);
    for (let i = 0; i < ids.length; i++) {
      if (incoming[i] > 0 && preference(ids[next], ids[i])) incoming[i]--;
    }
  }
  return result;
}

/**
 * @param {TrashEntry[]} entries
 * @param {Map<string | null, string[]>} orders
 * @param {WorkspaceIndex} original
 * @param {Map<string, TrashEntry>} deviceTrash
 * @param {Map<string, TrashEntry>} cloudTrash
 */
function positionUndoEntries(entries, orders, original, deviceTrash, cloudTrash) {
  /** @type {Map<string | null, number>} */
  const editedParents = new Map();
  for (const { entity } of entries) {
    const record = original.records.get(entity.id);
    if (!record || !orders.has(record.parent)) continue;
    const side = Number(deviceTrash.has(entity.id)) + 2 * Number(cloudTrash.has(entity.id));
    if (side === 1 || side === 2) editedParents.set(record.parent, (editedParents.get(record.parent) ?? 0) | side);
  }
  // Simulate Undo in reverse order when both sides deleted siblings from the same collection.
  return [...entries].reverse().map(entry => {
    const parent = entry.kind === 'task' ? entry.listId : entry.kind === 'list' ? entry.categoryId : null;
    if (editedParents.get(parent) !== 3) return entry;
    const current = /** @type {string[]} */ (orders.get(parent));
    const currentSet = new Set(current);
    const previous = orderIn(original, parent);
    const position = previous.indexOf(entry.entity.id);
    const next = position === -1 ? undefined : previous.slice(position + 1).find(id => currentSet.has(id));
    const before = position === -1 ? undefined : previous.slice(0, position).findLast(id => currentSet.has(id));
    const index = next !== undefined ? current.indexOf(next) : before !== undefined ? current.indexOf(before) + 1 : entry.index;
    current.splice(index, 0, entry.entity.id);
    return { ...entry, index };
  }).reverse();
}

/** @param {TrashEntry} entry @param {Map<string, IndexRecord>} records */
function pruneRestoredChildren(entry, records) {
  /** @param {List} list */
  const pruneList = list => ({ ...list, tasks: list.tasks.filter(task => !records.has(task.id)) });
  if (entry.kind === 'task') return withChildren(entry, entry.children?.filter(task => !records.has(task.id)));
  if (entry.kind === 'list') return { ...entry, entity: pruneList(entry.entity) };
  if (entry.kind === 'category') {
    const lists = entry.entity.lists.filter(list => !records.has(list.id)).map(pruneList);
    return { ...entry, entity: { ...entry.entity, lists } };
  }
  return entry;
}

// A deleted task's entry lists its child tasks only while it has some.
/** @param {DeletedItem} entry @param {Item[] | undefined} children */
function withChildren(entry, children) {
  const { children: _, ...rest } = entry;
  return children?.length ? { ...rest, children } : rest;
}

// Tasks and lists held inside a deleted list, category or parent task entry.
/** @param {TrashEntry} entry */
function nestedIds(entry) {
  if (entry.kind === 'task') return entry.children?.map(task => task.id) ?? [];
  if (entry.kind === 'list') return entry.entity.tasks.map(task => task.id);
  if (entry.kind === 'category') return entry.entity.lists.flatMap(list => [list.id, ...list.tasks.map(task => task.id)]);
  return [];
}

// The deleted list (or category, for a list) that holds an item inside a deleted entry.
/** @param {TrashEntry} entry @param {string} id */
function holderOf(entry, id) {
  if (entry.kind === 'category') return entry.entity.lists.find(list => list.tasks.some(task => task.id === id))?.id ?? entry.entity.id;
  return entry.entity.id;
}

/** @param {TrashEntry} entry @param {string} id */
function withoutNested(entry, id) {
  /** @param {List} list */
  const pruneList = list => ({ ...list, tasks: list.tasks.filter(task => task.id !== id) });
  if (entry.kind === 'task') return withChildren(entry, entry.children?.filter(task => task.id !== id));
  if (entry.kind === 'list') return { ...entry, entity: pruneList(entry.entity) };
  const lists = entry.entity.lists.filter(list => list.id !== id).map(pruneList);
  return { ...entry, entity: { ...entry.entity, lists } };
}

// An item can sit inside two deleted entries when one side moved it and the other deleted the
// list it came from. Keep it where it was moved to, so undo restores it where it was last.
/** @param {Map<string, TrashEntry>} trash @param {WorkspaceIndex} original */
function keepNestedOnce(trash, original) {
  /** @type {Map<string, string[]>} */
  const holders = new Map();
  /** @param {string} key */
  const entryAt = key => /** @type {TrashEntry} */ (trash.get(key));
  for (const [key, entry] of trash) for (const id of nestedIds(entry)) holders.set(id, [...holders.get(id) ?? [], key]);
  for (const [id, keys] of holders) {
    if (keys.length < 2) continue;
    const before = original.records.get(id)?.parent;
    const keep = keys.find(key => holderOf(entryAt(key), id) !== before) ?? keys[0];
    for (const key of keys) if (key !== keep) trash.set(key, withoutNested(entryAt(key), id));
  }
}

// What a deleted list or category still holds, so two versions of it can be told apart.
/** @param {TrashEntry} entry */
function nestedSummary(entry) {
  if (entry.kind === 'list') {
    return entry.entity.tasks.length ? `Tasks: ${entry.entity.tasks.map(name).join(', ')}` : 'No tasks';
  }
  if (entry.kind === 'category') {
    return entry.entity.lists.length ? `Lists: ${entry.entity.lists.map(name).join(', ')}` : 'No lists';
  }
  return null;
}

/**
 * @param {Workspace} base
 * @param {Workspace} device
 * @param {Workspace} cloud
 * @returns {{ workspace?: Workspace, issues?: Issue[], limit?: string }}
 */
export function mergeWorkspace(base, device, cloud, choices = new Map(), now = trustedStamp(Date.now())) {
  const indexes = [base, device, cloud].map(indexWorkspace);
  const [original, local, remote] = indexes;
  const ids = [...new Set([...original.records.keys(), ...local.records.keys(), ...remote.records.keys()])];
  // A deletion the trash no longer keeps is left out on every side, so one device dropping it is no change to combine.
  const trashMaps = [base, device, cloud].map(workspace => new Map(workspace.trash
    .filter(entry => !trashExpired(entry, now)).map(entry => [entry.entity.id, entry])));
  /** @type {Issue[]} */
  const issues = [];
  /** @param {Issue} issue */
  function choose(issue) {
    const choice = choices.get(issue.id);
    if (choice) return choice;
    issues.push(issue);
    return 'device';
  }
  /**
   * @param {(value: Json) => string} [display]
   * @param {string} id
   * @param {string} title
   * @param {string} field
   * @param {Json} previous
   * @param {Json} current
   * @param {Json} latest
   */
  function value(id, title, field, previous, current, latest, display = String) {
    if (same(current, latest) || same(latest, previous)) return current;
    if (same(current, previous)) return latest;
    const choice = choose({ id, title, field, device: display(current), cloud: display(latest) });
    if (typeof choice === 'object' && field === 'Details') return choice.text;
    return choice === 'cloud' ? latest : current;
  }

  // Resolve a deleted container as a unit before merging its surviving children.
  /** @type {Map<string, WorkspaceIndex>} */
  const overrides = new Map();
  /** @type {Map<string, IndexRecord>} */
  const movedOut = new Map();
  for (const id of ids) {
    const before = original.records.get(id);
    const fromDevice = local.records.get(id);
    const fromCloud = remote.records.get(id);
    const survivor = fromDevice || fromCloud;
    if (!before || !survivor || Boolean(fromDevice) === Boolean(fromCloud) || overrides.has(id) || movedOut.has(id)) continue;
    const surviving = fromDevice ? local : remote;
    const deleted = fromDevice ? remote : local;
    const deletedTrash = fromDevice ? trashMaps[2] : trashMaps[1];
    if (unchanged(original, surviving, id)) continue;
    if (isPointer(before) && !isPointer(survivor)) {
      // A shared list its owner took back is their own list again on one device, while the other let go of the
      // pointer when the shared list went: the list stays, and nobody is asked.
      overrides.set(id, surviving);
      continue;
    }
    if (isPointer(survivor)) {
      // A pointer goes only on purpose: the list was left, or is gone. A list one device shared while the other
      // deleted it stays, since its items are in the shared list now.
      overrides.set(id, isPointer(before) ? deleted : surviving);
      continue;
    }
    const changed = ids.filter(affected => {
      if (!inside(surviving, affected, id)) return false;
      const before = original.records.get(affected);
      const after = recordIn(surviving, affected);
      return before?.parent !== after.parent || !same(before?.fields, after.fields);
    }).map(affected => name(recordIn(surviving, affected).item));
    const details = survivor.kind === 'task' ? survivor.item.details : changed.join('\n');
    const kept = `Keep ${survivor.kind} and its changes${details ? '\n\n' + details : ''}`;
    const removed = `Delete ${survivor.kind}`;
    const side = choose({ id: `delete:${id}`, title: name(survivor.item), field: 'Deletion',
      device: fromDevice ? kept : removed, cloud: fromCloud ? kept : removed });
    const source = side === 'cloud' ? remote : local;
    for (const affected of ids) {
      if (affected !== id) {
        const stillInside = inside(surviving, affected, id);
        if (!stillInside && !inside(original, affected, id)) continue;
        if (deleted.records.has(affected) && (source === surviving || !stillInside)) continue;
        if (source === deleted && !stillInside) {
          // A separate deletion still needs its own review. A move out—or a deletion from
          // something that moved out—survives a container deletion.
          const moved = surviving.records.get(affected);
          if (moved && !deletedTrash.has(affected)) movedOut.set(affected, moved);
          continue;
        }
      }
      if (overrides.has(affected) && overrides.get(affected) !== source) return {};
      overrides.set(affected, source);
    }
  }
  if (issues.length) return { issues };

  // Completing a repeating task makes its next occurrence and notes that copy on the completed task (`reminder.next`).
  // Two devices that each completed the same task each made a copy. One stays: this device's, unless only the
  // cloud's was worked on since. A copy that was edited or completed is never dropped, so two such copies both stay.
  /** @type {Map<string, string>} */
  const nextCopies = new Map();
  /** @type {Set<string>} */
  const duplicates = new Set();
  /** @param {ReminderRepeat | undefined} a @param {ReminderRepeat | undefined} b */
  const sameRepeat = (a, b) => !!a && !!b
    && a.every === b.every && a.unit === b.unit
    && (a.start ?? undefined) === (b.start ?? undefined)
    && (a.until ?? undefined) === (b.until ?? undefined)
    && (a.count ?? undefined) === (b.count ?? undefined)
    && JSON.stringify(a.weekdays ?? null) === JSON.stringify(b.weekdays ?? null);
  /** @param {Reminder | null | undefined} a @param {Reminder | null | undefined} b */
  const sameReminder = (a, b) => {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.date === b.date
      && (a.time ?? undefined) === (b.time ?? undefined)
      && (a.next ?? undefined) === (b.next ?? undefined)
      && JSON.stringify(a.occurrence ?? null) === JSON.stringify(b.occurrence ?? null)
      && (a.repeat || b.repeat ? sameRepeat(a.repeat, b.repeat) : true);
  };
  /** @param {Reminder | undefined} taskRem @param {Reminder | undefined} copyRem @param {Reminder | undefined} otherCopyRem */
  const matchesSpawnedReminder = (taskRem, copyRem, otherCopyRem) => {
    if (!taskRem?.repeat || !copyRem || copyRem.next !== undefined || copyRem.occurrence !== undefined) return false;
    if ((copyRem.time ?? undefined) !== (taskRem.time ?? undefined)) return false;
    if (taskRem.repeat.count !== undefined && taskRem.repeat.count <= 1) return false;
    const expectedRepeat = {
      ...taskRem.repeat,
      start: taskRem.repeat.start ?? taskRem.date,
      ...(taskRem.repeat.count !== undefined ? { count: taskRem.repeat.count - 1 } : {}),
    };
    if (!sameRepeat(copyRem.repeat, expectedRepeat)) return false;
    if (copyRem.date <= taskRem.date) return false;
    if (taskRem.repeat.until && copyRem.date > taskRem.repeat.until) return false;
    return sameReminder(copyRem, otherCopyRem) || sameReminder(copyRem, nextReminder(/** @type {Reminder} */ (withoutNext(taskRem)), new Date(0)));
  };
  for (const id of ids) {
    const fromDevice = local.records.get(id);
    const fromCloud = remote.records.get(id);
    const mine = fromDevice?.fields.reminder?.next;
    const theirs = fromCloud?.fields.reminder?.next;
    if (!mine || !theirs || mine === theirs || overrides.has(id) || movedOut.has(id)) continue;
    /**
     * @param {WorkspaceIndex} index
     * @param {IndexRecord} task
     * @param {string} copyId
     * @param {Reminder | undefined} otherCopyRem
     */
    const copyOf = (index, task, copyId, otherCopyRem) => {
      const copy = !original.records.has(copyId) && !overrides.has(copyId) && index.records.get(copyId);
      if (!copy || copy.kind !== 'task') return null;
      const children = (index.orders.get(copy.parent) ?? []).filter(child => index.records.get(child)?.fields.parentId === copyId);
      const origChildren = (index.orders.get(task.parent) ?? []).filter(child => index.records.get(child)?.fields.parentId === id);
      const subtasksUntouched = children.length === origChildren.length
        && children.every((childId, i) => {
          if (original.records.has(childId)) return false;
          const child = index.records.get(childId);
          const orig = index.records.get(origChildren[i]);
          return !!child && !!orig
            && !child.fields.done
            && child.fields.title === orig.fields.title
            && child.fields.details === orig.fields.details
            && same(child.fields.images ?? null, orig.fields.images ?? null)
            && child.fields.reminder === undefined;
        });
      const untouched = copy.parent === task.parent
        && (copy.fields.parentId ?? undefined) === (task.fields.parentId ?? undefined)
        && !copy.fields.done
        && copy.fields.title === task.fields.title
        && copy.fields.details === task.fields.details
        && same(copy.fields.images ?? null, task.fields.images ?? null)
        && matchesSpawnedReminder(task.fields.reminder, copy.fields.reminder, otherCopyRem)
        && subtasksUntouched;
      return { ids: [copyId, ...children], untouched };
    };
    const devCopyRem = local.records.get(mine)?.fields.reminder;
    const cloudCopyRem = remote.records.get(theirs)?.fields.reminder;
    const deviceCopy = copyOf(local, fromDevice, mine, cloudCopyRem);
    const cloudCopy = copyOf(remote, fromCloud, theirs, devCopyRem);
    if (!deviceCopy || !cloudCopy || local.records.has(theirs) || remote.records.has(mine)) continue;
    /** @param {WorkspaceIndex} index @param {IndexRecord} task */
    const taskEditedFromBase = (index, task) => {
      const beforeTask = original.records.get(id);
      if (!beforeTask) return false;
      if (task.fields.title !== beforeTask.fields.title
        || task.fields.details !== beforeTask.fields.details
        || !same(task.fields.images ?? null, beforeTask.fields.images ?? null)) return true;
      const beforeKids = (original.orders.get(beforeTask.parent) ?? []).filter(c => original.records.get(c)?.fields.parentId === id);
      const nowKids = (index.orders.get(task.parent) ?? []).filter(c => index.records.get(c)?.fields.parentId === id);
      if (beforeKids.length !== nowKids.length) return true;
      return nowKids.some((cid, i) => {
        if (cid !== beforeKids[i]) return true;
        const bc = original.records.get(cid), nc = index.records.get(cid);
        return !bc || !nc || bc.fields.title !== nc.fields.title || bc.fields.details !== nc.fields.details
          || !same(bc.fields.images ?? null, nc.fields.images ?? null);
      });
    };
    const dropped = cloudCopy.untouched && deviceCopy.untouched
      ? (taskEditedFromBase(local, fromDevice) && taskEditedFromBase(remote, fromCloud) ? null
        : taskEditedFromBase(remote, fromCloud) && !taskEditedFromBase(local, fromDevice) ? deviceCopy : cloudCopy)
      : cloudCopy.untouched ? cloudCopy
      : deviceCopy.untouched ? deviceCopy
      : null;
    if (dropped) for (const copyId of dropped.ids) duplicates.add(copyId);
    nextCopies.set(id, dropped === deviceCopy ? theirs : mine);
  }
  // The rest of a reminder is the person's own; which copy carries the series on is not.
  /**
   * @param {string} id
   * @param {string} title
   * @param {Reminder | undefined} previous
   * @param {Reminder | undefined} current
   * @param {Reminder | undefined} latest
   */
  function mergeReminder(id, title, previous, current, latest) {
    const reminder = value(`field:${id}:reminder`, title, fieldNames.reminder, withoutNext(previous), withoutNext(current), withoutNext(latest), describeReminder);
    const next = reminder && (nextCopies.get(id) ?? settle(previous?.next, current?.next, latest?.next));
    return next ? { ...reminder, next } : reminder;
  }

  /** @type {WorkspaceIndex['records']} */
  const records = new Map();
  for (const id of ids) {
    if (duplicates.has(id)) continue;
    const before = original.records.get(id);
    const fromDevice = local.records.get(id);
    const fromCloud = remote.records.get(id);
    let item;
    const override = overrides.get(id);
    if (override) item = override.records.get(id);
    else if (movedOut.has(id)) item = movedOut.get(id);
    else if (fromDevice && fromCloud) {
      if (fromDevice.kind !== fromCloud.kind || (before && before.kind !== fromDevice.kind)) return {};
      const title = name(fromDevice.item);
      const parent = value(`parent:${id}`, title, fieldNames.parent, before?.parent, fromDevice.parent, fromCloud.parent,
        parentId => name(local.records.get(parentId)?.item ?? remote.records.get(parentId)?.item ?? { name: 'Workspace' }));
      const keys = sortFieldKeys(new Set([...Object.keys(fromDevice.fields), ...Object.keys(fromCloud.fields)].filter(field => !unsafeKeys.has(field))));
      const pointer = isPointer(fromDevice) || isPointer(fromCloud);
      const pointerMap = fromDevice.kind === 'category' ? categoryPointerFields : pointerFields;
      const fields = Object.fromEntries(keys.map(field => [field, stamps.has(field)
        ? mergeStamp(own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field))
        : pointer ? (own(pointerMap, field) ?? settle)(own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field))
        // The note that a list's shared list is being made, or still has to be deleted, is not the person's
        // wording either: two devices that each wrote one are not asked which to keep.
        : field === 'sharing' ? settle(own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field))
        : field === 'completedOrder' ? mergeCompletedOrder(own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field))
        : field === 'reminder' ? mergeReminder(id, title, own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field))
        : value(`field:${id}:${field}`, title,
          Object.hasOwn(fieldNames, field) ? fieldNames[field] : field,
          own(before?.fields, field), own(fromDevice.fields, field), own(fromCloud.fields, field),
          field === 'images' ? describeImages : field === 'kind' ? describeKind : undefined)]).filter(([, merged]) => merged !== undefined));
      // An open task has no place among the completed, whichever device's answer left it open.
      if (fields.done === false && fromDevice.fields.completedOrder !== fromCloud.fields.completedOrder) delete fields.completedOrder;
      item = { ...fromDevice, parent, fields };
    } else if (!before) item = fromDevice || fromCloud;
    if (item) records.set(id, item);
  }
  if (issues.length) return { issues };

  // A subtask added on one device while another device moved its parent follows the parent to the new list.
  for (let changed = true, pass = 0; changed && pass < 8; pass++) {
    changed = false;
    for (const [id, item] of records) {
      if (item.kind === 'task' && !original.records.has(id) && item.fields.parentId) {
        const creator = local.records.has(id) ? local : remote;
        if (creator.records.get(item.fields.parentId)?.parent !== creator.records.get(id)?.parent) continue;
        const parentTask = records.get(item.fields.parentId);
        if (parentTask?.kind === 'task' && parentTask.parent !== item.parent) {
          records.set(id, { ...item, parent: parentTask.parent });
          changed = true;
        }
      }
    }
  }

  /** @type {Map<string | null, string[]>} */
  const groups = new Map([[null, []]]);
  for (const { id, parent, kind } of records.values()) {
    if (kind === 'category' ? parent !== null : parent === null || records.get(parent)?.kind !== (kind === 'list' ? 'category' : 'list')) return {};
    const group = groups.get(parent) ?? [];
    groups.set(parent, group);
    group.push(id);
  }
  /** @type {Map<string | null, string[]>} */
  const mergedOrders = new Map();
  /** @param {string} id */
  const merged = id => /** @type {IndexRecord} */ (records.get(id));
  /** @param {string | null} parent */
  function children(parent) {
    const group = groups.get(parent) ?? [];
    const included = new Set(group);
    const [baseOrder, deviceOrder, cloudOrder] = indexes.map(index => (index.orders.get(parent) ?? []).filter(id => included.has(id)));
    const label = parent === null ? 'Categories' : name(merged(parent).fields);
    /** @param {string[]} order */
    const describe = order => order.map(id => name(merged(id).fields)).join('\n');
    const order = mergeOrder(baseOrder, deviceOrder, cloudOrder, group, () => choose({
      id: `order:${parent}`, title: label, field: 'Order', device: describe(deviceOrder), cloud: describe(cloudOrder),
    }));
    mergedOrders.set(parent, [...order]);
    return order.map(id => {
      const { fields, kind } = merged(id);
      /** @type {Json} A category, a list or an item, by its kind. */
      const item = { id, ...fields };
      if (kind === 'category') item.lists = children(id);
      if (kind === 'list') {
        item.tasks = children(id);
        // Each item takes the form of its kind, whichever device turned it into a note or a task.
        fitItems(item.tasks, now);
      }
      return item;
    });
  }
  const categories = children(null);

  /** @type {Map<string, TrashEntry>} */
  const trash = new Map();
  for (const id of new Set(trashMaps.flatMap(map => [...map.keys()]))) {
    if (records.has(id)) continue;
    const [previous, current, latest] = trashMaps.map(map => map.get(id));
    const title = name(/** @type {TrashEntry} */ (current ?? latest ?? previous).entity);
    const source = overrides.get(id);
    const sameDeletion = current && latest && current.kind === latest.kind
      && current.listId === latest.listId && (current.kind !== 'list' || current.categoryId === latest.categoryId)
      && same(current.entity, latest.entity);
    const entry = source ? (source === local ? current : latest) : sameDeletion ? (same(current, previous) ? latest : current)
      : value(`trash:${id}`, title, 'Undo history', previous, current, latest,
        item => item ? [`Keep deleted ${item.kind} in undo history`, item.entity.details ?? name(item.entity), nestedSummary(item)]
          .filter(line => line !== null).join('\n') : 'Remove from undo history');
    if (entry) trash.set(id, pruneRestoredChildren(entry, records));
  }
  // One side can delete a task and then its list, while the other deletes the list with the task
  // still in it. Keep the task once, inside the deleted list, so undoing the list restores it.
  // Prune live (moved-out) descendants before deduplicating nested IDs so tasks deleted from a
  // list that moved out survive in standalone undo history.
  keepNestedOnce(trash, original);
  for (const id of new Set([...trash.values()].flatMap(nestedIds))) trash.delete(id);
  /** @param {string} id */
  const deletion = id => /** @type {TrashEntry} */ (trash.get(id));
  const [baseTrash, localTrash, remoteTrash] = trashMaps.map(map => [...map.keys()].filter(id => trash.has(id)));
  const trashOrder = mergeOrder(baseTrash, localTrash, remoteTrash, [...trash.keys()], () => choose({
    id: 'trash:order', title: 'Undo history', field: 'Order',
    device: localTrash.map(id => name(deletion(id).entity)).join('\n'),
    cloud: remoteTrash.map(id => name(deletion(id).entity)).join('\n'),
  }));
  const haptics = value('haptics', 'Settings', 'Haptic feedback', base.haptics, device.haptics, cloud.haptics);
  if (issues.length) return { issues };

  const undoEntries = trashOrder.slice(-TRASH_LIMIT).map(id => {
    const entry = deletion(id);
    if (entry.kind !== 'task') return entry;
    const categoryId = records.get(entry.listId)?.parent ?? trash.get(entry.listId)?.categoryId;
    return categoryId ? { ...entry, categoryId } : entry;
  });
  const knownTopKeys = new Set(['version', 'categories', 'selectedId', 'trash', 'haptics', 'updatedAt']);
  /** @type {Record<string, Json>} */
  const extraTop = {};
  for (const key of new Set([...Object.keys(device), ...Object.keys(cloud)])) {
    if (knownTopKeys.has(key) || unsafeKeys.has(key)) continue;
    const mergedExtra = settle(own(base, key), own(device, key), own(cloud, key));
    if (mergedExtra !== undefined) extraTop[key] = mergedExtra;
  }
  const mergedUpdatedAt = Math.max(device.updatedAt ?? 0, cloud.updatedAt ?? 0) || undefined;
  const workspace = {
    ...extraTop,
    version: device.version,
    categories,
    selectedId: device.selectedId !== null && records.has(device.selectedId) ? device.selectedId : categories[0]?.id ?? null,
    trash: positionUndoEntries(undoEntries, mergedOrders, original, trashMaps[1], trashMaps[2]),
    haptics,
    ...(mergedUpdatedAt !== undefined ? { updatedAt: mergedUpdatedAt } : {}),
  };
  try { fitWorkspaceLimits(workspace, now); }
  catch (error) {
    if (error instanceof WorkspaceLimitError) return { limit: error.message };
    throw error;
  }
  stampVersion(workspace);
  return validateState(workspace) ? { workspace } : {};
}

/** @param {number} n @param {string} one @param {string} many */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** @param {readonly ImageRef[] | undefined} images */
const imageIds = images => (images ?? []).map(image => image.id);

/** @param {Category} category */
function describeCategoryForDiff(category) {
  const lists = category.lists.length;
  if (!lists) return 'Empty category';
  const tasks = taskCount(category);
  return `${plural(lists, 'list', 'lists')}, ${plural(tasks, 'item', 'items')}`;
}

/** @param {List} list */
function describeListForDiff(list) {
  if (list.sharedId !== undefined) return 'Shared list';
  const notes = list.tasks.filter(item => item.kind === 'note').length;
  const tasks = list.tasks.length - notes;
  if (!tasks && !notes) return 'Empty list';
  return [tasks && plural(tasks, 'task', 'tasks'), notes && plural(notes, 'note', 'notes')].filter(Boolean).join(', ');
}

/** @param {Item} task */
function describeItemForDiff(task) {
  /** @type {string[]} */
  const parts = [];
  if (task.title) parts.push(task.title);
  if (task.details) parts.push(task.details);
  if (task.done) parts.push('Completed');
  if (task.reminder) parts.push(`Reminder: ${describeReminder(task.reminder)}`);
  if (task.images?.length) parts.push(describeImages(task.images));
  return parts.join('\n') || 'Empty';
}

/** @param {Workspace | null | undefined} workspace */
function indexForDiff(workspace) {
  /** @type {Map<string, Category>} */
  const categories = new Map();
  /** @type {Map<string, { list: List, category: Category }>} */
  const lists = new Map();
  /** @type {Map<string, { task: Item, list: List, category: Category }>} */
  const tasks = new Map();
  for (const category of workspace?.categories ?? []) {
    categories.set(category.id, category);
    for (const list of category.lists) {
      lists.set(list.id, { list, category });
      if (list.sharedId !== undefined) continue;
      for (const task of list.tasks) tasks.set(task.id, { task, list, category });
    }
  }
  return { categories, lists, tasks };
}

/**
 * Human-readable differences between the device and cloud workspaces when no common ancestor is available.
 * Each entry carries a stable `id` (`cat:<id>`, `list:<id>`, `task:<id>`) that `combineByChoice` accepts.
 * @param {Workspace} deviceWorkspace
 * @param {Workspace} cloudWorkspace
 * @returns {{ id: string, title: string, context: string, device: string, cloud: string }[]}
 */
export function workspaceDifferences(deviceWorkspace, cloudWorkspace) {
  const device = indexForDiff(deviceWorkspace);
  const cloud = indexForDiff(cloudWorkspace);
  /** @type {{ id: string, title: string, context: string, device: string, cloud: string }[]} */
  const diffs = [];

  for (const id of new Set([...device.categories.keys(), ...cloud.categories.keys()])) {
    const dev = device.categories.get(id);
    const cld = cloud.categories.get(id);
    if (dev && !cld) diffs.push({ id: `cat:${id}`, title: dev.name, context: 'Category', device: describeCategoryForDiff(dev), cloud: 'Not in cloud' });
    else if (!dev && cld) diffs.push({ id: `cat:${id}`, title: cld.name, context: 'Category', device: 'Not on this device', cloud: describeCategoryForDiff(cld) });
    else if (dev && cld && dev.name !== cld.name) diffs.push({ id: `cat:${id}`, title: dev.name, context: 'Category · Name', device: dev.name, cloud: cld.name });
  }

  for (const id of new Set([...device.lists.keys(), ...cloud.lists.keys()])) {
    const dev = device.lists.get(id);
    const cld = cloud.lists.get(id);
    if (dev && !cld) {
      if (!cloud.categories.has(dev.category.id)) continue;
      diffs.push({ id: `list:${id}`, title: dev.list.name, context: `${dev.category.name} · List`, device: describeListForDiff(dev.list), cloud: 'Not in cloud' });
    } else if (!dev && cld) {
      if (!device.categories.has(cld.category.id)) continue;
      diffs.push({ id: `list:${id}`, title: cld.list.name, context: `${cld.category.name} · List`, device: 'Not on this device', cloud: describeListForDiff(cld.list) });
    } else if (dev && cld) {
      const devParts = [];
      const cldParts = [];
      if (dev.list.name !== cld.list.name) { devParts.push(`Name: ${dev.list.name}`); cldParts.push(`Name: ${cld.list.name}`); }
      if (dev.category.id !== cld.category.id) { devParts.push(`Category: ${dev.category.name}`); cldParts.push(`Category: ${cld.category.name}`); }
      if (devParts.length) diffs.push({ id: `list:${id}`, title: dev.list.name, context: `${dev.category.name} · List`, device: devParts.join('\n'), cloud: cldParts.join('\n') });
    }
  }

  for (const id of new Set([...device.tasks.keys(), ...cloud.tasks.keys()])) {
    const dev = device.tasks.get(id);
    const cld = cloud.tasks.get(id);
    if (dev && !cld) {
      if (!cloud.lists.has(dev.list.id)) continue;
      diffs.push({ id: `task:${id}`, title: itemName(dev.task), context: `${dev.category.name} › ${dev.list.name}`, device: describeItemForDiff(dev.task), cloud: 'Not in cloud' });
    } else if (!dev && cld) {
      if (!device.lists.has(cld.list.id)) continue;
      diffs.push({ id: `task:${id}`, title: itemName(cld.task), context: `${cld.category.name} › ${cld.list.name}`, device: 'Not on this device', cloud: describeItemForDiff(cld.task) });
    } else if (dev && cld) {
      const devParts = [];
      const cldParts = [];
      if (dev.list.id !== cld.list.id) {
        devParts.push(`List: ${dev.category.name} › ${dev.list.name}`);
        cldParts.push(`List: ${cld.category.name} › ${cld.list.name}`);
      }
      if ((dev.task.kind === 'note') !== (cld.task.kind === 'note')) {
        devParts.push(dev.task.kind === 'note' ? 'Note' : 'Task');
        cldParts.push(cld.task.kind === 'note' ? 'Note' : 'Task');
      }
      if ((dev.task.title ?? '') !== (cld.task.title ?? '')) {
        devParts.push(`Title: ${dev.task.title || 'Empty'}`);
        cldParts.push(`Title: ${cld.task.title || 'Empty'}`);
      }
      if ((dev.task.details ?? '') !== (cld.task.details ?? '')) {
        devParts.push(`Details: ${dev.task.details || 'Empty'}`);
        cldParts.push(`Details: ${cld.task.details || 'Empty'}`);
      }
      if (Boolean(dev.task.done) !== Boolean(cld.task.done)) {
        devParts.push(dev.task.done ? 'Completed' : 'Open');
        cldParts.push(cld.task.done ? 'Completed' : 'Open');
      }
      if (!same(withoutNext(dev.task.reminder), withoutNext(cld.task.reminder))) {
        devParts.push(`Reminder: ${describeReminder(dev.task.reminder)}`);
        cldParts.push(`Reminder: ${describeReminder(cld.task.reminder)}`);
      }
      if (!same(imageIds(dev.task.images), imageIds(cld.task.images))) {
        devParts.push(describeImages(dev.task.images));
        cldParts.push(describeImages(cld.task.images));
      }
      if ((dev.task.parentId ?? null) !== (cld.task.parentId ?? null)) {
        devParts.push(dev.task.parentId ? 'Subtask' : 'Top-level task');
        cldParts.push(cld.task.parentId ? 'Subtask' : 'Top-level task');
      }
      if (devParts.length) {
        diffs.push({
          id: `task:${id}`,
          title: itemName(dev.task) || itemName(cld.task),
          context: `${dev.category.name} › ${dev.list.name}`,
          device: devParts.join('\n'),
          cloud: cldParts.join('\n'),
        });
      }
    }
  }

  return diffs;
}

/**
 * Combines `device` and `cloud` workspaces using per-difference choices (`'device'` or `'cloud'`) keyed by
 * the diff IDs returned by `workspaceDifferences`.
 * @param {Workspace} device
 * @param {Workspace} cloud
 * @param {Map<string, Choice>} choices
 * @returns {{ workspace?: Workspace, limit?: string }}
 */
export function combineByChoice(device, cloud, choices, now = Date.now()) {
  /** @param {string} id */
  const pick = id => choices.get(id) === 'cloud' ? 'cloud' : 'device';
  const result = structuredClone(device);
  const devIdx = indexForDiff(device);
  const cldIdx = indexForDiff(cloud);

  // 1. Categories: remove device-only chosen as cloud, add cloud-only chosen as cloud, update modified chosen as cloud.
  result.categories = result.categories.filter(cat => cldIdx.categories.has(cat.id) || pick(`cat:${cat.id}`) !== 'cloud');
  const catById = new Map(result.categories.map(c => [c.id, c]));
  for (const cldCat of cloud.categories) {
    if (!devIdx.categories.has(cldCat.id)) {
      if (pick(`cat:${cldCat.id}`) === 'cloud') {
        const added = structuredClone(cldCat);
        added.lists = added.lists.filter(list => !devIdx.lists.has(list.id));
        for (const list of added.lists) {
          if (list.sharedId === undefined) list.tasks = list.tasks.filter(task => !devIdx.tasks.has(task.id));
        }
        result.categories.push(added);
        catById.set(added.id, added);
      }
    } else if (pick(`cat:${cldCat.id}`) === 'cloud') {
      const target = catById.get(cldCat.id);
      if (target) {
        target.name = cldCat.name;
        if (cldCat.icon !== undefined) target.icon = cldCat.icon; else delete target.icon;
        if (cldCat.archivedAt !== undefined) target.archivedAt = cldCat.archivedAt; else delete target.archivedAt;
      }
    }
  }

  // 2. Lists: remove device-only chosen as cloud, add cloud-only chosen as cloud, update/move modified chosen as cloud.
  /** @type {Map<string, { cat: Category, index: number }>} */
  const listLoc = new Map();
  /** @type {Set<Category>} Those a list was moved out of, which leaves a gap where it was. */
  const dirtyCats = new Set();
  for (const cat of result.categories) {
    cat.lists = cat.lists.filter(list => {
      if (!devIdx.lists.has(list.id) || cldIdx.lists.has(list.id)) return true;
      if (!cldIdx.categories.has(cat.id)) return true;
      return pick(`list:${list.id}`) !== 'cloud';
    });
    for (let i = 0; i < cat.lists.length; i++) listLoc.set(cat.lists[i].id, { cat, index: i });
  }
  for (const [listId, { list: cldList, category: cldCat }] of cldIdx.lists) {
    if (!devIdx.lists.has(listId)) {
      if (devIdx.categories.has(cldCat.id) && pick(`list:${listId}`) === 'cloud' && !listLoc.has(listId)) {
        const dest = catById.get(cldCat.id);
        if (dest) {
          const added = structuredClone(cldList);
          if (added.sharedId === undefined) added.tasks = added.tasks.filter(task => !devIdx.tasks.has(task.id));
          listLoc.set(listId, { cat: dest, index: dest.lists.length });
          dest.lists.push(added);
        }
      }
    } else if (pick(`list:${listId}`) === 'cloud') {
      const loc = listLoc.get(listId);
      if (loc) {
        const target = loc.cat.lists[loc.index];
        if (!target) continue;
        target.name = cldList.name;
        if (cldList.sortOrder !== undefined) target.sortOrder = cldList.sortOrder; else delete target.sortOrder;
        if (cldList.archivedAt !== undefined) target.archivedAt = cldList.archivedAt; else delete target.archivedAt;
        const destCat = catById.get(cldCat.id);
        if (destCat && destCat.id !== loc.cat.id) {
          /** @type {(List | null)[]} */ (loc.cat.lists)[loc.index] = null;
          dirtyCats.add(loc.cat);
          listLoc.set(listId, { cat: destCat, index: destCat.lists.length });
          destCat.lists.push(target);
        }
      } else {
        const destCat = catById.get(cldCat.id);
        const devList = devIdx.lists.get(listId)?.list;
        if (destCat && devList) {
          const rescued = structuredClone(devList);
          rescued.name = cldList.name;
          if (cldList.sortOrder !== undefined) rescued.sortOrder = cldList.sortOrder; else delete rescued.sortOrder;
          if (cldList.archivedAt !== undefined) rescued.archivedAt = cldList.archivedAt; else delete rescued.archivedAt;
          listLoc.set(listId, { cat: destCat, index: destCat.lists.length });
          destCat.lists.push(rescued);
        }
      }
    }
  }
  for (const cat of dirtyCats) cat.lists = cat.lists.filter(Boolean);

  /** @type {Map<string, List>} */
  const listById = new Map();
  for (const cat of result.categories) for (const list of cat.lists) listById.set(list.id, list);

  // 3. Tasks/Notes: remove device-only chosen as cloud, add cloud-only chosen as cloud, update/move modified chosen as cloud.
  /** @type {Map<string, { list: List, index: number }>} */
  const taskLoc = new Map();
  /** @type {Set<List>} As dirtyCats, for items. */
  const dirtyLists = new Set();
  for (const list of listById.values()) {
    if (list.sharedId !== undefined) continue;
    list.tasks = list.tasks.filter(task => {
      if (!devIdx.tasks.has(task.id) || cldIdx.tasks.has(task.id)) return true;
      if (!cldIdx.lists.has(list.id)) return true;
      return pick(`task:${task.id}`) !== 'cloud';
    });
    for (let i = 0; i < list.tasks.length; i++) taskLoc.set(list.tasks[i].id, { list, index: i });
  }
  for (const [taskId, { task: cldTask, list: cldList }] of cldIdx.tasks) {
    if (!devIdx.tasks.has(taskId)) {
      if (devIdx.lists.has(cldList.id) && pick(`task:${taskId}`) === 'cloud' && !taskLoc.has(taskId)) {
        const dest = listById.get(cldList.id);
        if (dest && dest.sharedId === undefined) {
          const added = structuredClone(cldTask);
          taskLoc.set(taskId, { list: dest, index: dest.tasks.length });
          dest.tasks.push(added);
        }
      }
    } else if (pick(`task:${taskId}`) === 'cloud') {
      const loc = taskLoc.get(taskId);
      const destList = listById.get(cldList.id);
      if (loc) {
        const replacement = structuredClone(cldTask);
        if (destList && destList.sharedId === undefined && destList.id !== loc.list.id) {
          /** @type {(Item | null)[]} */ (loc.list.tasks)[loc.index] = null;
          dirtyLists.add(loc.list);
          taskLoc.set(taskId, { list: destList, index: destList.tasks.length });
          destList.tasks.push(replacement);
        } else {
          loc.list.tasks[loc.index] = replacement;
        }
      } else if (destList && destList.sharedId === undefined) {
        const replacement = structuredClone(cldTask);
        taskLoc.set(taskId, { list: destList, index: destList.tasks.length });
        destList.tasks.push(replacement);
      }
    }
  }
  for (const list of dirtyLists) list.tasks = list.tasks.filter(Boolean);

  // 4. Repair any broken parentId references (deleted parent, moved parent, or note parent).
  for (const list of listById.values()) {
    if (list.sharedId !== undefined) continue;
    const validParents = new Set(list.tasks.filter(t => t.kind !== 'note').map(t => t.id));
    for (const task of list.tasks) {
      if (task.parentId && (!validParents.has(task.parentId) || task.parentId === task.id)) delete task.parentId;
    }
  }

  // 5. Deduplicate live IDs out of trash and keep valid selectedId.
  const liveIds = new Set([
    ...result.categories.map(c => c.id),
    ...listById.keys(),
    ...[...listById.values()].flatMap(l => l.tasks.map(t => t.id)),
  ]);
  result.trash = (result.trash ?? []).filter(entry => !liveIds.has(entry.entity?.id));
  if (result.selectedId === null || !catById.has(result.selectedId)) result.selectedId = result.categories[0]?.id ?? null;
  result.updatedAt = Math.max(device.updatedAt ?? 0, cloud.updatedAt ?? 0, now);

  try { fitWorkspaceLimits(result, now); }
  catch (error) {
    if (error instanceof WorkspaceLimitError) return { limit: error.message };
    throw error;
  }
  stampVersion(result);
  return validateState(result) ? { workspace: result } : {};
}
