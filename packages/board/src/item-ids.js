// Per-device preference for showing short item IDs in context menus, and the short-ID formatter matching noticas-cli.
const key = 'noticas.show-ids.v1';

export const SHORT_ID = 8;

/** @type {string | null} */
let session = null;

export function showIdsEnabled() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value === 'on';
}

/**
 * Saves the choice and reports whether it was stored beyond this session.
 * @param {boolean} enabled
 */
export function setShowIdsEnabled(enabled) {
  session = enabled ? 'on' : 'off';
  try {
    window.localStorage.setItem(key, session);
    return true;
  } catch {
    return false;
  }
}

/**
 * Length of the longest common prefix of two strings.
 * @param {string} a
 * @param {string} b
 */
function lcpLen(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * @param {unknown} val
 * @param {string[]} ids
 */
function collectListIds(val, ids) {
  if (!val || typeof val !== 'object') return;
  const list = /** @type {{ id?: unknown, tasks?: unknown }} */ (val);
  if (typeof list.id === 'string') ids.push(list.id);
  if (Array.isArray(list.tasks)) {
    for (const task of list.tasks) {
      if (task && typeof task === 'object' && typeof /** @type {{ id?: unknown }} */ (task).id === 'string') {
        ids.push(/** @type {{ id: string }} */ (task).id);
      }
    }
  }
}

/**
 * Computes unambiguous short IDs for every category, list, task, note, and trash entry in a workspace,
 * matching `crates/noticas-cli/src/format.rs:short_ids()`.
 * @param {import('./core.js').Workspace | null | undefined} workspace
 * @returns {Map<string, string>}
 */
export function shortIds(workspace) {
  /** @type {string[]} */
  const raw = [];
  for (const cat of workspace?.categories ?? []) {
    if (typeof cat?.id === 'string') raw.push(cat.id);
    for (const list of cat?.lists ?? []) {
      if (typeof list?.id === 'string') raw.push(list.id);
      for (const task of list?.tasks ?? []) {
        if (typeof task?.id === 'string') raw.push(task.id);
      }
    }
  }
  for (const entry of workspace?.trash ?? []) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.kind === 'category') {
      const entity = /** @type {{ id?: unknown, lists?: unknown }} */ (entry.entity);
      if (typeof entity?.id === 'string') raw.push(entity.id);
      if (Array.isArray(entity?.lists)) {
        for (const list of entity.lists) collectListIds(list, raw);
      }
    } else if (entry.kind === 'list') {
      collectListIds(entry.entity, raw);
    } else {
      const entity = /** @type {{ id?: unknown }} */ (entry.entity);
      if (typeof entity?.id === 'string') raw.push(entity.id);
      if (Array.isArray(entry.children)) {
        for (const child of entry.children) {
          if (typeof child?.id === 'string') raw.push(child.id);
        }
      }
    }
  }
  raw.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  /** @type {string[]} */
  const ids = [];
  for (const id of raw) {
    if (ids.length === 0 || ids[ids.length - 1] !== id) ids.push(id);
  }
  /** @type {Map<string, string>} */
  const map = new Map();
  for (let i = 0; i < ids.length; i++) {
    const cur = ids[i];
    const prev = i > 0 ? lcpLen(cur, ids[i - 1]) + 1 : 0;
    const next = i + 1 < ids.length ? lcpLen(cur, ids[i + 1]) + 1 : 0;
    const n = Math.min(Math.max(SHORT_ID, prev, next), cur.length);
    map.set(cur, cur.slice(0, n));
  }
  return map;
}

/**
 * @param {Map<string, string>} ids
 * @param {string} id
 */
export function shortOf(ids, id) {
  return ids.get(id) ?? id.slice(0, Math.min(id.length, SHORT_ID));
}
