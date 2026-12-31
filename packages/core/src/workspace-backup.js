const encoder = new TextEncoder();

export const BACKUP_FORMAT = 'noticas-backup';
export const BACKUP_VERSION = 1;
export const MAX_WORKSPACE_BYTES = 1024 * 1024;
// A backup's text: 4 MiB base for the workspace and envelope, plus 512 KiB per shared list up to 128 MiB.
export const BASE_BACKUP_JSON_BYTES = 4 * 1024 * 1024;
export const MAX_SHARED_BACKUP_ENTRY_BYTES = 512 * 1024;
export const MAX_BACKUP_JSON_BYTES = 128 * 1024 * 1024;

/** Maximum UTF-8 JSON bytes allowed for a backup carrying `sharedCount` shared lists. */
export function backupJsonLimit(sharedCount = 0) {
  return Math.min(MAX_BACKUP_JSON_BYTES, BASE_BACKUP_JSON_BYTES + Math.max(0, sharedCount) * MAX_SHARED_BACKUP_ENTRY_BYTES);
}
export const WORKSPACE_SIZE_ERROR = 'Noticas is full. Delete completed tasks or notes you no longer need to make room.';

/**
 * A change, backup or synced copy that would pass one of Noticas's limits. `code` says which, so code can tell them
 * apart without reading the sentence: 'size' (the workspace's size), 'shared-size' (a shared list's size, its ID in
 * `shared`), 'list' (a list's items, with `listId`, `listName`, `notes` and `sharedList`), 'total' (open tasks and
 * notes in all), 'categories', or 'lists' (a category's lists, with `categoryName`). Errors without one, as the
 * Google Tasks import's, are told only by their message.
 */
export class WorkspaceLimitError extends Error {
  /** @param {string} message @param {Record<string, unknown>} [details] */
  constructor(message, details = {}) {
    super(message);
    /** @type {string | undefined} */ this.code = undefined;
    /** @type {string | undefined} */ this.shared = undefined;
    Object.assign(this, details);
  }
}
export const workspaceSizeError = () => new WorkspaceLimitError(WORKSPACE_SIZE_ERROR, { code: 'size' });

// A workspace, backup or encrypted snapshot saved by a newer version of Noticas than this one. This version leaves
// it alone: it could misread what the newer one added, and saving over it would lose that. The fix is to update
// Noticas, so whatever reads saved data tells this apart from data that is damaged or locked.
//
// Any change to the saved format that an older version would misread or drop must raise the matching version
// number (WORKSPACE_VERSION, BACKUP_VERSION or the snapshot envelope's), so that older versions end up here.
export const NEWER_WORKSPACE_ERROR = 'This workspace was saved by a newer version of Noticas.';
export class NewerWorkspaceError extends Error {
  constructor(message = NEWER_WORKSPACE_ERROR) { super(message); }
}
// Whether a saved version number is one a later Noticas would write.
/** @param {unknown} saved @param {number} current */
export const isNewerVersion = (saved, current) => typeof saved === 'number' && Number.isInteger(saved) && saved > current;

/** @param {string} text */
export function encodeWorkspaceData(text) {
  if (text.length > MAX_WORKSPACE_BYTES) throw workspaceSizeError();
  const bytes = encoder.encode(text);
  if (bytes.byteLength > MAX_WORKSPACE_BYTES) throw workspaceSizeError();
  return bytes;
}

/**
 * `shared` is the shared lists a backup holds beside the workspace (backup-shared.js); none for a plain backup.
 * @param {import('./model.js').Workspace} workspace
 * @param {import('./backup-shared.js').SharedBackupList[]} [shared]
 */
export function serializeBackup(workspace, shared = []) {
  // Keep the existing v1 list keys in backups and encrypted snapshots.
  /** @param {import('./model.js').Category} category */
  const encodeCategory = ({ lists, ...category }) => ({ ...category, columns: lists });
  const categories = workspace.categories.map(encodeCategory);
  const trash = workspace.trash.map(entry => {
    if (entry.kind === 'category') return { ...entry, entity: encodeCategory(entry.entity) };
    if (entry.kind === 'list') return { ...entry, kind: 'column' };
    const { listId, ...taskEntry } = entry;
    return { ...taskEntry, columnId: listId };
  });
  const raw = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, workspace: { ...workspace, categories, trash }, ...(shared.length ? { shared } : {}) });
  const limit = backupJsonLimit(shared.length);
  if (raw.length > MAX_BACKUP_JSON_BYTES || (raw.length * 3 > limit && encoder.encode(raw).byteLength > limit)) throw workspaceSizeError();
  return raw;
}
