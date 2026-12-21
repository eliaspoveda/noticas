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

export async function emptyImageFolder(bucket: ImageBucket, folder: string) {
  let previousSignature = '';
  for (let pass = 0; pass < MAX_EMPTY_PASSES; pass++) {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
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
  }
  console.error('Removing image files exceeded pass limit');
  return false;
}
