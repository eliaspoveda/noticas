import { initialState, validateState } from './model.js';
// Keep the original key so Noticas opens existing workspaces.
export const STORAGE_KEY = 'still.local.v1';
// Replace this adapter with an encrypted repository in a later milestone.
export function load(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return { state: initialState(), fresh: true };
    const state = JSON.parse(raw);
    if (!validateState(state)) throw new Error('Invalid saved data');
    if (!state.categories.some(c => c.id === state.selectedId)) state.selectedId = state.categories[0]?.id ?? null;
    return { state };
  } catch {
    return { state: { version: 1, categories: [], selectedId: null, sidebarCollapsed: false, haptics: false, trash: [] }, error: 'Saved data could not be read. Your existing data has not been changed. This session is temporary.', readOnly: true };
  }
}
export function save(storage, state) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); return { ok: true }; }
  catch { return { ok: false, error: 'Changes are only in memory. Browser storage is unavailable or full. Keep this tab open and try saving again.' }; }
}
