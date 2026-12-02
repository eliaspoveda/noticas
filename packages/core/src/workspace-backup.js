const encoder = new TextEncoder();

export const BACKUP_FORMAT = 'noticas-backup';
export const BACKUP_VERSION = 1;
export const MAX_WORKSPACE_BYTES = 1024 * 1024;
export const WORKSPACE_SIZE_ERROR = 'Workspace data exceeds the 1 MiB limit.';

export class WorkspaceLimitError extends Error {}

// A workspace, backup or encrypted snapshot saved by a newer version of Noticas than this one. This version leaves
// it alone: it could misread what the newer one added, and saving over it would lose that. The fix is to update
// Noticas, so whatever reads saved data tells this apart from data that is damaged or locked.
//
// Any change to the saved format that an older version would misread or drop must raise the matching version
// number (WORKSPACE_VERSION, BACKUP_VERSION or the snapshot envelope's), so that older versions end up here.
export const NEWER_WORKSPACE_ERROR = 'This workspace was saved by a newer version of Noticas.';
export class NewerWorkspaceError extends Error {
  constructor() { super(NEWER_WORKSPACE_ERROR); }
}
// Whether a saved version number is one a later Noticas would write.
export const isNewerVersion = (saved, current) => Number.isInteger(saved) && saved > current;

export function encodeWorkspaceData(text) {
  if (text.length > MAX_WORKSPACE_BYTES) throw new WorkspaceLimitError(WORKSPACE_SIZE_ERROR);
  const bytes = encoder.encode(text);
  if (bytes.byteLength > MAX_WORKSPACE_BYTES) throw new WorkspaceLimitError(WORKSPACE_SIZE_ERROR);
  return bytes;
}

export function serializeBackup(workspace) {
  // Keep the existing v1 list keys in backups and encrypted snapshots.
  const encodeCategory = ({ lists, ...category }) => ({ ...category, columns: lists });
  const categories = workspace.categories.map(encodeCategory);
  const trash = workspace.trash.map(entry => {
    if (entry.kind === 'category') return { ...entry, entity: encodeCategory(entry.entity) };
    if (entry.kind === 'list') return { ...entry, kind: 'column' };
    const { listId, ...taskEntry } = entry;
    return { ...taskEntry, columnId: listId };
  });
  return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, workspace: { ...workspace, categories, trash } });
}
