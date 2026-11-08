import { emptyState, initialState, validateState } from './model.js';

// Keep the original key so Noticas opens existing workspaces.
export const STORAGE_KEY = 'still.local.v1';
export const STORAGE_CONFLICT = 'Saved data changed in another tab. Reload to open the latest workspace. This session will not overwrite it.';

export function load(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return { state: initialState(), fresh: true, raw };
    const state = JSON.parse(raw);
    if (!validateState(state)) throw new Error('Invalid saved data');
    // Older workspaces stored a preference for the sidebar that tabs replaced.
    delete state.sidebarCollapsed;
    if (!state.categories.some(c => c.id === state.selectedId)) state.selectedId = state.categories[0]?.id ?? null;
    return { state, raw };
  } catch {
    return {
      state: emptyState(),
      error: 'Saved data could not be read. Your existing data has not been changed. This session is temporary.',
      readOnly: true,
    };
  }
}

export function save(storage, state, expectedRaw) {
  try {
    const raw = JSON.stringify(state);
    // A write from another tab may arrive before its storage event is delivered.
    if (storage.getItem(STORAGE_KEY) !== expectedRaw) return { ok: false, error: STORAGE_CONFLICT, readOnly: true };
    storage.setItem(STORAGE_KEY, raw);
    return { ok: true, raw };
  } catch {
    return { ok: false, error: 'Changes are only in memory. Browser storage is unavailable or full. Keep this tab open and try saving again.' };
  }
}
