// Local-only mode for the hosted web app: persists the workspace in browser storage without an account,
// and carries local work and pictures into a synced account when the person signs in or creates one.
import {
  STORAGE_KEY, emptyState, initialState, isStarterImage, load, mergeWorkspace, normalizeWorkspace, sameContents, workspaceImages, workspaceStorageKey,
} from './core.js';

/**
 * @import { Category, Item, List, Workspace } from './core.js'
 * @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Record<string, unknown>} StorageLike
 * @typedef {ReturnType<typeof import('./image-store.js').createImageStore>} ImageStore
 */

export const LOCAL_MODE_KEY = 'noticas.local-mode';
export const LOCAL_AUTH_HANDOFF_KEY = 'noticas.local-auth-handoff';
export const LOCAL_BACKUP_DISMISSED_KEY = 'noticas.local.backup-notice-dismissed';
export const LOCAL_EXPORTED_KEY = 'noticas.last-backup-export';

/** @param {Pick<Storage, 'getItem'>} [storage] */
export function isLocalModeEnabled(storage = globalThis.localStorage) {
  try { return storage?.getItem(LOCAL_MODE_KEY) === '1'; }
  catch { return false; }
}

/** @param {Pick<Storage, 'setItem'>} [storage] */
export function enableLocalMode(storage = globalThis.localStorage) {
  try { storage?.setItem(LOCAL_MODE_KEY, '1'); }
  catch { /* The board still opens for this session. */ }
}

/** @param {Pick<Storage, 'removeItem'>} [storage] */
export function disableLocalMode(storage = globalThis.localStorage) {
  try { storage?.removeItem(LOCAL_MODE_KEY); }
  catch { /* Best-effort cleanup. */ }
}

/**
 * @param {'sign-in' | 'create'} view
 * @param {Pick<Storage, 'setItem'>} [storage]
 */
export function setAuthHandoff(view, storage = globalThis.sessionStorage) {
  try { storage?.setItem(LOCAL_AUTH_HANDOFF_KEY, view); }
  catch { /* Auth page still opens on reload. */ }
}

/**
 * @param {Pick<Storage, 'getItem' | 'removeItem'>} [storage]
 * @returns {'sign-in' | 'create' | null}
 */
export function takeAuthHandoff(storage = globalThis.sessionStorage) {
  try {
    const value = storage?.getItem(LOCAL_AUTH_HANDOFF_KEY);
    storage?.removeItem(LOCAL_AUTH_HANDOFF_KEY);
    return value === 'sign-in' || value === 'create' ? value : null;
  } catch { return null; }
}

/** @param {Pick<Storage, 'getItem'>} [storage] */
export function isLocalBackupNoticeDismissed(storage = globalThis.localStorage) {
  try { return storage?.getItem(LOCAL_BACKUP_DISMISSED_KEY) === '1'; }
  catch { return true; }
}

/** @param {Pick<Storage, 'setItem'>} [storage] */
export function dismissLocalBackupNotice(storage = globalThis.localStorage) {
  try { storage?.setItem(LOCAL_BACKUP_DISMISSED_KEY, '1'); }
  catch { /* Stays dismissed until reload. */ }
}

/**
 * Whether a local workspace has anything worth carrying into an account (differs from the untouched starter board).
 * @param {Workspace | null | undefined} workspace
 */
export function hasLocalUserContent(workspace) {
  if (!workspace?.categories) return false;
  if (workspace.trash?.length) return true;
  if ([...workspaceImages(workspace).values()].some(image => !isStarterImage(image))) return true;
  return !sameContents(workspace, initialState('local'));
}

/**
 * Whether browser storage currently holds a local workspace with user edits.
 * @param {Pick<Storage, 'getItem'>} [storage]
 */
export function hasSavedLocalUserContent(storage = globalThis.localStorage) {
  try {
    if (storage?.getItem(STORAGE_KEY) === null) return false;
    const loaded = load(storage);
    return !loaded.error && hasLocalUserContent(loaded.state);
  } catch { return false; }
}

/**
 * Drops untouched starter items, lists and categories from a local workspace before combining it with an existing
 * cloud account, so signing into an existing account never duplicates the starter board alongside the user's own
 * categories. Any starter item/list/category the person edited, or any item they added, is kept.
 * @param {Workspace} workspace
 * @returns {Workspace | null} Null when nothing user-authored remains.
 */
export function pruneUntouchedStarter(workspace) {
  const starter = initialState('local');
  /** @type {Map<string, Category>} */
  const starterCats = new Map(starter.categories.map(cat => [cat.id, cat]));
  /** @type {Map<string, List>} */
  const starterLists = new Map();
  /** @type {Map<string, Item>} */
  const starterTasks = new Map();
  for (const cat of starter.categories) {
    for (const list of cat.lists) {
      starterLists.set(list.id, list);
      for (const task of list.tasks) starterTasks.set(task.id, task);
    }
  }

  /** @param {Item} task */
  const isUntouchedTask = task => {
    const base = starterTasks.get(task.id);
    return Boolean(base && sameContents(task, base));
  };

  /** @param {List} list */
  const listMetaUnchanged = list => {
    const base = starterLists.get(list.id);
    if (!base) return false;
    return base.name === list.name && base.sortOrder === list.sortOrder && base.archivedAt === list.archivedAt;
  };

  /** @param {Category} cat */
  const catMetaUnchanged = cat => {
    const base = starterCats.get(cat.id);
    if (!base) return false;
    return base.name === cat.name && base.icon === cat.icon && base.archivedAt === cat.archivedAt;
  };

  /** @type {Category[]} */
  const categories = [];
  for (const cat of workspace.categories) {
    /** @type {List[]} */
    const lists = [];
    for (const list of cat.lists) {
      // Keep any task the user added or edited, plus any parent task referenced by a kept subtask.
      const keptIds = new Set();
      for (const task of list.tasks) {
        if (!isUntouchedTask(task)) keptIds.add(task.id);
      }
      for (const task of list.tasks) {
        if (task.parentId && keptIds.has(task.id)) keptIds.add(task.parentId);
      }
      const tasks = list.tasks.filter(task => keptIds.has(task.id));
      if (tasks.length > 0 || !listMetaUnchanged(list)) {
        lists.push({ ...list, tasks });
      }
    }
    if (lists.length > 0 || !catMetaUnchanged(cat)) {
      categories.push({ ...cat, lists });
    }
  }

  const trash = workspace.trash ?? [];
  if (!categories.length && !trash.length) return null;

  const selectedId = categories.some(cat => cat.id === workspace.selectedId)
    ? workspace.selectedId
    : (categories[0]?.id ?? null);
  return normalizeWorkspace({ ...workspace, categories, selectedId, trash });
}

/**
 * Removes all local-mode keys from `storage` and clears `localImageStore` without touching any account's data.
 * @param {{ storage?: Storage, localImageStore?: Pick<ImageStore, 'clear'> | null }} [options]
 */
export async function clearLocalWorkspaceData({ storage = globalThis.localStorage, localImageStore = null } = {}) {
  try {
    storage.removeItem(STORAGE_KEY);
    storage.removeItem(LOCAL_MODE_KEY);
    storage.removeItem(LOCAL_BACKUP_DISMISSED_KEY);
    storage.removeItem(LOCAL_EXPORTED_KEY);
    storage.removeItem('noticas.recent-searches');
    for (const key of Object.keys(storage)) {
      if (key.startsWith('noticas.active-list.') || key.startsWith('noticas.account.local.')) {
        storage.removeItem(key);
      }
    }
  } catch { /* Best-effort storage cleanup. */ }
  try { await localImageStore?.clear(); } catch { /* Best-effort image cleanup. */ }
}

/**
 * Migrates a local workspace and its non-starter pictures into `accountId`'s sync record so `createSync` uploads
 * (for a new account) or 3-way merges (for an existing account) automatically on first sync.
 * Local data is only removed after the account's workspace record and pictures have been written.
 *
 * @param {{
 *   storage?: Storage,
 *   accountId: string,
 *   fromSignUp?: boolean,
 *   localImageStore: Pick<ImageStore, 'get' | 'clear'>,
 *   accountImageStore: Pick<ImageStore, 'putMany'>,
 * }} options
 * @returns {Promise<{ migrated: boolean, imageCount?: number, skippedReason?: string }>}
 */
export async function migrateLocalWorkspaceToAccount({
  storage = globalThis.localStorage,
  accountId,
  fromSignUp = false,
  localImageStore,
  accountImageStore,
}) {
  let raw;
  try { raw = storage.getItem(STORAGE_KEY); } catch { return { migrated: false, skippedReason: 'unreadable' }; }
  if (raw === null) {
    disableLocalMode(storage);
    return { migrated: false, skippedReason: 'empty' };
  }

  const loaded = load(storage);
  if (loaded.error) {
    disableLocalMode(storage);
    return { migrated: false, skippedReason: 'invalid' };
  }

  if (!hasLocalUserContent(loaded.state)) {
    await clearLocalWorkspaceData({ storage, localImageStore });
    return { migrated: false, skippedReason: 'starter-only' };
  }

  const targetKey = workspaceStorageKey(accountId);
  const existingRaw = storage.getItem(targetKey);
  const workspace = fromSignUp ? loaded.state : pruneUntouchedStarter(loaded.state);
  if (!workspace) {
    await clearLocalWorkspaceData({ storage, localImageStore });
    return { migrated: false, skippedReason: 'starter-only' };
  }

  // If this account already has a cached SyncRecord on this device (e.g. from a previous sign-out with unsynced
  // changes), merge the local workspace into that cached record rather than overwriting or dropping it.
  let nextRecord;
  if (existingRaw !== null) {
    let cached;
    try {
      cached = JSON.parse(existingRaw);
      cached.workspace = normalizeWorkspace(cached.workspace);
    } catch {
      disableLocalMode(storage);
      return { migrated: false, skippedReason: 'account-cache-unreadable' };
    }
    const merged = mergeWorkspace(emptyState(), workspace, cached.workspace);
    if (merged.limit) {
      disableLocalMode(storage);
      return { migrated: false, skippedReason: 'merge-limit' };
    }
    nextRecord = {
      ...cached,
      workspace: merged.workspace,
      pending: crypto.randomUUID(),
      updatedAt: Date.now(),
    };
  } else {
    // Seed the account's sync record with startedBlank: true so createSync either uploads it directly (new account)
    // or 3-way merges it with base = emptyState() against an existing cloud workspace.
    nextRecord = {
      workspace,
      revision: null,
      generation: 0,
      pending: crypto.randomUUID(),
      sent: null,
      startedBlank: true,
      updatedAt: Date.now(),
    };
  }

  // Copy referenced non-starter pictures into the account's image store, marked pending so they upload.
  const refs = [...workspaceImages(workspace).values()].filter(image => !isStarterImage(image));
  /** @type {{ id: string, bytes: ArrayBuffer, pending: boolean, added?: number }[]} */
  const toCopy = [];
  for (const ref of refs) {
    const entry = await localImageStore.get(ref.id);
    if (entry?.bytes) {
      toCopy.push({ id: ref.id, bytes: entry.bytes, pending: true, added: entry.added });
    }
  }
  if (toCopy.length) await accountImageStore.putMany(toCopy);

  storage.setItem(targetKey, JSON.stringify(nextRecord));

  // Carry over welcome-seen so the user doesn't see the welcome flow twice.
  try {
    const seen = storage.getItem('noticas.account.local.welcome-seen');
    if (seen !== null) storage.setItem(`noticas.account.${accountId}.welcome-seen`, seen);
  } catch { /* Non-critical preference. */ }

  await clearLocalWorkspaceData({ storage, localImageStore });
  return { migrated: true, imageCount: toCopy.length };
}
