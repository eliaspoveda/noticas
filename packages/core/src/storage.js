import { emptyState, initialState, TRASH_LIMIT, validateState, workspaceCountError } from './model.js';
import { BACKUP_FORMAT, BACKUP_VERSION, encodeWorkspaceData, serializeBackup, WorkspaceLimitError } from './workspace-backup.js';

export { serializeBackup, MAX_WORKSPACE_BYTES, WorkspaceLimitError } from './workspace-backup.js';

// Keep the original key so Noticas opens existing workspaces.
export const STORAGE_KEY = 'still.local.v1';
export const STORAGE_CONFLICT = 'Saved data changed in another tab. Reload to open the latest workspace. This session will not overwrite it.';

export function workspaceStorageKeys(owner) {
  return { legacyKey: `noticas.account.${owner}.v1`, storageKey: `noticas.account.${owner}.sync.v1` };
}

function normalizeTask(task) {
  // Carry existing task text into the renamed field when opening a workspace.
  if (!task || !Object.hasOwn(task, 'body')) return;
  if (!Object.hasOwn(task, 'details')) task.details = task.body;
  delete task.body;
}

function normalizeList(list) {
  if (Array.isArray(list?.tasks)) list.tasks.forEach(normalizeTask);
}

function normalizeCategory(category) {
  if (category && Object.hasOwn(category, 'columns')) {
    if (!Object.hasOwn(category, 'lists')) category.lists = category.columns;
    delete category.columns;
  }
  if (Array.isArray(category?.lists)) category.lists.forEach(normalizeList);
}

export function normalizeWorkspace(state) {
  const message = workspaceCountError(state);
  if (message) throw new WorkspaceLimitError(message);
  if (state?.trash?.length > TRASH_LIMIT) throw new Error('The workspace data is invalid.');
  if (Array.isArray(state?.categories)) state.categories.forEach(normalizeCategory);
  if (Array.isArray(state?.trash)) {
    for (const entry of state.trash) {
      if (entry?.kind === 'category') normalizeCategory(entry.entity);
      else if (entry?.kind === 'list' || entry?.kind === 'column') {
        entry.kind = 'list';
        normalizeList(entry.entity);
      } else if (entry?.kind === 'task') {
        normalizeTask(entry.entity);
        if (Object.hasOwn(entry, 'columnId')) {
          if (!Object.hasOwn(entry, 'listId')) entry.listId = entry.columnId;
          delete entry.columnId;
        }
      }
    }
  }
  if (!validateState(state)) throw new Error('The workspace data is invalid.');
  // Older workspaces stored a preference for the sidebar that tabs replaced.
  delete state.sidebarCollapsed;
  if (!state.categories.some(c => c.id === state.selectedId)) state.selectedId = state.categories[0]?.id ?? null;
  encodeWorkspaceData(serializeBackup(state));
  return state;
}

export function parseBackup(raw) {
  if (typeof raw !== 'string') throw new Error('The backup file does not contain valid JSON.');
  encodeWorkspaceData(raw);
  let backup;
  try { backup = JSON.parse(raw); }
  catch { throw new Error('The backup file does not contain valid JSON.'); }
  if (backup?.format !== BACKUP_FORMAT) throw new Error('Choose a backup exported from Noticas.');
  if (backup.version !== BACKUP_VERSION) throw new Error('This version of Noticas cannot read that backup version.');
  return normalizeWorkspace(backup.workspace);
}

export function load(storage, key = STORAGE_KEY) {
  let raw;
  try {
    raw = storage.getItem(key);
    if (raw === null) return { state: initialState(), fresh: true, raw };
    encodeWorkspaceData(raw);
    return { state: normalizeWorkspace(JSON.parse(raw)), raw };
  } catch (error) {
    return {
      state: emptyState(),
      raw,
      error: error instanceof WorkspaceLimitError
        ? `${error.message} Your saved data is still in browser storage.`
        : 'Saved data could not be read. Your existing data has not been changed. This session is temporary.',
      readOnly: true,
    };
  }
}

export function save(storage, state, expectedRaw, key = STORAGE_KEY) {
  try {
    const raw = JSON.stringify(state);
    // A write from another tab may arrive before its storage event is delivered.
    if (storage.getItem(key) !== expectedRaw) return { ok: false, error: STORAGE_CONFLICT, readOnly: true };
    storage.setItem(key, raw);
    return { ok: true, raw };
  } catch {
    return { ok: false, error: 'Changes are only in memory. Browser storage is unavailable or full. Keep this tab open and try saving again.' };
  }
}
