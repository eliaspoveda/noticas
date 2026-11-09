import { emptyState, initialState, validateState } from './model.js';

// Keep the original key so Noticas opens existing workspaces.
export const STORAGE_KEY = 'still.local.v1';
export const STORAGE_CONFLICT = 'Saved data changed in another tab. Reload to open the latest workspace. This session will not overwrite it.';
const BACKUP_FORMAT = 'noticas-backup';
const BACKUP_VERSION = 1;

function normalizeWorkspace(state) {
  if (!validateState(state)) throw new Error('The workspace data is invalid.');
  // Older workspaces stored a preference for the sidebar that tabs replaced.
  delete state.sidebarCollapsed;
  if (!state.categories.some(c => c.id === state.selectedId)) state.selectedId = state.categories[0]?.id ?? null;
  return state;
}

export function serializeBackup(workspace) {
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, workspace });
}

export function parseBackup(raw) {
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
    return { state: normalizeWorkspace(JSON.parse(raw)), raw };
  } catch {
    return {
      state: emptyState(),
      raw,
      error: 'Saved data could not be read. Your existing data has not been changed. This session is temporary.',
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
