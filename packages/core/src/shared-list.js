// The contents of a shared list, and how two people's versions of one are brought together.
//
// A shared list is saved as one encrypted row (shared-list-crypto.js). Inside it is
// `{ version, name, tasks, trash, at? }`: the list's name, its tasks and notes in order, and
// its own trash, the deletions everyone on the list can restore. Items are what a list in the workspace holds,
// without reminders, which stay each person's own.
//
// Everything in a shared list was written by someone else who holds its key, so it is checked like an imported
// file when it arrives (`readSharedList`), and a list that fails is shown as unavailable while the rest of the
// board carries on.
//
// Between people nobody is asked to settle a clash. Each field of an item carries the time it was last changed,
// in the item's `at`, set by the device that made the change (`stampSharedList`), and `mergeSharedList` follows
// one fixed rule for every clash, so every device ends up with the same list:
// - both changed the same field: the newer edit wins, by those times. Where that field is an item's text, its
//   title or details, the text that lost is kept in the list's trash as a replaced text (`replaced` on the entry
//   names the item and the field), and the device that found the clash is told so its person can choose;
// - one deleted an item, the other edited it: the edit wins and the item stays;
// - one deleted a parent task, the other edited one of its subtasks: the subtask stays, as a task of its own;
// - both moved or regrouped the same task: the newer move wins;
// - both reordered the list: the order already saved stays, and items only this device has go beside their neighbours;
// - both changed the trash: every deletion from both is kept, then trimmed as the trash trims itself;
// - an item takes the form of its own kind: a note is never completed, nested or reminded;
// - the merged list would pass a limit: the oldest deletions give way first, and if that isn't enough the saved
//   list stays as it is and what this device added is handed back (`overflow`);
// - anything else that can't be combined: the saved list wins (`content` is null).
import { MAX_IMAGES_PER_ITEM } from './images.js';
import { convertNotesLists, fitItems, LIST_NAME_LIMIT, SHARED_LIST_VERSION, sharedListVersion, TRASH_LIMIT, trashExpired, validateList } from './model.js';
import { InvalidSharedListError, MAX_SHARED_LIST_BYTES } from './shared-list-crypto.js';
import { trustedStamp } from './trusted-time.js';
import { isNewerVersion, NewerWorkspaceError } from './workspace-backup.js';
import { placeMissing } from './workspace-merge.js';

/**
 * @import { Json } from './loose-types.js'
 * @import { Item, SharedDeletion, SharedListContent, Untrusted } from './model.js'
 * @import { ImageRef } from './images.js'
 *
 * @typedef {{ id: string, field: 'title' | 'details', kept: 'mine' | 'theirs', mine: string, theirs: string, entry: string }} Clash Text both sides changed.
 * @typedef {Item & Record<string, Json>} Fields An item whose fields are gone through by name.
 */

const MAX_ITEMS = 500;
const encoder = new TextEncoder();
/** @param {unknown} a @param {unknown} b */
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** @param {unknown} value @returns {value is Record<string, Untrusted>} */
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// `kind` was a list's, when a list was for tasks or for notes (convertNotesLists).
const knownFields = new Set(['version', 'name', 'kind', 'tasks', 'trash', 'at']);
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
// The fields of an item that hold what a person wrote. Text that loses a clash is kept; a tick or a date is not.
const textFields = new Set(['title', 'details']);

/**
 * When a field of an item was last changed. An item's `at._` stands for every field without a time of its own.
 * @param {Fields} item
 * @param {string} field
 */
const timeOf = (item, field) => item.at?.[field] ?? item.at?._ ?? 0;
/** @param {Fields} item */
const fieldsOf = item => Object.keys(item).filter(field => field !== 'id' && field !== 'at' && !unsafeKeys.has(field));
/** @param {Fields} item @param {Fields} original */
const edited = (item, original) => [...new Set([...fieldsOf(item), ...fieldsOf(original)])].some(field => !same(item[field], original[field]));

/** Whether contents fit a shared list: its number of items and the size of its row. @param {SharedListContent} content */
export function sharedListFits(content) {
  if (content.tasks.length > MAX_ITEMS) return false;
  const text = JSON.stringify(content);
  return text.length <= MAX_SHARED_LIST_BYTES && encoder.encode(text).byteLength <= MAX_SHARED_LIST_BYTES;
}

// Times as another device wrote them. A clock that runs ahead would win every clash until the real time caught
// up with it, so a time later than now counts as now from the moment this device first sees it.
/** @param {unknown} value @param {number} now @returns {Record<string, number> | undefined} */
function times(value, now) {
  if (!isObject(value)) return undefined;
  /** @type {Record<string, number>} */
  const at = {};
  for (const [field, time] of Object.entries(value)) {
    if (unsafeKeys.has(field)) continue;
    if (Number.isSafeInteger(time) && time >= 0) at[field] = Math.min(time, now);
  }
  return Object.keys(at).length ? at : undefined;
}

/** @param {unknown} value @param {number} now @returns {Item} */
function readItem(value, now) {
  if (!isObject(value) || typeof value.title !== 'string' || typeof value.details !== 'string') throw new InvalidSharedListError();
  // A reminder is each person's own and is never kept in the shared list.
  const item = /** @type {Item} */ (Object.fromEntries(Object.entries(value).filter(([field]) => field !== 'reminder' && field !== 'at' && !unsafeKeys.has(field))));
  const at = times(value.at, now);
  return at ? { ...item, at } : item;
}

// What a replaced text in the trash stands for: the item and the field it was the text of, and when it was written.
// A marker that is not one is left out, and the entry is then a deleted item like any other.
/** @param {unknown} value @param {number} now @returns {{ id: string, field: 'title' | 'details', at?: number } | undefined} */
function readReplaced(value, now) {
  if (!isObject(value) || typeof value.id !== 'string' || !textFields.has(value.field)) return undefined;
  const at = Number.isSafeInteger(value.at) && value.at >= 0 ? { at: Math.min(value.at, now) } : {};
  return { id: value.id, field: value.field, ...at };
}

/**
 * Checks the contents of a shared list that have just been decrypted, and returns them ready to use: items take
 * the list's form, times from a clock that runs ahead are capped, and the trash is trimmed as it trims itself.
 * Throws InvalidSharedListError for contents that are not a list, and NewerWorkspaceError for a later format.
 * @param {unknown} value
 * @returns {SharedListContent}
 */
export function readSharedList(value, now = trustedStamp(Date.now())) {
  if (!isObject(value)) throw new InvalidSharedListError();
  if (isNewerVersion(value.version, SHARED_LIST_VERSION)) throw new NewerWorkspaceError();
  if (!Number.isInteger(value.version) || value.version < 1 || typeof value.name !== 'string' || !value.name.trim() || value.name.length > LIST_NAME_LIMIT
    || (value.kind !== undefined && value.kind !== 'notes') || !Array.isArray(value.tasks) || !Array.isArray(value.trash)
    || value.tasks.length > MAX_ITEMS) {
    throw new InvalidSharedListError();
  }
  const tasks = value.tasks.map(item => readItem(item, now));
  // An item that doesn't fit its kind, as a completed note, takes its kind's form.
  const trash = value.trash.map((/** @type {unknown} */ entry) => {
    if (!isObject(entry) || entry.kind !== 'task') throw new InvalidSharedListError();
    /** @type {SharedDeletion} */
    const read = { kind: 'task', entity: readItem(entry.entity, now), index: entry.index };
    if (entry.children !== undefined) {
      if (!Array.isArray(entry.children)) throw new InvalidSharedListError();
      if (entry.children.length) read.children = entry.children.map(child => readItem(child, now));
    }
    if (entry.deleted !== undefined) read.deleted = entry.deleted;
    const replaced = readReplaced(entry.replaced, now);
    if (replaced) read.replaced = replaced;
    return read;
  }).filter(entry => !trashExpired(entry, now)).slice(-TRASH_LIMIT);
  // TEMPORARY: a list that was for notes has its items marked as notes (convertNotesLists).
  convertNotesLists([{ id: 'list', kind: value.kind, tasks }], trash.map(entry => ({ ...entry, listId: 'list' })));
  fitItems(tasks, now);
  const list = { id: 'list', name: value.name, tasks };
  if (!validateList(list, trash)) throw new InvalidSharedListError();
  const unknown = Object.fromEntries(Object.entries(value).filter(([field]) => !knownFields.has(field) && !unsafeKeys.has(field)));
  const at = times(value.at, now);
  const content = { ...unknown, version: 1, name: value.name, tasks, trash, ...(at && { at }) };
  content.version = sharedListVersion(content);
  if (!sharedListFits(content)) throw new InvalidSharedListError();
  return content;
}

/**
 * TEMPORARY, with convertNotesLists: a shared list's contents saved on this device before lists held both, which
 * still carry the list's `kind`, with its items marked as notes. Changes `content` in place and returns it.
 * @param {Untrusted} content
 */
export function convertSharedListContent(content) {
  if (!isObject(content) || content.kind !== 'notes') return content;
  const tasks = Array.isArray(content.tasks) ? content.tasks : [];
  const trash = Array.isArray(content.trash) ? content.trash : [];
  convertNotesLists([{ id: 'list', kind: 'notes', tasks }], trash.map(entry => ({ ...entry, listId: 'list' })));
  delete content.kind;
  content.version = sharedListVersion(content);
  return content;
}

/**
 * Marks what this device changed: each field of an item that differs from `previous` gets the time of the change,
 * and an item that is new here, added, moved in or brought back from the trash, counts as changed all over. A
 * time never goes back: an edit made on a clock that runs behind still counts as later than the one it replaced.
 * Fields of the contents this Noticas doesn't know are carried over from `previous`.
 * @param {SharedListContent | null | undefined} previous
 * @param {SharedListContent} next
 * @returns {SharedListContent}
 */
export function stampSharedList(previous, next, now = trustedStamp(Date.now())) {
  const before = new Map((previous?.tasks ?? []).map(item => [item.id, item]));
  const tasks = next.tasks.map(({ at: _, ...fields }) => {
    /** @type {Fields} */
    const item = fields;
    /** @type {Fields | undefined} */
    const old = before.get(item.id);
    if (!old) return { ...item, at: { _: now } };
    let at = old.at;
    for (const field of new Set([...fieldsOf(item), ...fieldsOf(old)])) {
      if (!same(item[field], old[field])) at = { ...at, [field]: Math.max(now, timeOf(old, field) + 1) };
    }
    return at ? { ...item, at } : item;
  });
  const unknown = Object.fromEntries(Object.entries(previous ?? {}).filter(([field]) => !knownFields.has(field) && !unsafeKeys.has(field)));
  const { at: _, ...content } = next;
  let at = previous?.at;
  if (previous && next.name !== previous.name) at = { ...at, name: Math.max(now, (previous.at?.name ?? 0) + 1) };
  const stamped = { ...unknown, ...content, tasks, ...(at && { at }) };
  return { ...stamped, version: sharedListVersion(stamped) };
}

// The later edit wins; equal times break the same way on every device.
/** @param {unknown} mine @param {unknown} theirs @param {number} mineAt @param {number} theirsAt */
const newer = (mine, theirs, mineAt, theirsAt) => mineAt > theirsAt
  || (mineAt === theirsAt && JSON.stringify(mine ?? null) > JSON.stringify(theirs ?? null));

/**
 * @param {unknown} before
 * @param {unknown} mine
 * @param {unknown} theirs
 * @param {number} mineAt
 * @param {number} theirsAt
 * @returns {ImageRef[] | undefined}
 */
function mergeImages(before, mine, theirs, mineAt, theirsAt) {
  const beforeList = Array.isArray(before) ? before : [];
  const mineList = Array.isArray(mine) ? mine : [];
  const theirsList = Array.isArray(theirs) ? theirs : [];
  const beforeIds = new Set(beforeList.map(img => img?.id).filter(Boolean));
  const mineIds = new Set(mineList.map(img => img?.id).filter(Boolean));
  const theirsIds = new Set(theirsList.map(img => img?.id).filter(Boolean));
  /** @param {string} id */
  const keep = id => !beforeIds.has(id) || (mineIds.has(id) && theirsIds.has(id));
  const ordered = newer(mine, theirs, mineAt, theirsAt) ? [...mineList, ...theirsList] : [...theirsList, ...mineList];
  const seen = new Set();
  const out = [];
  for (const img of ordered) {
    const id = img?.id;
    if (!id || !keep(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(img);
    if (out.length >= MAX_IMAGES_PER_ITEM) break;
  }
  return out.length ? out : undefined;
}

/**
 * Combines this device's version of a shared list with the one saved in the cloud, given the saved version both
 * started from (null when it is not known). Nobody is asked: see the rules at the top of this file.
 * @param {SharedListContent | null} base
 * @param {SharedListContent} device
 * @param {SharedListContent} cloud
 * @returns {{ content: SharedListContent | null, clashes?: Clash[], overflow?: Item[] }}
 * `clashes` lists the text both sides changed without having seen the other's: which side's is in the list now,
 * both texts, and the ID of the trash entry that keeps the one that lost, so the person can be asked to choose.
 */
export function mergeSharedList(base, device, cloud, now = trustedStamp(Date.now())) {
  /** @param {SharedListContent | null} content */
  const live = content => new Map((content?.tasks ?? []).map(item => [item.id, item]));
  const [original, local, remote] = [base, device, cloud].map(live);
  /** @type {(Omit<Clash, 'entry'> & { at: number })[]} */
  const clashes = [];

  /** @param {string} id @param {Fields | undefined} before @param {Fields} mine @param {Fields} theirs @returns {Fields} */
  function mergeItem(id, before, mine, theirs) {
    /** @type {Record<string, Json>} */
    const item = { id };
    const born = theirs.at?._ ?? mine.at?._;
    /** @type {Record<string, number>} */
    const at = born === undefined ? {} : { _: born };
    for (const field of new Set([...fieldsOf(theirs), ...fieldsOf(mine)])) {
      let from = theirs;
      if (field === 'images' && !same(mine[field], theirs[field]) && !(before && same(mine[field], before[field]))) {
        if (before && same(theirs[field], before[field])) from = mine;
        else {
          const mineAt = timeOf(mine, 'images');
          const theirsAt = timeOf(theirs, 'images');
          const mergedImages = mergeImages(before?.images, mine.images, theirs.images, mineAt, theirsAt);
          if (mergedImages !== undefined) item.images = mergedImages;
          const time = Math.max(mineAt, theirsAt);
          if (time !== (born ?? 0)) at.images = time;
          continue;
        }
      }
      if (!same(mine[field], theirs[field]) && !(before && same(mine[field], before[field]))) {
        if (before && same(theirs[field], before[field])) from = mine;
        else {
          // Both changed it, neither having seen the other's change.
          if (newer(mine[field], theirs[field], timeOf(mine, field), timeOf(theirs, field))) from = mine;
          const lost = from === mine ? theirs : mine;
          // Text that was only cleared has nothing to keep.
          if (textFields.has(field) && typeof lost[field] === 'string' && lost[field].trim()) {
            clashes.push({ id, field: /** @type {Clash['field']} */ (field), kept: from === mine ? 'mine' : 'theirs', mine: mine[field] ?? '', theirs: theirs[field] ?? '', at: timeOf(lost, field) });
          }
        }
      }
      if (from[field] !== undefined) item[field] = from[field];
      const time = timeOf(from, field);
      if (time !== (born ?? 0)) at[field] = time;
    }
    if (Object.keys(at).length) item.at = at;
    return /** @type {Fields} */ (item);
  }

  /** @param {SharedListContent | null} content */
  const trashedChildren = content => new Map(
    (content?.trash ?? []).flatMap(entry => (entry.children ?? []).map(child => [child.id, child])),
  );
  const localTrashedChildren = trashedChildren(device);
  const remoteTrashedChildren = trashedChildren(cloud);

  /** @type {Map<string, Item>} */
  const merged = new Map();
  for (const id of new Set([...remote.keys(), ...local.keys()])) {
    const before = original.get(id), mine = local.get(id), theirs = remote.get(id);
    if (mine && theirs) merged.set(id, mergeItem(id, before, mine, theirs));
    // Added on one side, or edited there while the other deleted it: the edit wins and the item stays.
    // If the deleting side also edited the subtask before deleting its parent, merge those edits too.
    else if (mine) {
      if (!before || edited(mine, before)) {
        const trashed = remoteTrashedChildren.get(id);
        merged.set(id, trashed && before && edited(trashed, before) ? mergeItem(id, before, mine, trashed) : { ...mine });
      }
    } else if (theirs && (!before || edited(theirs, before))) {
      const trashed = localTrashedChildren.get(id);
      merged.set(id, trashed && before && edited(trashed, before) ? mergeItem(id, before, trashed, theirs) : { ...theirs });
    }
  }
  // If a parent task survived an edit-vs-delete conflict, keep its subtasks from the surviving side
  // unless they were deleted individually (as their own trash entry) on the other side.
  const localTrashIds = new Set((device?.trash ?? []).map(entry => entry.entity.id));
  const remoteTrashIds = new Set((cloud?.trash ?? []).map(entry => entry.entity.id));
  for (const id of new Set([...remote.keys(), ...local.keys()])) {
    if (merged.has(id)) continue;
    const before = original.get(id), mine = local.get(id), theirs = remote.get(id);
    if (!before) continue;
    if (mine && !theirs && mine.parentId && merged.has(mine.parentId) && !remote.has(mine.parentId) && !remoteTrashIds.has(id)) {
      merged.set(id, { ...mine });
    } else if (theirs && !mine && theirs.parentId && merged.has(theirs.parentId) && !local.has(theirs.parentId) && !localTrashIds.has(id)) {
      merged.set(id, { ...theirs });
    }
  }

  const orders = [base, device, cloud].map(content => (content?.tasks ?? []).map(item => item.id).filter(id => merged.has(id)));
  // Where both reordered the list, the order already saved stays; a reorder made on this device alone is kept.
  // Either way, what only the other side has goes in beside the item it follows there.
  const [before, mine, theirs] = orders;
  const mineSet = new Set(mine);
  const theirsSet = new Set(theirs);
  const baseCommon = before.filter(id => mineSet.has(id) && theirsSet.has(id));
  const everywhere = new Set(baseCommon);
  /** @param {string[]} order */
  const moved = order => {
    let i = 0;
    for (const id of order) {
      if (!everywhere.has(id)) continue;
      if (id !== baseCommon[i++]) return true;
    }
    return false;
  };
  const order = moved(mine) && !moved(theirs) ? placeMissing(mine, theirs) : placeMissing(theirs, mine);
  const tasks = order.map(id => /** @type {Item} */ (merged.get(id)));
  // A subtask whose parent was deleted while it was edited stays as a task of its own.
  for (const item of tasks) {
    if (item.parentId !== undefined && !merged.has(item.parentId)) {
      delete item.parentId;
      if (item.at) {
        const { parentId: _, ...at } = item.at;
        item.at = at;
      }
    }
  }
  let name = cloud.name, at = cloud.at;
  if (device.name !== cloud.name && !(base && device.name === base.name)
    && ((base && cloud.name === base.name) || newer(device.name, cloud.name, device.at?.name ?? 0, cloud.at?.name ?? 0))) {
    name = device.name;
    at = { ...at, name: device.at?.name ?? 0 };
  }
  fitItems(tasks, now);

  // Every deletion from both is kept. One that either side took out of the trash, by restoring it or by deleting
  // it for good, stays out.
  /** @param {SharedListContent | null} content */
  const deletions = content => new Map((content?.trash ?? []).map(entry => [entry.entity.id, entry]));
  const [trashBefore, trashHere, trashThere] = [base, device, cloud].map(deletions);
  const kept = [...trashThere].filter(([id]) => !base || !trashBefore.has(id) || trashHere.has(id)).map(([, entry]) => entry);
  for (const [id, entry] of trashHere) if (!trashThere.has(id) && !trashBefore.has(id)) kept.push(entry);
  /** @type {Clash[]} */
  const found = [];
  // The text that lost a clash waits in the trash under an ID made from what it replaced, so finding the same
  // clash twice keeps it once.
  if (clashes.length) {
    const keptIds = new Set(kept.map(entry => entry.entity.id));
    const taskIndex = new Map(tasks.map((task, index) => [task, index]));
    for (const clash of clashes) {
      const item = merged.get(clash.id);
      if (!item) continue;
      const text = clash.kept === 'mine' ? clash.theirs : clash.mine;
      const { at: written, ...asked } = clash;
      const entry = `${clash.id.slice(0, 60)}-${clash.field[0]}${written.toString(36)}`;
      found.push({ ...asked, entry });
      if (keptIds.has(entry)) continue;
      keptIds.add(entry);
      kept.push({
        kind: 'task', entity: { id: entry, title: clash.field === 'title' ? text : item.title, details: clash.field === 'details' ? text : '', done: false },
        index: taskIndex.get(item) ?? -1, deleted: now, replaced: { id: clash.id, field: clash.field, at: clash.at },
      });
    }
  }
  const seen = new Set(merged.keys());
  const trash = kept.map((entry, index) => ({ entry, index })).sort((a, b) => (a.entry.deleted ?? 0) - (b.entry.deleted ?? 0) || a.index - b.index)
    .flatMap(/** @returns {SharedDeletion[]} */ ({ entry }) => {
      if (trashExpired(entry, now)) return [];
      // An item that stays in the list, or is already in an earlier deletion, is not kept twice,
      // but any deleted subtasks it carried are preserved as standalone trash entries.
      if (seen.has(entry.entity.id)) {
        const orphaned = entry.children?.filter(child => !seen.has(child.id) && seen.add(child.id)) ?? [];
        return orphaned.map(child => ({ kind: 'task', entity: child, index: entry.index, deleted: entry.deleted }));
      }
      seen.add(entry.entity.id);
      const children = entry.children?.filter(child => !seen.has(child.id) && seen.add(child.id));
      const { children: _, ...rest } = entry;
      return [children?.length ? { ...rest, children } : rest];
    }).slice(-TRASH_LIMIT);

  const { at: _, kind: _kind, ...rest } = /** @type {SharedListContent & { kind?: string }} */ (cloud);
  /** @type {SharedListContent} */
  let content = { ...rest, name, tasks, trash, ...(at && { at }) };
  content.version = sharedListVersion(content);
  // The oldest deletions give way first.
  while (!sharedListFits(content) && content.trash.length) content = { ...content, trash: content.trash.slice(Math.ceil(content.trash.length / 4)) };
  // A note that only stayed in the deletions given way no longer makes it the newer version.
  content.version = sharedListVersion(content);
  if (!sharedListFits(content)) {
    // The saved list stays as it is. When this device only added new items, hand them back for a personal list
    // next to it; when it also edited existing items (or the list's name), return `content: null` so the
    // caller preserves the full local list in Recovery copies and notifies the user instead of dropping edits.
    const overflow = device.tasks.filter(item => !original.has(item.id) && !remote.has(item.id));
    const editedExisting = device.tasks.some(item => {
      const before = original.get(item.id);
      const theirs = remote.get(item.id);
      if (!before && !theirs) return false;
      const changedLocally = before ? edited(item, before) : true;
      return changedLocally && (!theirs || edited(item, theirs));
    });
    const editedMeta = name !== cloud.name;
    if (!overflow.length || editedExisting || editedMeta) return { content: null };
    return { content: cloud, overflow };
  }
  const list = { id: 'list', name: content.name, tasks: content.tasks };
  if (!validateList(list, content.trash)) return { content: null };
  // Only a clash whose losing text is still kept is worth asking about.
  const held = new Set(content.trash.map(entry => entry.entity.id));
  const asked = found.filter(clash => held.has(clash.entry));
  return asked.length ? { content, clashes: asked } : { content };
}
