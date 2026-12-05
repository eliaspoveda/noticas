// Image files that belong to nobody. A shared list's pictures sit in a folder named for the list, and a list can
// go while files are still there: its owner's account was deleted, or an editor added a picture in the moment the
// folder was being emptied. Such files count toward no account's storage, so they are removed once a day.
import { emptyImageFolder, IMAGE_BUCKET, type ImageBucket } from '../_shared/image-folders.ts';

// The parts of the service-role client this needs.
type Folders = { data: { folder: string }[] | null, error: { code?: string, message: string } | null };
export type Admin = {
  rpc(fn: 'noticas_orphan_image_folders', args: { p_limit: number }): PromiseLike<Folders>,
  storage: { from(bucket: typeof IMAGE_BUCKET): ImageBucket },
};

// The database names the folders: those named for neither an account nor a shared list. A run takes up to this
// many, and the next run takes the rest.
export const FOLDERS_PER_RUN = 100;

// Empties the folders that belong to nobody. Returns how many were emptied and how many could not be.
export async function clearOrphanImages(admin: Admin) {
  const { data, error } = await admin.rpc('noticas_orphan_image_folders', { p_limit: FOLDERS_PER_RUN });
  if (error) throw new Error(`Listing the orphan image folders failed: ${error.message}`);
  const bucket = admin.storage.from(IMAGE_BUCKET);
  const result = { folders: 0, failed: 0 };
  for (const { folder } of data ?? []) {
    if (await emptyImageFolder(bucket, folder)) result.folders++;
    else result.failed++;
  }
  return result;
}
