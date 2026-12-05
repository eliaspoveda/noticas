// The encrypted image files an account's deletion takes with it. Files are not rows, so no cascade reaches them:
// they are removed before the account is.
//
// An account's images sit in a folder named for the account. Each shared list it owns has a folder too, named for
// the list, holding the pictures of everyone on it; the list goes with its owner, so that folder goes as well.
import { emptyImageFolder, IMAGE_BUCKET, type ImageBucket } from '../_shared/image-folders.ts';

// The parts of the service-role client this needs.
type Lists = { data: { id: string }[] | null, error: { code?: string, message: string } | null };
export type Admin = {
  from(table: 'noticas_shared_lists'): { select(columns: 'id'): { eq(column: 'owner_id', owner: string): PromiseLike<Lists> } },
  storage: { from(bucket: typeof IMAGE_BUCKET): ImageBucket },
};

// Removes the files in the account's own folder and in the folder of each shared list it owns. Returns false when
// anything could not be listed or removed, so the account stays and a retry finds whatever is left. A file an
// editor adds to a list's folder after it was emptied is left for the daily clear-orphan-images run.
export async function removeAccountImages(admin: Admin, owner: string) {
  const { data: lists, error } = await admin.from('noticas_shared_lists').select('id').eq('owner_id', owner);
  // A database from before shared lists has no such table, and so no list folders.
  const missingTable = error?.code === '42P01' || error?.code === 'PGRST205';
  if (error && !missingTable) {
    console.error('Listing the account’s shared lists failed', error.message);
    return false;
  }
  const bucket = admin.storage.from(IMAGE_BUCKET);
  for (const folder of [...(lists ?? []).map(list => list.id), owner]) {
    if (!await emptyImageFolder(bucket, folder)) return false;
  }
  return true;
}
