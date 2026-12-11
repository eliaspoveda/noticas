// A shared category's content: what everyone in the category shares besides its lists. Its name and icon, the
// order of its lists, each list's keys and the lists deleted in it, all under the category's key.
//
//   { version: 1, name, icon, at: { name, icon },
//     lists: [{ id, at, keys: { <epoch>: <list key> } }], deleted: [{ id, at, keys }] }
//
// `lists` is in the order the category shows them. Each list keeps its key for the category's current epoch and,
// until it is saved again under that one, the key of the epoch it was last saved under. `at` on a list is when it
// was added or restored, and on a deleted list when it was deleted, so of a delete and a restore the later stands.
// The list's own name and tasks are in the list, not here.
const MAX_LISTS = 30;
const MAX_DELETED = 30;
// A list keeps the keys of at most this many epochs: the current one and the one it was last saved under, and one
// more for a change of key that lands before the lists were saved again under the one before.
const MAX_KEYS = 3;
const MAX_NAME = 400;
const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const keyPattern = /^[\w-]{43}$/;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const time = value => Number.isFinite(value) && value >= 0 ? value : 0;

export const SHARED_CATEGORY_VERSION = 1;

function readKeys(value) {
  if (!isObject(value)) return {};
  const epochs = Object.keys(value).filter(epoch => /^[1-9]\d{0,9}$/.test(epoch) && keyPattern.test(value[epoch]))
    .sort((a, b) => Number(b) - Number(a)).slice(0, MAX_KEYS);
  return Object.fromEntries(epochs.map(epoch => [epoch, value[epoch]]));
}

function readEntries(value, limit, seen) {
  if (!Array.isArray(value)) return [];
  const entries = [];
  for (const entry of value) {
    if (!isObject(entry) || !idPattern.test(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push({ id: entry.id, at: time(entry.at), keys: readKeys(entry.keys) });
    if (entries.length >= limit) break;
  }
  return entries;
}

/**
 * A category's content as anyone in the category may have saved it, made safe to use: unknown fields dropped,
 * every list once, within the limits. Throws for content of a later version.
 */
export function readSharedCategory(value) {
  const content = isObject(value) ? value : {};
  if (Number.isSafeInteger(content.version) && content.version > SHARED_CATEGORY_VERSION) {
    throw new Error('This shared category was saved by a newer Noticas.');
  }
  const seen = new Set();
  const at = isObject(content.at) ? content.at : {};
  return {
    version: SHARED_CATEGORY_VERSION,
    name: typeof content.name === 'string' && content.name.trim() ? content.name.slice(0, MAX_NAME) : 'Shared category',
    icon: typeof content.icon === 'string' && content.icon.length <= 64 ? content.icon : null,
    at: { name: time(at.name), icon: time(at.icon) },
    lists: readEntries(content.lists, MAX_LISTS, seen),
    deleted: readEntries(content.deleted, MAX_DELETED, seen),
  };
}

/** A new category's content. */
export function newSharedCategory({ name, icon = null }, now = Date.now()) {
  return readSharedCategory({ version: SHARED_CATEGORY_VERSION, name, icon, at: { name: now, icon: now }, lists: [], deleted: [] });
}

const entryOf = (content, id) => content.lists.find(entry => entry.id === id) ?? content.deleted.find(entry => entry.id === id) ?? null;
const isLive = (content, id) => content.lists.some(entry => entry.id === id);

/**
 * Stamps what changed from `previous` to `next` with the time: a new name or icon, and each list added, restored or
 * deleted.
 */
export function stampSharedCategory(previous, next, now = Date.now()) {
  const at = { ...next.at };
  if (next.name !== previous.name) at.name = now;
  if (next.icon !== previous.icon) at.icon = now;
  const stamp = (entry, live) => {
    const before = entryOf(previous, entry.id);
    return !before || isLive(previous, entry.id) !== live ? { ...entry, at: now } : entry;
  };
  return {
    ...next, at,
    lists: next.lists.map(entry => stamp(entry, true)),
    deleted: next.deleted.map(entry => stamp(entry, false)),
  };
}

// Keys are never replaced: the first seen for a list and epoch stays.
function mergeKeys(...sets) {
  const keys = {};
  for (const set of sets) for (const [epoch, key] of Object.entries(set ?? {})) keys[epoch] ??= key;
  return readKeys(keys);
}

/**
 * Merges two devices' content from the one they both started from. The newer name and icon win; the saved order
 * of the lists stays, with lists added on this device after it; both sides' new lists are kept; of a delete and a
 * restore the later stands; a list both sides knew that one side removed for good is gone. Without a base (`null`)
 * nothing is taken as removed for good.
 */
export function mergeSharedCategory(base, device, cloud) {
  const newer = field => device.at[field] > cloud.at[field] ? device : cloud;
  const ids = [...new Set([...cloud.lists, ...device.lists, ...cloud.deleted, ...device.deleted].map(entry => entry.id))];
  const states = new Map();
  for (const id of ids) {
    const mine = entryOf(device, id), theirs = entryOf(cloud, id);
    // Purged: known to both before, and one side no longer has it at all.
    if (base && entryOf(base, id) && (!mine || !theirs)) continue;
    const pick = !theirs || (mine && mine.at > theirs.at) ? { entry: mine, live: isLive(device, id) } : { entry: theirs, live: isLive(cloud, id) };
    states.set(id, { ...pick, keys: mergeKeys(theirs?.keys, mine?.keys) });
  }
  const order = [...cloud.lists.map(entry => entry.id), ...device.lists.map(entry => entry.id)];
  const live = [...new Set(order)].filter(id => states.get(id)?.live);
  const deleted = ids.filter(id => states.has(id) && !states.get(id).live);
  const entry = id => ({ id, at: states.get(id).entry.at, keys: states.get(id).keys });
  return {
    version: SHARED_CATEGORY_VERSION,
    name: newer('name').name, icon: newer('icon').icon,
    at: { name: Math.max(device.at.name, cloud.at.name), icon: Math.max(device.at.icon, cloud.at.icon) },
    lists: live.slice(0, MAX_LISTS).map(entry),
    deleted: deleted.sort((a, b) => states.get(b).entry.at - states.get(a).entry.at).slice(0, MAX_DELETED).map(entry),
  };
}

export const SHARED_CATEGORY_LIMITS = Object.freeze({ lists: MAX_LISTS, deleted: MAX_DELETED, people: 10, owned: 5 });
