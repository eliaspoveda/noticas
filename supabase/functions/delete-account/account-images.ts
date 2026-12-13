// The encrypted image files an account's deletion takes with it. Files are not rows, so no cascade reaches them,
// but they are ONLY removed AFTER the account is deleted and each shared-list folder is confirmed orphaned
// (no longer present in noticas_shared_lists). That way, a failed account deletion or a list concurrently
// handed over to a new owner never loses its images. Anything left behind is reclaimed by clear-orphan-images.
import { emptyImageFolder, IMAGE_BUCKET, type ImageBucket } from '../_shared/image-folders.ts';

// The parts of the service-role client this needs.
type Lists = { data: { id: string }[] | null, error: { code?: string, message: string } | null };
type DeleteResult = { error: { code?: string, status?: number, message?: string } | null };
export type Admin = {
  from(table: 'noticas_shared_lists'): {
    select(columns: 'id'): {
      eq(column: 'owner_id', owner: string): PromiseLike<Lists>,
      in(column: 'id', values: string[]): PromiseLike<Lists>,
    },
  },
  storage: { from(bucket: typeof IMAGE_BUCKET): ImageBucket },
};
export type DeleteAdmin = Admin & {
  auth: {
    admin: {
      deleteUser(id: string, shouldSoftDelete?: boolean): PromiseLike<DeleteResult>,
    },
  },
};

// Snapshots the IDs of shared lists currently owned by `owner` before deleting the account.
export async function ownedListFolders(admin: Admin, owner: string): Promise<string[] | null> {
  const { data: lists, error } = await admin.from('noticas_shared_lists').select('id').eq('owner_id', owner);
  if (error) {
    console.error('Listing the account’s shared lists failed', error.message);
    return null;
  }
  return (lists ?? []).map(list => list.id);
}

// Empties the account's own image folder and any candidate shared-list folders confirmed orphaned (no longer
// existing in noticas_shared_lists). Must only be called AFTER deleteUser has succeeded. Returns true when every
// confirmed-orphaned folder was emptied cleanly; leftover files are reclaimed by clear-orphan-images.
export async function removeAccountImages(admin: Admin, owner: string, candidateListIds: string[] = []): Promise<boolean> {
  const orphaned: string[] = [];
  let ok = true;
  if (candidateListIds.length) {
    const surviving = new Set<string>();
    let checked = true;
    for (let start = 0; start < candidateListIds.length; start += 100) {
      const chunk = candidateListIds.slice(start, start + 100);
      const { data, error } = await admin.from('noticas_shared_lists').select('id').in('id', chunk);
      if (error || !data) {
        console.error('Checking surviving shared lists failed', error?.message);
        checked = false;
        ok = false;
        break;
      }
      for (const row of data) surviving.add(row.id);
    }
    if (checked) {
      for (const id of candidateListIds) {
        if (!surviving.has(id)) orphaned.push(id);
      }
    }
  }
  const bucket = admin.storage.from(IMAGE_BUCKET);
  for (const folder of [...orphaned, owner]) {
    if (!await emptyImageFolder(bucket, folder)) ok = false;
  }
  return ok;
}

// Deletes the account first (cascading DB rows), then performs best-effort cleanup of confirmed-orphaned image
// folders so failed deletions and concurrently handed-over shared lists never lose images.
export async function deleteAccountAndImages(admin: DeleteAdmin, owner: string) {
  const candidateListIds = await ownedListFolders(admin, owner);
  if (!candidateListIds) return { deleted: false as const };
  const { error } = await admin.auth.admin.deleteUser(owner, false);
  if (error && error.code !== 'user_not_found') {
    return { deleted: false as const, error };
  }
  await removeAccountImages(admin, owner, candidateListIds);
  return { deleted: true as const };
}
