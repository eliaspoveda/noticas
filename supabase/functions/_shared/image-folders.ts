// Folders of the images bucket, as the functions that run with the service role empty them. A file is removed
// through the Storage API, which removes the file itself; deleting its row in SQL would leave it behind.

// The part of the service-role client's bucket this needs.
export type ImageBucket = {
  list(folder: string, options: { limit: number }): Promise<{ data: { name: string }[] | null, error: { message: string } | null }>,
  remove(paths: string[]): Promise<{ error: { message: string } | null }>,
};

export const IMAGE_BUCKET = 'noticas-images';

// Removes every file in one folder. Returns false when its files could not be listed or removed.
const MAX_EMPTY_PASSES = 100;
export const LIST_PAGE_SIZE = 1000;
export const FOLDER_CONCURRENCY = 15;

export async function emptyImageFolder(bucket: ImageBucket, folder: string) {
  let previousSignature = '';
  for (let pass = 0; pass < MAX_EMPTY_PASSES; pass++) {
    const { data, error } = await bucket.list(folder, { limit: LIST_PAGE_SIZE });
    if (error || !data) {
      console.error('Listing an image folder failed', error?.message);
      return false;
    }
    if (!data.length) return true;
    const signature = data.map(file => file.name).sort().join('\0');
    if (signature === previousSignature) {
      console.error('Removing image files made no progress');
      return false;
    }
    previousSignature = signature;
    const { error: removeError } = await bucket.remove(data.map(file => `${folder}/${file.name}`));
    if (removeError) {
      console.error('Removing image files failed', removeError.message);
      return false;
    }
    if (data.length < LIST_PAGE_SIZE) return true;
  }
  console.error('Removing image files exceeded pass limit');
  return false;
}

// Empties several folders with bounded concurrency. Returns how many were emptied and how many failed.
export async function emptyImageFolders(bucket: ImageBucket, folders: string[], concurrency = FOLDER_CONCURRENCY) {
  const result = { folders: 0, failed: 0 };
  if (!folders.length) return result;
  let next = 0;
  let stopped = false;
  const workerCount = Math.min(Math.max(1, concurrency), folders.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!stopped && next < folders.length) {
      const folder = folders[next++];
      try {
        if (await emptyImageFolder(bucket, folder)) result.folders++;
        else result.failed++;
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }));
  return result;
}
