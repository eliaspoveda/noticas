const encoder = new TextEncoder();

export const BACKUP_FORMAT = 'noticas-backup';
export const BACKUP_VERSION = 1;
export const MAX_WORKSPACE_BYTES = 1024 * 1024;
export const WORKSPACE_SIZE_ERROR = 'Workspace data exceeds the 1 MiB limit.';

export class WorkspaceLimitError extends Error {}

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
