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
//
// Two devices' copies of the content are never merged. A device changes the content by reading the server's,
// changing that and saving it against the revision it read, and starts over when someone else saved first. The
// keys, which are other people's input as everything here is, are guarded on each device instead: it keeps the
// last key that opened each list and puts it back (shared-categories.js).
import { NewerWorkspaceError } from './workspace-backup.js';

const MAX_LISTS = 30;
const MAX_DELETED = 30;
// A list keeps the keys of at most this many epochs: the current one and the one it was last saved under, and one
// more for a change of key that lands before the lists were saved again under the one before.
const MAX_KEYS = 3;
const MAX_NAME = 400;
const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const keyPattern = /^[\w-]{43}$/;
/** @import { Untrusted } from './model.js' */

/** @param {unknown} value @returns {value is Record<string, Untrusted>} */
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** @param {Untrusted} value */
const time = value => Number.isFinite(value) && value >= 0 ? (value === 0 ? 0 : value) : 0;
const nameSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

/** @param {string} text @param {number} limit */
function cutName(text, limit) {
  if (text.length <= limit) return text;
  if (nameSegmenter) {
    let end = 0;
    for (const { index, segment } of nameSegmenter.segment(text)) {
      if (index + segment.length > limit) break;
      end = index + segment.length;
    }
    if (end > 0) return text.slice(0, end);
  }
  const code = text.charCodeAt(limit - 1);
  return text.slice(0, code >= 0xD800 && code <= 0xDBFF ? limit - 1 : limit);
}

export const SHARED_CATEGORY_VERSION = 1;

/**
 * @typedef {{ id: string, at: number, keys: Record<string, string> }} SharedCategoryEntry A list in a category, with its keys by epoch.
 *
 * @typedef {object} SharedCategoryContent What a shared category holds for everyone in it.
 * @property {number} version
 * @property {string} name
 * @property {string | null} icon
 * @property {{ name: number, icon: number }} at
 * @property {SharedCategoryEntry[]} lists
 * @property {SharedCategoryEntry[]} deleted
 */

/** @param {unknown} value @returns {Record<string, string>} */
function readKeys(value) {
  if (!isObject(value)) return {};
  const epochs = Object.keys(value).filter(epoch => /^[1-9]\d{0,9}$/.test(epoch) && keyPattern.test(value[epoch]))
    .sort((a, b) => Number(b) - Number(a)).slice(0, MAX_KEYS);
  return Object.fromEntries(epochs.map(epoch => [epoch, value[epoch]]));
}

/** @param {unknown} value @param {number} limit @param {Set<string>} seen @returns {SharedCategoryEntry[]} */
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
 * @param {unknown} value
 * @returns {SharedCategoryContent}
 */
export function readSharedCategory(value) {
  const content = isObject(value) ? value : {};
  if (Number.isSafeInteger(content.version) && content.version > SHARED_CATEGORY_VERSION) {
    throw new NewerWorkspaceError('This shared category was saved by a newer Noticas.');
  }
  const seen = new Set();
  const at = isObject(content.at) ? content.at : {};
  return {
    version: SHARED_CATEGORY_VERSION,
    name: typeof content.name === 'string' && content.name.trim() ? cutName(content.name, MAX_NAME) : 'Shared category',
    icon: typeof content.icon === 'string' && content.icon.length <= 64 ? content.icon : null,
    at: { name: time(at.name), icon: time(at.icon) },
    lists: readEntries(content.lists, MAX_LISTS, seen),
    deleted: readEntries(content.deleted, MAX_DELETED, seen),
  };
}

/** A new category's content. @param {{ name: string, icon?: string | null }} category */
export function newSharedCategory({ name, icon = null }, now = Date.now()) {
  return readSharedCategory({ version: SHARED_CATEGORY_VERSION, name, icon, at: { name: now, icon: now }, lists: [], deleted: [] });
}

/** @param {SharedCategoryContent} content @param {string} id */
const entryOf = (content, id) => content.lists.find(entry => entry.id === id) ?? content.deleted.find(entry => entry.id === id) ?? null;
/** @param {SharedCategoryContent} content @param {string} id */
const isLive = (content, id) => content.lists.some(entry => entry.id === id);

/**
 * Stamps what changed from `previous` to `next` with the time: a new name or icon, and each list added, restored or
 * deleted.
 * @param {SharedCategoryContent} previous
 * @param {SharedCategoryContent} next
 * @returns {SharedCategoryContent}
 */
export function stampSharedCategory(previous, next, now = Date.now()) {
  const at = { ...next.at };
  if (next.name !== previous.name) at.name = now;
  if (next.icon !== previous.icon) at.icon = now;
  /** @param {SharedCategoryEntry} entry @param {boolean} live */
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

export const SHARED_CATEGORY_LIMITS = Object.freeze({ lists: MAX_LISTS, deleted: MAX_DELETED, people: 10, owned: 5 });
