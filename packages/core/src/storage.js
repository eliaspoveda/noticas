import { convertWorkspaceNotesLists, emptyState, initialState, TRASH_LIMIT, validateState, workspaceCountError, WORKSPACE_VERSION } from './model.js';
import {
  BACKUP_FORMAT, BACKUP_VERSION, backupJsonLimit, encodeWorkspaceData, isNewerVersion, MAX_BACKUP_JSON_BYTES, NEWER_WORKSPACE_ERROR,
  NewerWorkspaceError, serializeBackup, workspaceSizeError, WorkspaceLimitError,
} from './workspace-backup.js';
import { readSharedBackupLists } from './backup-shared.js';

export {
  backupJsonLimit, BASE_BACKUP_JSON_BYTES, MAX_BACKUP_JSON_BYTES, MAX_SHARED_BACKUP_ENTRY_BYTES, MAX_WORKSPACE_BYTES, NEWER_WORKSPACE_ERROR,
  NewerWorkspaceError, serializeBackup, WorkspaceLimitError,
} from './workspace-backup.js';

// Keep the original key so Noticas opens existing workspaces.
export const STORAGE_KEY = 'still.local.v1';
export const STORAGE_CONFLICT = 'This tab is out of date. Your workspace changed in another tab. Reload to keep working. Edits made here won’t be saved.';

export { workspaceStorageKey } from './auth-core.js';

/** @param {import('./model.js').Untrusted} category */
function normalizeCategory(category) {
  if (category && Object.hasOwn(category, 'columns')) {
    if (!Object.hasOwn(category, 'lists')) category.lists = category.columns;
    delete category.columns;
  }
}

/** @param {import('./model.js').Untrusted} state @returns {import('./model.js').Workspace} */
export function normalizeWorkspace(state) {
  // A newer version's workspace is recognised before anything else is checked, as its shape may be unknown here.
  if (isNewerVersion(state?.version, WORKSPACE_VERSION)) throw new NewerWorkspaceError();
  const message = workspaceCountError(state);
  if (message) throw new WorkspaceLimitError(message);
  if (state?.trash?.length > TRASH_LIMIT) throw new Error('The workspace data is invalid.');
  if (Array.isArray(state?.categories)) state.categories.forEach(normalizeCategory);
  if (Array.isArray(state?.trash)) {
    for (const entry of state.trash) {
      if (entry?.kind === 'category') normalizeCategory(entry.entity);
      else if (entry?.kind === 'column') entry.kind = 'list';
      else if (entry?.kind === 'task' && Object.hasOwn(entry, 'columnId')) {
        if (!Object.hasOwn(entry, 'listId')) entry.listId = entry.columnId;
        delete entry.columnId;
      }
    }
  }
  // TEMPORARY: lists once were for tasks or for notes (convertNotesLists). After the limits are counted, unlike the
  // Rust core, because a backup still names lists as columns until normalizeCategory has run. Only a completed item
  // in an old notes list, which Noticas never made, counts differently.
  convertWorkspaceNotesLists(state);
  if (!validateState(state)) throw new Error('The workspace data is invalid.');
  if (!state.categories.some(c => c.id === state.selectedId)) state.selectedId = state.categories[0]?.id ?? null;
  encodeWorkspaceData(serializeBackup(state));
  return state;
}

/** @param {unknown} raw */
export function parseBackup(raw) {
  return parseBackupWithShared(raw).workspace;
}

/**
 * A backup's workspace and the shared lists it holds beside it (backup-shared.js). The workspace has its own size
 * limit, as a synced one does; the shared lists only count towards the backup's.
 * @param {unknown} raw
 */
export function parseBackupWithShared(raw) {
  if (typeof raw !== 'string') throw new Error('The backup file does not contain valid JSON.');
  if (raw.length > MAX_BACKUP_JSON_BYTES) throw workspaceSizeError();
  const byteLength = new TextEncoder().encode(raw).byteLength;
  if (byteLength > MAX_BACKUP_JSON_BYTES) throw workspaceSizeError();
  let backup;
  try { backup = JSON.parse(raw); }
  catch { throw new Error('The backup file does not contain valid JSON.'); }
  if (backup?.format !== BACKUP_FORMAT) throw new Error('Choose a backup exported from Noticas.');
  if (isNewerVersion(backup.version, BACKUP_VERSION)) throw new NewerWorkspaceError();
  if (backup.version !== BACKUP_VERSION) throw new Error('This version of Noticas cannot read that backup version.');
  // Without shared lists the backup's text is measured as it always was; with them, the text it would be without.
  encodeWorkspaceData(backup.shared === undefined ? raw : JSON.stringify({ ...backup, shared: undefined }));
  const shared = readSharedBackupLists(backup.shared);
  if (byteLength > backupJsonLimit(shared.length)) throw workspaceSizeError();
  return { workspace: normalizeWorkspace(backup.workspace), shared };
}

/** @param {Pick<Storage, 'getItem'>} storage @param {string} [key] @param {string} [owner] */
export function load(storage, key = STORAGE_KEY, owner = undefined) {
  let raw;
  try {
    raw = storage.getItem(key);
    if (raw === null) return { state: initialState(owner), fresh: true, raw };
    encodeWorkspaceData(raw);
    return { state: normalizeWorkspace(JSON.parse(raw)), raw };
  } catch (error) {
    return {
      state: emptyState(),
      raw,
      error: error instanceof WorkspaceLimitError
        ? `${error.message} Your saved data is still in browser storage.`
        : error instanceof NewerWorkspaceError
          ? `${NEWER_WORKSPACE_ERROR} Update Noticas to open it. Your saved data has not been changed. This session is temporary.`
          : 'Saved data could not be read. Your existing data has not been changed. This session is temporary.',
      readOnly: true,
    };
  }
}

/**
 * @returns {{ ok: true, raw: string } | { ok: false, error: string, readOnly?: boolean, invalid?: boolean }}
 * @param {Pick<Storage, 'getItem' | 'setItem'>} storage
 * @param {import('./model.js').Untrusted} state
 * @param {string | null} expectedRaw
 */
export function save(storage, state, expectedRaw, key = STORAGE_KEY, { validated = false } = {}) {
  try {
    if (!validated) {
      const workspace = state && typeof state === 'object' && Object.hasOwn(state, 'workspace') && !Object.hasOwn(state, 'categories')
        ? state.workspace : state;
      if (!validateState(workspace)) return { ok: false, error: 'The workspace data is invalid.', invalid: true };
    }
    const raw = JSON.stringify(state);
    // A write from another tab may arrive before its storage event is delivered.
    if (storage.getItem(key) !== expectedRaw) return { ok: false, error: STORAGE_CONFLICT, readOnly: true };
    storage.setItem(key, raw);
    return { ok: true, raw };
  } catch {
    return { ok: false, error: 'Changes are only in memory. Browser storage is unavailable or full. Keep this tab open and try saving again.' };
  }
}
